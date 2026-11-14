// 词典加载：正式词典、机翻 fill（容忍缺文件 → 降级为不补全）、资产读取、合并优先级。
// 优先级（DESIGN §4.2 / §4.7.4）：
//   i18next  klarkxy > upstream > goodway-MT > spark-MT（只补空）
//   语言包   pack 官方 > klarkxy 全模块 > spark-MT（只补空）
import path from 'node:path';
import { createHash } from 'node:crypto';
import { exists, readJsonIfExists, sha256FileSync } from './fsx.mjs';
import { FILL_ALIASES } from './consts.mjs';
import { normalizeDomKey, placeholdersMatch, tagsMatch, mnemonicCount } from './util.mjs';

/* --------------------------- 嵌套键（E1） --------------------------- */

/**
 * 嵌套路径分隔符。**不能用 '.'**：现有词库里存在含点号的真实键
 * （`securityRedTeaming::models.default` 等），用点会把扁平键误判成嵌套路径。
 * 全库实测无键含 `~>`（en-catalog / en-review-catalog / fills / 三份社区词典）。
 */
export const NESTED_SEP = '~>';

/**
 * 递归取字符串叶子：{a:{b:{c:"x"}}} → [{key:"a~>b~>c", value:"x"}]。
 * 数组与非对象/非字符串值一律不产出（数组在 i18next 目录里是值，不是命名空间）。
 */
export function flattenStringLeaves(node, { sep = NESTED_SEP } = {}) {
  const out = [];
  const walk = (obj, path) => {
    for (const [k, v] of Object.entries(obj)) {
      const key = path ? `${path}${sep}${k}` : k;
      if (typeof v === 'string') out.push({ key, value: v });
      else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key);
    }
  };
  if (node && typeof node === 'object' && !Array.isArray(node)) walk(node, '');
  return out;
}

/** 目录 {ns:{key:en}} → 展平 {ns:{flatKey:en}}（嵌套 ns 的路径用 `~>` 连接） */
export function flattenCatalog(catalog, opts) {
  const out = {};
  for (const [ns, node] of Object.entries(catalog || {})) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const leaves = flattenStringLeaves(node, opts);
    if (!leaves.length) continue;
    out[ns] ||= {};
    for (const { key, value } of leaves) out[ns][key] = value;
  }
  return out;
}

/**
 * 展平键展开回嵌套对象：`a~>b` → {a:{b:…}}；不含分隔符的键原样扁平。
 * 同一 ns 下扁平键与嵌套键可共存（`botOverview.search~>placeholder` + 其它扁平键）。
 * 无法表达的组合（某段既已是字符串又要当对象，或末段已是对象）保留原扁平键并计入
 * conflicts —— 宁可留一条 i18next 解析不到的键，也不静默丢译文。
 * @returns {{value:object, conflicts:string[]}}
 */
export function expandNestedKeys(node, { sep = NESTED_SEP } = {}) {
  const out = {};
  const conflicts = [];
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const [key, val] of Object.entries(node || {})) {
    if (!key.includes(sep)) {
      // 扁平键：若已被先前的嵌套路径占用为对象，则冲突（保留嵌套结构）
      if (isObj(out[key])) {
        conflicts.push(key);
        continue;
      }
      out[key] = val;
      continue;
    }
    const parts = key.split(sep);
    if (parts.some((p) => p === '')) {
      conflicts.push(key);
      out[key] = val;
      continue;
    }
    let cur = out;
    let ok = true;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (!Object.hasOwn(cur, p)) cur[p] = {};
      else if (!isObj(cur[p])) {
        ok = false;
        break;
      }
      cur = cur[p];
    }
    const last = parts[parts.length - 1];
    if (ok && isObj(cur[last])) ok = false;
    if (!ok) {
      conflicts.push(key);
      out[key] = val;
      continue;
    }
    cur[last] = val;
  }
  return { value: out, conflicts };
}

/* --------------------- corrections 最高优先级覆盖 --------------------- */

