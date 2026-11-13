// T06：L4 DOM 词典（corrections > dom-dict > ui-dict；含 goodway 人工补充，禁 91 条正则）。
import path from 'node:path';
import { writeFileAtomicSync } from './fsx.mjs';
import { assetPaths, mergeFlatLayers, countEntries, readAssetMap, flattenFlatSources } from './dict.mjs';
import { validateDomDict } from './validate.mjs';
import { validateError } from './errors.mjs';
import { domTemplateGuard, domTemplateNumericalGuard } from './util.mjs';

/**
 * 模板白名单过滤（P0：`{0} {1}` → `{0} 个{1}` 劫持任意双词文本）。
 *
 * 只对**含占位符**的条目生效（判定规则见 util.domTemplateGuard）：
 * 「骨架太短 / 骨架无实字母 / 骨架覆盖率过低」的模板一律从 DOM 层摘除，
 * 避免编译成 `^(.+?) (.+?)$` 这类全通配正则。
 *
 * 第二道（数值槽位护栏，P0 残留「…免费试用 个 Devin」）：单占位符 + 专有名词骨架 +
 * zh 占位符后紧跟量词（`{0} Devin` → `{0} 个 Devin`）的条目直接摘除，
 * 判定见 util.domTemplateNumericalGuard。
 *
 * 导出为纯函数，便于单测与 inject 编译层共用同一判定。
 * @param {Record<string,string>} values flat en→zh
 * @returns {{values:Record<string,string>, dropped:Array<object>, stats:object}}
 */
export function filterDomTemplates(values, { sampleLimit = 8 } = {}) {
  const kept = {};
  const dropped = [];
  const byReason = {};
  let input = 0;
  for (const [en, zh] of Object.entries(values || {})) {
    input++;
    const g = domTemplateGuard(en);
    if (g.ok) {
      const n = domTemplateNumericalGuard(en, zh);
      if (n.ok) {
        kept[en] = zh;
        continue;
      }
      byReason[n.reason] = (byReason[n.reason] || 0) + 1;
      dropped.push({
        en,
        zh,
        reason: n.reason,
        skeleton: g.skeleton,
        slots: g.slots,
        coverage: Number(g.coverage.toFixed(3)),
        classifier: n.classifier,
      });
      continue;
    }
    byReason[g.reason] = (byReason[g.reason] || 0) + 1;
    dropped.push({ en, zh, reason: g.reason, skeleton: g.skeleton, slots: g.slots, coverage: Number(g.coverage.toFixed(3)) });
  }
  return {
    values: kept,
    dropped,
    stats: {
      input,
      kept: Object.keys(kept).length,
      dropped: dropped.length,
      byReason,
      samples: dropped.slice(0, sampleLimit),
    },
  };
}

