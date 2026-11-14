// corrections 最高优先级层：按 EN 原文覆盖社区/机翻旧值；占位符/标签不符的修正拒绝生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyCorrections } from '../../../src/dict.mjs';
import { buildWebappDict } from '../../../src/dict-webapp.mjs';
import { buildNlsDict } from '../../../src/dict-nls.mjs';
import { fillOnlyEmpty } from '../../../src/dict.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CORRECTIONS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'staging/upstream/translations/corrections.json'), 'utf8'));
const ORG_FILTER_EN = "Review metrics can't be filtered by organization yet";
const SPEND_EN = 'Spend limit per session';
const TOKENS_EN = 'Max context tokens';
const ORG_APPS_EN = 'Only members of your organization can open its apps.';

test('corrections 覆盖：命中即覆盖社区旧值（含嵌套键），未命中不产生影响', () => {
  const community = {
    analyticsRevamp: { 'reviewDashboard~>orgFilterUnavailable': '审阅指标暂不支持按组织筛选', other: '保留' },
  };
  const canonical = {
    analyticsRevamp: { reviewDashboard: { orgFilterUnavailable: ORG_FILTER_EN }, other: 'Other text' },
  };
  const r = applyCorrections(community, canonical, CORRECTIONS);
  assert.equal(community.analyticsRevamp['reviewDashboard~>orgFilterUnavailable'], '审查指标暂不支持按组织筛选');
  assert.equal(community.analyticsRevamp.other, '保留', 'corrections 未命中不得改动');
  assert.ok(r.applied >= 1);
});

test('corrections 是最高优先级：先覆盖再 fill，机翻旧值不能盖回去', () => {
  const merged = {};
  const canonical = { automations: { spendLimitPerSession: SPEND_EN } };
  applyCorrections(merged, canonical, CORRECTIONS);
  const before = merged.automations.spendLimitPerSession;
  assert.equal(before, '每会话支出限额');
  fillOnlyEmpty(merged, { automations: { spendLimitPerSession: '每会话消费限额' } });
  assert.equal(merged.automations.spendLimitPerSession, '每会话支出限额', 'fill 只补空，不得覆盖 corrections');
});

test('corrections 安全门：占位符/标签签名不符时跳过并留痕', () => {
  const target = { welcome: { banner: '旧值' }, ns: { k: '旧值2' } };
  const canonical = {
    welcome: { banner: 'Manage <playbooksLink>playbooks</playbooksLink> now' },
    ns: { k: 'Open {0} items' },
  };
  const corrections = {
    'Manage <playbooksLink>playbooks</playbooksLink> now': '管理 <剧本Link>剧本</剧本Link>',
    'Open {0} items': '打开 {1} 项',
    [SPEND_EN]: '每会话支出限额',
  };
  const r = applyCorrections(target, canonical, corrections);
  assert.equal(target.welcome.banner, '旧值', '标签名被改写的修正必须拒绝');
  assert.equal(target.ns.k, '旧值2', '占位符序号被改写的修正必须拒绝');
  assert.equal(r.byReason.tag, 1);
  assert.equal(r.byReason.placeholder, 1);
  assert.equal(target.ns.spendLimitPerSession, undefined, 'canonical 里没有的键不凭空出现');
});