/**
 * 把 `staging/upstream/translations/corrections.json`（扁平 `{EN: zh}`，人工确认译法）
 * 覆盖到已合并的词库上：按 canonical 展平后的 EN 原文命中，命中即覆盖（新增或改值），
 * 未命中不影响。corrections 的优先级高于 klarkxy/upstream/goodway/pack/机翻。
 *
 * 安全门：占位符多重集与标签签名必须与 EN 一致，否则跳过（进 stats.samples），
 * 避免「术语替换脚本把 <playbooksLink> 改成 <剧本Link>」这类会破坏渲染的修正生效。
 *
 * @param {object} target {ns:{key:zh}}（会被就地修改）
 * @param {object} canonical {ns:{key:en}}（可含嵌套对象）
 * @param {object} corrections {EN: zh}
 * @returns {{applied:number,skipped:number,byReason:object,samples:Array}}
 */
export function applyCorrections(target, canonical, corrections, { label = 'corrections', kind = 'i18next' } = {}) {
  const stats = { layer: label, applied: 0, skipped: 0, byReason: { placeholder: 0, tag: 0, identity: 0, mnemonic: 0 }, samples: [] };
  if (!corrections || typeof corrections !== 'object') return stats;
  const flat = flattenCatalog(canonical);
  for (const [ns, node] of Object.entries(flat)) {
    for (const [key, en] of Object.entries(node || {})) {
      const zh = corrections[en];
      if (typeof zh !== 'string' || zh.trim() === '') continue;
      let reason = null;
      if (zh.trim() === en.trim()) reason = 'identity';
      else if (!placeholdersMatch(en, zh)) reason = 'placeholder';
      else if (!tagsMatch(en, zh)) reason = 'tag';
      else if (kind === 'nls' && mnemonicCount(zh) < mnemonicCount(en)) reason = 'mnemonic';
      if (reason) {
        stats.skipped++;
        stats.byReason[reason] = (stats.byReason[reason] || 0) + 1;
        if (stats.samples.length < 8) stats.samples.push({ ns, key, en: en.slice(0, 120), zh: zh.slice(0, 120), reason });
        continue;
      }
      (target[ns] ||= {})[key] = zh;
      stats.applied++;
    }
  }
  return stats;
}

/* ------------------------------ fill 读取 ------------------------------ */

/**
 * 把任意深度的 fill 文档扁平化成 { ns: { key: zh } }，并抽取元数据。
 * 支持三种形态：
 *   1) { ns: { key: "中文" } }
 *   2) { ns: { key: { zh, provenance, batch, srcHash } } }
 *   3) 更深嵌套（剩余路径用 `~>` 连接，与目录展平口径一致）
 */
export function flattenFillDoc(doc) {
  const values = {};
  const meta = {};
  const walk = (node, nsPath, keyPath) => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      const ns = nsPath === null ? k : nsPath;
      const key = nsPath === null ? null : keyPath === null ? k : `${keyPath}${NESTED_SEP}${k}`;
      if (typeof v === 'string') {
        if (ns === null) continue;
        (values[ns] ||= {})[key] = v;
      } else if (v && typeof v === 'object') {
        if (typeof v.zh === 'string') {
          if (ns === null) continue;
          (values[ns] ||= {})[key] = v.zh;
          (meta[ns] ||= {})[key] = {
            provenance: v.provenance || null,
            batch: v.batch ?? null,
            class: v.class ?? null,
            srcHash: v.srcHash || null,
          };
        } else {
          walk(v, ns, key);
        }
      }
    }
  };
  walk(doc, null, null);
  return { values, meta };
}

function firstExisting(dir, names) {
  for (const n of names) {
    const f = path.join(dir, n);
    if (exists(f)) return f;
  }
  return null;
}

/**
 * 读取某一类 fill；缺文件时返回 {present:false}，调用方降级为“不补全”。
 * 显式路径（--fill-*）优先。
 */
export function loadFill(paths, kind, { explicit } = {}) {
  const names = FILL_ALIASES[kind] || [];
  let file = null;
  if (explicit && exists(explicit)) file = explicit;
  else if (paths.fills?.[kind] && exists(paths.fills[kind])) file = paths.fills[kind];
  else file = firstExisting(paths.dictDir, names);

  if (!file) return { present: false, file: null, values: {}, meta: {}, sha256: null, entries: 0 };
  const doc = readJsonIfExists(file);
  const { values, meta } = flattenFillDoc(doc);
  let entries = 0;
  for (const ns of Object.keys(values)) entries += Object.keys(values[ns]).length;
  return { present: true, file, values, meta, sha256: sha256FileSync(file), entries };
}

