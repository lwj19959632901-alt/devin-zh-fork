// H1 单实例锁：patch / --restore / --rollback-dict 入口用 O_EXCL（fs 'wx'）创建
// <app>/out/.devin-zh.lock（内容含 pid + 时间戳 + 命令）。
//
// B6 语义（2026-11-14 修订）：
//   - **pid 存活即拒绝**（退出码 6），不再因“锁龄 ≥ 6h”抢锁 —— 一个跑了 7 小时的真实
//     补丁进程与一个崩溃残留的锁，唯一可靠的区分方式就是 pid 是否存活；
//   - 只有 pid 已死才回收；日志绝不把存活 pid 标成“pid 已死”；
//   - `--force-unlock`：显式删除存活锁，但必须先打印 pid/命令/启动时间并写 ack 留痕；
//   - corrupt-lock 竞态：doc=null 且 mtime 很新（<60s）时先重读一次（另一个进程可能刚
//     O_EXCL 创建、还没写完内容），仍坏才回收。
import fs from 'node:fs';
import path from 'node:path';
import { exists, removeIfExists, writeFileAtomicSync } from './fsx.mjs';
import { envError } from './errors.mjs';
import { LOCK_NAME, LOCK_STALE_MS } from './consts.mjs';

/** corrupt-lock 竞态宽限：锁文件比这个更新时，先重读一次再判（B6） */
export const CORRUPT_LOCK_GRACE_MS = 60 * 1000;
const REREAD_DELAY_MS = 80;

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

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* 不支持时退化为忙等一次（极短） */
  }
}

/**
 * 获取锁。成功返回 { path, token, release() }；有存活持锁者抛 envError（退出码 6）。
 * @param {object} p
 * @param {string} p.lockPath 锁文件路径（通常 paths.outDir/.devin-zh.lock）
 * @param {string} p.command  命令名（patch / restore / rollback-dict）
 * @param {boolean} [p.forceUnlock] 显式删除“存活 pid”的锁（先打印 + 写 ack）
 * @param {string} [p.manifestDir] ack 落点（默认锁文件所在目录）
 * @param {string} [p.ackName] ack 文件名
 * @param {number} [p.staleMs] 仅用于诊断输出（不再作为抢锁条件）
 */
export function acquireLock({
  lockPath,
  command,
  log,
  forceUnlock = false,
  manifestDir = null,
  ackName = 'force-unlock.ack.json',
  staleMs = LOCK_STALE_MS,
}) {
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
  let doc = readLockDoc(lockPath);
  let age = lockAgeMs(lockPath);
  // B6：corrupt-lock 竞态 —— 新锁可能刚创建、内容还没写完，先重读一次
  if (!doc && age < CORRUPT_LOCK_GRACE_MS) {
    sleepSync(REREAD_DELAY_MS);
    doc = readLockDoc(lockPath);
    age = lockAgeMs(lockPath);
    log?.info?.('锁文件内容为空/损坏且很新：已重读一次再判定（corrupt-lock 竞态）', { lockPath, ageMs: age });
  }

  if (doc && Number.isInteger(doc.pid) && pidAlive(doc.pid)) {
    // 存活持锁者：默认拒绝。B6：锁龄再老也不抢（除非显式 --force-unlock）
    if (!forceUnlock) {
      throw envError(
        `另一个补丁器实例正在运行（pid=${doc.pid}，命令=${doc.command || '?'}，启动于 ${doc.startedAt || '?'}，锁龄 ${Math.round(age / 1000)}s）。` +
          '请等它结束；确认该进程已死后可删除锁，或用 --force-unlock 显式解锁（会写 ack 留痕）。锁位置：' +
          lockPath,
        { lockPath, pid: doc.pid, command: doc.command, startedAt: doc.startedAt || null, ageMs: age, staleMs },
      );
    }
    // --force-unlock：先打印 + 写 ack，再删
    const info = { lockPath, pid: doc.pid, command: doc.command || null, startedAt: doc.startedAt || null, ageMs: age, by: process.pid };
    log?.warn?.(
      `--force-unlock：将删除“存活 pid”的锁 —— pid=${doc.pid} command=${doc.command || '?'} startedAt=${doc.startedAt || '?'}（锁龄 ${Math.round(age / 1000)}s）`,
      info,
    );
    try {
      process.stdout.write(
        `--force-unlock：删除存活锁 pid=${doc.pid} command=${doc.command || '?'} startedAt=${doc.startedAt || '?'}\n`,
      );
    } catch {
      /* 无 stdout 不影响流程 */
    }
    recordWrite({
      manifestDir: manifestDir || path.dirname(lockPath),
      name: ackName,
      payload: {
        engine: 'devin-zh-desktop',
        kind: 'force-unlock-ack',
        at: new Date().toISOString(),
        ...info,
        note: '用户显式 --force-unlock：锁属主 pid 仍存活时被删除；ack 仅记录，不对该进程做任何处置。',
      },
    });
    log?.warn?.('--force-unlock：ack 已写，删除锁并重新获取', info);
  } else {
    const reason = !doc ? 'corrupt-lock' : `dead-pid(${doc.pid})`;
    log?.warn?.('回收孤儿锁（pid 已死或锁损坏）', { lockPath, reason, pid: doc?.pid ?? null, ageMs: age });
  }

  removeIfExists(lockPath);
  try {
    return tryOnce();
  } catch (e) {
    throw envError(`无法在回收后重新创建单实例锁 ${lockPath}：${e.code || e.message}`, { lockPath });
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
