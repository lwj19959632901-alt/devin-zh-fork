// T05：L1 NLS 词库（Devin 361 键 + 全 1,786 模块补缺）+ 语言包 spark 机翻（A/B 两桶）。
// 口径：语言包“缺” = pack 没有该键的字符串条目（DESIGN §4.7.2），不按“值是否中文”判断。
import path from 'node:path';
import { exists, readJsonIfExists, writeFileAtomicSync, sha256FileSync } from './fsx.mjs';
import { assetPaths, loadFill, fillOnlyEmpty, countEntries, readAssetMap, applyCorrections } from './dict.mjs';
import { validateNlsDict, coverage } from './validate.mjs';
import { validateError } from './errors.mjs';
import { loadNlsKeys, loadNlsMetadata } from './catalog.mjs';
import { normalizeMnemonics } from './util.mjs';

const SUFFIXES = Object.freeze({ '_one': 1 });

/** 读语言包 contents（保留未知顶层键在调用方处理） */
export function loadPackContents(packMain) {
  const doc = readJsonIfExists(packMain);
  if (!doc || typeof doc !== 'object') throw validateError(`语言包不可解析：${packMain}`);
  if (!doc.contents || typeof doc.contents !== 'object') throw validateError('语言包缺少 contents 对象');
  return doc;
}

function hasPackKey(contents, mod, key) {
  const node = contents[mod];
  if (!node || !Object.hasOwn(node, key)) return false;
  const v = node[key];
  return typeof v === 'string' && v.trim() !== '';
}

/** 从已归一的 metadata（{module:{key:en}}）建索引（限制在需要的模块集合） */
export function buildEnIndex(metadata, modules) {
  const idx = {};
  for (const mod of modules) {
    const node = metadata?.[mod];
    if (node && Object.keys(node).length) idx[mod] = node;
  }
  return idx;
}

/**
 * 构建 NLS 词典。
 * @param {object} p
 * @param {object} p.canonicalEn {module:{key:en}}（全部 2,190 模块）
 * @param {object} p.packDoc 官方语言包（还原后的 .en-backup 或当前）
 * @param {object} p.opts.mtDisabled 被 --rollback-dict 禁用的机翻层；禁用后 langpack fill 不加载（A18）
 */
