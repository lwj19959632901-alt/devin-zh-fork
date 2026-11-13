// B4 + B5：dom.json / report.json 的最小重建（只动 dom 节 + 三处 manifest 指纹），
// 以及 goodway 未接入源的覆盖增量（设置页 “General editor preferences…” 是实机证据）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../helpers/fixture.mjs';
import { rebuildDomArtifacts, MIN_DOM_KEPT } from '../../../src/dict-dom-rebuild.mjs';
import { buildDomDict } from '../../../src/dict-dom.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const quiet = { info() {}, warn() {}, debug() {} };

/** P1-5 用：最小 staging 骨架（故意只有几条词，必然低于 19000 下限） */
function tinyRepoRoot({ omit } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-repo-'));
  const write = (rel, obj) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(obj));
  };
  write('staging/upstream/translations/corrections.json', {});
  write('staging/upstream/translations/catalogs/dom-dict.json', { 'Open settings': '打开设置' });
  write('staging/klarkxy/assets/ui-dict.json', { 'Save changes': '保存更改' });
  write('staging/goodway/data/web-reviewed.zh.json', {});
  write('staging/goodway/data/web-settings.zh.json', {});
  write('staging/goodway/data/web-shortcuts.zh.json', {});
  write('staging/goodway/data/settings-display.zh.json', { Allow: '允许', Deny: '拒绝' });
  write('staging/goodway/data/display.zh.json', { Settings: '设置' });
  for (const n of ['a', 'b', 'c', 'd', 'e']) {
    if (omit === `${n}.json`) continue;
    write(`staging/goodway/data/${n}.json`, { Continue: '继续' });
  }
  if (omit === 'settings-display.zh.json') fs.rmSync(path.join(root, 'staging/goodway/data/settings-display.zh.json'));
  if (omit === 'display.zh.json') fs.rmSync(path.join(root, 'staging/goodway/data/display.zh.json'));
  return root;
}

function tempDict() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-dom-'));
  for (const f of ['report.json', 'dict-manifest.json']) {
    fs.copyFileSync(path.join(REPO_ROOT, 'dict', f), path.join(dir, f));
  }
  return dir;
}

test('B4：只重建 dom.json 与 report.json 的 dom 节，manifest 三处指纹同步、其它字段不动', (t) => {
  const dictDir = tempDict();
  t.after(() => fs.rmSync(dictDir, { recursive: true, force: true }));
  const beforeManifest = JSON.parse(fs.readFileSync(path.join(dictDir, 'dict-manifest.json'), 'utf8'));
  const beforeReport = JSON.parse(fs.readFileSync(path.join(dictDir, 'report.json'), 'utf8'));

  const r = rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir, log: { info() {}, warn() {}, debug() {} } });
  assert.equal(r.dryRun, false);
  assert.equal(r.manifestUpdated, true);

  const dom = JSON.parse(fs.readFileSync(path.join(dictDir, 'dom.json'), 'utf8'));
  assert.ok(Object.keys(dom.entries).length > 19000, 'dom.json 不再为空');
  const report = JSON.parse(fs.readFileSync(path.join(dictDir, 'report.json'), 'utf8'));
  assert.ok(report.dom.union > 19000);
  assert.equal(report.dom.union, report.dom.kept + report.dom.rejected + report.dom.templateGuard.dropped, 'union = kept + 校验拒收 + 模板护栏摘除');
  assert.match(report.dom.generatedAt, /^\d{4}-\d\d-\d\dT/, 'P2-6：dom 节必须带自己的生成时间');
  assert.equal(report.dom.sha256, sha256FileSync(path.join(dictDir, 'dom.json')), 'P2-6：dom.sha256 必须等于 dom.json 指纹');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dictDir, 'dict-manifest.json'), 'utf8')).files['dom.json'].sha256,
    report.dom.sha256,
    'P2-6：report.dom.sha256 与 manifest 指纹一致',
  );

  // 其它 report 字段逐字节等价（只替换 dom）
  const { dom: _d1, ...restBefore } = beforeReport;
  const { dom: _d2, ...restAfter } = report;
  assert.deepEqual(restAfter, restBefore, 'report.json 除 dom 节外其它字段一律不动');

  // manifest：只有 dom.json / report.json（files）与 report.json（evidence）的 sha/bytes 变了
  const manifest = JSON.parse(fs.readFileSync(path.join(dictDir, 'dict-manifest.json'), 'utf8'));
  assert.equal(manifest.files['dom.json'].sha256, sha256FileSync(path.join(dictDir, 'dom.json')));
  assert.equal(manifest.files['report.json'].sha256, sha256FileSync(path.join(dictDir, 'report.json')));
  assert.equal(manifest.evidence['report.json'].sha256, manifest.files['report.json'].sha256);
  for (const [name, rec] of Object.entries(manifest.files)) {
    if (name === 'dom.json' || name === 'report.json') continue;
    assert.deepEqual(rec, beforeManifest.files[name], `manifest.files['${name}'] 不应被改动`);
  }
  assert.deepEqual(manifest.counts, beforeManifest.counts, 'manifest.counts 不应被改动');
  assert.deepEqual(manifest.fills, beforeManifest.fills);
});

