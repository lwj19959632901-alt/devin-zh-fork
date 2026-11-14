// dict 重建的产物一致性：report 双属主合并、plural-report schema、mt-queue 缺口口径、
// tools 属主 manifest 的指纹刷新。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  mergeReportSections,
  buildPluralReportDoc,
  buildMtQueue,
  refreshManifestFingerprints,
} from '../../../src/dict-build.mjs';

const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('report 双属主合并：derive 段保留、dict 段覆盖、nls 字段级合并', () => {
  const prev = {
    schema: 'devin-zh-report/v1',
    inputs: { app: 'x' },
    translation: { enKeys: 23551, gap: 11230 },
    totals: { translation: 11230, review: 468, langpackA: 2248, langpackB: 3953, total: 17899 },
    nls: { gapA: 2248, gapB: 3953, totalKeys: 27543 },
    webapp: { coverage: { translation: { translated: 1, total: 1 } } },
  };
  const fresh = {
    generatedAt: 't',
    webapp: { coverage: { translation: { translated: 17395, total: 23551 } } },
    nls: { totalKeys: 27543, buckets: { A: 1, B: 2 } },
    mtQueue: { total: 3 },
  };
  const out = mergeReportSections(prev, fresh);
  assert.equal(out.schema, 'devin-zh-report/v1', 'derive schema 必须保留');
  assert.deepEqual(out.translation, prev.translation);
  assert.deepEqual(out.totals, prev.totals);
  assert.equal(out.inputs.app, 'x');
  assert.equal(out.webapp.coverage.translation.translated, 17395, 'dict 段覆盖');
  assert.equal(out.nls.gapA, 2248, 'nls.gapA 必须保留');
  assert.equal(out.nls.totalKeys, 27543);
  assert.deepEqual(out.nls.buckets, { A: 1, B: 2 }, 'nls 新字段并入');
  assert.equal(out.mtQueue.total, 3);
});

test('plural-report：schema + translation 只含 translation 目录、每条带 suffixes', () => {
  const webapp = {
    pluralHalfPairs: [
      { ns: 'a', base: 'x', action: 'copy_other_to_one', suffixes: ['_other'], kind: 'translation' },
      { ns: 'r', base: 'y', action: 'copy_one_to_other', suffixes: ['_one'] },
    ],
    report: { webapp: { plural: { translation: { halfPairs: 1 }, review: { halfPairs: 1 } } } },
  };
  const doc = buildPluralReportDoc(webapp);
  assert.equal(doc.schema, 'devin-zh-plural-report/v1');
  assert.equal(doc.translation.length, 1);
  assert.equal(doc.translation[0].ns, 'a');
  assert.deepEqual(doc.translation[0].suffixes, ['_other']);
  assert.equal(doc.review.length, 1);
  assert.deepEqual(doc.families, webapp.report.webapp.plural);
});

test('mt-queue 缺口口径：扣字典层（packDict/dictionary），不扣机翻 fill', () => {
  const canonical = { translation: { ns1: { a: 'A', b: 'B' } }, review: { rev1: { r: 'R' } } };
  const base = {
    paths: {},
    canonical,
    nlsKeys: { flat: [{ module: 'm1', key: 'k1' }], count: 1 },
    canonicalEn: { m1: { k1: 'Hello' } },
    packDoc: { contents: {} }, // m1 不在包内 → pack-B
    webapp: { dictionary: { translation: { ns1: { a: '已译' } }, review: {} }, translation: { ns1: { a: '已译', b: '机翻' } } },
    nls: { packDict: {}, packMerge: { m1: { k1: '机翻' } } },
    opts: {},
  };
  const q = buildMtQueue(base);
  assert.equal(q.stats['pack-B'], 1, 'packMerge 有权翻也不能把 packDict 缺口扣掉');
  assert.equal(q.stats.i18next, 1, 'fill 里有的 b 仍算缺口（与 gaps.json 同口径）');
  assert.deepEqual(q.queue.classes.i18next.map((e) => e.key), ['b']);
  assert.equal(q.stats.review, 1);

  const covered = buildMtQueue({
    ...base,
    webapp: { dictionary: { translation: { ns1: { a: '已译', b: '已译' } }, review: { rev1: { r: '已译' } } } },
    nls: { packDict: { m1: { k1: '已译' } }, packMerge: {} },
  });
  assert.equal(covered.stats['pack-B'], 0);
  assert.equal(covered.stats.i18next, 0);
  assert.equal(covered.stats.review, 0);
});

test('manifest 指纹刷新：更新 files/evidence/gapsSource，保留 schema/provenance/counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-mf-'));
  fs.writeFileSync(path.join(dir, 'gaps.json'), JSON.stringify({ totals: { total: 42 } }));
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ totals: { total: 42 }, webapp: { plural: { translation: { halfPairs: 3 } } }, droppedKeys: { total: 7 } }));
  fs.writeFileSync(path.join(dir, 'plural-report.json'), JSON.stringify({ schema: 'devin-zh-plural-report/v1' }));
  fs.writeFileSync(path.join(dir, 'webapp.translation.json'), JSON.stringify({ ns: { k: '中文' } }));
  const manifest = {
    schema: 'devin-zh-dict-manifest/v1',
    provenance: 'mixed(manual,mt-glm-5.3-flash)',
    counts: { filled: 1 },
    files: {
      'webapp.translation.json': { sha256: 'stale', bytes: 1 },
      'gaps.json': { sha256: 'stale', bytes: 1 },
    },
    evidence: { 'gaps.json': { sha256: 'stale' }, 'report.json': { sha256: 'stale' }, 'plural-report.json': { sha256: 'stale' } },
    gapsSource: { file: 'old', entries: 1 },
  };
  const r = refreshManifestFingerprints({ paths: { dictDir: dir }, manifest, report: {} });
  assert.equal(r.filesUpdated, 2);
  assert.equal(r.evidenceUpdated, 3);
  const out = JSON.parse(fs.readFileSync(path.join(dir, 'dict-manifest.json'), 'utf8'));
  assert.equal(out.schema, 'devin-zh-dict-manifest/v1');
  assert.equal(out.provenance, 'mixed(manual,mt-glm-5.3-flash)', 'provenance 不得被改写');
  assert.deepEqual(out.counts, { filled: 1 });
  assert.equal(out.files['webapp.translation.json'].sha256, sha(path.join(dir, 'webapp.translation.json')));
  assert.equal(out.evidence['gaps.json'].sha256, sha(path.join(dir, 'gaps.json')));
  assert.equal(out.evidence['gaps.json'].totals.total, 42);
  assert.equal(out.evidence['report.json'].pluralHalfPairs, 3);
  assert.equal(out.evidence['report.json'].droppedTotal, 7);
  assert.equal(out.gapsSource.entries, 42);
});