export function buildDomDict({ paths, log }) {
  const assets = assetPaths(paths);
  const corr = readAssetMap(assets.upstreamCorrections);
  const dom = readAssetMap(assets.upstreamDomDict);
  const ui = readAssetMap(assets.klarkxyUiDict);
  if (!dom) throw validateError(`缺少 dom-dict.json：${assets.upstreamDomDict}`);
  if (!ui) throw validateError(`缺少 ui-dict.json：${assets.klarkxyUiDict}`);

  const gwReviewed = readAssetMap(assets.goodwayWebReviewed) || {};
  const gwSettings = readAssetMap(assets.goodwayWebSettings) || {};
  const gwShortcuts = readAssetMap(assets.goodwayWebShortcuts) || {};

  // B5：goodway 未接入的源（设置页静态文案的主要缺口）。
  // 实机证据：设置页 “General editor preferences open in a separate page” 仍是英文，
  // 而 settings-display.zh.json 里就有对应中文。
  //
  // P1-5：这三个新**不允许**静默降级。旧写法 `readAssetMap(...) || {}` 在文件缺失时
  // 只产出缩水词典，dict-dom-rebuild 随后仍会改写 manifest 指纹，把“缩水的 dom 层”
  // 登记成“已对账”。源缺失必须让重建失败，绝不能产出小词典。
  const gwSettingsDisplay = readAssetMap(assets.goodwaySettingsDisplay);
  if (!gwSettingsDisplay) throw validateError(`缺少 settings-display.zh.json：${assets.goodwaySettingsDisplay}`);
  const gwDisplay = readAssetMap(assets.goodwayDisplay);
  if (!gwDisplay) throw validateError(`缺少 display.zh.json：${assets.goodwayDisplay}`);
  const gwPartsDocs = ['a.json', 'b.json', 'c.json', 'd.json', 'e.json'].map((n) => {
    const f = path.join(assets.goodwayPartsDir, n);
    const doc = readAssetMap(f);
    if (!doc) throw validateError(`缺少 goodway 分片源 ${n}：${f}`);
    return doc;
  });
  const gwParts = flattenFlatSources(gwPartsDocs);
  const gwExtra = flattenFlatSources([gwSettingsDisplay, gwDisplay]);

  const layers = [
    { name: 'corrections', values: corr || {} },
    { name: 'goodway-reviewed', values: gwReviewed },
    { name: 'goodway-settings', values: gwSettings },
    { name: 'goodway-shortcuts', values: gwShortcuts },
    { name: 'dom-dict', values: dom },
    { name: 'ui-dict', values: ui },
    // B5：优先级低于 dom-dict（任务要求），也低于 ui-dict（不与既有三条补充层抢译法）
    { name: 'goodway-dom-parts', values: gwParts.values },
    { name: 'goodway-dom-extra', values: gwExtra.values },
  ];
  // DOM 词典是扁平 {en: zh}：必须用 mergeFlatLayers（mergeLayers 是 ns 感知的，会把扁平键全跳过）
  const { values: merged, origin } = mergeFlatLayers(layers);
  const v = validateDomDict(merged, { minKeyLength: 2 });
  const union = countEntries(merged);

  // 模板护栏：把「只含占位符」的脏条目挡在 DOM 层之外（P0 根因）
  const guarded = filterDomTemplates(v.values);
  const templateGuard = guarded.stats;
  const kept = Object.keys(guarded.values).length;

  // 模板：含 {n} 的键单独计数（运行时用 slot 防护）
  let templates = 0;
  let exact = 0;
  for (const k of Object.keys(guarded.values)) {
    if (/\{\d+\}|\{\{[^}]+\}\}/.test(k)) templates++;
    else exact++;
  }

  // B5 覆盖增量：只统计“最终被保留、且首个提供者是新增层”的键（origin 只记胜出层）
  const addedByNewSources = Object.keys(guarded.values).filter(
    (k) => origin[k] === 'goodway-dom-parts' || origin[k] === 'goodway-dom-extra',
  );

  // P2-8：≤10 字符的短通用词（Set/Less/Question/Response/Diff…）在 DOM 精确匹配里风险最高
  // （按钮/菜单里到处出现，误译影响面大）。**不删**，只在 report 里单独列清单供人工复核。
  const SHORT_KEY_MAX = 10;
  const shortKeys = Object.entries(guarded.values)
    .filter(
      ([en]) =>
        (origin[en] === 'goodway-dom-parts' || origin[en] === 'goodway-dom-extra') && en.length <= SHORT_KEY_MAX,
    )
    .map(([en, zh]) => ({ en, zh, layer: origin[en] }))
    .sort((a, b) => a.en.length - b.en.length || a.en.localeCompare(b.en, 'en'));

  const report = {
    dom: {
      union,
      kept,
      exact,
      templates,
      layers: {
        corrections: Object.keys(corr || {}).length,
        dom: Object.keys(dom).length,
        ui: Object.keys(ui).length,
        goodwayReviewed: Object.keys(gwReviewed).length,
        goodwaySettings: Object.keys(gwSettings).length,
        goodwayShortcuts: Object.keys(gwShortcuts).length,
        goodwayDomParts: Object.keys(gwParts.values).length,
        goodwayDomExtra: Object.keys(gwExtra.values).length,
      },
      // B5 留痕：新增源接入后实际“新增覆盖”的英文条数 + 抽样 + 源计数
      b5: {
        sources: {
          settingsDisplay: Object.keys(gwSettingsDisplay).length,
          display: Object.keys(gwDisplay).length,
          parts: Object.keys(gwParts.values).length,
          extra: Object.keys(gwExtra.values).length,
          partsDuplicates: gwParts.duplicates,
          extraOverlapDuplicates: gwExtra.duplicates,
        },
        added: addedByNewSources.length,
        addedTemplates: addedByNewSources.filter((k) => /\{\d+\}|\{\{[^}]+\}\}/.test(k)).length,
        samples: addedByNewSources.slice(0, 8).map((en) => ({ en, zh: guarded.values[en] })),
      },
      // P2-8：短通用词留痕（只列新增源里生效的键，不删）
      shortKeys,
      rejected: v.rejected.length,
      byReason: v.stats.byReason,
      cjkRatio: cjkRatio(guarded.values),
      // P0 模板护栏留痕：计数 + 按原因分布 + 抽样（不打印整本词典）
      templateGuard: {
        dropped: templateGuard.dropped,
        byReason: templateGuard.byReason,
        samples: templateGuard.samples,
      },
      // H9 品牌lint 留痕（DOM 层源是界面片段；同样拒收换牌译文）
      brandRejected: v.rejected.filter((r) => r.reason === 'brand-mismatch').length,
      // H8 标点归一审计留痕（DOM 层 value 不套术语归一，但标点匹配口径一致）
      punctSamples: (v.stats.punctSamples || []).slice(0, 8),
    },
  };

  log?.info?.('L4 DOM 词库构建完成', { union, kept, exact, templates, cjk: report.dom.cjkRatio });
  if (templateGuard.dropped > 0) {
    log?.info?.('L4 模板护栏：摘除危险模板条目', {
      dropped: templateGuard.dropped,
      byReason: templateGuard.byReason,
      samples: templateGuard.samples.map((s) => s.en),
    });
  }

  return {
    values: guarded.values,
    report,
    // 只含 validateDomDict 的拒收；模板护栏的摘除单独记在 report.dom.templateGuard（语义不混用）
    rejected: v.rejected,
    origin,
    templateGuard,
  };
}

function cjkRatio(dict) {
  const keys = Object.keys(dict);
  if (!keys.length) return 0;
  let n = 0;
  for (const k of keys) if (/[\u4e00-\u9fff]/.test(dict[k])) n++;
  return n / keys.length;
}

export function writeDomProduct(paths, { values, report }) {
  const f = path.join(paths.dictDir, 'dom.json');
  writeFileAtomicSync(f, JSON.stringify({ entries: values }, null, 0) + '\n');
  return { file: f, report };
}
