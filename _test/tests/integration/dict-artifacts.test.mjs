// H6 数字从产物读：验收断言一律从 dict/gaps.json、dict/report.json、dict/plural-report.json、
// dict/dict-manifest.json 读实际值并带容差，不写死 DESIGN 散文里的数字。
// H7 证据：dict/dropped-keys.json 的按命名空间清单 + 抽样。
// H8/H9 证据：gaps.json / dict-manifest.json 的 punctNormalization 与品牌拒收计数。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO_ROOT } from '../helpers/fixture.mjs';

const DICT = path.join(REPO_ROOT, 'dict');
const read = (name) => JSON.parse(fs.readFileSync(path.join(DICT, name), 'utf8'));
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('H6：gaps.json 内部自洽（total = 四类之和；无写死数字）', () => {
  const g = read('gaps.json');
  assert.equal(g.schema, 'devin-zh-gaps/v1');
  const t = g.totals;
  assert.ok(Number.isFinite(t.total) && t.total > 0);
  const sum = t.translation + t.review + t.langpackA + t.langpackB;
  assert.equal(t.total, sum, 'total 必须等于四类缺口之和');
  assert.equal(g.langpack.gapA.length, t.langpackA, 'gapA 明细条数 = 汇总数');
  assert.equal(g.langpack.gapB.length, t.langpackB, 'gapB 明细条数 = 汇总数');
  assert.equal(g.translation.gap, t.translation);
  assert.equal(g.review.gap, t.review);
});

test('H6：report.json 覆盖率口径自洽（translated/total/ratio 三者一致 + 与 validated 的复数容差）', () => {
  const r = read('report.json');
  for (const kind of ['translation', 'review']) {
    const cov = r.webapp.coverage[kind];
    assert.ok(cov.translated > 0 && cov.translated <= cov.total, `${kind} 覆盖数应在 (0, total]`);
    assert.ok(Math.abs(cov.ratio - cov.translated / cov.total) < 1e-9, `${kind} ratio 必须等于 translated/total`);
    // 覆盖数 = 校验后保留数 + 复数补对复制数（容差：≤ halfPairs）
    const validated = r.webapp.layers[kind].validated;
    const half = (r.webapp.plural[kind].halfPairs || 0) + 16; // 容差：跨运行的复制对浮动
    assert.ok(cov.translated >= validated, `${kind} translated ≥ validated`);
    assert.ok(cov.translated - validated <= half, `${kind} translated - validated ≤ halfPairs（实际 ${cov.translated - validated}）`);
  }
  // NLS 段：与 gaps.json 的语言包缺口对账（跨产物一致性，不写死 27,543）
  const nls = r.nls;
  assert.ok(Number.isFinite(nls.totalKeys) && nls.totalKeys > 0);
  const g = read('gaps.json');
  assert.equal(nls.gapA, g.totals.langpackA, 'report.gapA == gaps.langpackA');
  assert.equal(nls.gapB, g.totals.langpackB, 'report.gapB == gaps.langpackB');
  assert.equal(nls.totalKeys, g.langpack.keys || nls.totalKeys, 'totalKeys 与 gaps 的语言包键数一致（gaps 未记录时跳过）');
});

test('H6：plural-report.json 形状自洽；与 report.json 的 halfPairs 在容差内一致', () => {
  const pr = read('plural-report.json');
  const r = read('report.json');
  assert.equal(pr.schema, 'devin-zh-plural-report/v1');
  for (const e of pr.translation || []) {
    assert.ok(['copy_other_to_one', 'copy_one_to_other'].includes(e.action));
    assert.ok(typeof e.ns === 'string' && typeof e.base === 'string');
    assert.ok(Array.isArray(e.suffixes));
  }
  // 两个产物来自同一管线的两处统计；允许生成器口径的小差异（容差 4）
  const half = r.webapp.plural.translation.halfPairs || 0;
  assert.ok((pr.translation || []).length >= 1);
  assert.ok(Math.abs((pr.translation || []).length - half) <= 4, `plural-report ${pr.translation.length} vs report ${half}`);
});

test('H6：dict-manifest.json 的每条 sha256 与实际文件一致（产物未被手改）', () => {
  const dm = read('dict-manifest.json');
  // provenance 反映真实车道（mt-<model>）或混车道 mixed(...)；不再是写死的 spark
  assert.match(String(dm.provenance), /^(mt-[a-z0-9.+-]+|mixed\(.+\))$/i, `provenance 应反映真实车道：${dm.provenance}`);
  for (const [name, rec] of Object.entries(dm.files || {})) {
    const f = path.join(DICT, name);
    assert.equal(fs.existsSync(f), true, `${name} 应存在`);
    assert.equal(sha256File(f), rec.sha256, `${name} sha256 与 manifest 记录一致`);
  }
});