/** dict-manifest.json：核对 fill 文件是否被手改（DESIGN §4.7.3） */
export function loadDictManifest(paths) {
  const f = path.join(paths.dictDir, 'dict-manifest.json');
  if (!exists(f)) return null;
  try {
    return readJsonIfExists(f);
  } catch {
    return { __corrupt: true };
  }
}

export function verifyFillAgainstManifest(paths, manifest, fill) {
  if (!fill?.present || !manifest || manifest.__corrupt) return { checked: false, ok: true };
  const fileBase = path.basename(fill.file);
  const rec =
    manifest.files?.[fileBase] ||
    manifest[fileBase] ||
    (Array.isArray(manifest.files) ? manifest.files.find((x) => x?.name === fileBase) : null);
  if (!rec) return { checked: false, ok: true, reason: 'not-recorded' };
  const expected = rec.sha256 || rec.hash || null;
  if (!expected) return { checked: false, ok: true, reason: 'no-hash' };
  return { checked: true, ok: expected === fill.sha256, expected, actual: fill.sha256, file: fileBase };
}

/* ------------------------------ 资产读取 ------------------------------ */

export function assetPaths(paths) {
  const root = paths.repoRoot;
  return {
    klarkxyWebapp: path.join(root, 'staging/klarkxy/assets/webapp-i18n.json'),
    klarkxyMainI18n: path.join(root, 'staging/klarkxy/translations/main.i18n.json'),
    klarkxyUiDict: path.join(root, 'staging/klarkxy/assets/ui-dict.json'),
    upstreamTranslation: path.join(root, 'staging/upstream/translations/catalogs/zh.translation.json'),
    upstreamReview: path.join(root, 'staging/upstream/translations/catalogs/zh.review.json'),
    upstreamDomDict: path.join(root, 'staging/upstream/translations/catalogs/dom-dict.json'),
    upstreamCorrections: path.join(root, 'staging/upstream/translations/corrections.json'),
    goodwayMt: path.join(root, 'staging/goodway/data/i18n.mt.json'),
    goodwayMenubar: path.join(root, 'staging/goodway/data/nls/z-desktop-shell-menu-reviewed.json'),
    goodwayNlsDir: path.join(root, 'staging/goodway/data/nls'),
    goodwayWebReviewed: path.join(root, 'staging/goodway/data/web-reviewed.zh.json'),
    goodwayWebSettings: path.join(root, 'staging/goodway/data/web-settings.zh.json'),
    goodwayWebShortcuts: path.join(root, 'staging/goodway/data/web-shortcuts.zh.json'),
    // B5：goodway 还有一批未接入的 en→zh 源（设置页静态文案的主要缺口）
    goodwaySettingsDisplay: path.join(root, 'staging/goodway/data/settings-display.zh.json'),
    goodwayDisplay: path.join(root, 'staging/goodway/data/display.zh.json'),
    goodwayPartsDir: path.join(root, 'staging/goodway/data'),
    goodwayGlossary: path.join(root, 'staging/goodway/data/glossary.json'),
  };
}

export function readAssetMap(file) {
  if (!exists(file)) return null;
  return readJsonIfExists(file);
}

/* --------------------------- 合并与只补空 --------------------------- */

/**
 * 扁平词典（{en: zh}）逐层合并：先到先得（layers 从高到低），只收字符串。
 * mergeLayers 是 ns 感知的（{ns:{key:zh}}），不能用于 DOM 层的扁平词典 —— 那会把
 * 每个 en 键当 ns、把字符串值当非对象全部跳过（union=0 的根因）。
 * @param {Array<{name:string, values:object}>} layers 从高到低
 */
