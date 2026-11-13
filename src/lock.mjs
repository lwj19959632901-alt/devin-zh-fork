// H1 单实例锁：patch / --restore / --rollback-dict 入口用 O_EXCL（fs 'wx'）创建
// <app>/out/.devin-zh.lock（内容含 pid + 时间戳 + 命令）。已存在时按 pid 存活判定：
//   - pid 已死，或锁龄超过 LOCK_STALE_MS 且 pid 已死 → 回收后重新获取；
//   - pid 存活（含 EPERM=进程存在但非本用户）→ 拒绝（退出码 6）。
// 锁只在 CLI 入口获取/释放一次；内部（rollback → restore → patch）不再重复加锁。
import fs from 'node:fs';
import path from 'node:path';
import { exists, removeIfExists, writeFileAtomicSync } from './fsx.mjs';
import { envError } from './errors.mjs';
import { LOCK_NAME, LOCK_STALE_MS } from './consts.mjs';

export function lockPathOf(paths) {
  return path.join(paths.outDir, LOCK_NAME);
}

/** pid 是否存活（Windows 上对存在但无权限的进程抛 EPERM —— 也算存活） */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function readLockDoc(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!doc || typeof doc !== 'object') return null;
    return doc;
  } catch {
    return null;
  }
}

function lockAgeMs(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return Infinity;
  }
}

/**
 * 获取锁。成功返回 { path, token, release() }；有存活持锁者抛 envError（退出码 6）。
 * @param {object} p
 * @param {string} p.lockPath 锁文件路径（通常 paths.outDir/.devin-zh.lock）
 * @param {string} p.command  命令名（patch / restore / rollback-dict）
 */
export function acquireLock({ lockPath, command, staleMs = LOCK_STALE_MS, log }) {
  const tryOnce = () => {
    const token = `${process.pid}-${Date.now().toString(36)}`;
    // 'wx' = O_CREAT|O_EXCL|O_WRONLY：存在即 EEXIST，绝不截断他人锁
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ engine: 'devin-zh-desktop', pid: process.pid, command, startedAt: new Date().toISOString(), token }) + '\n',
      );
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const release = () => {
      const cur = readLockDoc(lockPath);
      if (cur && cur.token === token) removeIfExists(lockPath);
      return true;
    };
    return { path: lockPath, token, release };
  };

  if (!exists(lockPath)) {
    try {
      return tryOnce();
    } catch (e) {
      if (e.code === 'EEXIST') {
        // 竞态：另一个实例刚创建 —— 落到下方已存在分支重读
      } else {
        throw envError(`无法创建单实例锁 ${lockPath}：${e.code || e.message}`, { lockPath });
      }
    }
  }

  // 锁已存在：按 pid 存活判定
  const doc = readLockDoc(lockPath);
  const age = lockAgeMs(lockPath);
  if (doc && Number.isInteger(doc.pid) && pidAlive(doc.pid) && age < staleMs) {
    throw envError(
      `另一个补丁器实例正在运行（pid=${doc.pid}，命令=${doc.command || '?'}，启动于 ${doc.startedAt || '?'}）。` +
        '请等它结束或确认该进程已死后再试；锁位置：' +
        lockPath,
      { lockPath, pid: doc.pid, command: doc.command, ageMs: age },
    );
  }
  const reason = !doc ? 'corrupt-lock' : pidAlive(doc.pid) ? `stale(${Math.round(age / 60000)}min, pid 已死)` : `dead-pid(${doc.pid})`;
  log?.warn?.('回收过期/孤儿锁（pid 已死或锁损坏）', { lockPath, reason, pid: doc?.pid ?? null });
  removeIfExists(lockPath);
  try {
    return tryOnce();
  } catch (e) {
    throw envError(`无法在回收后重新创建单实例锁 ${lockPath}：${e.code || e.message}`, { lockPath, reason });
  }
}

/** 写一份“我们创建过什么”的可读清单（H3 卸载对账用），幂等追加 */
export function recordWrite({ manifestDir, name, payload }) {
  const file = path.join(manifestDir, name);
  let cur = null;
  try {
    cur = exists(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  } catch {
    cur = null;
  }
  const next = { ...(cur && typeof cur === 'object' ? cur : {}), ...payload };
  writeFileAtomicSync(file, JSON.stringify(next, null, 2) + '\n');
  return file;
}