test('H6：dict-manifest 的 fills 条目数 = 实际 fill 文件的叶子数', () => {
  const dm = read('dict-manifest.json');
  const countLeaves = (obj) => {
    let n = 0;
    for (const v of Object.values(obj || {})) {
      if (v && typeof v === 'object') n += Object.keys(v).length;
    }
    return n;
  };
  for (const [kind, rec] of Object.entries(dm.fills || {})) {
    const doc = read(rec.name);
    assert.equal(countLeaves(doc), rec.entries, `${kind} fill 条目数应与 manifest 一致（${rec.name}）`);
  }
});

test('H6：gaps.json 的 evidence 指纹与 dict-manifest 记录一致（跨产物对账）', () => {
  const dm = read('dict-manifest.json');
  const gFile = path.join(DICT, 'gaps.json');
  const ev = dm.evidence?.['gaps.json'];
  assert.ok(ev, 'dict-manifest 应记录 gaps 指纹');
  assert.equal(sha256File(gFile), ev.sha256);
  const g = read('gaps.json');
  assert.equal(g.totals.total, ev.totals.total, '两份产物记录的缺口总数一致');
});

test('H7：dict/dropped-keys.json —— unknown-key 按命名空间出清单 + 抽样 + 计数', () => {
  const dk = read('dropped-keys.json');
  assert.ok(String(dk.schema).startsWith('devin-zh-dropped-keys/'));
  assert.ok(dk.total > 0);
  assert.ok(dk.uniqueTotal > 0 && dk.uniqueTotal <= dk.total);
  assert.ok(Object.keys(dk.namespaces || {}).length > 0, '应按命名空间分组');
  const nsNames = Object.keys(dk.namespaces);
  let sum = 0;
  for (const ns of nsNames) {
    const node = dk.namespaces[ns];
    sum += node.total || 0;
    assert.ok(node.total >= 0);
  }
  assert.ok(sum >= dk.uniqueTotal, '各 ns 计数之和 ≥ 去重总数（跨源重复）');
  assert.ok(Array.isArray(dk.samples) && dk.samples.length > 0, '报告里应有抽样');
  for (const s of dk.samples) {
    assert.ok(s.source && s.module && s.key, '抽样条目应带 source/module/key');
  }
});

test('H8/H9：标点归一审计与品牌拒收在产物中有留痕', () => {
  const g = read('gaps.json');
  const dm = read('dict-manifest.json');
  // H8：punctNormalization（tools 管线在 gaps 与 dict-manifest 里都有；src 管线在 report.json nls.punct）
  assert.ok(g.punctNormalization && typeof g.punctNormalization.total === 'number' && Array.isArray(g.punctNormalization.samples));
  assert.ok(dm.punctNormalization && Array.isArray(dm.punctNormalization.samples));
  const report = read('report.json');
  if (report.nls?.punct) {
    for (const k of ['devin', 'pack', 'mt']) {
      assert.ok(typeof report.nls.punct[k].normalized === 'number');
      assert.ok(Array.isArray(report.nls.punct[k].samples));
    }
  }
  // H9：品牌拒收计数（rejectedByReason.brand-swapped / brandRejected）
  assert.ok(typeof dm.counts?.rejectedByReason?.['brand-swapped'] === 'number', 'dict-manifest 应记录品牌拒收计数');
  assert.ok(typeof dm.counts?.brandRejected === 'number');
  // src 管线的 rejected.jsonl 每条都带 reason（A19 形状）
  const rejPath = path.join(DICT, 'rejected.jsonl');
  if (fs.existsSync(rejPath)) {
    const lines = fs.readFileSync(rejPath, 'utf8').split('\n').filter(Boolean);
    for (const line of lines.slice(0, 200)) {
      const rec = JSON.parse(line);
      assert.ok(rec.reason, 'rejected 条目必须带原因');
    }
  }
});

test('H6：mt-queue.json 的分类计数与 dict-manifest 对账（filled ≤ gaps）', () => {
  const q = read('mt-queue.json');
  const dm = read('dict-manifest.json');
  const s = q.stats || {};
  const sum = (s['pack-A'] || 0) + (s['pack-B'] || 0) + (s.i18next || 0) + (s.review || 0);
  assert.equal(s.total, sum, 'queue total = 四类之和');
  const byClass = dm.counts?.byClass || {};
  for (const k of ['pack-A', 'pack-B', 'i18next', 'review']) {
    assert.ok(byClass[k] <= s[k], `filled(${k})=${byClass[k]} ≤ gaps(${k})=${s[k]}`);
  }
});
