// validate 单测：品牌 lint 拒收（H9）、标点归一审计（H8）、H7 droppedByNs、复数成对（A3b）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEntry,
  validateI18nDict,
  validateNlsDict,
  validateDomDict,
  checkPluralPairs,
  auditSourceKeys,
} from '../../../src/validate.mjs';

test('validateEntry：品牌换牌拒收（H9 → rejected.jsonl 由调用方收集）', () => {
  const r = validateEntry({ en: 'Open Devin settings', zh: '\u6253\u5F00 VS Code \u8BBE\u7F6E', kind: 'i18next' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'brand-mismatch');
});

test('validateEntry：标点归一后占位符匹配 + 审计留痕（H8）', () => {
  // 译文把 en-dash 写成 em-dash：归一后匹配（占位符不受排版标点影响），punctAudit 留痕
  const r = validateEntry({ en: '{{from}} \u2013 {{to}}', zh: '{{from}} \u81F3 {{to}} \u2014 \u65E5\u671F', kind: 'i18next' });
  assert.equal(r.ok, true);
  assert.ok(r.punctAudit);
  assert.equal(r.punctAudit.zh['\u2014'], 1);
  assert.equal(r.punctAudit.en['\u2013'], 1);
});

test('validateI18nDict：unknown-key 丢弃按命名空间出清单 + 抽样（H7）', () => {
  const dict = {
    known: { a: '\u4E00', b: '\u4E8C' },
    stranger: { x: '\u4E09', y: '\u56DB', z: '\u4E94' },
  };
  const canonical = { known: { a: 'A', b: 'B' } };
  const r = validateI18nDict(dict, canonical, { label: 'translation' });
  assert.equal(r.stats.kept, 2);
  assert.equal(r.stats.droppedUnknownKey, 3);
  assert.deepEqual(Object.keys(r.stats.droppedByNs), ['stranger']);
  assert.equal(r.stats.droppedByNs.stranger.length, 3);
  assert.ok(r.stats.droppedSamples.length > 0 && r.stats.droppedSamples.length <= 8);
});

test('validateI18nDict：品牌 lint 进 rejected（H9）', () => {
  const r = validateI18nDict(
    { ns: { k: 'VS Code \u8BBE\u7F6E' } },
    { ns: { k: 'Devin settings' } },
    { label: 'translation' },
  );
  assert.equal(r.stats.kept, 0);
  assert.equal(r.rejected[0].reason, 'brand-mismatch');
});

test('validateI18nDict：CJK value 不被过滤（中文是期望，P0-2）', () => {
  const r = validateI18nDict({ ns: { k: '\u8BBE\u7F6E' } }, { ns: { k: 'Settings' } }, {});
  assert.equal(r.stats.kept, 1);
});

test('validateNlsDict：助记符个数不一致拒收；归一计入 normalizedMnemonics', () => {
  const en = { mod: { a: '&&File', b: '&&Edit', c: 'Toggle &&Terminal' } };
  const bad = validateNlsDict({ mod: { a: '\u6587\u4EF6(&F)', b: '\u7F16\u8F91\uFF08&&E\uFF09\u4E0D\u5BF9', c: '\u5207\u6362\u7EC8\u7AEF' } }, en, {});
  // a：单 & 归一为 (&&F) → 通过且 normalizedMnemonics=1；b：中文括号里的 &&E 助记符计数为 1，也通过；c：无助记符 → mnemonic(1/0) 拒收
  assert.equal(bad.values.mod.a, '\u6587\u4EF6(&&F)');
  assert.equal(bad.stats.normalizedMnemonics, 1);
  assert.equal(bad.values.mod.c, undefined);
  assert.equal(bad.rejected.some((x) => x.reason === 'mnemonic(1/0)'), true);
});

test('validateDomDict：H8 标点统计 + value 不套术语归一', () => {
  const r = validateDomDict({
    'Zoom \u2013 in': '\u7F29\u653E \u2013 \u653E\u5927',
    Chat: '\u5BF9\u8BDD', // 源无上下文：不套术语归一，value 原样
  });
  assert.equal(r.stats.kept, 2);
  assert.equal(r.stats.punctNormalized, 1);
});

test('checkPluralPairs（A3b）：单侧后缀自动补成对并出报告', () => {
  const r = checkPluralPairs({ ns: { sessionCount_other: '\u4F1A\u8BDD', plain: '\u666E\u901A' } });
  assert.equal(r.report.families, 1);
  assert.equal(r.report.halfPairs, 1);
  assert.equal(r.fixed.ns.sessionCount_one, '\u4F1A\u8BDD');
});

test('auditSourceKeys：只审源键，按原因分类（§4.4）', () => {
  const r = auditSourceKeys({
    Settings: '\u8BBE\u7F6E',
    '\\u3053\\u3093': 'x',
    '\u8BBE\u7F6E': 'y',
    '123': 'z',
  });
  assert.equal(r.stats.kept, 1);
  assert.equal(r.stats.dropped, 3);
  assert.equal(r.stats.byReason['escaped-unicode'], 1);
  assert.equal(r.stats.byReason['cjk'], 1);
  assert.equal(r.stats.byReason['no-ascii-letter'], 1);
});
