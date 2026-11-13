// 事务提交（T02/T18）：同卷暂存 → journal 落盘+fsync → 逐个 rename → checksums 最后 → 校验后删 journal。
import path from 'node:path';
import fs from 'node:fs';
import { ensureDir, exists, sha256FileSync, fsyncFileSync, fsyncDirSync, copyFileStream, rmrf } from './fsx.mjs';
import { STAGE_PREFIX } from './consts.mjs';
import { envError, validateError } from './errors.mjs';
import { writeJournal, removeJournal } from './journal.mjs';

export function createStageDir(paths, token) {
  const dir = path.join(paths.outDir, `${STAGE_PREFIX}${token}`);
  ensureDir(dir);
  return dir;
}

export function stagePath(stageDir, id, suffix) {
  return path.join(stageDir, `${id}${suffix}`);
}

/** 备份“当前内容”到暂存区（作为 journal 的 beforeCopy，保证崩溃可回滚） */
export async function snapshotBefore(stageDir, id, targetFile) {
  const dst = stagePath(stageDir, id, '.before');
  await copyFileStream(targetFile, dst);
  return { path: dst, hash: sha256FileSync(dst) };
}

/**
 * 提交计划中的一个条目。
 * @typedef {{id:string, rel:string, target:string, afterHash:string, stagedFile:string, beforeCopy:string, last?:boolean}} CommitEntry
 */

/**
 * 执行提交。
 * 1) 预检：每个 stagedFile 的哈希必须等于 afterHash；
 * 2) 写 journal + fsync；
 * 3) 按顺序 rename（last=true 的最后）；
 * 4) 逐项校验 afterHash；全部成功才删 journal。
 * 任一步失败：保留 journal 并抛错（下次运行对账回滚），不留下“半提交且无记录”的状态。
 */
export async function commitStaged({ paths, entries, log, stageDir, dictHash }) {
  if (!entries.length) return { committed: [], journal: null };

  // 同卷断言：stagedFile 必须在 out 目录下（避免 EXDEV）
  for (const e of entries) {
    const rel = path.relative(paths.outDir, e.stagedFile);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw envError(`暂存文件不在同卷 out 目录内：${e.stagedFile}`, { rel: e.rel });
    }
    if (!exists(e.stagedFile)) throw validateError(`暂存文件缺失：${e.stagedFile}`, { rel: e.rel });
    const h = sha256FileSync(e.stagedFile);
    if (h !== e.afterHash) {
      throw validateError(`暂存文件哈希与期望不符：${e.rel}`, { expected: e.afterHash, actual: h });
    }
  }

  const ordered = [...entries.filter((e) => !e.last), ...entries.filter((e) => e.last)];
  const journalDoc = writeJournal(
    paths.journalPath,
    ordered.map((e, i) => ({
      order: i,
      id: e.id,
      rel: e.rel,
      target: e.target,
      stagedFile: e.stagedFile,
      beforeCopy: e.beforeCopy,
      beforeHash: e.beforeHash || null,
      afterHash: e.afterHash,
      last: !!e.last,
    })),
    { stageDir, dictHash },
  );

  const committed = [];
  try {
    for (const e of ordered) {
      // rename 覆盖目标（Windows 语义：MoveFileEx + REPLACE_EXISTING）
      fs.renameSync(e.stagedFile, e.target);
      const h = sha256FileSync(e.target);
      if (h !== e.afterHash) {
        throw validateError(`提交后哈希不符：${e.rel}`, { expected: e.afterHash, actual: h });
      }
      committed.push({ id: e.id, rel: e.rel, hash: h });
    }
    const dirSync = fsyncDirSync(path.dirname(ordered[0].target));
    removeJournal(paths.journalPath);
    return { committed, journal: journalDoc, dirFsync: dirSync };
  } catch (err) {
    log?.error?.('提交中断；journal 保留，下次运行将对账回滚', { committed, error: err.message });
    throw err;
  }
}

export function cleanupStage(stageDir) {
  if (stageDir && exists(stageDir)) rmrf(stageDir);
}

/** 检查暂存根目录是否与目标同卷（Windows 上同盘符即同卷） */
export function assertSameVolume(a, b) {
  const ra = path.parse(path.resolve(a)).root.toLowerCase();
  const rb = path.parse(path.resolve(b)).root.toLowerCase();
  if (ra !== rb) throw envError(`暂存目录与目标不在同一卷：${ra} vs ${rb}`, { a, b });
}
