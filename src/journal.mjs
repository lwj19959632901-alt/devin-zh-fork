// journal：提交前先落盘 + fsync（文件与目录），崩溃后按哈希对账。
// 顺序语义见 DESIGN §5.6 / P1-5：journal 先写，checksums 最后提交。
import path from 'node:path';
import fs from 'node:fs';
import { exists, readJsonIfExists, writeFileAtomicSync, fsyncFileSync, fsyncDirSync, sha256FileSync, removeIfExists } from './fsx.mjs';

/**
 * @param {string} journalPath
 * @param {Array} entries [{id, target, rel, beforeHash, afterHash, stagedFile, beforeCopy, last}]
 */
export function writeJournal(journalPath, entries, meta = {}) {
  const doc = {
    engine: 'devin-zh-desktop',
    kind: 'commit-journal',
    version: 1,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    stageDir: meta.stageDir || null,
    dictHash: meta.dictHash || null,
    entries,
  };
  const first = writeFileAtomicSync(journalPath, JSON.stringify(doc, null, 2) + '\n');
  // 原子写已 fsync 文件；再 fsync 目录以确认目录项落盘（Windows 上通常不支持，如实记录）
  const dirSync = fsyncDirSync(path.dirname(journalPath));
  // B7：fsync 结论必须**写进文件**（以前只挂在返回对象上，文件里没有 → 名不副实）。
  // 第二次原子写同样 fsync 文件；上面的 fsyncDir 已覆盖目录项。
  doc.fsync = { file: true, dir: dirSync.ok, dirReason: dirSync.reason ?? null, tmp: first.tmp, recordedAt: new Date().toISOString() };
  writeFileAtomicSync(journalPath, JSON.stringify(doc, null, 2) + '\n');
  return doc;
}

export function readJournal(journalPath) {
  return readJsonIfExists(journalPath);
}

export function removeJournal(journalPath) {
  return removeIfExists(journalPath);
}

/**
 * 对账：崩溃后下一次运行调用。
 * - 全部 afterHash 命中 → 视为已提交，删 journal（可选补做后置步骤）
 * - 否则把已变成 afterHash / 目标缺失但有 beforeCopy 的文件用 beforeCopy 回滚，删 journal
 * - **B7：出现“既非 afterHash 也非 beforeHash”的第三方内容 → 保留 journal，返回 manual**
 *   （以前会把它当“无需回滚”并删 journal，等于丢失唯一的崩溃现场记录）
 * @returns {{action:'none'|'completed'|'rolledback'|'manual', details:[], unresolved?:[], rolled?:string[]}}
 */
export function reconcileJournal(journalPath, { log, dryRun = false } = {}) {
  if (!exists(journalPath)) return { action: 'none', details: [] };
  let doc;
  try {
    doc = readJournal(journalPath);
  } catch {
    log?.warn?.('journal 损坏，无法对账；保留文件不动，请人工检查', { journalPath });
    return { action: 'manual', details: [{ reason: 'corrupt-journal', journalPath }], unresolved: [{ reason: 'corrupt-journal' }] };
  }
  const entries = doc.entries || [];
  const details = [];
  const unresolved = [];
  let allAfter = true;
  for (const e of entries) {
    const cur = exists(e.target) ? sha256FileSync(e.target) : null;
    const isAfter = !!cur && cur === e.afterHash;
    const isBefore = !!cur && cur === e.beforeHash;
    const rec = { rel: e.rel, cur, isAfter, isBefore, missing: !cur };
    details.push(rec);
    if (!isAfter) allAfter = false;
    if (!isAfter && !isBefore) {
      if (!cur) {
        // 目标缺失：有 beforeCopy 就能恢复；没有则只能人工
        if (!e.beforeCopy || !exists(e.beforeCopy)) unresolved.push({ ...rec, reason: 'missing-target-no-before-copy' });
      } else {
        unresolved.push({ ...rec, reason: 'third-party-hash' });
      }
    }
  }

  if (allAfter) {
    if (!dryRun) removeJournal(journalPath);
    log?.info?.('journal 对账：上次提交已全部落盘，清理 journal', { entries: entries.length });
    return { action: 'completed', details };
  }

  if (unresolved.length) {
    log?.error?.('journal 对账：存在无法自动判定的条目（第三方内容/缺 beforeCopy），**保留 journal** 等人工处理', {
      journalPath,
      unresolved: unresolved.map((u) => ({ rel: u.rel, reason: u.reason })),
    });
    return { action: 'manual', details, unresolved };
  }

  // 回滚：处理“已是 afterHash”或“目标缺失但有 beforeCopy”的条目
  const rolled = [];
  for (const e of entries) {
    const cur = exists(e.target) ? sha256FileSync(e.target) : null;
    const isAfter = !!cur && cur === e.afterHash;
    const restoreMissing = !cur && e.beforeCopy && exists(e.beforeCopy);
    if (isAfter || restoreMissing) {
      if (!e.beforeCopy || !exists(e.beforeCopy)) {
        log?.error?.('journal 回滚缺 before 副本，无法自动恢复', { rel: e.rel, beforeCopy: e.beforeCopy });
        return { action: 'manual', details, unresolved: [{ rel: e.rel, reason: 'missing-before-copy' }] };
      }
      if (!dryRun) {
        const buf = fs.readFileSync(e.beforeCopy);
        const tmp = e.target + '.zh-rollback-' + process.pid;
        fs.writeFileSync(tmp, buf);
        fsyncFileSync(tmp);
        fs.renameSync(tmp, e.target);
      }
      rolled.push(e.rel);
    }
  }
  if (!dryRun) removeJournal(journalPath);
  log?.warn?.('journal 对账：检测到半提交，已按 before 副本回滚', { rolled });
  return { action: 'rolledback', details, rolled };
}
