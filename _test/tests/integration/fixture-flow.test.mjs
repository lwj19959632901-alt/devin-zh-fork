// 集成主流程（任务书）：在 _test/app-fixture 的只读副本上跑通
//   patch → verify → 二次 patch(changed=0) → restore → 与官方哈希一致
// 并跑 tools/behavior-check.mjs 证明注入层行为正确；断言 H3/H4/H7/H10 的 manifest 证据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeWorkspace, rmWorkspace, runCli, tryCli, serialTest, wsArgs, FIXTURE_DIR, REPO_ROOT } from '../helpers/fixture.mjs';
import { verifyChecksums } from '../../../src/checksums.mjs';
import { sha256FileSync, countOccurrences } from '../../../src/fsx.mjs';

const COMMIT = 'a165b2eb0a68542b92a3c89cc68b4700e819a409';
const CHUNK = 'entry-host-editor-mode-menu-Fixture1.js';
const MANAGED = [
  'vs/sessions/sessions.desktop.main.js',
  'vs/workbench/windsurf-chat-client/index.js',
  `vs/workbench/devin-webapp-host/assets/${CHUNK}`,
  'nls.messages.json',
];

serialTest('主流程：patch → verify → 二次 patch(changed=0) → restore → 官方哈希一致', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('flow');
  t.after(() => rmWorkspace(ws));
  const official = JSON.parse(fs.readFileSync(ws.builds, 'utf8')).builds[COMMIT].official;

  // ---------- 1) patch ----------
  const p1 = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(p1.code, 0, `patch 应成功：${p1.stdout}\n${p1.stderr}`);
  const j1 = JSON.parse(p1.stdout.trim().split('\n').pop());
  assert.equal(j1.ok, true);
  assert.ok(j1.changed >= 5, `changed=${j1.changed} 应 ≥5（3 bundle + nls + pack + product.json）`);
  assert.deepEqual(j1.degraded, []);
  assert.deepEqual(j1.skippedBundles, []);

  // marker：备份（pristine 副本）0，当前 1（P1-4 / A13）
  for (const rel of MANAGED.slice(0, 3)) {
    const cur = path.join(ws.appDir, 'out', rel);
    const bak = cur + '.en-backup';
    assert.equal(await countOccurrences(bak, '/*devin-zh-desktop:v1*/'), 0, `${rel} 备份应无 marker`);
    assert.equal(await countOccurrences(cur, '/*devin-zh-desktop:v1*/'), 1, `${rel} 当前应恰好 1 个 marker`);
    assert.equal(await countOccurrences(cur, '/*devin-zh-desktop:dom:v1*/'), 1, `${rel} DOM 层 marker 恰好 1`);
  }
  // 备份 = 官方哈希（.en-backup 是官方原件的副本）
  for (const [key, hash] of Object.entries(official)) {
    const rel = key.replace(/^out\//, '');
    const bak = key === 'language-pack/main.i18n.json' ? ws.packMain + '.en-backup' : path.join(ws.appDir, 'out', rel) + '.en-backup';
    assert.equal(sha256FileSync(bak), hash, `${key} 的 .en-backup 应等于官方哈希`);
  }

  // checksums 自洽（A5）：2/2，且 product.json 除 checksums 外逐字节不变
  const pj = JSON.parse(fs.readFileSync(path.join(ws.appDir, 'product.json'), 'utf8'));
  const cs = await verifyChecksums(ws.appDir, pj);
  assert.equal(cs.ok, true, `checksums ${cs.match}/${cs.total}`);
  const pristinePj = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'app', 'product.json'), 'utf8'));
  const pjNoCs = { ...pj, checksums: null };
  const pristineNoCs = { ...pristinePj, checksums: null };
  assert.deepEqual(pjNoCs, pristineNoCs, 'product.json 除 checksums 外不得有其它差异');
  // 被回写的两条 = 暂存后的补丁内容
  for (const rel of ['vs/sessions/sessions.desktop.main.js', 'vs/workbench/windsurf-chat-client/index.js']) {
    assert.equal(pj.checksums[rel], cs.rows.find((r) => r.rel === rel).actual);
  }

  // H4：三态 + 文件清单 + degraded[]（manifest 与 per-file state）
  const manifest = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.deepEqual(manifest.layers, { i18n: 'ok', dom: 'ok', nls: 'ok' });
  assert.deepEqual(manifest.layerFiles.i18n.sort(), MANAGED.slice(0, 3).map((r) => r).sort());
  assert.deepEqual(manifest.layerFiles.nls.sort(), ['language-pack/main.i18n.json', 'nls.messages.json'].sort());
  assert.deepEqual(manifest.degraded, []);
  const st = JSON.parse(fs.readFileSync(path.join(ws.appDir, 'out', 'vs/sessions/sessions.desktop.main.js.zh-desktop-state.json'), 'utf8'));
  assert.deepEqual(st.layers, { i18n: 'ok', dom: 'ok', nls: 'skipped' });
  assert.equal(st.sourceHash, official['out/vs/sessions/sessions.desktop.main.js']);
  assert.equal(st.officialHash, official['out/vs/sessions/sessions.desktop.main.js']);

  // H3：writes 清单覆盖（product.json/备份/快捷方式/检测器/语言偏好/journal）
  assert.equal(manifest.writes.productJson.checksumsRewritten, true);
  assert.equal(manifest.writes.backups.createdThisRun, 5);
  assert.ok(manifest.writes.shortcuts.stateFile.endsWith('shortcuts.json'));
  assert.equal(manifest.writes.detector.entry, 'src/startup-detector.mjs');
  assert.equal(manifest.writes.languagePref.backupKey, 'devin-language.devin-zh-backup');
  assert.equal(manifest.writes.productJson.note.includes('最后'), true);
  assert.equal(manifest.languagePref.backupKey, 'devin-language.devin-zh-backup');

  // H7：丢弃键清单落盘（按命名空间）+ 报告抽样
  const dkPath = path.join(ws.dictDir, 'dropped-keys.json');
  assert.equal(fs.existsSync(dkPath), true, 'H7：dropped-keys.json 应写出');
  const dk = JSON.parse(fs.readFileSync(dkPath, 'utf8'));
  assert.equal(dk.schema, 'devin-zh-dropped-keys/src-v1');
  assert.ok(dk.totalKeys > 0);
  assert.ok(Object.keys(dk.namespaces.webapp.translation).length > 0, 'unknown-key 应按命名空间出清单');
  assert.ok(dk.samples.webapp.translation.length > 0);

  // H10：语言偏好可逆记录写入 per-file state
  for (const f of [path.join(ws.appDir, 'out', 'nls.messages.json.zh-desktop-state.json'), ws.packMain + '.zh-desktop-state.json']) {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(s.languagePref.backupKey, 'devin-language.devin-zh-backup');
  }

  // ---------- 2) behavior-check（注入层行为正确） ----------
  const beh = execFileSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'tools', 'behavior-check.mjs'),
      '--json',
      '--bundle', path.join(ws.appDir, 'out', 'vs/sessions/sessions.desktop.main.js'),
      '--min-namespaces', '5',
      '--cjk-sample', '10',
      '--placeholder-sample', '3',
      '--dom-sample', '3',
    ],
    { encoding: 'utf8', timeout: 300000, windowsHide: true, cwd: REPO_ROOT },
  );
  const bj = JSON.parse(beh.trim()); // behavior-check --json 输出多行 pretty JSON
  assert.equal(bj.ok, true, `behavior-check 失败：${JSON.stringify(bj.failureList).slice(0, 2000)}`);
  assert.equal(bj.failures, 0);
  assert.equal(bj.marker.i18n, true);
  assert.equal(bj.marker.dom, true);
  assert.equal(bj.namespaces.covered, 5);
  assert.equal(bj.namespaces.missing, 0);
  assert.ok(bj.samples.cjk.sampled >= 10);
  assert.ok(bj.samples.placeholder.sampled >= 3);
  assert.ok(bj.samples.dom.hit >= 3);
  // 注入的中文确实来自词典（fill 或 klarkxy）
  assert.ok(bj.samples.cjk.failed === 0);

  // ---------- 3) 二次 patch：changed=0（A6/P2-19），mtime 不变 ----------
  const bundle = path.join(ws.appDir, 'out', 'vs/sessions/sessions.desktop.main.js');
  const mtimeBefore = fs.statSync(bundle).mtimeMs;
  const p2 = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(p2.code, 0);
  const j2 = JSON.parse(p2.stdout.trim().split('\n').pop());
  assert.equal(j2.changed, 0, `二次 patch 应 changed=0，实际 ${JSON.stringify(j2)}`);
  assert.equal(j2.dictHash, j1.dictHash, 'dictHash 必须一致');
  assert.equal(fs.statSync(bundle).mtimeMs, mtimeBefore, '幂等运行不得触碰目标文件 mtime');

  // ---------- 4) verify：全量对账 PASS ----------
  const v = runCli([...wsArgs(ws), '--verify'], { ws });
  assert.equal(v.code, 0, `verify 应 PASS：\n${v.stdout}`);

  // ---------- 5) restore：与官方哈希一致 ----------
  const r1 = runCli([...wsArgs(ws), '--restore'], { ws });
  assert.equal(r1.code, 0, `restore 应成功：${r1.stderr}`);
  assert.ok(r1.stdout.includes('恢复原语言'), 'H10：--restore 应输出语言偏好恢复步骤');
  for (const [key, hash] of Object.entries(official)) {
    const file = key === 'language-pack/main.i18n.json' ? ws.packMain : path.join(ws.appDir, 'out', key.replace(/^out\//, ''));
    assert.equal(sha256FileSync(file), hash, `还原后 ${key} 应与官方哈希一致`);
  }
  // product.json 逐字节回到官方（checksums 回官方值）
  assert.equal(
    fs.readFileSync(path.join(ws.appDir, 'product.json'), 'utf8'),
    fs.readFileSync(path.join(FIXTURE_DIR, 'app', 'product.json'), 'utf8'),
    'restore 后 product.json 应与官方逐字节一致',
  );
  // state 全部移除、journal 不残留
  for (const rel of MANAGED) {
    assert.equal(fs.existsSync(path.join(ws.appDir, 'out', rel) + '.zh-desktop-state.json'), false);
  }
  assert.equal(fs.existsSync(ws.packMain + '.zh-desktop-state.json'), false);
  assert.equal(fs.existsSync(path.join(ws.appDir, 'out', '.devin-zh-journal.json')), false);
  // .en-backup 保留（可再次重打）
  assert.equal(fs.existsSync(bundle + '.en-backup'), true);

  // ---------- 6) 检测器：还原态提示（T20） ----------
  // 还原后 state/marker 已清，manifest 仍记录同 commit → 检测器按“补丁可能被覆盖”提示（code 8）
  const d1 = tryCli([...wsArgs(ws), 'detect'], { ws });
  assert.equal(d1.code, 8, `还原后检测器应报 broken（8），实际 ${d1.code}`);
  assert.ok(d1.stdout.includes('补丁可能被覆盖'), d1.stdout);
});

serialTest('主流程：OTA 场景（篡改 commit 副本）→ 检测器报告构建变化（T20）', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('ota');
  t.after(() => rmWorkspace(ws));
  runCli([...wsArgs(ws), 'patch'], { ws });
  // 模拟 OTA：改 product.json 的 commit（测试副本）
  const pjPath = path.join(ws.appDir, 'product.json');
  const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
  pj.commit = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  fs.writeFileSync(pjPath, JSON.stringify(pj, null, '\t') + '\n');
  const d = tryCli([...wsArgs(ws), 'detect'], { ws });
  assert.equal(d.code, 7, `检测器应报构建变化（7），实际 ${d.code}`);
  assert.ok(d.stdout.includes('检测到 Devin 已更新'));
  const manifest = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.ok((manifest.warnings || []).some((w) => w.kind === 'ota-detected'), 'manifest 应记录告警');
});
