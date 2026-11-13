// util 纯函数单测：H8 标点归一 / H9 品牌lint / 源键 CJK 过滤（只用于源键）/ 助记符 / 占位符 / 术语
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUNCT_MAP,
  hasTypographicPunct,
  normalizePunctuation,
  punctChanges,
  brandMismatch,
  isAsciiSourceKey,
  hasCJK,
  mnemonicCount,
  normalizeMnemonics,
  placeholdersMatch,
  tagsMatch,
  normalizeTerms,
  placeholders,
  normalizeDomKey,
} from '../../../src/util.mjs';

test('H8: PUNCT_MAP 覆盖 U+2018/2019/201C/201D/2013/2014 六个字符', () => {
  assert.deepEqual(Object.keys(PUNCT_MAP).map((k) => k.codePointAt(0).toString(16)), ['2018', '2019', '201c', '201d', '2013', '2014']);
});

test('H8: normalizePunctuation 归一弯引号与破折号', () => {
  assert.equal(normalizePunctuation('\u2018x\u2019'), "'x'");
  assert.equal(normalizePunctuation('\u201Ca\u201D'), '"a"');
  assert.equal(normalizePunctuation('A\u2013B\u2014C'), 'A-B-C');
  assert.equal(normalizePunctuation('普通中文'), '普通中文');
  assert.equal(hasTypographicPunct('\u2019'), true);
  assert.equal(hasTypographicPunct('abc'), false);
});

test('H8: punctChanges 留痕（en/zh 各自被替换字符计数）', () => {
  const c = punctChanges('{{from}} \u2013 {{to}}', '{{from}} \u2014 {{to}}');
  assert.equal(c.en['\u2013'], 1);
  assert.equal(c.zh['\u2014'], 1);
});

test('H9: 品牌lint —— 英文含 Devin 而译文换成 VS Code/Windsurf/Cursor 拒收', () => {
  assert.equal(brandMismatch('Open Devin settings', '打开 VS Code 设置'), true);
  assert.equal(brandMismatch('Open Devin settings', '在 Windsurf 中打开'), true);
  assert.equal(brandMismatch('Open Devin settings', 'Cursor 中打开'), true);
  assert.equal(brandMismatch('Open Devin settings', '打开 Devin 设置'), false); // 保留 Devin：通过
  assert.equal(brandMismatch('Open the settings', '打开设置'), false); // 源不含 Devin：不管
  assert.equal(brandMismatch('Open Devin settings', 'Windsurf'), true);
});

test('H8/H9 组合：标点归一后 identity 判定（直引号 vs 弯引号）', () => {
  // 译文把英文弯引号写成了直引号（或反向）不算 identity 差异 —— 归一后比较
  const en = 'Click \u201COK\u201D';
  const zh = '点击 "OK"';
  assert.equal(normalizePunctuation(en), 'Click "OK"');
  assert.notEqual(en, zh); // 原文不同
  assert.equal(normalizePunctuation(en).includes('"OK"') && zh.includes('"OK"'), true);
});

test('源键 CJK 过滤只用于源键（P0-2）', () => {
  assert.deepEqual(isAsciiSourceKey('Settings'), { ok: true, reason: null });
  assert.equal(isAsciiSourceKey('\u8BBE\u7F6E').ok, false); // 中文键 → 丢弃（源键审计）
  assert.equal(isAsciiSourceKey('\\u3053\\u3093').ok, false); // 字面 \uXXXX 键 → 丢弃
  assert.equal(isAsciiSourceKey('\u3053\u3093\u306B\u3061\u306F').ok, false); // 假名
  assert.equal(isAsciiSourceKey('\u043F\u0440\u0438\u0432\u0435\u0442').ok, false); // 西里尔
  assert.equal(isAsciiSourceKey('12345').ok, false); // 无 ASCII 字母
  // value 侧：中文是期望 —— hasCJK 判“已翻译”，绝不用 isAsciiSourceKey 过滤 value
  assert.equal(hasCJK('\u8BBE\u7F6E'), true);
});

test('助记符：规范形式 &&X 计数；单 & 括号形式 (&X) 是待归一写法，归一为 (&&X)', () => {
  assert.equal(mnemonicCount('&&File'), 1);
  assert.equal(mnemonicCount('\u6587\u4EF6(&&F)'), 1);
  assert.equal(mnemonicCount('\u4EE3\u7801\u5730\u56FE(&C)'), 0); // klarkxy 实测写法：待归一
  assert.equal(mnemonicCount('Toggle &&Terminal &&&&Run'), 2);
  assert.equal(normalizeMnemonics('&&File', '\u6587\u4EF6(&F)'), '\u6587\u4EF6(&&F)');
  assert.equal(normalizeMnemonics('&&Edit', '\u7F16\u8F91(&E)'), '\u7F16\u8F91(&&E)');
  assert.equal(normalizeMnemonics('&&File', '\u6587\u4EF6(&&F)'), null);
  assert.equal(normalizeMnemonics('No mnemonic', '\u65E0\u52A9\u8BB0\u7B26'), null);
});

test('占位符：{{name}} 与 {0} 多重集必须完全相等', () => {
  assert.equal(placeholdersMatch('Delete {0} of {1}?', '\u5220\u9664 {0}/{1} \u9879\uFF1F'), true);
  assert.equal(placeholdersMatch('Hi {{name}}', '\u4F60\u597D{{name}}'), true);
  assert.equal(placeholdersMatch('{0} {1}', '{1} {0}'), true); // 多重集：排序后相等
  assert.equal(placeholdersMatch('{0}', '{1}'), false);
  assert.equal(placeholdersMatch('{{a}}', '{{b}}'), false);
  assert.deepEqual(placeholders('A {{x}} B {0}'), ['{0}', '{{x}}']); // 输出按多重集排序
});

test('标签：开/闭标签名与数量一致', () => {
  assert.equal(tagsMatch('Save <b>all</b> changes?', '\u4FDD\u5B58<b>\u5168\u90E8</b>\u66F4\u6539\uFF1F'), true);
  assert.equal(tagsMatch('<policyLink>x</policyLink>', 'x'), false);
});

test('术语归一：源感知（英文源含对应词才替换）', () => {
  const r1 = normalizeTerms('New agent window', '\u65B0\u5EFA\u4EE3\u7406\u7A97\u53E3');
  assert.equal(r1.zh, '\u65B0\u5EFA\u667A\u80FD\u4F53\u7A97\u53E3');
  assert.equal(r1.changes.length, 1);
  const r2 = normalizeTerms('Proxy settings', '\u4EE3\u7406\u8BBE\u7F6E');
  assert.equal(r2.zh, '\u4EE3\u7406\u8BBE\u7F6E'); // 源无 agent → 不动（proxy 的“代理”保留）
  const r3 = normalizeTerms('Review your code', '\u8BC4\u5BA1\u4EE3\u7801');
  assert.equal(r3.zh, '\u5BA1\u67E5\u4EE3\u7801');
});

test('P2-8: normalizeDomKey 归一化 trim + 弯引号/省略号（build 期与运行时同一规则）', () => {
  assert.equal(normalizeDomKey('Continue '), 'Continue');
  assert.equal(normalizeDomKey('  Set  '), 'Set');
  assert.equal(normalizeDomKey('Don’t show again'), "Don't show again");
  assert.equal(normalizeDomKey('“Quoted”'), '"Quoted"');
  assert.equal(normalizeDomKey('Reconnecting…'), 'Reconnecting...');
});
