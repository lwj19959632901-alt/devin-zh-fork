// i18next 目录提取：从 bundle 里定位 `…=JSON.parse(`…`)` 模板字面量，按 JS 语义反转义后 JSON.parse。
// 不执行 bundle（避免 eval），只做确定性的转义还原。
import { readText, exists } from './fsx.mjs';
import { validateError } from './errors.mjs';

/** 把模板字面量的**原始文本**按 JS 语义还原为字符串 */
export function unescapeTemplate(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out.push(ch);
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    switch (n) {
      case 'n':
        out.push('\n');
        break;
      case 't':
        out.push('\t');
        break;
      case 'r':
        out.push('\r');
        break;
      case 'b':
        out.push('\b');
        break;
      case 'f':
        out.push('\f');
        break;
      case 'v':
        out.push('\v');
        break;
      case '0':
        if (!/[0-9]/.test(raw[i + 1] || '')) out.push('\0');
        else out.push(n);
        break;
      case 'x': {
        const hex = raw.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw validateError(`模板里 \\x 转义非法：\\x${hex}`);
        out.push(String.fromCharCode(parseInt(hex, 16)));
        i += 2;
        break;
      }
      case 'u': {
        if (raw[i + 1] === '{') {
          const end = raw.indexOf('}', i + 2);
          if (end < 0) throw validateError('模板里 \\u{ 转义未闭合');
          const hex = raw.slice(i + 2, end);
          if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) throw validateError(`模板里 \\u{} 转义非法：\\u{${hex}}`);
          out.push(String.fromCodePoint(parseInt(hex, 16)));
          i = end;
        } else {
          const hex = raw.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw validateError(`模板里 \\u 转义非法：\\u${hex}`);
          out.push(String.fromCharCode(parseInt(hex, 16)));
          i += 4;
        }
        break;
      }
      case '\r':
        if (raw[i + 1] === '\n') i++;
        break;
      case '\n':
      case '\u2028':
      case '\u2029':
        break; // 行延续
      default:
        out.push(n);
        break;
    }
  }
  return out.join('');
}

/** 从 start（指向引号之后）扫描到未转义的结束引号，返回原始文本与结束位置 */
export function scanTemplate(text, start, quote = '`') {
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === '\\') {
      esc = true;
      continue;
    }
    if (ch === quote) return { raw: text.slice(start, i), end: i };
  }
  return null;
}

/** 三种字符串字面量的前缀（3.12.59：sessions 用反引号，chat 用单引号） */
export const CATALOG_PREFIXES = ['=JSON.parse(`', "=JSON.parse('", '=JSON.parse("'];

/** 语言打分：英文 UI 的短标签也会出现，故用“英语功能词命中率”作为判别量 */
export function englishScore(catalog) {
  const vals = [];
  for (const ns of Object.keys(catalog)) {
    for (const k of Object.keys(catalog[ns] || {})) {
      const v = catalog[ns][k];
      if (typeof v === 'string') vals.push(v);
      if (vals.length >= 3000) break;
    }
    if (vals.length >= 3000) break;
  }
  const N = vals.length || 1;
  const en = vals.filter((v) => /\b(the|and|you|your|with|this|that|are|is|of|to)\b/i.test(v)).length / N;
  const other = vals.filter(
    (v) => /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff]/.test(v) || /\b(el|la|los|las|para|con|uma|que|por)\b/i.test(v),
  ).length / N;
  return { en, other, sampled: vals.length };
}

/**
 * 提取一个 bundle 内的 i18next 目录（**只取英文**）。
 * 3.12.59 的 sessions 里同一份目录有 en/es/ja/pt 四个副本（ja 原文最长，不能按长度选）；
 * 这里按“ns 集合签名分组 → 组内按英文功能词命中率选 → 取键数最多的组为 translation、另一组为 review”。
 */
