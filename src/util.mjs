// 纯函数工具：哈希、CJK/源键判定、占位符/标签/助记符、术语归一、稳定序列化。
// 设计约束：CJK 检测**只用于源键**，绝不过滤中文 value（DESIGN v3 §4.4 / P0-2）。
import crypto from 'node:crypto';

/* ------------------------------ 哈希 ------------------------------ */

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** product.json.checksums 的口径：base64 **去填充**，sha256 结果固定 43 字符（DESIGN §1.6） */
export function sha256b64(data) {
  return crypto.createHash('sha256').update(data).digest('base64').replace(/=+$/, '');
}

/** product.json 风格校验和；参数为 hex 时无法互转，故只接受 Buffer/string */
export function checksumOf(buf) {
  const v = sha256b64(buf);
  if (v.length !== 43) throw new Error(`checksum 长度必须 43，实际 ${v.length}`);
  return v;
}

/* --------------------------- 文本特征判定 --------------------------- */

const RE_CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
const RE_KANA = /[\u3040-\u30ff\u31f0-\u31ff]/;
const RE_HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const RE_CYRILLIC = /[\u0400-\u04ff]/;
const RE_ARABIC = /[\u0600-\u06ff\u0750-\u077f]/;
const RE_DEVANAGARI = /[\u0900-\u097f]/;
const RE_ESCAPED_UNICODE_TEXT = /\\u[0-9a-fA-F]{4}/;
const RE_ASCII_LETTER = /[A-Za-z]/;

/** value 侧：只要含 CJK（含中文标点）即视为“已翻译” */
export function hasCJK(s) {
  return typeof s === 'string' && RE_CJK.test(s);
}

/**
 * 源键侧：判断一个 key 是否“像英文原文”。
 * 返回 { ok, reason }；reason 为丢弃原因（供报告统计）。
 */
export function isAsciiSourceKey(key) {
  if (typeof key !== 'string' || key.length === 0) return { ok: false, reason: 'empty-key' };
  if (RE_ESCAPED_UNICODE_TEXT.test(key)) return { ok: false, reason: 'escaped-unicode' };
  if (RE_KANA.test(key)) return { ok: false, reason: 'kana' };
  if (RE_HANGUL.test(key)) return { ok: false, reason: 'hangul' };
  if (RE_CJK.test(key)) return { ok: false, reason: 'cjk' };
  if (RE_CYRILLIC.test(key)) return { ok: false, reason: 'cyrillic' };
  if (RE_ARABIC.test(key)) return { ok: false, reason: 'arabic' };
  if (RE_DEVANAGARI.test(key)) return { ok: false, reason: 'devanagari' };
  if (!RE_ASCII_LETTER.test(key)) return { ok: false, reason: 'no-ascii-letter' };
  return { ok: true, reason: null };
}

/* --------------------------- H8 标点归一 --------------------------- */

/** U+2018/2019/201C/201D/2013/2014 → ASCII 对应物。只用于匹配与审计，不改写最终译文。 */
export const PUNCT_MAP = Object.freeze({
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2013': '-',
  '\u2014': '-',
});

const PUNCT_RE = /[\u2018\u2019\u201c\u201d\u2013\u2014]/;

/** 含排版标点（弯引号/破折号）即真 */
export function hasTypographicPunct(str) {
  return typeof str === 'string' && PUNCT_RE.test(str);
}

/** 归一化后的字符串（U+2018/2019/201C/201D/2013/2014 → ' " -）；无变化时原样返回 */
export function normalizePunctuation(str) {
  if (typeof str !== 'string' || !PUNCT_RE.test(str)) return str;
  return str.replace(new RegExp(PUNCT_RE.source, 'g'), (ch) => PUNCT_MAP[ch] ?? ch);
}

/** 标点归一差异清单（审计用）：en 与 zh 各自被替换的字符计数 */
export function punctChanges(en, zh) {
  const count = (s) => {
    const m = {};
    if (typeof s !== 'string') return m;
    for (const ch of s) if (PUNCT_MAP[ch] !== undefined) m[ch] = (m[ch] || 0) + 1;
    return m;
  };
  return { en: count(en), zh: count(zh) };
}

