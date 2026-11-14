// 校验器（T07）：占位符 / 标签 / 助记符 / 术语 / 源键审计 / 复数成对 / 机翻质量门。
// 关键约束：CJK 检测只用于源键（§4.4），value 中文是期望。
import {
  isAcceptableValue,
  isIdentity,
  hasForbiddenTargets,
  placeholdersMatch,
  tagsMatch,
  normalizeMnemonics,
  mnemonicCount,
  normalizeTerms,
  exceedsLengthLimit,
  looksLikeModelNoise,
  isAsciiSourceKey,
  hasTypographicPunct,
  normalizePunctuation,
  punctChanges,
  brandMismatch,
} from './util.mjs';
import { flattenCatalog } from './dict.mjs';

/**
 * 单条校验。
 * @param {object} p
 * @param {string} p.en 英文源
 * @param {string} p.zh 译文
 * @param {'i18next'|'nls'|'dom'|'mt'} p.kind
 * @param {boolean} p.termNormalize 是否做术语归一
 * @param {boolean} p.isMt 是否套用机翻专属质量门
 */
export function validateEntry({ en, zh, kind = 'i18next', termNormalize = true, isMt = false }) {
  if (typeof zh !== 'string') return { ok: false, reason: 'not-string' };
  const raw = zh;
  if (raw.trim() === '') return { ok: false, reason: 'empty' };
  if (!isAcceptableValue(raw)) return { ok: false, reason: 'not-translated' };
  if (isIdentity(en, raw)) return { ok: false, reason: 'identity' };
  // H9 品牌 lint：英文含 Devin 而译文换成 VS Code/Windsurf/Cursor → 拒收（进 rejected.jsonl）
  if (brandMismatch(en, raw)) return { ok: false, reason: 'brand-mismatch' };
  const forb = hasForbiddenTargets(raw);
  if (forb.bad) return { ok: false, reason: forb.reason };

  let value = raw;
  let normalized = null;
  // H8 标点归一：U+2018/2019/201C/201D/2013/2014 归一化后匹配；归一动作留痕（不改写译文）
  const punctAudit = hasTypographicPunct(en) || hasTypographicPunct(value) ? punctChanges(en, value) : null;
  const enN2 = punctAudit ? normalizePunctuation(en) : en;
  const zhN2 = punctAudit ? normalizePunctuation(value) : value;
  if (kind === 'nls') {
    const fixed = normalizeMnemonics(enN2, zhN2);
    if (fixed) {
      value = fixed;
      normalized = 'mnemonic';
    }
    const enN = mnemonicCount(enN2);
    const zhN = mnemonicCount(value);
    if (enN !== zhN) return { ok: false, reason: `mnemonic(${enN}/${zhN})` };
  }

  if (!placeholdersMatch(enN2, value)) return { ok: false, reason: 'placeholder' };
  if (!tagsMatch(enN2, value)) return { ok: false, reason: 'tag' };

  let termChanges = [];
  if (termNormalize) {
    const r = normalizeTerms(en, value);
    value = r.zh;
    termChanges = r.changes;
  }

  if (isMt) {
    if (looksLikeModelNoise(value)) return { ok: false, reason: 'model-noise' };
    if (exceedsLengthLimit(en, value)) return { ok: false, reason: 'too-long' };
    if (hasUntranslatedIdentifier(en, value)) return { ok: false, reason: 'identifier-touched' };
  }

  return { ok: true, zh: value, reason: null, normalized, termChanges, punctAudit };
}

