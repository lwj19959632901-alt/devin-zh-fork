// T04：L2/L3 词库构建（klarkxy > upstream > goodway-MT > spark-MT 只补空）。
// 产出：dict/webapp.translation.json、dict/webapp.review.json、dict/report.json（webapp 段）。
// 嵌套命名空间（schedules/botOverview/…）在内部一律用 `~>` 展平键；注入前由
// expandNestedKeys 展开回嵌套对象（见 src/patch.mjs）。
import path from 'node:path';
import { exists, readJsonIfExists, writeFileAtomicSync } from './fsx.mjs';
import {
  assetPaths,
  loadFill,
  mergeLayers,
  fillOnlyEmpty,
  countEntries,
  countStringLeaves,
  stableDictHash,
  readAssetMap,
  flattenStringLeaves,
  flattenCatalog,
  applyCorrections,
  NESTED_SEP,
} from './dict.mjs';
import { validateI18nDict, checkPluralPairs, coverage } from './validate.mjs';
import { validateError } from './errors.mjs';

/** goodway i18n.mt.json：{ "ns.key": { "English": "中文" } }，按 (路径, 英文) 二级定位 */
export function convertGoodwayMt(doc, canonical) {
  const values = {};
  const flatCanon = flattenCatalog(canonical);
  const stats = { total: 0, singlePair: 0, multiPair: 0, aligned: 0, misaligned: 0, unknownNs: 0, unknownKey: 0 };
  for (const [compound, pair] of Object.entries(doc || {})) {
    stats.total++;
    if (!pair || typeof pair !== 'object') continue;
    const dot = compound.indexOf('.');
    if (dot < 0) continue;
    const ns = compound.slice(0, dot);
    const key = compound.slice(dot + 1);
    const keys = Object.keys(pair);
    if (keys.length > 1) stats.multiPair++;
    else stats.singlePair++;
    const canonNs = flatCanon[ns];
    if (!canonNs) {
      stats.unknownNs++;
      continue;
    }
    // goodway 用 `.` 当路径分隔符；精确未命中时试「点 → ~>」（嵌套 ns 的叶子）
    let canonKey = key;
    if (typeof canonNs[canonKey] !== 'string') {
      const alt = key.replace(/\./g, NESTED_SEP);
      if (typeof canonNs[alt] === 'string') canonKey = alt;
    }
    const en = canonNs[canonKey];
    if (typeof en !== 'string') {
      stats.unknownKey++;
      continue;
    }
    if (typeof pair[en] === 'string') {
      (values[ns] ||= {})[canonKey] = pair[en];
      stats.aligned++;
    } else {
      stats.misaligned++;
    }
  }
  return { values, stats };
}

/** klarkxy webapp-i18n.json：{ns:{key:zh}}（用通用 fill 展平以兼容深层结构） */
function asLayered(values, name) {
  return { name, values: values || {} };
}

/**
 * @param {object} p
 * @param {object} p.canonical {translation:{ns:{key:en}}, review:{ns:{key:en}}}
 * @param {object} p.opts.mtDisabled 被 --rollback-dict 禁用的机翻层（mt-batch1/mt-batch2）；
 *                    禁用后 fill 不加载（缺文件降级不补全 + 回滚层彻底退出构建，A18）
 */