/** H9 品牌 lint：英文含 Devin 而译文把它换成 VS Code / Windsurf / Cursor → 拒收 */
const RE_BRAND_SRC = /devin/i;
const RE_BRAND_SWAPPED = /(vs ?code|windsurf|cursor)/i;

export function brandMismatch(en, zh) {
  if (typeof en !== 'string' || typeof zh !== 'string') return false;
  if (!RE_BRAND_SRC.test(en)) return false;
  // 译文仍含 Devin（含 Devin 汉字化写法之外的原文）则不算换牌
  if (/devin/i.test(zh)) return false;
  return RE_BRAND_SWAPPED.test(zh);
}

/** 品牌/纯符号白名单：允许 value 不含 CJK 但仍算有效译文（DESIGN §4.3） */
const BRAND_WHITELIST = /^(Devin|Slack|MCP|ACU|URL|CLI|API|SDK|JSON|YAML|Git|GitHub|Windows|macOS|Linux|JavaScript|TypeScript|Python|SQL|HTML|CSS|HTTP|HTTPS|SSE|gRPC|OAuth|SAML|SSO|ID|OK|VS ?Code|Electron|Node(?:\.js)?|npm|pnpm|yarn|pip|Docker|Kubernetes|K8s|OpenAI|Anthropic|Claude|GPT-?[0-9.]*|Gemini|Llama|Mistral|DeepSeek|Windsurf|Cascade|Codeium)$/i;
const PUNCT_ONLY = /^[\s\d\p{P}\p{S}]+$/u;

export function isAcceptableValue(zh) {
  if (typeof zh !== 'string') return false;
  const t = zh.trim();
  if (!t) return false;
  if (hasCJK(t)) return true;
  if (BRAND_WHITELIST.test(t)) return true;
  if (PUNCT_ONLY.test(t)) return true;
  return false;
}

/* ------------------------- 占位符 / 标签 / 助记符 ------------------------- */

/** i18next `{{name}}` 与 NLS `{0}`；返回排序后的多重集数组 */
export function placeholders(str) {
  const out = [];
  if (typeof str !== 'string') return out;
  for (const m of str.matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)) out.push(`{{${m[1]}}}`);
  // 排除 {{x}} 内部命中：先剔除双花括号再取单花括号
  const single = str.replace(/\{\{[^}]*\}\}/g, '');
  for (const m of single.matchAll(/\{(\d+)\}/g)) out.push(`{${m[1]}}`);
  for (const m of single.matchAll(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/g)) out.push(`{${m[1]}}`);
  return out.sort();
}

