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

test('H1：损坏锁 → 回收后重新获取', () => {
  const dir = tmpDir();
  const lockPath = path.join(dir, '.devin-zh.lock');
  fs.writeFileSync(lockPath, 'not-json{{');
  const lock = acquireLock({ lockPath, command: 'rollback-dict' });
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).command, 'rollback-dict');
  lock.release();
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
