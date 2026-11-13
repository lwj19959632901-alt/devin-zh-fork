// H1 单实例锁单测：O_EXCL 创建、pid 存活判定、过期/孤儿锁回收
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { acquireLock, pidAlive, lockPathOf } from '../../../src/lock.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-lock-'));
}

function sleepProc(ms = 8000) {
  const child = spawn(process.execPath, ['-e', `setTimeout(()=>{},${ms})`], { windowsHide: true, stdio: 'ignore' });
  return child;
}

test('H1：O_EXCL 获取与释放（内容含 pid+时间戳+命令）', () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  const lock = acquireLock({ lockPath, command: 'patch' });
  assert.equal(fs.existsSync(lockPath), true);
  const doc = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.equal(doc.pid, process.pid);
  assert.equal(doc.command, 'patch');
  assert.ok(doc.startedAt);
  lock.release();
  assert.equal(fs.existsSync(lockPath), false);
});

test('H1：存活 pid 持锁 → envError（退出码 6 语义）', async () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  const child = sleepProc();
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: child.pid, command: 'patch', startedAt: new Date().toISOString() }));
    assert.throws(() => acquireLock({ lockPath, command: 'patch' }), (e) => {
      assert.equal(e.code, 6);
      return /另一个补丁器实例/.test(e.message);
    });
  } finally {
    child.kill();
  }
});

test('H1：死 pid 的孤儿锁 → 回收后重新获取', () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 3999999, command: 'patch', startedAt: new Date().toISOString() }));
  const lock = acquireLock({ lockPath, command: 'restore' });
  const doc = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.equal(doc.pid, process.pid);
  lock.release();
});

test('H1：新鲜损坏锁 → 先重读一次再回收（corrupt-lock 竞态；B6）', () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  // mtime 很新（刚创建）：另一个进程可能刚 O_EXCL 创建、内容还没写完
  fs.writeFileSync(lockPath, 'not-json{{');
  const logs = [];
  const log = { info: (m, d) => logs.push({ level: 'info', m, d }), warn: (m, d) => logs.push({ level: 'warn', m, d }) };
  const lock = acquireLock({ lockPath, command: 'rollback-dict', log });
  assert.ok(
    logs.some((l) => /重读一次/.test(l.m)),
    '新鲜损坏锁应先重读一次再判定',
  );
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).command, 'rollback-dict');
  lock.release();
});

test('B6：存活 pid + 锁龄超过 6h → 仍然拒绝（不再按年龄抢锁）', async () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  const child = sleepProc();
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: child.pid, command: 'patch', startedAt: new Date().toISOString() }));
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    fs.utimesSync(lockPath, old, old);
    assert.throws(() => acquireLock({ lockPath, command: 'patch' }), (e) => {
      assert.equal(e.code, 6);
      return /另一个补丁器实例/.test(e.message) && /存活|正在运行/.test(e.message);
    });
    assert.equal(fs.existsSync(lockPath), true, '无 --force-unlock 不得删除活锁');
    // 日志不得把存活 pid 标成“pid 已死”
    const logs = [];
    try {
      acquireLock({ lockPath, command: 'patch', log: { warn: (m, d) => logs.push({ m, d }), info: () => {} } });
    } catch {
      /* 预期抛错 */
    }
    assert.equal(
      logs.some((l) => /pid 已死/.test(l.m)),
      false,
      '存活 pid 不得被记成“pid 已死”',
    );
  } finally {
    child.kill();
  }
});

test('B6：--force-unlock 必须打印 pid/command/startedAt 并写 ack 后才删活锁', async () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  const child = sleepProc();
  try {
    const startedAt = new Date().toISOString();
    fs.writeFileSync(lockPath, JSON.stringify({ pid: child.pid, command: 'patch', startedAt }));
    const logs = [];
    const lock = acquireLock({
      lockPath,
      command: 'restore',
      forceUnlock: true,
      manifestDir: dir,
      log: { info: () => {}, warn: (m, d) => logs.push({ m, d }) },
    });
    const doc = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.equal(doc.pid, process.pid, '强制解锁后应重新持有锁');
    assert.ok(logs.some((l) => /--force-unlock/.test(l.m) && new RegExp(String(child.pid)).test(l.m)));
    const ackPath = path.join(dir, 'force-unlock.ack.json');
    assert.equal(fs.existsSync(ackPath), true, '必须写 ack 留痕');
    const ack = JSON.parse(fs.readFileSync(ackPath, 'utf8'));
    assert.equal(ack.kind, 'force-unlock-ack');
    assert.equal(ack.pid, child.pid);
    assert.equal(ack.command, 'patch');
    assert.equal(ack.startedAt, startedAt);
    lock.release();
  } finally {
    child.kill();
  }
});

test('H1：锁冲突错误对象带 pid/持锁命令详情', async () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  const child = sleepProc();
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: child.pid, command: 'patch', startedAt: new Date().toISOString() }));
    try {
      acquireLock({ lockPath, command: 'patch' });
      assert.fail('应当抛错');
    } catch (e) {
      assert.equal(e.code, 6);
      assert.equal(e.detail.pid, child.pid);
      assert.equal(e.detail.command, 'patch');
    }
  } finally {
    child.kill();
  }
});

test('pidAlive：自身存活；非法 pid 死亡', () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive(-1), false);
});

test('lockPathOf：<app>/out/.devin-zh.lock', () => {
  assert.equal(path.basename(lockPathOf({ outDir: 'C:\\x\\out' })), '.devin-zh.lock');
});