export function placeholdersMatch(en, zh) {
  const a = placeholders(en);
  const b = placeholders(zh);
  if (a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}

/** HTML/Markdown 标签计数：开/闭标签名与数量必须一致 */
export function tags(str) {
  const out = [];
  if (typeof str !== 'string') return out;
  for (const m of str.matchAll(/<\s*(\/?)\s*([A-Za-z][\w:-]*)([^>]*)>/g)) {
    const selfClose = /\/\s*$/.test(m[3] || '');
    out.push(`${m[1] ? 'close' : selfClose ? 'self' : 'open'}:${m[2].toLowerCase()}`);
  }
  return out.sort();
}

export function tagsMatch(en, zh) {
  const a = tags(en);
  const b = tags(zh);
  if (a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}

/**
 * 助记符个数（DESIGN §4.3）：只数规范形式 `&&X`（含 `(&&X)`，其内含 `&&X`）。
 * 单 `&` 括号形式 `(&X)` 是**待归一**写法（klarkxy 实测 3 条），不计数 ——
 * 由 normalizeMnemonics 归一为 `(&&X)` 后再比。
 */
export function mnemonicCount(str) {
  if (typeof str !== 'string') return 0;
  return (str.match(/&&[A-Za-z0-9]/g) || []).length;
}

/** 源有助记符而译文写成单 `&` 括号形式时，归一为 `(&&X)`；返回 null 表示无需改 */
export function normalizeMnemonics(en, zh) {
  if (typeof zh !== 'string') return null;
  const srcN = mnemonicCount(en);
  if (srcN === 0) return null;
  if (mnemonicCount(zh) > 0) return null;
  const fixed = zh.replace(/\(&([A-Za-z0-9])\)/g, '(&&$1)');
  return fixed !== zh ? fixed : null;
}

/** 禁止项：\u 转义文本、控制字符、未闭合的 {{ 或 }} */
export function hasForbiddenTargets(zh) {
  if (typeof zh !== 'string') return { bad: true, reason: 'not-string' };
  if (/\\u[0-9a-fA-F]{4}/.test(zh)) return { bad: true, reason: 'escaped-unicode' };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(zh)) return { bad: true, reason: 'control-char' };
  const open = (zh.match(/\{\{/g) || []).length;
  const close = (zh.match(/\}\}/g) || []).length;
  if (open !== close) return { bad: true, reason: 'unbalanced-braces' };
  return { bad: false, reason: null };
}

export function isIdentity(en, zh) {
  return typeof zh === 'string' && typeof en === 'string' && zh.trim() === en.trim();
}

/** 机翻长度上限：中文长度 ≤ max(12, 英文长度 × 2 + 10)（DESIGN §4.7.5-5） */
export function exceedsLengthLimit(en, zh) {
  const limit = Math.max(12, String(en || '').length * 2 + 10);
  return String(zh || '').length > limit;
}

/** 机翻禁输出形态：代码块/引号包裹/`译文：` 前缀/解释性句子（DESIGN §4.7.5-6） */
export function looksLikeModelNoise(zh) {
  if (typeof zh !== 'string') return true;
  const t = zh.trim();
  if (!t) return true;
  if (/^```/.test(t) || /```/.test(t)) return true;
  if (/^(译文|翻译|中文|Translation|Chinese)\s*[:：]/.test(t)) return true;
  if (/^["“''](.*)["”'']$/s.test(t) && t.length > 2) return true;
  if (/\n{2,}/.test(t)) return true;
  return false;
}

/* ------------------------------ 术语归一 ------------------------------ */

/** 结构：{ 正则, 黑名单变体, 采用译法 }；只在英文源命中时替换（DESIGN §4.5） */
export const TERM_RULES = Object.freeze([
  { name: 'agent', src: /\bagent/i, from: /代理(?!服务器)/g, to: '智能体' },
  { name: 'repo', src: /repositor|repo\b/i, from: /代码库/g, to: '仓库' },
  { name: 'review', src: /review/i, from: /评审/g, to: '审查' },
  { name: 'chat', src: /\bchat/i, from: /聊天(?!记录)/g, to: '对话' },
  { name: 'account', src: /account/i, from: /帐户/g, to: '账户' },
  { name: 'usage', src: /usage/i, from: /使用量/g, to: '用量' },
]);

/**
 * 源感知术语归一。返回 { zh, changes:[{rule,from,to,count}] }。
 * 无英文源（如 DOM 层）时不调用本函数 —— 避免误改。
 */
export function normalizeTerms(en, zh) {
  if (typeof en !== 'string' || typeof zh !== 'string') return { zh, changes: [] };
  let out = zh;
  const changes = [];
  for (const r of TERM_RULES) {
    if (!r.src.test(en)) continue;
    const before = out;
    let count = 0;
    out = out.replace(r.from, (m) => {
      count++;
      return r.to;
    });
    if (count > 0 && out !== before) changes.push({ rule: r.name, from: r.from.source, to: r.to, count });
  }
  return { zh: out, changes };
}

/* ------------------------------ 序列化 ------------------------------ */

/** 深度排序键，保证 dictHash / payload sha256 可复现（A9） */
export function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortDeep(value[k]);
    return out;
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(sortDeep(value));
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  if (!ka.every((k, i) => k === kb[i])) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

/** JSON 内联进 JS 时防御 U+2028/U+2029（DESIGN §3.2） */
export function jsonForJs(value) {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function pct(n, d) {
  if (!d) return '0.0%';
  return ((n / d) * 100).toFixed(1) + '%';
}
