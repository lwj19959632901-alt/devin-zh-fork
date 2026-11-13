// B4 + B5：dom.json / report.json 的最小重建（只动 dom 节 + 三处 manifest 指纹），
// 以及 goodway 未接入源的覆盖增量（设置页 “General editor preferences…” 是实机证据）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../helpers/fixture.mjs';
import { rebuildDomArtifacts } from '../../../src/dict-dom-rebuild.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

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