test('B5：goodway 新源接入后覆盖到设置页实机文案，且增量有留痕', (t) => {
  const dictDir = tempDict();
  t.after(() => fs.rmSync(dictDir, { recursive: true, force: true }));
  const r = rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir, log: { info() {}, warn() {}, debug() {} } });
  const dom = JSON.parse(fs.readFileSync(path.join(dictDir, 'dom.json'), 'utf8'));
  const probe = 'General editor preferences open in a separate page';
  assert.equal(dom.entries[probe], '通用编辑器偏好设置在单独页面中打开', '设置页英文缺口的实机证据必须被覆盖');

  const b5 = r.report.b5;
  assert.ok(b5, 'report.dom.b5 应留痕');
  assert.equal(b5.sources.settingsDisplay, 110);
  assert.ok(b5.sources.parts > 1000);
  assert.ok(b5.added > 500, `新增覆盖应显著（实际 ${b5.added}）`);
  assert.ok(b5.samples.length > 0);
  assert.equal(r.report.layers.goodwayDomParts > 0, true);
  assert.equal(r.report.layers.goodwayDomExtra > 0, true);
});

test('B5：新源优先级低于既有全部层（已有译法的键不被改写）', (t) => {
  const dictDir = tempDict();
  t.after(() => fs.rmSync(dictDir, { recursive: true, force: true }));
  rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir, log: { info() {}, warn() {}, debug() {} } });
  const dom = JSON.parse(fs.readFileSync(path.join(dictDir, 'dom.json'), 'utf8'));
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  // 与 buildDomDict 的既有层顺序一致（新源排在最后）
  const preLayers = [
    read('staging/upstream/translations/corrections.json'),
    read('staging/goodway/data/web-reviewed.zh.json'),
    read('staging/goodway/data/web-settings.zh.json'),
    read('staging/goodway/data/web-shortcuts.zh.json'),
    read('staging/upstream/translations/catalogs/dom-dict.json'),
    read('staging/klarkxy/assets/ui-dict.json'),
  ];
  const newSources = {
    ...read('staging/goodway/data/settings-display.zh.json'),
    ...read('staging/goodway/data/display.zh.json'),
    ...read('staging/goodway/data/a.json'),
    ...read('staging/goodway/data/b.json'),
    ...read('staging/goodway/data/c.json'),
    ...read('staging/goodway/data/d.json'),
    ...read('staging/goodway/data/e.json'),
  };
  let overlap = 0;
  for (const en of Object.keys(newSources)) {
    const winner = preLayers.find((layer) => Object.hasOwn(layer, en));
    if (!winner) continue;
    overlap++;
    // 该键若在既有层里有译文，最终值必须仍是既有层的（新源不得抢）
    assert.equal(dom.entries[en], winner[en], `键 ${JSON.stringify(en)} 被新源覆盖了既有译法`);
  }
  assert.ok(overlap > 50, `前提：新源与既有层有大量重叠（实际 ${overlap}）`);
});

