// behavior-check 抽样口径：嵌套命名空间的叶子必须进入 CJK/格式抽样（不再只覆盖 payload 顶层）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTransEntries, sampleEvery } from '../../../tools/behavior-check.mjs';

test('behavior-check：嵌套 payload 的叶子进入抽样候选（4 层路径 + ~> 键）', () => {
  const en = {
    nsFlat: { title: 'Flat title' },
    nsNested: {
      migrate: { bannerBody: 'Nested banner body', button: 'Nested button' },
      deep: { a: { b: 'Four level leaf' } },
    },
  };
  const zh = {
    nsFlat: { title: '扁平标题' },
    nsNested: {
      migrate: { bannerBody: '嵌套横幅正文', button: '嵌套按钮' },
      deep: { a: { b: '四层叶子' } },
    },
  };
  const { entries, nested } = collectTransEntries(en, zh);
  const keys = entries.map((e) => `${e.ns}.${e.key}`).sort();
  assert.deepEqual(keys, [
    'nsFlat.title',
    'nsNested.deep~>a~>b',
    'nsNested.migrate~>bannerBody',
    'nsNested.migrate~>button',
  ]);
  assert.equal(nested.leaves, 3, 'payload 里含 ~> 的字符串叶子数');
  assert.equal(nested.payloadLeaves, 4, 'payload 全部字符串叶子数');
  assert.equal(nested.namespaces, 1);

  // 抽样函数作用在展平后的候选上：小集合全取，嵌套叶子必然被抽到
  const sampled = sampleEvery(entries, entries.length);
  assert.equal(sampled.length, entries.length);
  assert.ok(sampled.some((e) => e.key.includes('~>')), '抽样必须覆盖到嵌套叶子');
});

test('behavior-check：en 有而 payload 缺的嵌套叶子不产生候选（避免误报）', () => {
  const en = { ns: { a: { b: 'Only English' }, c: 'Present' } };
  const zh = { ns: { c: '已翻译' } };
  const { entries, nested } = collectTransEntries(en, zh);
  assert.deepEqual(entries.map((e) => e.key), ['c']);
  assert.equal(nested.leaves, 0);
  assert.equal(nested.payloadLeaves, 1);
});
