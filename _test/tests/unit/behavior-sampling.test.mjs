// behavior-check 抽样口径：嵌套命名空间的叶子必须进入 CJK/格式抽样（不再只覆盖 payload 顶层）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTransEntries, sampleEvery, leafExemptionReason, namespaceExemption, assessNamespaces, isUnitOnlyEntry } from '../../../tools/behavior-check.mjs';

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

test('E7：纯标点/纯标识符叶子判为不可译（谓词，不是命名空间特例）', () => {
  assert.equal(leafExemptionReason('\u201c'), 'no-letters');
  assert.equal(leafExemptionReason('\u201d'), 'no-letters');
  assert.equal(leafExemptionReason(''), 'empty');
  assert.equal(leafExemptionReason('   '), 'empty');
  assert.equal(leafExemptionReason('acme'), 'identifier');
  assert.equal(leafExemptionReason('ACU'), 'identifier');
  assert.equal(leafExemptionReason('PRs'), 'identifier');
  assert.equal(leafExemptionReason('UTC'), 'identifier');
  assert.equal(leafExemptionReason('Load failed'), null, '普通英文句子必须可译');
  assert.equal(leafExemptionReason('Hello, {{name}}!'), null, '带占位符的句子必须可译');
});

test('E7：整组不可译的 ns 计入 covered 并进 exempt（quotePill / gateway）', () => {
  const en = {
    quotePill: { openQuote: '\u201c', closeQuote: '\u201d' },
    gateway: { deploy: { tenantPlaceholder: 'acme' } },
    normalNs: { msg: 'Something went wrong' },
  };
  const zh = { normalNs: { msg: '出错了' } };
  const a = assessNamespaces(en, zh, 3);
  assert.equal(a.expected, 3, '分母不减');
  assert.equal(a.covered, 3);
  assert.deepEqual(a.missing, []);
  assert.equal(a.ok, true);
  assert.deepEqual(a.exempt.map((e) => e.ns).sort(), ['gateway', 'quotePill']);
  const gw = a.exempt.find((e) => e.ns === 'gateway');
  assert.equal(gw.reason, 'identifier');
  assert.equal(gw.leaves, 1);
  const qp = a.exempt.find((e) => e.ns === 'quotePill');
  assert.equal(qp.reason, 'no-letters');
  assert.equal(qp.leaves, 2);
});

test('E7：含普通英文句子的 ns 不豁免、仍报缺失', () => {
  const en = { mixedNs: { punctuation: '\u201c', sentence: 'Load failed' } };
  const a = assessNamespaces(en, {}, 1);
  assert.equal(a.ok, false);
  assert.deepEqual(a.missing, ['mixedNs']);
  assert.deepEqual(a.exempt, []);
});

test('E9：单位/缩写 + 占位符整条不可译 → CJK 抽样豁免（ACUs ({{label}})）', () => {
  assert.equal(isUnitOnlyEntry('ACUs ({{label}})'), true);
  assert.equal(isUnitOnlyEntry('ACU'), true);
  assert.equal(isUnitOnlyEntry('PRs'), true);
  assert.equal(isUnitOnlyEntry('UTC'), true);
  assert.equal(isUnitOnlyEntry('API'), true);
  assert.equal(isUnitOnlyEntry('Devin'), true);
  assert.equal(isUnitOnlyEntry('ACUs ({count})'), true);
  assert.equal(isUnitOnlyEntry('Load failed'), false, '普通英文句子不在豁免范围');
  assert.equal(isUnitOnlyEntry('Hello'), false, '单个普通词不在豁免范围');
  assert.equal(isUnitOnlyEntry('12 ACUs used'), false, '含普通词不豁免');
});