export function buildNlsDict({ paths, canonicalEn, packDoc, log, opts = {} }) {
  const assets = assetPaths(paths);
  const mtDisabled = new Set(opts.mtDisabled || []);
  const mtOff = mtDisabled.has('mt-batch1') || mtDisabled.has('mt-batch2');
  const ABSENT_FILL = { present: false, file: null, values: {}, meta: {}, sha256: null, entries: 0 };
  const contents = packDoc.contents;
  const overrides = readAssetMap(path.join(paths.dictDir, 'nls.overrides.json')) || {};
  const kl = readAssetMap(assets.klarkxyMainI18n);
  const klContents = kl?.contents || (kl && !kl.contents ? kl : null);
  if (!klContents) throw validateError(`klarkxy main.i18n.json 缺少 contents：${assets.klarkxyMainI18n}`);
  const menubar = readAssetMap(assets.goodwayMenubar) || {};
  const corrections = readAssetMap(assets.upstreamCorrections) || {};

  const keysIndex = loadNlsKeys(paths);
  const devinModules = new Set();
  const metadata = loadNlsMetadata(paths);
  for (const mod of Object.keys(metadata || {})) {
    if (/devin|windsurf/i.test(mod)) devinModules.add(mod);
  }

  const status = {
    devin: { modules: devinModules.size, keys: 0, fromOverrides: 0, fromCorrections: 0, fromKlarkxy: 0, fromMenubar: 0, fromFill: 0, total: 0 },
    menubar: { keys: 0, covered: 0 },
    pack: { modules: Object.keys(contents).length, keys: 0 },
    buckets: { A: 0, B: 0, klA: 0, klB: 0, fillA: 0, fillB: 0 },
    rejected: 0,
    normalizedMnemonics: 0,
  };

  // ---------- Devin 模块词典 ----------
  const rawDevin = {};
  for (const mod of devinModules) {
    const en = canonicalEn[mod];
    if (!en) continue;
    for (const key of Object.keys(en)) {
      status.devin.keys++;
      const enText = en[key];
      const ov = overrides?.modules?.[mod]?.[key] ?? overrides?.byEnglish?.[enText];
      const cf = corrections[enText];
      const kv = klContents?.[mod]?.[key];
      const mb = menubar[enText];
      const pick = ov ?? cf ?? kv ?? mb ?? null;
      if (typeof pick !== 'string') continue;
      if (ov) status.devin.fromOverrides++;
      else if (cf) status.devin.fromCorrections++;
      else if (kv) status.devin.fromKlarkxy++;
      else if (mb) status.devin.fromMenubar++;
      (rawDevin[mod] ||= {})[key] = pick;
    }
  }

  // 助记符自动归一（在 validate 中做）；先做语言包机翻补空（只对 Devin 模块）
  const fillPack = mtOff ? ABSENT_FILL : loadFill(paths, 'langpack');
  const fillPackB2 = opts.mtBatch2 && !mtDisabled.has('mt-batch2') ? loadFill(paths, 'langpackBatch2') : { present: false, values: {}, entries: 0, sha256: null };
  const fillValues = {};
  for (const src of [fillPack, fillPackB2]) {
    if (!src.present) continue;
    for (const mod of Object.keys(src.values)) {
      for (const key of Object.keys(src.values[mod])) {
        if (devinModules.has(mod) && !(rawDevin[mod] && rawDevin[mod][key])) {
          (fillValues[mod] ||= {})[key] = src.values[mod][key];
          status.devin.fromFill++;
        }
      }
    }
  }
  for (const mod of Object.keys(fillValues)) {
    for (const key of Object.keys(fillValues[mod])) (rawDevin[mod] ||= {})[key] = fillValues[mod][key];
  }

  const vDevin = validateNlsDict(rawDevin, canonicalEn, { termNormalize: opts.termNormalize !== false, label: 'nls-devin' });
  status.rejected += vDevin.rejected.length;
  status.normalizedMnemonics = vDevin.stats.normalizedMnemonics;
  status.devin.total = countEntries(vDevin.values);

  // 顶栏 55 键单独计数（模块 desktopShellMenubar）
  const menubarMod = Object.keys(canonicalEn).find((m) => /desktopShellMenubar/.test(m));
  if (menubarMod) {
    const en = canonicalEn[menubarMod];
    status.menubar.keys = Object.keys(en).length;
    status.menubar.covered = Object.keys(vDevin.values[menubarMod] || {}).length;
  }

  // ---------- 语言包补缺（全模块，pack 优先、只补缺） ----------
  const packMerge = {};
  for (const [mod, node] of Object.entries(klContents)) {
    if (!node || typeof node !== 'object') continue;
    for (const [key, zh] of Object.entries(node)) {
      if (typeof zh !== 'string') continue;
      if (hasPackKey(contents, mod, key)) continue; // pack 官方优先
      (packMerge[mod] ||= {})[key] = zh;
    }
  }

  // A/B 桶统计：pack 有模块缺键 = A；pack 无模块 = B
  for (const { module: mod, key } of keysIndex.flat) {
    status.pack.keys++;
    if (!contents[mod]) {
      status.buckets.B++;
      if (klContents?.[mod]?.[key]) status.buckets.klB++;
      if (packMerge[mod]?.[key]) status.buckets.fillB++;
    } else if (!hasPackKey(contents, mod, key)) {
      status.buckets.A++;
      if (klContents?.[mod]?.[key]) status.buckets.klA++;
      if (packMerge[mod]?.[key]) status.buckets.fillA++;
    }
  }

  // packMerge 校验（以 metadata 英文为源；未登记的模块不写）
  const vPack = validateNlsDict(packMerge, canonicalEn, { termNormalize: opts.termNormalize !== false, label: 'nls-pack' });
  status.rejected += vPack.rejected.length;
  status.packMerge = countEntries(vPack.values);

  // 机翻补空（在 pack+klarkxy 之后，逐键断言为空）
  const mergeWithFill = JSON.parse(JSON.stringify(vPack.values));
  const fillStats = { present: fillPack.present, file: fillPack.file, entries: fillPack.entries, sha256: fillPack.sha256, batch2: fillPackB2.present ? fillPackB2.sha256 : null };
  if (fillPack.present || fillPackB2.present) {
    const combined = {};
    for (const src of [fillPack, fillPackB2]) {
      if (!src.present) continue;
      for (const mod of Object.keys(src.values)) {
        for (const key of Object.keys(src.values[mod])) {
          if (hasPackKey(contents, mod, key)) continue;
          if (mergeWithFill[mod]?.[key]) continue;
          (combined[mod] ||= {})[key] = src.values[mod][key];
        }
      }
    }
    const r = fillOnlyEmpty(mergeWithFill, combined);
    fillStats.added = r.added;
    fillStats.skippedNonempty = r.skipped;
  }
  status.fills = fillStats;

  // 机翻层校验（同样质量门）
  const mtOnly = {};
  for (const mod of Object.keys(mergeWithFill)) {
    for (const key of Object.keys(mergeWithFill[mod])) {
      if (!vPack.values[mod]?.[key] && !hasPackKey(contents, mod, key)) (mtOnly[mod] ||= {})[key] = mergeWithFill[mod][key];
    }
  }
  const vMt = validateNlsDict(mtOnly, canonicalEn, { termNormalize: opts.termNormalize !== false, isMt: true, label: 'nls-mt' });
  status.rejected += vMt.rejected.length;

  // 用校验后的机翻值替换（不合格的丢弃，保留英文）
  for (const mod of Object.keys(mtOnly)) {
    for (const key of Object.keys(mtOnly[mod])) {
      if (vMt.values[mod]?.[key]) mergeWithFill[mod][key] = vMt.values[mod][key];
      else delete mergeWithFill[mod][key];
    }
    if (!Object.keys(mergeWithFill[mod] || {}).length) delete mergeWithFill[mod];
  }

  // corrections 最高优先级：按 EN 原文覆盖 pack/klarkxy/机翻（stageLanguagePack 用
  // packMerge 以 onlyEmpty:false 落盘，所以能把官方 pack 的旧译法也改掉）
  const corrStats = applyCorrections(mergeWithFill, canonicalEn, corrections, { label: 'nls-corrections', kind: 'nls' });
  status.corrections = corrStats;

  const totalNls = keysIndex.count;
  const packZh = countPackZh(contents);
  const report = {
    nls: {
      totalKeys: totalNls,
      packZh,
      devin: status.devin,
      menubar: status.menubar,
      buckets: status.buckets,
      corrections: corrStats,
      packMergeModules: Object.keys(vPack.values).length,
      packMergeKeys: countEntries(vPack.values),
      mtAdded: vMt.stats.kept,
      fills: status.fills,
      rejected: status.rejected,
      normalizedMnemonics: status.normalizedMnemonics,
      expectedPackZhAfterMerge: packZh + countEntries(vPack.values),
      // H8 标点归一审计留痕（计数 + 样例）；H7 丢弃键计数（明细进 dropped-keys.json）
      punct: {
        devin: { normalized: vDevin.stats.punctNormalized, samples: vDevin.stats.punctSamples },
        pack: { normalized: vPack.stats.punctNormalized, samples: vPack.stats.punctSamples },
        mt: { normalized: vMt.stats.punctNormalized, samples: vMt.stats.punctSamples },
      },
      droppedKeys: {
        devin: vDevin.stats.droppedUnknownKey,
        pack: vPack.stats.droppedUnknownKey,
        mt: vMt.stats.droppedUnknownKey,
        byReasonSamples: [
          ...(vDevin.stats.droppedSamples || []),
          ...(vPack.stats.droppedSamples || []),
          ...(vMt.stats.droppedSamples || []),
        ].slice(0, 8),
      },
    },
  };

  log?.info?.('L1 NLS 词库构建完成', {
    devinKeys: `${status.devin.total}/${status.devin.keys}`,
    menubar: `${status.menubar.covered}/${status.menubar.keys}`,
    packMerge: countEntries(vPack.values),
    MT: vMt.stats.kept,
    buckets: status.buckets,
  });

  return {
    devin: vDevin.values,
    // 语言包成品（klarkxy + 机翻 fill）：写 nls.pack-fill.json / stageLanguagePack 用
    packMerge: mergeWithFill,
    // 缺口口径（只含 klarkxy 字典层，不含机翻）：mt-queue 用，与 gaps.json 同源
    packDict: vPack.values,
    mtOnly: vMt.values,
    report,
    rejected: [...vDevin.rejected, ...vPack.rejected, ...vMt.rejected],
    keysIndex,
    canonicalEn,
    // H7：unknown-key 丢弃按模块的完整清单（写 dict/dropped-keys.json 用）
    dropped: {
      devin: vDevin.stats.droppedByModule || {},
      pack: vPack.stats.droppedByModule || {},
      mt: vMt.stats.droppedByModule || {},
      samples: {
        devin: vDevin.stats.droppedSamples || [],
        pack: vPack.stats.droppedSamples || [],
        mt: vMt.stats.droppedSamples || [],
      },
      counts: { devin: vDevin.stats.droppedUnknownKey, pack: vPack.stats.droppedUnknownKey, mt: vMt.stats.droppedUnknownKey },
    },
  };
}

function countPackZh(contents) {
  let n = 0;
  for (const node of Object.values(contents || {})) {
    if (!node || typeof node !== 'object') continue;
    for (const v of Object.values(node)) if (typeof v === 'string' && /[\u4e00-\u9fff]/.test(v)) n++;
  }
  return n;
}

/** 把 Devin 词典写进 nls.messages.json 的索引映射（module+key → 下标） */
export function buildNlsIndexMap(keysIndex) {
  const map = new Map();
  for (const { module, key, index } of keysIndex.flat) map.set(`${module}\u0000${key}`, index);
  return map;
}

export function writeNlsProducts(paths, { devin, packMerge, report }) {
  const w = (name, data) => {
    const f = path.join(paths.dictDir, name);
    writeFileAtomicSync(f, JSON.stringify(data, null, 0) + '\n');
    return f;
  };
  return {
    devin: w('nls.devin.json', devin),
    packMerge: w('nls.pack-fill.json', packMerge),
    report,
  };
}

/** 语言包官方内容哈希（用于 state.pack.contentHash） */
export function packContentHash(packMain) {
  return sha256FileSync(packMain);
}
