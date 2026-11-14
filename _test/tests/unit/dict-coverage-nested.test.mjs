// 覆盖率分母口径：report.webapp.coverage.*.total 必须等于目录的递归字符串叶子数
// （嵌套命名空间计入），否则 dict 重建后 total 会停留在 15,539 而 enKeys 已是 23,551。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWebappDict } from '../../../src/dict-webapp.mjs';
import { countStringLeaves } from '../../../src/dict.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('dict 覆盖率：嵌套命名空间计入分母（coverage.total === countStringLeaves）', () => {
  const dictDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-cov-'));
  const canonical = {
    translation: {
      nsFlat: { one: 'Flat one', two: 'Flat two' },
      nsNested: { outer: { inner: 'Nested leaf' }, deep: { a: { b: 'Four level' } } },
    },
    review: { nsRev: { r: 'Review leaf' } },
  };
  const r = buildWebappDict({
    paths: { repoRoot: REPO_ROOT, dictDir },
    canonical,
    log: { info: () => {}, warn: () => {}, debug: () => {} },
    opts: {},
  });
  const cov = r.report.webapp.coverage;
  assert.equal(countStringLeaves(canonical.translation), 4);
  assert.equal(cov.translation.total, 4, '分母必须含嵌套叶子（2 扁平 + 2 嵌套），不是顶层键数 2');
  assert.equal(cov.translation.total, countStringLeaves(canonical.translation));
  assert.equal(cov.review.total, countStringLeaves(canonical.review));
  // 与 dict-build 写进 report.catalogs 的口径同源
  assert.ok(cov.translation.translated <= cov.translation.total);
});