export function buildWebappDict({ paths, canonical, log, opts = {} }) {
  const assets = assetPaths(paths);
  const mtDisabled = new Set(opts.mtDisabled || []);
  const mtBatch1Off = mtDisabled.has('mt-batch1');
  const loadFillIfEnabled = (kind) =>
    mtBatch1Off ? { present: false, file: null, values: {}, meta: {}, sha256: null, entries: 0 } : loadFill(paths, kind);
  const stats = { layers: {}, rejected: 0, termChanges: 0, goodway: null, fills: {}, corrections: null };

  // ---- translation 层 ----
  const kl = readAssetMap(assets.klarkxyWebapp);
  if (!kl) throw validateError(`缺少 klarkxy webapp 词库：${assets.klarkxyWebapp}`);
  const klFlat = flattenKlarkxy(kl);
  const up = readAssetMap(assets.upstreamTranslation);
  const upFlat = up ? flattenKlarkxy(up) : {};
  const gwDoc = readAssetMap(assets.goodwayMt);
  const gw = gwDoc ? convertGoodwayMt(gwDoc, canonical.translation) : { values: {}, stats: {} };
  stats.goodway = gw.stats;
  // 人工确认译法（DOM 层也在用）：最高优先级，按 EN 原文覆盖社区词库
  const corrections = readAssetMap(assets.upstreamCorrections) || {};

  const merged = mergeLayers([
    asLayered(klFlat, 'klarkxy'),
    asLayered(upFlat, 'upstream'),
    asLayered(gw.values, 'goodway-mt'),
  ]);
  const corrT = applyCorrections(merged, canonical.translation, corrections, { label: 'translation-corrections' });

  // 缺口口径（供 mt-queue）：只算社区词典层，**不含 spark 机翻 fill**。
  // 与 derive-gaps 的 gaps.json 同源；mt-queue 是「待翻清单」，不是「补完后剩余」。
  const vDictT = validateI18nDict(merged, canonical.translation, {
    termNormalize: opts.termNormalize !== false,
    label: 'translation-dictionary',
  });

  // 机翻只补空（缺文件则降级；被 --rollback-dict 禁用的层同样不加载）
  const fillT = loadFillIfEnabled('translation');
  const fillStats = { present: fillT.present, file: fillT.file, entries: fillT.entries, sha256: fillT.sha256 };
  if (fillT.present) {
    const r = fillOnlyEmpty(merged, fillT.values);
    fillStats.added = r.added;
    fillStats.skippedNonempty = r.skipped;
  }
  stats.fills.translation = fillStats;

  const vT = validateI18nDict(merged, canonical.translation, {
    termNormalize: opts.termNormalize !== false,
    label: 'translation',
  });
  stats.rejected += vT.rejected.length;
  stats.termChanges += vT.stats.termChanges.length;
  stats.layers.translation = {
    klarkxy: countEntries(klFlat),
    upstream: countEntries(upFlat),
    goodway: countEntries(gw.values),
    merged: countEntries(merged),
    dictionary: countEntries(vDictT.values),
    validated: countEntries(vT.values),
    rejected: vT.stats.droppedInvalid,
    droppedUnknownKey: vT.stats.droppedUnknownKey,
    byReason: vT.stats.byReason,
  };

  // 复数成对
  const pluralT = checkPluralPairs(vT.values);

  // ---- review 层 ----
  const upRev = readAssetMap(assets.upstreamReview);
  const revFlat = upRev ? flattenKlarkxy(upRev) : {};
  const mergedRev = mergeLayers([asLayered(revFlat, 'upstream-review')]);
  const corrR = applyCorrections(mergedRev, canonical.review, corrections, { label: 'review-corrections' });
  const vDictR = validateI18nDict(mergedRev, canonical.review, { termNormalize: opts.termNormalize !== false, label: 'review-dictionary' });
  const fillR = loadFillIfEnabled('review');
  const fillRStats = { present: fillR.present, file: fillR.file, entries: fillR.entries, sha256: fillR.sha256 };
  if (fillR.present) {
    const r = fillOnlyEmpty(mergedRev, fillR.values);
    fillRStats.added = r.added;
    fillRStats.skippedNonempty = r.skipped;
  }
  stats.fills.review = fillRStats;
  const vR = validateI18nDict(mergedRev, canonical.review, { termNormalize: opts.termNormalize !== false, label: 'review' });
  stats.rejected += vR.rejected.length;
  stats.layers.review = {
    upstream: countEntries(revFlat),
    merged: countEntries(mergedRev),
    dictionary: countEntries(vDictR.values),
    validated: countEntries(vR.values),
    rejected: vR.stats.droppedInvalid,
    droppedUnknownKey: vR.stats.droppedUnknownKey,
    byReason: vR.stats.byReason,
  };
  const pluralR = checkPluralPairs(vR.values);

  // 覆盖率分母：字符串叶子（DESIGN §4.6 的 15,539 / 1,147 口径）
  const totalT = countStringLeaves(canonical.translation);
  const totalR = countStringLeaves(canonical.review);
  const covT = coverage(countEntries(vT.values), totalT);
  const covR = coverage(countEntries(vR.values), totalR);

  // corrections 最高优先级层汇总（覆盖了社区/机翻旧值；跳过项带原因，便于审计）
  stats.corrections = {
    applied: corrT.applied + corrR.applied,
    skipped: corrT.skipped + corrR.skipped,
    byReason: {
      placeholder: (corrT.byReason.placeholder || 0) + (corrR.byReason.placeholder || 0),
      tag: (corrT.byReason.tag || 0) + (corrR.byReason.tag || 0),
      identity: (corrT.byReason.identity || 0) + (corrR.byReason.identity || 0),
      mnemonic: (corrT.byReason.mnemonic || 0) + (corrR.byReason.mnemonic || 0),
    },
    samples: [...(corrT.samples || []), ...(corrR.samples || [])].slice(0, 8),
    translation: corrT,
    review: corrR,
  };

  const report = {
    webapp: {
      coverage: { translation: covT, review: covR },
      layers: stats.layers,
      corrections: stats.corrections,
      goodway: gw.stats,
      fills: stats.fills,
      rejected: stats.rejected,
      termChanges: stats.termChanges,
      plural: { translation: pluralT.report, review: pluralR.report },
      // H8 标点归一审计留痕（计数 + 样例）；H7 丢弃键计数（明细进 dropped-keys.json）
      punct: {
        translation: { normalized: vT.stats.punctNormalized, samples: vT.stats.punctSamples },
        review: { normalized: vR.stats.punctNormalized, samples: vR.stats.punctSamples },
      },
      droppedKeys: {
        translation: vT.stats.droppedUnknownKey,
        review: vR.stats.droppedUnknownKey,
        byReasonSamples: [...(vT.stats.droppedSamples || []), ...(vR.stats.droppedSamples || [])].slice(0, 8),
      },
    },
  };

  log?.info?.('L2/L3 词库构建完成', {
    translation: `${covT.translated}/${covT.total} (${(covT.ratio * 100).toFixed(1)}%)`,
    review: `${covR.translated}/${covR.total}`,
    fills: { translation: fillT.present ? fillT.entries : 'absent', review: fillR.present ? fillR.entries : 'absent' },
  });

  return {
    translation: pluralT.fixed,
    review: pluralR.fixed,
    // mt-queue 用的缺口口径：社区词典层（klarkxy > upstream > goodway），排除 fill
    dictionary: { translation: vDictT.values, review: vDictR.values },
    report,
    rejected: [...vT.rejected, ...vR.rejected],
    dictHash: stableDictHash({ translation: pluralT.fixed, review: pluralR.fixed }),
    pluralHalfPairs: [...pluralT.halfPairs.map((h) => ({ ...h, ns: h.ns, kind: 'translation' })), ...pluralR.halfPairs],
    // H7：unknown-key 丢弃按命名空间的完整清单（写 dict/dropped-keys.json 用）
    dropped: {
      translation: vT.stats.droppedByNs || {},
      review: vR.stats.droppedByNs || {},
      samples: {
        translation: vT.stats.droppedSamples || [],
        review: vR.stats.droppedSamples || [],
      },
      counts: { translation: vT.stats.droppedUnknownKey, review: vR.stats.droppedUnknownKey },
    },
  };
}

/** 两层结构归一：{ns:{key:zh}} 或更深嵌套 → {ns:{key:zh}}（嵌套路径用 `~>` 连接） */
export function flattenKlarkxy(doc) {
  const out = {};
  for (const [ns, node] of Object.entries(doc || {})) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    for (const leaf of flattenStringLeaves(node)) (out[ns] ||= {})[leaf.key] = leaf.value;
  }
  return out;
}

/** 把构建产物落盘（确定性：键排序） */
export function writeDictProducts(paths, { translation, review, report, reportName = 'report.json' }) {
  const w = (name, data) => {
    const f = path.join(paths.dictDir, name);
    writeFileAtomicSync(f, JSON.stringify(data, null, 0) + '\n');
    return f;
  };
  const files = {
    translation: w('webapp.translation.json', translation),
    review: w('webapp.review.json', review),
  };
  if (report) files.report = w(reportName, report);
  return files;
}

export function loadBuiltDict(paths, name) {
  const f = path.join(paths.dictDir, name);
  if (!exists(f)) return null;
  return readJsonIfExists(f);
}
