// T06：L4 DOM 词典（corrections > dom-dict > ui-dict；含 goodway 人工补充，禁 91 条正则）。
import path from 'node:path';
import { writeFileAtomicSync } from './fsx.mjs';
import { assetPaths, mergeFlatLayers, countEntries, readAssetMap } from './dict.mjs';
import { validateDomDict } from './validate.mjs';
import { validateError } from './errors.mjs';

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

  const layers = [
    { name: 'corrections', values: corr || {} },
    { name: 'goodway-reviewed', values: gwReviewed },
    { name: 'goodway-settings', values: gwSettings },
    { name: 'goodway-shortcuts', values: gwShortcuts },
    { name: 'dom-dict', values: dom },
    { name: 'ui-dict', values: ui },
  ];
  // DOM 词典是扁平 {en: zh}：必须用 mergeFlatLayers（mergeLayers 是 ns 感知的，会把扁平键全跳过）
  const { values: merged, origin } = mergeFlatLayers(layers);
  const v = validateDomDict(merged, { minKeyLength: 2 });
  const union = countEntries(merged);
  const kept = Object.keys(v.values).length;

  // 模板：含 {n} 的键单独计数（运行时用 slot 防护）
  let templates = 0;
  let exact = 0;
  for (const k of Object.keys(v.values)) {
    if (/\{\d+\}|\{\{[^}]+\}\}/.test(k)) templates++;
    else exact++;
  }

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
      },
      rejected: v.rejected.length,
      byReason: v.stats.byReason,
      cjkRatio: cjkRatio(v.values),
      // H9 品牌lint 留痕（DOM 层源是界面片段；同样拒收换牌译文）
      brandRejected: v.rejected.filter((r) => r.reason === 'brand-mismatch').length,
      // H8 标点归一审计留痕（DOM 层 value 不套术语归一，但标点匹配口径一致）
      punctSamples: (v.stats.punctSamples || []).slice(0, 8),
    },
  };

  log?.info?.('L4 DOM 词库构建完成', { union, kept, exact, templates, cjk: report.dom.cjkRatio });

  return { values: v.values, report, rejected: v.rejected, origin };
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
