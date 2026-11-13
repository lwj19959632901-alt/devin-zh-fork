// H11 看门狗单测：acorn 子进程超时 → SIGKILL + 报错（不卡 wrapper）；真实解析路径可用
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWithAcorn } from '../../../src/inject.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-wd-'));
}

test('H11：acorn 正常解析通过（vendor acorn + 独立子进程）', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'ok.js');
  fs.writeFileSync(f, 'const a=({x=1}={})=>x;export default a;\n');
  const r = await parseWithAcorn(f, { log: null, timeoutMs: 60000 });
  assert.equal(r.ok, true);
});

test('H11：acorn 语法错误 → 解析失败（不写盘由调用方保证）', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'bad.js');
  fs.writeFileSync(f, 'const a = {;\n');
  await assert.rejects(() => parseWithAcorn(f, { log: null, timeoutMs: 60000 }), /acorn 解析失败/);
});

test('H11：挂住的子进程被看门狗 kill 并报错（timeoutMs 命中）', async () => {
  const dir = tmpDir();
  const hangWorker = path.join(dir, 'hang-worker.mjs');
  fs.writeFileSync(hangWorker, 'setTimeout(()=>{}, 60000);\n'); // 永不输出
  const f = path.join(dir, 'target.js');
  fs.writeFileSync(f, 'const a=1;\n');
  const t0 = Date.now();
  await assert.rejects(() => parseWithAcorn(f, { log: null, timeoutMs: 1200, worker: hangWorker }), (e) => {
    assert.match(e.message, /acorn 子进程超时/);
    return true;
  });
  assert.ok(Date.now() - t0 < 10000, '看门狗必须及时触发，不挂住');
});

test('H11：--max-old-space-size=4096 传给子进程（worker 参数面）', async () => {
  // 直接跑 vendor acorn worker 的用法面：node --max-old-space-size=4096 acorn-worker.mjs <file>
  const { execFileSync } = await import('node:child_process');
  const dir = tmpDir();
  const f = path.join(dir, 'ok.js');
  fs.writeFileSync(f, 'export const x=1;\n');
  const out = execFileSync(
    process.execPath,
    ['--max-old-space-size=4096', path.join(process.cwd(), 'src', 'acorn-worker.mjs'), f, '--module'],
    { encoding: 'utf8', timeout: 60000, windowsHide: true },
  );
  const line = out.trim().split('\n').pop();
  const res = JSON.parse(line);
  assert.equal(res.ok, true);
});
