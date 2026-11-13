// 临时冒烟脚本：复制 fixture → patch → verify → 二次 patch → restore（手动跑，等价于集成测试）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ensureFixture, FIXTURE_DIR } from '../_test/tests/helpers/fixture.mjs';

const exe = process.execPath;
const CLI = path.join(process.cwd(), 'bin', 'devin-zh.mjs');
ensureFixture();
const ws = path.join(os.tmpdir(), 'dvzh-smoke-1');
fs.rmSync(ws, { recursive: true, force: true });
fs.cpSync(path.join(FIXTURE_DIR, 'app'), path.join(ws, 'app'), { recursive: true });
fs.cpSync(path.join(FIXTURE_DIR, 'extensions'), path.join(ws, 'extensions'), { recursive: true });
fs.cpSync(path.join(FIXTURE_DIR, 'dict'), path.join(ws, 'dict'), { recursive: true });
fs.mkdirSync(path.join(ws, 'userdata'), { recursive: true });

const packDir = path.join(ws, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.131.0-fixture');
const base = [
  '--app', path.join(ws, 'app'),
  '--exe', path.join(ws, 'app', 'DevinFixture.exe'),
  '--updater', path.join(ws, 'app', 'inno_updater_fixture.exe'),
  '--userdata', path.join(ws, 'userdata'),
  '--pack', packDir,
  '--dict', path.join(ws, 'dict'),
  '--builds', path.join(ws, 'dict', 'builds.json'),
  '--skip-process-check',
];

const run = (name, args) => {
  console.log(`\n===== ${name} =====`);
  const fakeHome = path.join(ws, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const env = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome, DEVIN_ZH_TEST: '1' };
  try {
    const out = execFileSync(exe, [CLI, ...args], { cwd: process.cwd(), encoding: 'utf8', timeout: 600000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env });
    console.log(out.split('\n').slice(0, 40).join('\n'));
    return { code: 0, out };
  } catch (e) {
    console.log('EXIT', e.status);
    console.log(String(e.stdout || '').split('\n').slice(0, 40).join('\n'));
    console.log('STDERR:', String(e.stderr || e.message).split('\n').slice(0, 25).join('\n'));
    return { code: e.status ?? -1, out: String(e.stdout || '') };
  }
};

run('patch #1', [...base, 'patch', '--json']);
run('verify', [...base, '--verify']);
run('patch #2 (idempotent)', [...base, 'patch', '--json']);
run('restore', [...base, '--restore']);
