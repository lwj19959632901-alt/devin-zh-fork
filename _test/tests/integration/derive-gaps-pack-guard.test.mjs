// 语言包补丁态守卫：默认 fail-closed（exit 6），--allow-translated-pack 显式放行并留痕。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectTranslatedPack } from '../../../tools/derive-gaps.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const GUARD_MOD = 'mod/guard';

function flatNls(n = 60) {
  return Array.from({ length: n }, (_, i) => ({ module: GUARD_MOD, key: `g${i}`, en: `Open the settings panel ${i}` }));
}

function packFor(mode, n = 60) {
  const node = {};
  for (let i = 0; i < n; i++) {
    if (mode === 'patched') node[`g${i}`] = `打开设置面板 ${i}`;
    else if (mode === 'english') node[`g${i}`] = `Open the settings panel ${i}`;
    else if (mode === 'half' && i % 2 === 0) node[`g${i}`] = `打开设置面板 ${i}`;
  }
  return { contents: { [GUARD_MOD]: node } };
}

test('detectTranslatedPack：已汉化（高覆盖 + 高 CJK）判定为补丁态', () => {
  const r = detectTranslatedPack({ contents: packFor('patched').contents, flat: flatNls() });
  assert.equal(r.looksPatched, true);
  assert.equal(r.sampled, 50);
  assert.ok(r.coverage >= 0.95);
  assert.ok(r.cjkRatio > 0.5);
  assert.equal(r.reason, 'language-pack-merged');
});

test('detectTranslatedPack：全英文值或半覆盖不算补丁态（避免误杀官方 pack）', () => {
  const eng = detectTranslatedPack({ contents: packFor('english').contents, flat: flatNls() });
  assert.equal(eng.looksPatched, false, '覆盖率高但无 CJK：不是汉化 pack');
  assert.equal(eng.cjkRatio, 0);
  const half = detectTranslatedPack({ contents: packFor('half').contents, flat: flatNls() });
  assert.equal(half.looksPatched, false, '官方 pack 的 nls 覆盖率约 75%，不能触发');
  assert.ok(half.coverage < 0.95);
});

test('detectTranslatedPack：纯英文短句样本不足 20 条时不作判定', () => {
  const r = detectTranslatedPack({ contents: packFor('patched', 10).contents, flat: flatNls(10) });
  assert.equal(r.sampled, 10);
  assert.equal(r.looksPatched, false);
  assert.equal(r.reason, 'insufficient-sample');
});

function makeApp(mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-packguard-'));
  const appDir = path.join(root, 'app');
  const outDir = path.join(appDir, 'out');
  const sessDir = path.join(outDir, 'vs', 'sessions');
  const packDir = path.join(root, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.0.0');
  const dictDir = path.join(root, 'dict');
  for (const d of [sessDir, path.join(packDir, 'translations'), dictDir]) fs.mkdirSync(d, { recursive: true });

  const translation = { zzFlat: { hello: 'Hello world' } };
  const review = { zzRev: { r: 'Review text' } };
  fs.writeFileSync(
    path.join(sessDir, 'sessions.desktop.main.js'),
    `const a=JSON.parse(\`${JSON.stringify(translation)}\`);\nconst b=JSON.parse(\`${JSON.stringify(review)}\`);\nexport{a,b};\n`,
  );
  fs.writeFileSync(path.join(appDir, 'product.json'), JSON.stringify({ name: 'synthetic', version: '0.0.1', commit: 'deadbeef', windsurfVersion: '0.0.1' }));

  const flat = flatNls();
  fs.writeFileSync(path.join(outDir, 'nls.keys.json'), JSON.stringify([[GUARD_MOD, flat.map((e) => e.key)]]));
  fs.writeFileSync(path.join(outDir, 'nls.messages.json'), JSON.stringify(flat.map((e) => e.en)));
  fs.writeFileSync(path.join(packDir, 'translations', 'main.i18n.json'), JSON.stringify(packFor(mode)));
  return { appDir, dictDir };
}

function runCli({ appDir, dictDir }, extra = []) {
  try {
    const stdout = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'tools', 'derive-gaps.mjs'), '--app', appDir, '--dict', dictDir, '--quiet', ...extra],
      { encoding: 'utf8' },
    );
    return { status: 0, stdout };
  } catch (e) {
    return { status: e.status, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}

test('补丁态语言包：默认 fail-closed，exit 6 且提示先 --restore', () => {
  const ws = makeApp('patched');
  const r = runCli(ws);
  assert.equal(r.status, 6);
  assert.match(r.stderr, /疑似已被汉化/);
  assert.match(r.stderr, /--restore/);
  assert.equal(fs.existsSync(path.join(ws.dictDir, 'gaps.json')), false, '守卫必须在写盘前中止');
});

test('--allow-translated-pack：显式放行，stdout 与 gaps.json 都带 packLooksPatched=true', () => {
  const ws = makeApp('patched');
  const r = runCli(ws, ['--allow-translated-pack']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.packLooksPatched, true);
  assert.ok(out.total > 0);
  const gaps = JSON.parse(fs.readFileSync(path.join(ws.dictDir, 'gaps.json'), 'utf8'));
  assert.equal(gaps.packLooksPatched, true);
  assert.equal(gaps.packGuard.looksPatched, true);
});