export function mergeFlatLayers(layers) {
  const out = {};
  const origin = {};
  for (const layer of layers) {
    if (!layer?.values) continue;
    for (const [k, v] of Object.entries(layer.values)) {
      if (typeof v !== 'string') continue;
      if (Object.hasOwn(out, k)) continue;
      out[k] = v;
      origin[k] = layer.name;
    }
  }
  return { values: out, origin };
}

/**
 * 把 goodway 那批“扁平 / 一层嵌套”的 en→zh 源拍平成 `{en: zh}`（B5）。
 * - 扁平文件（`settings-display.zh.json`、`a.json`~`e.json`）原样收字符串；
 * - 嵌套文件（`display.zh.json`：`{nav:{en:zh}, mode:{…}, menu:{…}}`）递归取字符串叶子，
 *   键仍是英文原文（DOM 层按文本节点精确/模板匹配）；
 * - 数组（`model-descriptions` 的 names/descriptions）跳过 —— 那不是 en→zh 映射。
 * - **key 归一化（P2-8）**：`"Continue "` 这类带尾随空格的键在运行时 `tr(t.trim())`
 *   永远匹配不到；这里用 normalizeDomKey（trim + 弯引号/省略号统一），与注入的运行时
 *   同一规则。归一后撞键按“先到先得”处理，冲突计入 duplicates。
 * 同名键先到先得（调用方按优先级顺序传入，不能反转）。
 * @param {Array<object|null|undefined>} docs
 * @returns {{values:Record<string,string>, duplicates:number}}
 */
export function flattenFlatSources(docs) {
  const out = {};
  let duplicates = 0;
  const walk = (node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        const key = normalizeDomKey(k);
        if (Object.hasOwn(out, key)) {
          if (out[key] !== v) duplicates++;
          continue;
        }
        out[key] = v;
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        walk(v);
      }
    }
  };
  for (const d of docs) walk(d);
  return { values: out, duplicates };
}

/**
 * 逐层浅合并：低优先级层不得覆盖高优先级层；同层同名 ns 内也按 key 合并。
 * @param {Array<{name:string, values:object}>} layers 从高到低
 */
export function mergeLayers(layers, { stats } = {}) {
  const out = {};
  const origin = {};
  for (const layer of layers) {
    if (!layer?.values) continue;
    for (const ns of Object.keys(layer.values)) {
      const src = layer.values[ns];
      if (!src || typeof src !== 'object') continue;
      out[ns] ||= {};
      for (const key of Object.keys(src)) {
        if (Object.hasOwn(out[ns], key)) {
          if (stats) stats.conflicts = (stats.conflicts || 0) + 1;
          continue;
        }
        out[ns][key] = src[key];
        if (origin) (origin[ns] ||= {})[key] = layer.name;
      }
    }
  }
  return stats ? { values: out, origin } : out;
}

/** 只补空：目标已有非空中文时跳过并计数（机翻层永远不能覆盖） */
export function fillOnlyEmpty(target, fillValues, { stats } = {}) {
  let added = 0;
  let skipped = 0;
  for (const ns of Object.keys(fillValues || {})) {
    const src = fillValues[ns];
    if (!src || typeof src !== 'object') continue;
    for (const key of Object.keys(src)) {
      const cur = target?.[ns]?.[key];
      if (typeof cur === 'string' && cur.trim() !== '') {
        skipped++;
        if (stats) stats.skippedNonempty = (stats.skippedNonempty || 0) + 1;
        continue;
      }
      (target[ns] ||= {})[key] = src[key];
      added++;
    }
  }
  if (stats) stats.added = (stats.added || 0) + added;
  return { added, skipped };
}

export function countEntries(dict) {
  let n = 0;
  for (const v of Object.values(dict || {})) {
    if (typeof v === 'string') n++;
    else if (v && typeof v === 'object') n += Object.keys(v).length;
  }
  return n;
}

/** 统计“字符串叶子”数（i18next 目录 15,539 的口径；嵌套命名空间递归计数） */
export function countStringLeaves(catalog) {
  let n = 0;
  for (const node of Object.values(catalog || {})) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    n += flattenStringLeaves(node).length;
  }
  return n;
}

export function stableDictHash(dict) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = sort(v[k]);
      return o;
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(sort(dict))).digest('hex');
}