/** 代码标识符/URL/快捷键/路径/环境变量不得被翻译（DESIGN §4.7.5-4） */
export function hasUntranslatedIdentifier(en, zh) {
  const patterns = [
    /https?:\/\/[^\s"'<>]+/g,
    /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){2,}\b/g, // foo.bar.baz
    /\b[A-Za-z0-9_]+_[A-Za-z0-9_]+\b/g, // snake_case
    /\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, // camelCase
    /\b(?:Ctrl|Cmd|Alt|Shift|Meta)(?:\+(?:Ctrl|Cmd|Alt|Shift|[A-Z0-9]|F\d{1,2}))+\b/g,
    /\$\{?[A-Z_][A-Z0-9_]*\}?/g, // 环境变量
    /(?:^|\s)--[a-z][a-z0-9-]*/g, // CLI 参数
    /(?:[A-Za-z]:\\|\/)(?:[^\s"'<>]*[\\/])+[^\s"'<>]*/g, // 路径
  ];
  for (const re of patterns) {
    const hits = [...en.matchAll(re)].map((m) => m[0]);
    for (const h of hits) {
      const t = h.trim();
      if (t.length < 3) continue;
      if (!zh.includes(t)) return true;
    }
  }
  return false;
}

/**
 * 对整份 i18next 词典做校验：只保留 canonical 中存在的键；丢弃非法条目。
 * H7：unknown-key 丢弃按命名空间出清单（droppedByNs）并抽样（droppedSamples）。
 * H8：标点归一留痕（punctNormalized 计数 + punctSamples）。
 * @param {object} dict {ns:{key:zh}}（嵌套命名空间的键用 `~>` 展平）
 * @param {object} canonical {ns:{key:en}}（可以是嵌套对象；内部统一展平后比对）
 */
export function validateI18nDict(dict, canonical, { termNormalize = true, isMt = false, label = 'i18next' } = {}) {
  const out = {};
  const rejected = [];
  const canon = flattenCatalog(canonical);
  const stats = {
    input: 0,
    kept: 0,
    droppedUnknownKey: 0,
    droppedInvalid: 0,
    byReason: {},
    termChanges: [],
    droppedByNs: {},
    droppedSamples: [],
    punctNormalized: 0,
    punctSamples: [],
  };
  for (const ns of Object.keys(dict || {})) {
    const node = dict[ns];
    if (!node || typeof node !== 'object') continue;
    const canonNs = canon[ns];
    for (const key of Object.keys(node)) {
      stats.input++;
      const zh = node[key];
      if (!canonNs || typeof canonNs[key] !== 'string') {
        stats.droppedUnknownKey++;
        (stats.droppedByNs[ns] ||= []).push(key);
        if (stats.droppedSamples.length < 8) stats.droppedSamples.push({ ns, key, layer: label });
        continue;
      }
      const en = canonNs[key];
      const r = validateEntry({ en, zh, kind: 'i18next', termNormalize, isMt });
      if (!r.ok) {
        stats.droppedInvalid++;
        stats.byReason[r.reason] = (stats.byReason[r.reason] || 0) + 1;
        rejected.push({ layer: label, ns, key, en, zh, reason: r.reason });
        continue;
      }
      (out[ns] ||= {})[key] = r.zh;
      stats.kept++;
      if (r.punctAudit) {
        stats.punctNormalized++;
        if (stats.punctSamples.length < 8) stats.punctSamples.push({ ns, key, layer: label, ...r.punctAudit });
      }
      if (r.termChanges?.length) {
        for (const c of r.termChanges) stats.termChanges.push({ layer: label, ns, key, ...c, before: zh, after: r.zh });
      }
    }
  }
  return { values: out, rejected, stats };
}

/**
 * 复数成对校验（A3b）：同一基族要么 `_one`+`_other` 都在，要么都不在。
 * 返回 {report, fixed, halfPairs}
 */
export function checkPluralPairs(dict) {
  const SUFFIXES = ['_zero', '_one', '_two', '_few', '_many', '_other'];
  const families = new Map(); // ns \0 base -> Set(suffix)
  for (const ns of Object.keys(dict || {})) {
    const node = dict[ns] || {};
    for (const key of Object.keys(node)) {
      const suf = SUFFIXES.find((s) => key.endsWith(s));
      if (!suf) continue;
      const base = key.slice(0, -suf.length);
      const id = `${ns}\u0000${base}`;
      if (!families.has(id)) families.set(id, new Set());
      families.get(id).add(suf);
    }
  }
  const halfPairs = [];
  const fixed = JSON.parse(JSON.stringify(dict || {}));
  for (const [id, set] of families) {
    const [ns, base] = id.split('\u0000');
    const hasOne = set.has('_one');
    const hasOther = set.has('_other');
    if (hasOne === hasOther) continue;
    // 中文可把 _other 复制到 _one（DESIGN §4.3 A3b），但必须成对
    if (hasOther && !hasOne) {
      fixed[ns][`${base}_one`] = fixed[ns][`${base}_other`];
      halfPairs.push({ ns, base, action: 'copy_other_to_one', suffixes: [...set].sort() });
    } else if (hasOne && !hasOther) {
      fixed[ns][`${base}_other`] = fixed[ns][`${base}_one`];
      halfPairs.push({ ns, base, action: 'copy_one_to_other', suffixes: [...set].sort() });
    }
  }
  const report = {
    families: families.size,
    halfPairs: halfPairs.length,
    details: halfPairs,
  };
  return { report, fixed, halfPairs };
}

/** NLS 词典校验：以 metadata 的英文为源，逐条套 §4.3 规则 + 助记符归一 */
export function validateNlsDict(dict, enByModule, { termNormalize = true, isMt = false, label = 'nls' } = {}) {
  const out = {};
  const rejected = [];
  const stats = {
    input: 0,
    kept: 0,
    droppedUnknownKey: 0,
    droppedInvalid: 0,
    byReason: {},
    normalizedMnemonics: 0,
    termChanges: [],
    droppedByModule: {},
    droppedSamples: [],
    punctNormalized: 0,
    punctSamples: [],
  };
  for (const mod of Object.keys(dict || {})) {
    const node = dict[mod];
    const enNode = enByModule?.[mod];
    for (const key of Object.keys(node || {})) {
      stats.input++;
      if (!enNode || typeof enNode[key] !== 'string') {
        stats.droppedUnknownKey++;
        (stats.droppedByModule[mod] ||= []).push(key);
        if (stats.droppedSamples.length < 8) stats.droppedSamples.push({ module: mod, key, layer: label });
        continue;
      }
      const en = enNode[key];
      const r = validateEntry({ en, zh: node[key], kind: 'nls', termNormalize, isMt });
      if (!r.ok) {
        stats.droppedInvalid++;
        stats.byReason[r.reason] = (stats.byReason[r.reason] || 0) + 1;
        rejected.push({ layer: label, module: mod, key, en, zh: node[key], reason: r.reason });
        continue;
      }
      (out[mod] ||= {})[key] = r.zh;
      stats.kept++;
      if (r.normalized === 'mnemonic') stats.normalizedMnemonics++;
      if (r.punctAudit) {
        stats.punctNormalized++;
        if (stats.punctSamples.length < 8) stats.punctSamples.push({ module: mod, key, layer: label, ...r.punctAudit });
      }
      if (r.termChanges?.length) {
        for (const c of r.termChanges) stats.termChanges.push({ layer: label, module: mod, key, ...c, before: node[key], after: r.zh });
      }
    }
  }
  return { values: out, rejected, stats };
}

/** 源键审计：只对“被当作英文源”的 flat 词典执行（§4.4） */
export function auditSourceKeys(flatDict) {
  const dropped = [];
  const kept = {};
  const byReason = {};
  for (const [en, zh] of Object.entries(flatDict || {})) {
    const r = isAsciiSourceKey(en);
    if (!r.ok) {
      dropped.push({ key: en, reason: r.reason });
      byReason[r.reason] = (byReason[r.reason] || 0) + 1;
      continue;
    }
    kept[en] = zh;
  }
  return { kept, dropped, stats: { input: Object.keys(flatDict || {}).length, kept: Object.keys(kept).length, dropped: dropped.length, byReason } };
}

/** DOM 层校验：flat en→zh；value 不套术语归一（源是界面片段，无上下文） */
export function validateDomDict(flat, { minKeyLength = 2 } = {}) {
  const kept = {};
  const rejected = [];
  const stats = { input: 0, kept: 0, byReason: {}, punctNormalized: 0, punctSamples: [] };
  for (const [en, zh] of Object.entries(flat || {})) {
    stats.input++;
    if (typeof en !== 'string' || en.trim().length < minKeyLength) {
      stats.byReason['key-too-short'] = (stats.byReason['key-too-short'] || 0) + 1;
      continue;
    }
    const r = validateEntry({ en, zh, kind: 'dom', termNormalize: false, isMt: false });
    if (!r.ok) {
      stats.byReason[r.reason] = (stats.byReason[r.reason] || 0) + 1;
      rejected.push({ en, zh, reason: r.reason });
      continue;
    }
    kept[en] = r.zh;
    stats.kept++;
    if (r.punctAudit) {
      stats.punctNormalized++;
      if (stats.punctSamples.length < 8) stats.punctSamples.push({ en, layer: 'dom', ...r.punctAudit });
    }
  }
  return { values: kept, rejected, stats };
}

/** 覆盖率统计（A4 / A4b / A11 的口径） */
export function coverage(translated, total) {
  return { translated, total, ratio: total ? translated / total : 0 };
}