test('P1-5：新源缺失 → dict-dom 抛错（不再静默降级为 {} 产出小词典）', (t) => {
  for (const [omit, re] of [
    ['a.json', /a\.json/],
    ['display.zh.json', /display\.zh\.json/],
    ['settings-display.zh.json', /settings-display\.zh\.json/],
  ]) {
    const root = tinyRepoRoot({ omit });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    assert.throws(
      () => buildDomDict({ paths: { repoRoot: root, dictDir: path.join(root, 'dict') }, log: quiet }),
      re,
      `缺失 ${omit} 必须抛错`,
    );
  }
});

test('P1-5：重建结果的 kept 低于 19000 → 拒绝写入 dom.json（dry-run 同样失败并打印下限）', (t) => {
  // 源齐备但词典缩水（tinyRepoRoot 只有几条）：必须失败，且 0 写入
  const root = tinyRepoRoot();
  const dictDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-dom-tiny-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dictDir, { recursive: true, force: true });
  });
  assert.throws(
    () => rebuildDomArtifacts({ repoRoot: root, dictDir, log: quiet }),
    new RegExp(`下限 ${MIN_DOM_KEPT}`),
  );
  assert.equal(fs.existsSync(path.join(dictDir, 'dom.json')), false, '下限不满足时不得写 dom.json');
  assert.throws(
    () => rebuildDomArtifacts({ repoRoot: root, dictDir, log: quiet, dryRun: true }),
    new RegExp(`下限 ${MIN_DOM_KEPT}`),
    'dry-run 也要做下限断言',
  );

  // 正控：真实仓库源齐备 → dry-run 成功，并在日志里打印 kept 与下限
  const msgs = [];
  const log = { info: (msg, data) => msgs.push({ msg, data }), warn() {}, debug() {} };
  const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-dom-dry-'));
  t.after(() => fs.rmSync(realDir, { recursive: true, force: true }));
  const r = rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir: realDir, log, dryRun: true });
  assert.equal(r.dryRun, true);
  assert.ok(r.report.kept >= MIN_DOM_KEPT);
  assert.ok(
    msgs.some((m) => m.data && m.data.minKept === MIN_DOM_KEPT && m.data.kept === r.report.kept),
    'dry-run 日志必须打印 kept 与下限',
  );
});

test('P2-8：新源 key 归一化后真正生效（尾随空格/省略号），shortKeys 只留痕不删', (t) => {
  const dictDir = tempDict();
  t.after(() => fs.rmSync(dictDir, { recursive: true, force: true }));
  const r = rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir, log: quiet });
  const dom = JSON.parse(fs.readFileSync(path.join(dictDir, 'dom.json'), 'utf8'));

  // 带尾随空格的源键：归一化后才能被运行时 tr(t.trim()) 命中
  assert.equal(dom.entries['Implement this plan'], '执行此计划');
  assert.equal(Object.hasOwn(dom.entries, 'Implement this plan '), false, '尾随空格键不得留在产物里');
  // 弯省略号 → '...'（与 ui-dict 既有键撞键时先到先得，但键本身必须已归一）
  assert.equal(Object.hasOwn(dom.entries, 'Reconnecting…'), false);
  assert.equal(Object.hasOwn(dom.entries, 'Reconnecting...'), true);

  // shortKeys：≤10 字符的新源键单独列清单（不删除）
  const shorts = r.report.shortKeys;
  assert.ok(Array.isArray(shorts) && shorts.length > 50, `shortKeys 应列出短词（实际 ${shorts.length}）`);
  assert.ok(shorts.every((s) => s.en.length <= 10 && s.en === s.en.trim()));
  assert.ok(shorts.some((s) => s.en === 'Set'), 'Set 等短通用词必须在清单里留痕');
  assert.ok(shorts.every((s) => s.layer === 'goodway-dom-parts' || s.layer === 'goodway-dom-extra'));
  assert.equal(dom.entries.Set, '设置', '留痕不等于删除：短词仍保留在 dom 层');
});
