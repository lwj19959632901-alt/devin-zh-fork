// T15：迁移器 —— 旧扩展（n1n3vasthr33h.devin-zh-*）硬门禁 + 旧补丁态识别 + 旧 state 只读解析。
// DESIGN §5.1 / P1-1：paused 只挡自动、不挡手动命令，所以“存在即拒绝”是默认策略。
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { exists, isDir, readJsonIfExists, writeFileAtomicSync, sha256FileSync } from './fsx.mjs';
import { anchorError, envError } from './errors.mjs';
import { readLegacyState } from './state.mjs';
import { detectLegacyState } from './targets.mjs';
import { recordWrite } from './lock.mjs';
import { LEGACY_POLICY_RECORD_NAME } from './consts.mjs';

const OLD_EXT_RE = /n1n3vasthr33h\.devin-zh/i;

/** 全盘（限本用户目录）搜旧扩展 */
export function findOldExtension(paths) {
  const roots = [
    path.join(paths.userDataDir, 'extensions'),
    path.join(os.homedir(), '.devin', 'extensions'),
    path.join(path.dirname(paths.userDataDir), '.devin', 'extensions'),
  ];
  const found = [];
  const seen = new Set();
  for (const root of roots) {
    if (seen.has(root) || !isDir(root)) continue;
    seen.add(root);
    let ents = [];
    try {
      ents = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.isDirectory() && OLD_EXT_RE.test(e.name)) found.push({ type: 'dir', path: path.join(root, e.name) });
    }
    const extJson = path.join(root, 'extensions.json');
    if (exists(extJson)) {
      try {
        const doc = readJsonIfExists(extJson);
        const list = Array.isArray(doc) ? doc : doc?.extensions || [];
        const hits = list.filter((x) => OLD_EXT_RE.test(String(x?.identifier?.id || x?.id || x?.extensionIdentifier || '')));
        for (const h of hits) found.push({ type: 'entry', path: extJson, id: h?.identifier?.id || h?.id || null });
      } catch {
        /* extensions.json 损坏不阻断；目录检测仍然有效 */
      }
    }
  }
  return found;
}

/** 旧扩展策略文件写入 + 读回验证（--force-with-old-extension 的硬要求）+ H3 留痕（sidecar 记录） */
export function enforceLegacyPolicy(paths, { log } = {}) {
  const file = paths.legacyPolicyPath;
  let cur = {};
  let before = null;
  try {
    cur = readJsonIfExists(file) || {};
    before = cur;
  } catch {
    cur = {};
  }
  const next = { ...cur, autoApply: false, paused: true, __devinZhDesktop: { enforcedAt: new Date().toISOString() } };
  writeFileAtomicSync(file, JSON.stringify(next, null, 2) + '\n');
  const readBack = readJsonIfExists(file);
  if (readBack?.autoApply !== false || readBack?.paused !== true) {
    throw envError('旧扩展策略写入后读回校验失败（autoApply/paused 不符）', { file, readBack });
  }
  // H3 写操作全覆盖：本次写策略文件留痕到 manifestDir（卸载脚本按记录清理）
  try {
    recordWrite({
      manifestDir: paths.manifestDir,
      name: LEGACY_POLICY_RECORD_NAME,
      payload: {
        file,
        wroteAt: new Date().toISOString(),
        before: before ?? null,
        after: { autoApply: false, paused: true },
        reason: '--force-with-old-extension：旧扩展保留时强制关闭 autoApply/paused（读回已验证）',
        revert: '删除 autoApply/paused 字段或整个 devin-zh.json',
      },
    });
  } catch (e) {
    throw envError(`旧扩展策略留痕失败（${e.code || e.message}）：${path.join(paths.manifestDir, LEGACY_POLICY_RECORD_NAME)}`);
  }
  log?.warn?.('已强制旧扩展策略 autoApply=false / paused=true（读回已验证，已留痕）', { file });
  return readBack;
}

/**
 * 硬门禁。返回 {oldExtension, policy, legacyStates, patchedFiles}
 */
export function runMigrateGate({ paths, targets, log, opts = {} }) {
  const oldExtension = findOldExtension(paths);
  let policy = null;

  if (oldExtension.length) {
    if (!opts.forceWithOldExtension) {
      throw anchorError(
        '检测到旧汉化扩展（n1n3vasthr33h.devin-zh-*）：按设计必须卸载后再打新补丁。\n' +
          '原因：paused 只挡自动重打，挡不住手动 apply/restore；旧 restore 会把语言包还原成官方版并丢弃新增模块，旧 apply 会覆盖 state。\n' +
          '处置：在 Devin 扩展面板卸载 Devin 汉化 扩展后重试；或显式传 --force-with-old-extension（会写 autoApply=false/paused=true 并读回验证）。',
        { found: oldExtension },
      );
    }
    policy = enforceLegacyPolicy(paths, { log });
  }

  const legacyStates = [];
  const patchedFiles = [];
  for (const t of targets.all) {
    if (!t?.file || !exists(t.file)) continue;
    const st = readLegacyState(t.file);
    if (st) legacyStates.push({ file: t.file, rel: t.rel, state: st });
    let det = null;
    try {
      det = detectLegacyState(t.file);
    } catch {
      det = null;
    }
    if (det && (det.legacy.length || det.hasNewMarker)) {
      patchedFiles.push({ rel: t.rel, markers: det.legacy, newMarker: det.hasNewMarker, domMarker: det.hasDomMarker });
    }
  }

  if (legacyStates.length) {
    log?.warn?.('发现旧扩展补丁态（只读解析，不修改）', {
      files: legacyStates.map((s) => s.rel),
      engineVersions: legacyStates.map((s) => s.state?.engineVersion ?? null),
    });
  }

  return { oldExtension, policy, legacyStates, patchedFiles };
}

/** 旧 state 自洽性（备份==source、current==patched），供 restore 前置使用 */
export function checkLegacyStateConsistency(targetFile, legacyState) {
  const bak = targetFile + '.en-backup';
  const out = { backup: null, current: null, backupMatchesSource: false, currentMatchesPatched: false };
  if (exists(bak)) out.backup = sha256FileSync(bak);
  if (exists(targetFile)) out.current = sha256FileSync(targetFile);
  out.backupMatchesSource = !!(legacyState?.sourceHash && out.backup === legacyState.sourceHash);
  out.currentMatchesPatched = !!(legacyState?.patchedHash && out.current === legacyState.patchedHash);
  return out;
}