test('真实 corrections.json：21 条术语里 20 条入库，标签损坏的 welcome 条目不收', () => {
  assert.equal(CORRECTIONS[SPEND_EN], '每会话支出限额');
  assert.equal(CORRECTIONS[TOKENS_EN], '最大上下文令牌数');
  assert.equal(CORRECTIONS[ORG_FILTER_EN], '审查指标暂不支持按组织筛选');
  assert.equal(CORRECTIONS['Create a playbook'], '创建剧本');
  const welcomeEn =
    'Every Devin session has the <mcpLink>Devin MCP</mcpLink> built in and authenticated — no setup needed. Any Devin can inspect other sessions, manage <playbooksLink>playbooks</playbooksLink>, and start batch sessions.';
  assert.equal(Object.hasOwn(CORRECTIONS, welcomeEn), false, 'tag 损坏的条目不能进 corrections（会让 <playbooksLink> 渲染失效）');
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-corr-'));
}

test('buildWebappDict：fill 里的旧值被 corrections 覆盖（真实 EN/ns/key）', () => {
  const dictDir = tmpDir();
  fs.writeFileSync(
    path.join(dictDir, 'zh.fill.translation.json'),
    JSON.stringify({
      analyticsRevamp: {
        'reviewDashboard~>orgFilterUnavailable': { zh: '审阅指标暂不支持按组织筛选', provenance: 'mt-test', batch: 1 },
      },
    }),
  );
  const canonical = {
    translation: { analyticsRevamp: { reviewDashboard: { orgFilterUnavailable: ORG_FILTER_EN } } },
    review: {},
  };
  const r = buildWebappDict({ paths: { repoRoot: REPO_ROOT, dictDir }, canonical, log: { info: () => {}, warn: () => {} }, opts: {} });
  assert.equal(r.translation.analyticsRevamp['reviewDashboard~>orgFilterUnavailable'], '审查指标暂不支持按组织筛选');
  assert.ok(r.report.webapp.corrections.applied >= 1);
});

test('buildNlsDict：语言包合并也走 corrections 最高优先级', () => {
  const outDir = tmpDir();
  const dictDir = tmpDir();
  fs.writeFileSync(path.join(outDir, 'nls.keys.json'), JSON.stringify([['vs/test/mod', ['spend']]]));
  const r = buildNlsDict({
    paths: { repoRoot: REPO_ROOT, dictDir, outDir },
    canonicalEn: { 'vs/test/mod': { spend: SPEND_EN } },
    packDoc: { contents: {} },
    log: { info: () => {}, warn: () => {} },
    opts: {},
  });
  assert.equal(r.packMerge['vs/test/mod'].spend, '每会话支出限额');
  assert.equal(r.report.nls.corrections.applied, 1);
});

test('corrections 安全门（nls）：助记符不能丢', () => {
  const target = { 'vs/menu': { file: '文件' } };
  const canonical = { 'vs/menu': { file: '&&File' } };
  const r = applyCorrections(target, canonical, { '&&File': '文件' }, { kind: 'nls' });
  assert.equal(r.byReason.mnemonic, 1);
  assert.equal(target['vs/menu'].file, '文件', '未通过安全门时保持原值');
  const ok = applyCorrections({ 'vs/menu': {} }, canonical, { '&&File': '文件(&&F)' }, { kind: 'nls' });
  assert.equal(ok.applied, 1);
});

test('apps 组织可见性提示：corrections 覆盖缺口（orgAudienceHelp~>org）', () => {
  assert.equal(CORRECTIONS[ORG_APPS_EN], '只有你所在组织的成员才能打开其应用。');
  const target = { apps: { 'orgAudienceHelp~>org': '旧机翻' } };
  const canonical = { apps: { orgAudienceHelp: { org: ORG_APPS_EN } } };
  const r = applyCorrections(target, canonical, CORRECTIONS);
  assert.equal(target.apps['orgAudienceHelp~>org'], '只有你所在组织的成员才能打开其应用。');
  assert.equal(r.applied, 1);
});

test('review 层：Devin 资源里的 reviewAnyPrUrl 两条按 EN 覆盖（digest ns）', () => {
  const target = { digest: { reviewAnyPrUrl: '审阅任意 GitHub PR 链接', reviewAnyPrUrlGeneric: '审阅任意 PR 链接', keep: '保留' } };
  const canonical = {
    digest: {
      reviewAnyPrUrl: 'Review any GitHub PR URL',
      reviewAnyPrUrlGeneric: 'Review any PR URL',
      keep: 'Keep me',
    },
  };
  const r = applyCorrections(target, canonical, CORRECTIONS);
  assert.equal(target.digest.reviewAnyPrUrl, '审查任意 GitHub PR 链接');
  assert.equal(target.digest.reviewAnyPrUrlGeneric, '审查任意 PR 链接');
  assert.equal(target.digest.keep, '保留');
  assert.equal(r.byReason.placeholder, 0);
});