export function extractCatalogs(file, { log } = {}) {
  if (!exists(file)) throw validateError(`bundle 不存在：${file}`);
  const text = readText(file);
  const candidates = [];
  for (const needle of CATALOG_PREFIXES) {
    const quote = needle[needle.length - 1];
    let idx = -1;
    while ((idx = text.indexOf(needle, idx + 1)) !== -1) {
      const start = idx + needle.length;
      const tpl = scanTemplate(text, start, quote);
      if (!tpl) continue;
      let parsed;
      try {
        parsed = JSON.parse(unescapeTemplate(tpl.raw));
      } catch (e) {
        log?.debug?.('跳过非 JSON 目录候选', { at: idx, error: e.message });
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const nsNames = Object.keys(parsed);
      if (!nsNames.length) continue;
      const objectish = nsNames.filter((n) => parsed[n] && typeof parsed[n] === 'object' && !Array.isArray(parsed[n]));
      if (objectish.length / nsNames.length < 0.9) continue;
      candidates.push({ at: idx, data: parsed, ns: nsNames.length, chars: tpl.raw.length, sig: [...nsNames].sort().join('\u0000') });
    }
  }

  if (!candidates.length) throw validateError(`未能定位 i18next 目录：${file}`);

  // 按 ns 签名分组
  const groups = new Map();
  for (const c of candidates) {
    if (!groups.has(c.sig)) groups.set(c.sig, []);
    groups.get(c.sig).push(c);
  }
  const picked = [];
  for (const [, members] of groups) {
    const scored = members.map((m) => ({ ...m, ...englishScore(m.data) }));
    scored.sort((a, b) => b.en - a.en || a.at - b.at);
    const best = scored[0];
    picked.push(best);
    log?.debug?.('目录候选组', {
      ns: best.ns,
      members: members.length,
      enScore: +best.en.toFixed(3),
      otherScore: +best.other.toFixed(3),
      at: best.at,
    });
  }
  picked.sort((a, b) => b.ns - a.ns);

  const translation = picked[0];
  const review = picked[1];
  if (!translation || !review) {
    throw validateError(`识别到的目录组不足（${picked.length} 组：${picked.map((p) => p.ns).join('/')} ns）`, { file });
  }
  if (translation.en < 0.1) {
    throw validateError(
      `未能选出英文目录（最高英语功能词命中率 ${translation.en.toFixed(3)} < 0.1）：构建可能已变化，fail-closed`,
      { file, candidates: picked.map((p) => ({ ns: p.ns, en: p.en, other: p.other })) },
    );
  }
  if (review.en < 0.1) {
    throw validateError(`review 目录疑似非英文（命中率 ${review.en.toFixed(3)}），fail-closed`, { file });
  }

  return {
    translation: translation.data,
    review: review.data,
    stats: {
      translationNs: translation.ns,
      reviewNs: review.ns,
      candidates: candidates.length,
      groups: picked.length,
      englishScore: { translation: +translation.en.toFixed(3), review: +review.en.toFixed(3) },
    },
  };
}

/** 展平为 [{ns,key,en}]（只保留字符串叶子） */
export function flattenCatalog(catalog) {
  const out = [];
  for (const ns of Object.keys(catalog)) {
    const node = catalog[ns];
    if (!node || typeof node !== 'object') continue;
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (typeof v === 'string') out.push({ ns, key, en: v });
    }
  }
  return out;
}

/** 键集合指纹：'ns\\u0000key' */
export function keyOf(ns, key) {
  return `${ns}\u0000${key}`;
}

/* --------------------------- NLS 索引 --------------------------- */

export function loadNlsKeys(paths) {
  const file = `${paths.outDir}/nls.keys.json`;
  if (!exists(file)) throw validateError(`缺少 nls.keys.json：${file}`);
  const modules = JSON.parse(readText(file));
  const flat = [];
  let index = 0;
  for (const [module, keys] of modules) {
    for (const key of keys) {
      flat.push({ module, key, index });
      index++;
    }
  }
  return { modules, flat, count: index };
}

export function loadNlsMessages(paths) {
  const file = `${paths.outDir}/nls.messages.json`;
  if (!exists(file)) throw validateError(`缺少 nls.messages.json：${file}`);
  return JSON.parse(readText(file));
}

/**
 * nls.metadata.json 的实际结构是 `{keys:{module:[...]}, messages:{module:[...]}}`，
 * 其中 keys 的元素可能是字符串，也可能是 `{key, comment}` 对象。
 * 统一归一为 `{module:{key: english}}`。
 */
export function normalizeNlsMetadata(doc) {
  const out = {};
  if (!doc || typeof doc !== 'object') return out;
  const keysMap = doc.keys && typeof doc.keys === 'object' ? doc.keys : null;
  const msgsMap = doc.messages && typeof doc.messages === 'object' ? doc.messages : null;
  if (keysMap && msgsMap) {
    for (const mod of Object.keys(keysMap)) {
      const keys = keysMap[mod] || [];
      const msgs = msgsMap[mod] || [];
      const node = {};
      keys.forEach((k, i) => {
        const key = typeof k === 'string' ? k : k && typeof k === 'object' ? k.key : null;
        if (!key) return;
        const m = msgs[i];
        const en = typeof m === 'string' ? m : Array.isArray(m) ? m[0] : null;
        if (typeof en === 'string') node[key] = en;
        else if (k && typeof k === 'object' && Array.isArray(k.comment) && typeof k.comment[0] === 'string') node[key] = k.comment[0];
      });
      if (Object.keys(node).length) out[mod] = node;
    }
    return out;
  }
  // 兼容 {module:{keys:[],messages:[]}} 结构
  for (const [mod, entry] of Object.entries(doc)) {
    if (!entry || typeof entry !== 'object') continue;
    const keys = entry.keys || [];
    const msgs = entry.messages || [];
    const node = {};
    keys.forEach((k, i) => {
      const key = typeof k === 'string' ? k : k?.key;
      const m = msgs[i];
      const en = typeof m === 'string' ? m : Array.isArray(m) ? m[0] : null;
      if (key && typeof en === 'string') node[key] = en;
    });
    if (Object.keys(node).length) out[mod] = node;
  }
  return out;
}

export function loadNlsMetadata(paths) {
  const file = `${paths.outDir}/nls.metadata.json`;
  if (!exists(file)) return null;
  return normalizeNlsMetadata(JSON.parse(readText(file)));
}

/** Devin 相关模块（已归一化为 {module:{key:en}}） */
export function devinModulesFromMetadata(metadata) {
  const out = {};
  for (const [mod, node] of Object.entries(metadata || {})) {
    if (!/devin|windsurf/i.test(mod)) continue;
    out[mod] = node;
  }
  return out;
}
