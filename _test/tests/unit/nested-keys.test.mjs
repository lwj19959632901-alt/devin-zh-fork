// 嵌套命名空间（E1/E3）：`~>` 展平 / 展开 round-trip、点号真实键不被误判、
// 同 ns 扁平 + 嵌套共存、冲突保留、字符串叶子递归计数。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NESTED_SEP,
  flattenStringLeaves,
  flattenCatalog,
  expandNestedKeys,
  countStringLeaves,
  flattenFillDoc,
} from '../../../src/dict.mjs';

test('E1：分隔符是 ~> 且展平保留 4 层路径', () => {
  assert.equal(NESTED_SEP, '~>');
  const ns = { a: { b: { c: { d: 'Deep leaf' } } }, flat: 'Flat leaf' };
  const leaves = flattenStringLeaves(ns);
  assert.deepEqual(
    leaves.map((x) => x.key).sort(),
    ['a~>b~>c~>d', 'flat'],
  );
  assert.equal(leaves.find((x) => x.key === 'a~>b~>c~>d').value, 'Deep leaf');
});

test('E1：展平 ↔ 展开 round-trip（4 层 + 扁平混排）', () => {
  const ns = {
    migrate: { bannerBody: '正文', button: '按钮', title: '标题' },
    detail: { loadError: '加载失败' },
    toast: { saved: '已保存' },
    search: { placeholder: '搜索' },
    flatKey: '扁平键',
    'models.default': '含点号真实键',
  };
  const flat = {};
  for (const { key, value } of flattenStringLeaves(ns)) flat[key] = value;
  assert.ok(flat['migrate~>bannerBody']);
  assert.ok(Object.hasOwn(flat, 'models.default'), '含点号的扁平键必须原样保留');
  const { value, conflicts } = expandNestedKeys(flat);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(value, ns);
});

test('E1：点号不被当成嵌套分隔符（securityRedTeaming::models.default 类真实键）', () => {
  const { value } = expandNestedKeys({ 'models.default': '默认值', 'a~>b': '嵌套' });
  assert.deepEqual(value, { 'models.default': '默认值', a: { b: '嵌套' } });
  assert.equal(value.models, undefined, '点号键不能长出 models 对象');
});

test('E1：同一 namespace 下扁平键与嵌套键共存', () => {
  const { value, conflicts } = expandNestedKeys({
    'summary~>needsYou': '需要你',
    'cards~>allClear': '全部清空',
    'cards~>search~>placeholder': '搜索',
    flatTop: '顶层',
  });
  assert.deepEqual(conflicts, []);
  assert.equal(value.summary.needsYou, '需要你');
  assert.equal(value.cards.allClear, '全部清空');
  assert.equal(value.cards.search.placeholder, '搜索');
  assert.equal(value.flatTop, '顶层');
});

test('E1：无法表达的冲突保留扁平键并计数（不静默丢译文）', () => {
  const { value, conflicts } = expandNestedKeys({ a: '字符串', 'a~>b': '下层' });
  assert.deepEqual(conflicts, ['a~>b']);
  assert.equal(value.a, '字符串');
  assert.equal(value['a~>b'], '下层');
});

test('E3：目录展平递归计数（嵌套命名空间计入字符串叶子）', () => {
  const catalog = {
    flatNs: { k1: 'a', k2: 'b' },
    nestedNs: { a: { b: { c: 'x' }, d: 'y' }, e: 'z' },
    emptyNs: {},
  };
  assert.equal(countStringLeaves(catalog), 5);
  const flat = flattenCatalog(catalog);
  assert.deepEqual(Object.keys(flat.nestedNs).sort(), ['a~>b~>c', 'a~>d', 'e']);
  assert.equal(flat.flatNs.k2, 'b');
});

test('E3：fill 文档里深于两层的路径也用 ~> 连接', () => {
  const { values } = flattenFillDoc({ ns1: { a: { b: { zh: '译' } } } });
  assert.deepEqual(values, { ns1: { 'a~>b': '译' } });
});
