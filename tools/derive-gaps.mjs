#!/usr/bin/env node
// derive-gaps.mjs —— 从原装 bundle 与三份社区词典推导「还缺什么」，产出 dict/gaps.json
//
// 三条缺口线（口径与 DESIGN v3 §4.2/§4.6/§4.7.2 一致）：
//   1) i18next translation：sessions.desktop.main.js.en-backup 的第一个 JSON.parse(`…`) 模板字面量
//   2) i18next review     ：同一个文件的第二个 JSON.parse(`…`) 模板字面量
//   3) 语言包 A/B 两桶     ：nls.keys.json × 官方 language-pack main.i18n.json
//        A = 语言包有该模块、缺该键      B = 语言包根本没有该模块
//
// 硬约束：54 MB bundle **绝不整读**。定位与取字面量全程 4 MB 分块流式（按字节，不按字符，
// 避免 UTF-8 偏移漂移），模板转义按字节级解码（\\uXXXX / \\xNN / 代理对 / 行继续符）。
//
// 合并优先级（高→低）：klarkxy > upstream > goodway-MT；机翻层只补空。
//
// 用法：node tools/derive-gaps.mjs [--app <dir>] [--dict <dir>] [--en-backup <file>]
//                                  [--out <file>] [--quiet]
// 输出：dict/gaps.json；stdout 只打一行 JSON：
//       {"translation":N,"review":N,"langpackA":N,"langpackB":N,"total":N}
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { discoverPack } from './gate-check.mjs';
import { DEFAULT_APP_DIR } from '../src/consts.mjs';
import { flattenStringLeaves, NESTED_SEP } from '../src/dict.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_APP = DEFAULT_APP_DIR;
const CHUNK = 4 * 1024 * 1024;
const MARKER = 'JSON.parse(`';

/**
 * H8 标点归一：把排版引号/破折号映射到 ASCII，仅用于「匹配」，
 * 不改写任何源键或译文。审计记录见 report.json / gaps.json 的 punctNormalization。
 */
const PUNCT_MAP = new Map([
  [0x2018, "'"],
  [0x2019, "'"],
  [0x201c, '"'],
  [0x201d, '"'],
  [0x2013, '-'],
  [0x2014, '-'],
]);
export function normalizePunct(s) {
  const str = String(s);
  if (!/[\u2018\u2019\u201c\u201d\u2013\u2014]/.test(str)) return str;
  let out = '';
  for (const ch of str) out += PUNCT_MAP.get(ch.codePointAt(0)) ?? ch;
  return out;
}

/* ------------------------------ CLI ------------------------------ */

const USAGE = `derive-gaps.mjs —— 推导三线缺口

用法：
  node tools/derive-gaps.mjs [选项]

选项：
  --app <dir>         安装目录（默认 ${DEFAULT_APP}）
  --dict <dir>        输出目录（默认 <repo>/dict）
  --en-backup <file>  英文原样 bundle（默认 <app>/out/vs/sessions/sessions.desktop.main.js.en-backup）
  --out <file>        gaps.json 路径（默认 <dict>/gaps.json）
  --allow-translated-pack  允许在「语言包疑似已被汉化」的补丁态下继续（默认 fail-closed）
  --quiet             不向 stderr 打进度
  -h, --help          本帮助

stdout（单行 JSON）：{"translation":N,"review":N,"langpackA":N,"langpackB":N,"total":N,"packLooksPatched":false}
退出码：0 成功  2 用法错误  6 环境错误（缺文件/解析失败/语言包疑似已汉化）`;

function parseArgs(argv) {
  const o = { app: null, dict: null, enBackup: null, out: null, quiet: false, allowTranslatedPack: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--app') o.app = argv[++i];
    else if (a.startsWith('--app=')) o.app = a.slice(6);
    else if (a === '--dict') o.dict = argv[++i];
    else if (a.startsWith('--dict=')) o.dict = a.slice(7);
    else if (a === '--en-backup') o.enBackup = argv[++i];
    else if (a.startsWith('--en-backup=')) o.enBackup = a.slice(13);
    else if (a === '--out') o.out = argv[++i];
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else if (a === '--allow-translated-pack') o.allowTranslatedPack = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`未知参数：${a}（--help 看用法）`);
  }
  return o;
}

/* --------------------------- 流式取字面量 --------------------------- */

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 分块扫描全部 `JSON.parse(\`` 命中点（返回 body 起始字节偏移） */
export function findLiteralStarts(file) {
  const mark = Buffer.from(MARKER, 'latin1');
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const starts = [];
  try {
    const overlap = mark.length - 1;
    let off = 0;
    let carry = Buffer.alloc(0);
    while (off < size) {
      const n = Math.min(CHUNK, size - off);
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, off);
      if (got <= 0) break;
      const window = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
      let idx = 0;
      for (;;) {
        const at = window.indexOf(mark, idx);
        if (at < 0) break;
        starts.push(off - carry.length + at + mark.length);
        idx = at + mark.length;
      }
      carry = Buffer.from(window.subarray(Math.max(0, window.length - overlap)));
      off += got;
    }
  } finally {
    fs.closeSync(fd);
  }
  return starts;
}

/**
 * 从 startByte 读到未转义的收尾反引号，返回 latin1 正文（1 char == 1 byte）。
 * 跨块的反斜杠转义用 pending 携带，不会把一个转义对劈成两半。
 */
export function readTemplateBody(file, startByte) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const parts = [];
  let pending = '';
  try {
    let off = startByte;
    while (off < size) {
      const n = Math.min(CHUNK, size - off);
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, off);
      if (got <= 0) break;
      const s = pending + buf.toString('latin1', 0, got);
      pending = '';
      let i = 0;
      let closed = false;
      while (i < s.length) {
        const c = s[i];
        if (c === '\\') {
          if (i + 1 >= s.length) {
            pending = '\\';
            i++;
            break;
          }
          parts.push(s.slice(i, i + 2));
          i += 2;
          continue;
        }
        if (c === '`') {
          closed = true;
          break;
        }
        let j = i;
        while (j < s.length && s[j] !== '\\' && s[j] !== '`') j++;
        parts.push(s.slice(i, j));
        i = j;
      }
      off += got;
      if (closed) return parts.join('');
    }
  } finally {
    fs.closeSync(fd);
  }
  throw new Error(`模板字面量未闭合（从字节 ${startByte} 起到文件尾）`);
}

function pushCp(bytes, cp) {
  if (cp < 0x80) bytes.push(cp);
  else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
  else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
}

/** JS 模板字面量转义解码：latin1 正文字节 → UTF-8 字符串 */
export function decodeTemplateLiteral(latin1Body) {
  const bytes = [];
  const n = latin1Body.length;
  let i = 0;
  while (i < n) {
    const c = latin1Body.charCodeAt(i);
    if (c !== 0x5c) {
      bytes.push(c & 0xff);
      i++;
      continue;
    }
    const nx = latin1Body[i + 1];
    switch (nx) {
      case 'n': bytes.push(0x0a); i += 2; break;
      case 'r': bytes.push(0x0d); i += 2; break;
      case 't': bytes.push(0x09); i += 2; break;
      case 'b': bytes.push(0x08); i += 2; break;
      case 'f': bytes.push(0x0c); i += 2; break;
      case 'v': bytes.push(0x0b); i += 2; break;
      case '0': bytes.push(0x00); i += 2; break;
      case '\\': bytes.push(0x5c); i += 2; break;
      case '"': bytes.push(0x22); i += 2; break;
      case "'": bytes.push(0x27); i += 2; break;
      case '`': bytes.push(0x60); i += 2; break;
      case '$': bytes.push(0x24); i += 2; break;
      case 'x': {
        const hex = latin1Body.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          pushCp(bytes, parseInt(hex, 16));
          i += 4;
          break;
        }
        bytes.push(0x78);
        i += 2;
        break;
      }
      case 'u': {
        if (latin1Body[i + 2] === '{') {
          const end = latin1Body.indexOf('}', i + 3);
          const hex = end > 0 ? latin1Body.slice(i + 3, end) : '';
          if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
            pushCp(bytes, parseInt(hex, 16));
            i = end + 1;
            break;
          }
        }
        const hex = latin1Body.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          const cu = parseInt(hex, 16);
          if (cu >= 0xd800 && cu <= 0xdbff) {
            const lo = latin1Body.slice(i + 6, i + 12);
            const m = /^\\u([0-9a-fA-F]{4})$/.exec(lo);
            if (m) {
              const cl = parseInt(m[1], 16);
              if (cl >= 0xdc00 && cl <= 0xdfff) {
                pushCp(bytes, 0x10000 + ((cu - 0xd800) << 10) + (cl - 0xdc00));
                i += 12;
                break;
              }
            }
          }
          pushCp(bytes, cu);
          i += 6;
          break;
        }
        bytes.push(0x75);
        i += 2;
        break;
      }
      case '\n': i += 2; break;
      case '\r': i += latin1Body[i + 2] === '\n' ? 3 : 2; break;
      default:
        if (nx != null) bytes.push(nx.charCodeAt(0) & 0xff);
        i += 2;
        break;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** 从一个 body 起始位置解出 catalog（对象：namespace → {key: 值}） */
export function readCatalogAt(file, bodyStart) {
  const body = readTemplateBody(file, bodyStart);
  const json = decodeTemplateLiteral(body);
  const cat = JSON.parse(json);
  return { cat, bodyBytes: body.length, jsonBytes: json.length };
}

function countStrings(cat) {
  let n = 0;
  let nonString = 0;
  for (const v of Object.values(cat || {})) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      nonString++;
      continue;
    }
    // 嵌套命名空间：递归取字符串叶子；对象键不再是“非字符串”，而是更深一层
    for (const x of Object.values(v)) {
      if (typeof x === 'string') n++;
      else if (x && typeof x === 'object' && !Array.isArray(x)) n += flattenStringLeaves(x).length;
      else nonString++;
    }
  }
  return { strings: n, nonString };
}

/** 把 `{ns:{key:zh}}`（值可能是嵌套对象）拍平成 `[{ns,key,zh}]`，键用 `~>` 连接 */
function flattenLayer(doc) {
  const out = [];
  for (const [ns, node] of Object.entries(doc || {})) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    for (const leaf of flattenStringLeaves(node)) out.push({ ns, key: leaf.key, zh: leaf.value });
  }
  return out;
}

/* --------------------- 语言包补丁态探测（fail-closed） --------------------- */

/** 纯英文短句：只含 ASCII 字母/数字与常见标点，>=3 个词（排除标识符、占位符、URL） */
const PURE_EN_SENTENCE = /^[A-Za-z][A-Za-z0-9 ,.'!?;:()\-]*$/;

/**
 * 探测当前语言包是否已被本工具汉化（补丁态）。
 *
 * 补丁态下 `pack main.i18n.json` 是「官方 pack + klarkxy + 机翻」的合并结果：nls 键的覆盖率
 * 从官方 pack 的 ~75% 跃升到 >99%，且译文几乎全含 CJK。直接用补丁态推导会让 langpackA/B
 * 从 2,248/3,953 塌成 119/49（不报错），所以先抽样判定。
 *
 * 采样：nls.keys 中原文为纯英文短句的键，按 module/key 排序后等步长取 sampleSize 个；
 * 判定：样本 >=20 时，pack 覆盖率 >= 95% 且 已覆盖样本的 CJK 比例 > 50% → 疑似补丁态。
 * （只靠 CJK 比例无法区分：官方 zh-hans pack 已覆盖的键本来就 98% 是中文，覆盖率才是判别信号。）
 *
 * @param {object} p
 * @param {object} p.contents 语言包 contents
 * @param {Array<{module:string,key:string,en:string}>} p.flat nls.keys × nls.messages 展平
 * @param {number} [p.sampleSize]
 * @returns {{sampled:number,present:number,absent:number,cjk:number,coverage:number,cjkRatio:number,looksPatched:boolean,reason:string|null}}
 */
export function detectTranslatedPack({ contents, flat, sampleSize = 50 }) {
  const cands = [];
  let skipped = 0;
  for (const e of flat || []) {
    const en = typeof e?.en === 'string' ? e.en.trim() : '';
    if (en.length < 8 || en.length > 120 || !PURE_EN_SENTENCE.test(en) || en.split(/\s+/).length < 3) {
      skipped++;
      continue;
    }
    cands.push(e);
  }
  cands.sort((a, b) => String(a.module).localeCompare(String(b.module)) || String(a.key).localeCompare(String(b.key)));
  const step = Math.max(1, Math.floor(cands.length / sampleSize) || 1);
  const picks = [];
  for (let i = 0; i < cands.length && picks.length < sampleSize; i += step) picks.push(cands[i]);

  let present = 0;
  let cjk = 0;
  for (const e of picks) {
    const v = contents?.[e.module]?.[e.key];
    if (typeof v !== 'string' || v.trim() === '') continue;
    present++;
    if (CJK.test(v)) cjk++;
  }
  const sampled = picks.length;
  const coverage = sampled ? present / sampled : 0;
  const cjkRatio = present ? cjk / present : 0;
  const enough = sampled >= 20;
  const looksPatched = enough && coverage >= 0.95 && cjkRatio > 0.5;
  return {
    sampled,
    present,
    absent: sampled - present,
    cjk,
    coverage,
    cjkRatio,
    looksPatched,
    reason: looksPatched ? 'language-pack-merged' : !enough ? 'insufficient-sample' : null,
    candidates: cands.length,
    skipped,
  };
}

/* ------------------------------ 校验 ------------------------------ */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const BRAND_OK =
  /^(Devin|Slack|MCP|ACU|URL|GitHub|GitLab|API|AI|CLI|VS Code|Windows|macOS|Linux|npm|Node(\.js)?|Python|Docker|Kubernetes|JSON|YAML|HTTP|HTTPS|SSH|PR|CI|CD|ID|OK|SSO|SAML|OAuth|Jira|Linear|Notion|Figma|Sentry|Datadog|PagerDuty|Google|Microsoft|Apple|Azure|AWS|GCP)$/i;
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;

export const hasCJK = (s) => CJK.test(s);

export function placeholderSig(s) {
  const out = [];
  for (const m of s.matchAll(PLACE_RE)) out.push(m[0]);
  return out.sort().join('\u0001');
}
export function tagSig(s) {
  const m = new Map();
  for (const x of s.matchAll(TAG_RE)) {
    const n = x[1].toLowerCase();
    m.set(n, (m.get(n) || 0) + 1);
  }
  return [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(',');
}
/**
 * Windows 助记符数：英文 `&&File` 与中文 `文件(&F)` 各算 1 个。
 * 这里只做「不对称」判定（见 validatePair）：丢掉助记符 = 缺陷；中文额外补 `(&F)` 属正当本地化。
 * 自家 MT 输出的门禁是严格等量，在 fill-missing.mjs 里另有一套。
 */
export function mnemonicCount(s) {
  return (s.match(/&&[A-Za-z0-9]/g) || []).length + (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;
}

/** 词典层用：返回 null（可用）或拒绝原因 */
export function validatePair(en, zh) {
  if (typeof zh !== 'string' || zh.trim() === '') return 'empty';
  if (zh === en) return 'identity';
  if (!hasCJK(zh) && !BRAND_OK.test(zh.trim())) return 'no-cjk';
  if (/\u0000|[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(zh)) return 'control-char';
  if (/\\u[0-9a-fA-F]{4}/.test(zh)) return 'literal-unicode-escape';
  if ((zh.match(/\{\{/g) || []).length !== (zh.match(/\}\}/g) || []).length) return 'unbalanced-braces';
  if (placeholderSig(en) !== placeholderSig(zh)) return 'placeholder-mismatch';
  if (tagSig(en) !== tagSig(zh)) return 'tag-mismatch';
  if ((en.match(/%%/g) || []).length !== (zh.match(/%%/g) || []).length) return 'percent-mismatch';
  if ((en.match(/%s/g) || []).length !== (zh.match(/%s/g) || []).length) return 'percent-s-mismatch';
  if (mnemonicCount(zh) < mnemonicCount(en)) return 'mnemonic-missing';
  return null;
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const srcHashOf = (mod, key, en) => sha(`${mod}\u0000${key}\u0000${en}`);

/* --------------------------- 批次归类口径 --------------------------- */

/** i18next 可见 UI 命名空间（第一批 = Devin 模块与可见 UI） */
const UI_NS = new Set([
  'common', 'tabs', 'sidebar', 'headerActions', 'header', 'nav', 'navigation',
  'settings', 'preferences', 'toasts', 'notifications', 'notification', 'errors', 'dialogs', 'dialog',
  'actions', 'menu', 'menus', 'shortcuts', 'commandPalette', 'quickInput', 'onboarding', 'landing',
  'account', 'billing', 'usage', 'budgets', 'workspace', 'repositories', 'sessions', 'session',
  'chat', 'composer', 'artifacts', 'artifactShares', 'automations', 'automation', 'knowledge',
  'members', 'orgSettings', 'accountTerms', 'diffViewer', 'ide', 'landmarks', 'jobProgress',
  'jobError', 'agent', 'collapsedToolbar', 'checksPanel', 'merge', 'discussion', 'overview',
  'connections', 'upsell', 'digest', 'detail', 'guide', 'newVersionBanner', 'endCard', 'footer',
]);
const isUiNs = (ns) => UI_NS.has(ns) || /^(common|tabs|sidebar|nav|settings|notification)/i.test(ns);

/** 高频 UI 模块前缀（VS Code 宿主 shell 的可见面） */
const HIGH_FREQ_PREFIXES = [
  'vs/workbench/browser/parts/titlebar',
  'vs/workbench/browser/parts/editor',
  'vs/workbench/browser/parts/statusbar',
  'vs/workbench/browser/parts/activitybar',
  'vs/workbench/browser/parts/sidebar',
  'vs/workbench/browser/parts/notifications',
  'vs/workbench/browser/actions',
  'vs/workbench/services/notification',
  'vs/platform/quickinput',
  'vs/workbench/contrib/quickaccess',
  'vs/workbench/contrib/welcome',
  'vs/workbench/contrib/preferences',
  'vs/workbench/contrib/terminal',
  'vs/workbench/contrib/files',
  'vs/workbench/contrib/search',
  'vs/workbench/contrib/extensions',
  'vs/workbench/contrib/sourceControl',
  'vs/workbench/contrib/update',
  'vs/platform/actionWidget',
  'vs/platform/dialogs',
  'vs/platform/contextview',
  'vs/workbench/browser/parts/dialogs',
  'vs/workbench/browser',
];
export const isDevinModule = (m) =>
  /(^|\/)(devin|sessions|klark|windsurf)/i.test(m) || /devin|windsurf/i.test(m) || m === 'vs/sessions';
const isHighFreq = (m) => HIGH_FREQ_PREFIXES.some((p) => m === p || m.startsWith(p + '/'));

/* ------------------------------ 主流程 ------------------------------ */

export async function deriveGaps(opts = {}) {
  const log = opts.quiet ? () => {} : (...a) => console.error(...a);
  const appDir = path.resolve(opts.app || DEFAULT_APP);
  const dictDir = path.resolve(opts.dict || path.join(REPO_ROOT, 'dict'));
  const productJson = path.join(appDir, 'product.json');
  if (!exists(productJson)) throw new Error(`找不到 product.json：${productJson}`);
  const product = JSON.parse(fs.readFileSync(productJson, 'utf8'));

  const liveBundle = path.join(appDir, 'out/vs/sessions/sessions.desktop.main.js');
  const enBackup = path.resolve(opts.enBackup || liveBundle + '.en-backup');
  let bundle = enBackup;
  let bundleNote = 'en-backup（原装英文）';
  if (!exists(bundle)) {
    if (!exists(liveBundle)) throw new Error(`既无 .en-backup 也无 live bundle：${enBackup}`);
    bundle = liveBundle;
    bundleNote = 'live bundle（缺 .en-backup；若已注入中文，literal 顺序可能含译文目录）';
    log(`! 未找到 ${enBackup}，退回 ${liveBundle}`);
  }
  log(`bundle: ${bundle}  (${(fs.statSync(bundle).size / 1048576).toFixed(1)} MB)  ${bundleNote}`);

  /* --- 1) 两个 JSON.parse(` 字面量（流式） --- */
  const starts = findLiteralStarts(bundle);
  if (starts.length < 2) throw new Error(`${bundle} 只找到 ${starts.length} 个 ${MARKER} 命中点，期望 ≥2`);
  const catalogs = [];
  for (const start of starts) {
    try {
      const { cat, bodyBytes, jsonBytes } = readCatalogAt(bundle, start);
      if (!cat || typeof cat !== 'object' || Array.isArray(cat)) continue;
      const { strings, nonString } = countStrings(cat);
      if (!strings) continue;
      catalogs.push({ start, bodyBytes, jsonBytes, cat, strings, nonString, namespaces: Object.keys(cat).length });
    } catch (e) {
      log(`! 偏移 ${start} 的字面量解析失败，跳过：${e.message}`);
    }
  }
  if (catalogs.length < 2) throw new Error(`可解析的目录只有 ${catalogs.length} 个（命中点 ${starts.length}），期望 2`);
  if (catalogs.length > 2) log(`! 命中 ${catalogs.length} 个可解析目录，按出现顺序取前两个`);
  // 约定：第一个 = translation，第二个 = review（与 01/02-extract 的既有口径一致）；
  // 若键数倒挂则告警——这说明上游调换了顺序，需要人看一眼再跑。
  const [trans, review] = catalogs;
  const swapSuspected = trans.strings < review.strings;
  if (swapSuspected) log(`! 警告：第一个目录键数(${trans.strings}) < 第二个(${review.strings})，顺序可能与既有口径相反`);
  log(`translation: ns=${trans.namespaces} strings=${trans.strings} @${trans.start}`);
  log(`review     : ns=${review.namespaces} strings=${review.strings} @${review.start}`);

  /* --- 2) 三份社区词典 --- */
  const asset = (rel) => path.join(REPO_ROOT, 'staging', rel);
  const readMaybe = (p) => (exists(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
  const kl = readMaybe(asset('klarkxy/assets/webapp-i18n.json'));
  const up = readMaybe(asset('upstream/translations/catalogs/zh.translation.json'));
  const upReview = readMaybe(asset('upstream/translations/catalogs/zh.review.json'));
  const gw = readMaybe(asset('goodway/data/i18n.mt.json'));
  const missingSources = [];
  if (!kl) missingSources.push('klarkxy/assets/webapp-i18n.json');
  if (!up) missingSources.push('upstream/.../zh.translation.json');
  if (!gw) missingSources.push('goodway/data/i18n.mt.json');
  if (missingSources.length) log(`! 缺词典（按缺层处理）：${missingSources.join(', ')}`);

  /* --- 3) translation 缺口 --- */
  // 嵌套命名空间（schedules/botOverview/...）递归展开到字符串叶子，键写成 `a~>b~>c`；
  // 扁平键保持原样（含点号的真实键如 `models.default` 不会被拆）
  const transPairs = [];
  for (const [ns, node] of Object.entries(trans.cat)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    for (const leaf of flattenStringLeaves(node)) transPairs.push({ ns, key: leaf.key, en: leaf.value });
  }
  const transIndex = new Map(transPairs.map((p) => [`${p.ns}\u0000${p.key}`, p]));
  // H8：标点归一后的二级索引（只用于匹配，不改源键）。多个源键归一后撞车则不使用，避免误配。
  const transNormIndex = new Map();
  const flatNormIndex = new Map();
  for (const p of transPairs) {
    const nid = `${p.ns}\u0000${normalizePunct(p.key)}`;
    if (!transNormIndex.has(nid)) transNormIndex.set(nid, []);
    transNormIndex.get(nid).push(p);
    const nflat = normalizePunct(`${p.ns}.${p.key}`);
    if (!flatNormIndex.has(nflat)) flatNormIndex.set(nflat, []);
    flatNormIndex.get(nflat).push(p);
  }
  const transMerged = new Map();
  const transStats = { kl: newLayerStats(), up: newLayerStats(), gw: newLayerStats() };
  const dropped = []; // H7：unknown key 留痕（跨 translation/review）
  const punctAudit = []; // H8：标点归一匹配留痕

  const addTrans = (layer, ns, key, zh, st, matchNote = null) => {
    st.in++;
    let pair = transIndex.get(`${ns}\u0000${key}`);
    let punct = null;
    if (!pair) {
      const cand = transNormIndex.get(`${ns}\u0000${normalizePunct(key)}`);
      if (cand && cand.length === 1) {
        pair = cand[0];
        punct = { kind: 'key', module: ns, sourceKey: key, targetKey: pair.key };
      }
    }
    if (!pair) {
      dropped.push({ source: layer, module: ns, key });
      return void st.extra++;
    }
    const id = `${pair.ns}\u0000${pair.key}`;
    if (transMerged.has(id)) return void st.dup++;
    const bad = validatePair(pair.en, zh);
    if (bad) {
      st.bad++;
      st.byReason[bad] = (st.byReason[bad] || 0) + 1;
      return;
    }
    transMerged.set(id, { zh, from: layer });
    st.hit++;
    if (punct) {
      st.punctNormalized++;
      punctAudit.push({ source: layer, ...punct, note: matchNote });
    }
  };

  for (const { ns, key, zh } of flattenLayer(kl)) addTrans('klarkxy', ns, key, zh, transStats.kl);
  for (const { ns, key, zh } of flattenLayer(up)) addTrans('upstream', ns, key, zh, transStats.up);
  // goodway：扁平 "ns.key" → { "English": "中文" }；只接受单 pair 且英文与目标源逐字一致
  {
    const nsSorted = Object.keys(trans.cat).sort((a, b) => b.length - a.length);
    const splitFlat = (flat) => {
      for (const ns of nsSorted) {
        if (flat.startsWith(ns + '.')) return { ns, key: flat.slice(ns.length + 1) };
      }
      return null;
    };
    const st = transStats.gw;
    for (const [flat, pair] of Object.entries(gw || {})) {
      st.in++;
      if (!pair || typeof pair !== 'object') continue;
      const pairs = Object.entries(pair);
      if (pairs.length !== 1) {
        st.multiPair++;
        continue;
      }
      let hit = null;
      let punct = null;
      const split = splitFlat(flat);
      if (split && transIndex.has(`${split.ns}\u0000${split.key}`)) {
        hit = transIndex.get(`${split.ns}\u0000${split.key}`);
      } else if (split) {
        // goodway 的复合键用 '.'：先按原样找，找不到再试「点 → 嵌套分隔符」
        // （嵌套 ns 的叶子在 en 目录里是 `a~>b`；只在精确未命中时回退，避免误配真实含点键）
        const alt = `${split.ns}\u0000${split.key.replace(/\./g, NESTED_SEP)}`;
        if (transIndex.has(alt)) hit = transIndex.get(alt);
      }
      if (!hit) {
        const cand = flatNormIndex.get(normalizePunct(flat));
        if (cand && cand.length === 1) {
          hit = cand[0];
          punct = { kind: 'flat-key', module: hit.ns, sourceKey: flat, targetKey: `${hit.ns}.${hit.key}` };
        }
      }
      if (!hit) {
        // 没有命中任何 en 键时，仍按 flat key 的第一个点切出「表面命名空间」，
        // 让 dropped-keys.json 的分组比全部塞进 (unknown) 更有用。
        let d = split;
        if (!d) {
          const dot = flat.indexOf('.');
          d = dot > 0 ? { ns: flat.slice(0, dot), key: flat.slice(dot + 1) } : { ns: '(unknown)', key: flat };
        }
        dropped.push({ source: 'goodway-mt', module: d.ns, key: d.key });
        st.extra++;
        continue;
      }
      const en = hit.en;
      const [gwEn, gwZh] = pairs[0];
      if (gwEn !== en) {
        if (normalizePunct(gwEn) !== normalizePunct(en)) {
          st.misaligned++;
          continue;
        }
        punct = { kind: 'english', module: hit.ns, sourceKey: gwEn, targetKey: en };
      }
      addTrans('goodway-mt', hit.ns, hit.key, gwZh, st, punct ? JSON.stringify(punct) : null);
      if (punct) {
        st.punctNormalized++;
        punctAudit.push({ source: 'goodway-mt', ...punct });
      }
    }
  }

  const transGap = [];
  let transUntranslatable = 0;
  for (const p of transPairs) {
    if (transMerged.has(`${p.ns}\u0000${p.key}`)) continue;
    if (!/[A-Za-z]/.test(p.en) || /\\u[0-9a-fA-F]{4}/.test(p.en)) {
      transUntranslatable++;
      continue;
    }
    transGap.push({
      class: 'i18next',
      module: p.ns,
      key: p.key,
      en: p.en,
      srcHash: srcHashOf(p.ns, p.key, p.en),
      scope: isUiNs(p.ns) ? 'devin' : 'rest',
    });
  }

  /* --- 4) review 缺口 --- */
  const revPairs = [];
  for (const [ns, node] of Object.entries(review.cat)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    for (const leaf of flattenStringLeaves(node)) revPairs.push({ ns, key: leaf.key, en: leaf.value });
  }
  const revIndex = new Map(revPairs.map((p) => [`${p.ns}\u0000${p.key}`, p]));
  const revNormIndex = new Map();
  for (const p of revPairs) {
    const nid = `${p.ns}\u0000${normalizePunct(p.key)}`;
    if (!revNormIndex.has(nid)) revNormIndex.set(nid, []);
    revNormIndex.get(nid).push(p);
  }
  const revMerged = new Map();
  const revStats = newLayerStats();
  for (const { ns, key: k, zh } of flattenLayer(upReview)) {
    revStats.in++;
    let pair = revIndex.get(`${ns}\u0000${k}`);
    let punct = null;
    if (!pair) {
      const cand = revNormIndex.get(`${ns}\u0000${normalizePunct(k)}`);
      if (cand && cand.length === 1) {
        pair = cand[0];
        punct = { kind: 'key', module: ns, sourceKey: k, targetKey: pair.key };
      }
    }
    if (!pair) {
      dropped.push({ source: 'upstream-review', module: ns, key: k });
      revStats.extra++;
      continue;
    }
    const id = `${pair.ns}\u0000${pair.key}`;
    if (revMerged.has(id)) {
      revStats.dup++;
      continue;
    }
    const bad = validatePair(pair.en, zh);
    if (bad) {
      revStats.bad++;
      revStats.byReason[bad] = (revStats.byReason[bad] || 0) + 1;
      continue;
    }
    revMerged.set(id, { zh, from: 'upstream' });
    revStats.hit++;
    if (punct) {
      revStats.punctNormalized++;
      punctAudit.push({ source: 'upstream-review', ...punct });
    }
  }
  const revGap = [];
  let revUntranslatable = 0;
  for (const p of revPairs) {
    if (revMerged.has(`${p.ns}\u0000${p.key}`)) continue;
    if (!/[A-Za-z]/.test(p.en)) {
      revUntranslatable++;
      continue;
    }
    revGap.push({
      class: 'review',
      module: p.ns,
      key: p.key,
      en: p.en,
      srcHash: srcHashOf(p.ns, p.key, p.en),
      scope: 'devin', // review 目录本身是 Devin 的评审面板
    });
  }

  /* --- 5) 语言包 A/B 两桶 --- */
  const nlsKeysFile = path.join(appDir, 'out/nls.keys.json');
  const nlsMsgsFile = path.join(appDir, 'out/nls.messages.json');
  if (!exists(nlsKeysFile) || !exists(nlsMsgsFile)) throw new Error(`缺少 nls.keys.json / nls.messages.json：${nlsKeysFile}`);
  const nlsKeys = JSON.parse(fs.readFileSync(nlsKeysFile, 'utf8'));
  const nlsMsgs = JSON.parse(fs.readFileSync(nlsMsgsFile, 'utf8'));
  const flat = [];
  let mi = 0;
  for (const [mod, keys] of nlsKeys) for (const k of keys) flat.push({ module: mod, key: k, en: nlsMsgs[mi++] });
  if (mi !== nlsMsgs.length) throw new Error(`nls 对位失败：keys 展平 ${mi} ≠ messages ${nlsMsgs.length}`);

  const packInfo = discoverPack(appDir);
  if (!packInfo) throw new Error('未找到 language-pack-zh-hans 的 translations/main.i18n.json');
  log(`pack: ${packInfo.file}  (${(fs.statSync(packInfo.file).size / 1048576).toFixed(1)} MB, from ${packInfo.from})`);
  const packDoc = JSON.parse(fs.readFileSync(packInfo.file, 'utf8'));
  const contents = packDoc.contents || {};
  const klPackDoc = readMaybe(asset('klarkxy/translations/main.i18n.json'));
  const klContents = klPackDoc?.contents || klPackDoc || {};

  // fail-closed：补丁态下语言包已被合并，langpackA/B 会塌陷且不报错 → 先探测再算
  const packGuard = detectTranslatedPack({ contents, flat });
  const packLooksPatched = !!packGuard.looksPatched;
  if (packLooksPatched) {
    const detail =
      `覆盖 ${(packGuard.coverage * 100).toFixed(1)}%（${packGuard.present}/${packGuard.sampled}）、` +
      `CJK ${(packGuard.cjkRatio * 100).toFixed(1)}%`;
    if (!opts.allowTranslatedPack) {
      throw new Error(
        `当前语言包疑似已被汉化（${detail}）：langpackA/B 会在补丁态下塌陷（2,248/3,953 → 119/49）。` +
          `请先 node bin/devin-zh.mjs --restore 再跑；确实要在补丁态取数据请加 --allow-translated-pack。`,
      );
    }
    log(`! 语言包疑似已被汉化（${detail}），按 --allow-translated-pack 继续；langpackA/B 可能失真`);
  } else if (packGuard.reason === 'insufficient-sample') {
    log(`! 语言包补丁态探测样本不足（${packGuard.sampled} 条纯英文短句），跳过该守卫`);
  } else {
    log(`pack guard: 正常（覆盖 ${(packGuard.coverage * 100).toFixed(1)}%、CJK ${(packGuard.cjkRatio * 100).toFixed(1)}%，样本 ${packGuard.sampled}）`);
  }

  const gapA = [];
  const gapB = [];
  const identity = [];
  const packStats = {
    modules: nlsKeys.length,
    keys: flat.length,
    packModules: Object.keys(contents).length,
    packEntries: 0,
    identity: 0,
    klCoverA: 0,
    klCoverB: 0,
    untranslatable: 0,
    punctNormalized: 0,
  };
  // H8：语言包/klarkxy 的键名标点归一索引（只用于匹配）
  const normTree = (doc) => {
    const out = new Map();
    for (const [mod, node] of Object.entries(doc || {})) {
      if (!node || typeof node !== 'object') continue;
      const m = new Map();
      for (const k of Object.keys(node)) {
        const nk = normalizePunct(k);
        if (!m.has(nk)) m.set(nk, []);
        m.get(nk).push(k);
      }
      if (m.size) out.set(mod, m);
    }
    return out;
  };
  const packNorm = normTree(contents);
  const klNorm = normTree(klContents);
  const normKey = (tree, mod, key) => {
    const cand = tree.get(mod)?.get(normalizePunct(key));
    return cand && cand.length === 1 ? cand[0] : null;
  };
  for (const { module: mod, key, en } of flat) {
    const node = contents[mod];
    let packKey = node && Object.hasOwn(node, key) ? key : normKey(packNorm, mod, key);
    let punct = null;
    if (packKey && packKey !== key) punct = { kind: 'pack-key', module: mod, sourceKey: key, targetKey: packKey };
    const hasEntry = !!(node && packKey && typeof node[packKey] === 'string' && node[packKey].trim() !== '');
    const bucket = node ? 'A' : 'B';
    if (hasEntry) {
      packStats.packEntries++;
      const zh = node[packKey];
      if (zh === en || (!hasCJK(zh) && zh.trim() && !BRAND_OK.test(zh.trim()))) {
        identity.push({ module: mod, key: packKey, en, zh, reason: zh === en ? 'identity' : 'no-cjk' });
        packStats.identity++;
      }
      if (punct) {
        packStats.punctNormalized++;
        punctAudit.push({ source: 'pack-official', ...punct });
      }
      continue;
    }
    const klNode = klContents[mod];
    let klKey = klNode && Object.hasOwn(klNode, key) ? key : normKey(klNorm, mod, key);
    const klZh = klKey && typeof klNode[klKey] === 'string' ? klNode[klKey] : null;
    if (klZh && validatePair(en, klZh) === null) {
      if (bucket === 'A') packStats.klCoverA++;
      else packStats.klCoverB++;
      if (klKey !== key) {
        packStats.punctNormalized++;
        punctAudit.push({ source: 'klarkxy-pack', kind: 'kl-pack-key', module: mod, sourceKey: key, targetKey: klKey });
      }
      continue;
    }
    if (!/[A-Za-z]/.test(en)) {
      packStats.untranslatable++;
      continue;
    }
    const entry = {
      class: bucket === 'A' ? 'pack-A' : 'pack-B',
      module: mod,
      key,
      en,
      srcHash: srcHashOf(mod, key, en),
      scope: isDevinModule(mod) || isHighFreq(mod) ? 'devin' : 'rest',
      bucket,
    };
    (bucket === 'A' ? gapA : gapB).push(entry);
  }

  /* --- 6) 写出 --- */
  const totals = {
    translation: transGap.length,
    review: revGap.length,
    langpackA: gapA.length,
    langpackB: gapB.length,
    total: transGap.length + revGap.length + gapA.length + gapB.length,
  };
  const scopeCounts = { devin: 0, rest: 0 };
  for (const e of [...transGap, ...revGap, ...gapA, ...gapB]) scopeCounts[e.scope]++;

  /* --- 6) H7/H8 审计 + 复数统计 --- */
  const droppedByNs = groupDropped(dropped);
  const droppedBySource = {};
  for (const d of dropped) droppedBySource[d.source] = (droppedBySource[d.source] || 0) + 1;
  const droppedUnique = new Set(dropped.map((d) => `${d.module || '(unknown)'}\u0000${d.key}`)).size;
  const punctByKind = {};
  for (const p of punctAudit) punctByKind[p.kind] = (punctByKind[p.kind] || 0) + 1;
  const pluralTrans = pluralStats(trans.cat);
  const pluralReview = pluralStats(review.cat);
  const dictHash = sha(
    JSON.stringify({
      translation: [...transMerged.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
      review: [...revMerged.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    }),
  );
  const droppedSummary = {
    total: dropped.length,
    uniqueTotal: droppedUnique,
    bySource: droppedBySource,
    namespaces: Object.keys(droppedByNs).length,
    topNamespaces: Object.entries(droppedByNs)
      .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([ns, rec]) => ({ ns, total: rec.total, bySource: rec.bySource })),
    samples: dropped.slice(0, 40),
  };
  const punctSummary = {
    total: punctAudit.length,
    byKind: punctByKind,
    samples: punctAudit.slice(0, 60),
  };

  const doc = {
    schema: 'devin-zh-gaps/v1',
    generatedAt: new Date().toISOString(),
    // 补丁态标记：为 true 时 langpackA/B 不可信（需 --allow-translated-pack 才会走到这里）
    packLooksPatched,
    packGuard,
    build: { commit: product.commit ?? null, version: product.version ?? null, windsurfVersion: product.windsurfVersion ?? null },
    inputs: {
      app: appDir,
      enBackup: {
        file: bundle,
        size: fs.statSync(bundle).size,
        note: bundleNote,
        markersFound: starts.length,
        swapSuspected,
        catalogs: [
          { class: 'translation', bodyStart: trans.start, bodyBytes: trans.bodyBytes, namespaces: trans.namespaces, strings: trans.strings, nonString: trans.nonString },
          { class: 'review', bodyStart: review.start, bodyBytes: review.bodyBytes, namespaces: review.namespaces, strings: review.strings, nonString: review.nonString },
        ],
      },
      nlsKeys: { file: nlsKeysFile, modules: nlsKeys.length, keys: flat.length },
      pack: { file: packInfo.file, from: packInfo.from, modules: Object.keys(contents).length, entries: packStats.packEntries },
      sources: {
        klarkxy: asset('klarkxy/assets/webapp-i18n.json'),
        upstream: asset('upstream/translations/catalogs/zh.translation.json'),
        upstreamReview: asset('upstream/translations/catalogs/zh.review.json'),
        goodway: asset('goodway/data/i18n.mt.json'),
        klarkxyPack: asset('klarkxy/translations/main.i18n.json'),
      },
      missingSources,
    },
    translation: {
      enNamespaces: trans.namespaces,
      enKeys: transPairs.length,
      merged: transMerged.size,
      gap: transGap.length,
      untranslatable: transUntranslatable,
      sources: transStats,
      entries: transGap,
    },
    review: {
      enNamespaces: review.namespaces,
      enKeys: revPairs.length,
      merged: revMerged.size,
      gap: revGap.length,
      untranslatable: revUntranslatable,
      sources: { upstream: revStats },
      entries: revGap,
    },
    langpack: {
      modules: packStats.modules,
      keys: packStats.keys,
      packModules: packStats.packModules,
      packEntries: packStats.packEntries,
      identity: packStats.identity,
      untranslatable: packStats.untranslatable,
      punctNormalized: packStats.punctNormalized,
      klarkxyCover: { A: packStats.klCoverA, B: packStats.klCoverB, total: packStats.klCoverA + packStats.klCoverB },
      gapA,
      gapB,
      identitySamples: identity.slice(0, 50),
    },
    droppedKeys: droppedSummary,
    punctNormalization: punctSummary,
    plural: { translation: pluralTrans, review: pluralReview },
    totals,
    scopeCounts,
  };

  const out = path.resolve(opts.out || path.join(dictDir, 'gaps.json'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  writeJsonAtomic(out, doc, 1);
  log(
    `gaps: translation=${totals.translation} review=${totals.review} packA=${totals.langpackA} packB=${totals.langpackB} total=${totals.total}` +
      `  (scope devin=${scopeCounts.devin} rest=${scopeCounts.rest})`,
  );
  log(`-> ${out} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB)`);

  /* --- 7) H7/H8 独立产物 + report/plural-report --- */
  const droppedDoc = {
    schema: 'devin-zh-dropped-keys/v1',
    generatedAt: doc.generatedAt,
    build: doc.build,
    total: dropped.length,
    uniqueTotal: droppedUnique,
    bySource: droppedBySource,
    namespaces: droppedByNs,
    samples: dropped.slice(0, 200),
  };
  const droppedPath = path.join(dictDir, 'dropped-keys.json');
  writeJsonAtomic(droppedPath, droppedDoc);
  log(`-> ${droppedPath} (${dropped.length} keys / ${Object.keys(droppedByNs).length} ns)`);

  const pluralDoc = {
    schema: 'devin-zh-plural-report/v1',
    generatedAt: doc.generatedAt,
    // 兼容旧消费方：translation 是 details 数组，families 是两目录的统计
    translation: pluralTrans.details,
    families: { translation: pluralTrans, review: pluralReview },
  };
  const pluralPath = path.join(dictDir, 'plural-report.json');
  writeJsonAtomic(pluralPath, pluralDoc);
  log(`-> ${pluralPath} (families=${pluralTrans.families}/${pluralReview.families}, halfPairs=${pluralTrans.halfPairs}/${pluralReview.halfPairs})`);

  const reportPath = path.join(dictDir, 'report.json');
  const prev = readJsonMaybe(reportPath) || {};
  const report = {
    ...prev,
    schema: 'devin-zh-report/v1',
    generatedAt: doc.generatedAt,
    build: doc.build,
    inputs: {
      app: appDir,
      enBackup: doc.inputs.enBackup,
      nlsKeys: doc.inputs.nlsKeys,
      pack: doc.inputs.pack,
      sources: doc.inputs.sources,
      missingSources,
      packLooksPatched,
      packGuard,
    },
    catalogs: {
      ...(prev.catalogs || {}),
      translationKeys: transPairs.length,
      reviewKeys: revPairs.length,
      translationNamespaces: trans.namespaces,
      reviewNamespaces: review.namespaces,
    },
    translation: {
      enKeys: transPairs.length,
      merged: transMerged.size,
      gap: transGap.length,
      untranslatable: transUntranslatable,
      sources: transStats,
    },
    review: {
      enKeys: revPairs.length,
      merged: revMerged.size,
      gap: revGap.length,
      untranslatable: revUntranslatable,
      sources: { upstream: revStats },
    },
    langpack: {
      modules: packStats.modules,
      keys: packStats.keys,
      packModules: packStats.packModules,
      packEntries: packStats.packEntries,
      identity: packStats.identity,
      untranslatable: packStats.untranslatable,
      punctNormalized: packStats.punctNormalized,
      klarkxyCover: doc.langpack.klarkxyCover,
      gapA: gapA.length,
      gapB: gapB.length,
    },
    nls: {
      ...(prev.nls || {}),
      totalKeys: flat.length,
      modules: nlsKeys.length,
      packModules: packStats.packModules,
      packEntries: packStats.packEntries,
      identity: packStats.identity,
      untranslatable: packStats.untranslatable,
      gapA: gapA.length,
      gapB: gapB.length,
      punctNormalized: packStats.punctNormalized,
    },
    droppedKeys: droppedSummary,
    punctNormalization: punctSummary,
    plural: { translation: pluralTrans, review: pluralReview },
    totals,
    scopeCounts,
    dictHash,
  };
  writeJsonAtomic(reportPath, report);
  log(`-> ${reportPath}`);
  return { doc, out, totals, droppedPath, pluralPath, reportPath, packLooksPatched };
}

/* ------------------------------ 审计辅助 ------------------------------ */

/** 按命名空间聚合被丢弃的 unknown key（H7） */
function groupDropped(list) {
  const byNs = {};
  for (const d of list) {
    const ns = d.module || '(unknown)';
    const rec = byNs[ns] || (byNs[ns] = { total: 0, bySource: {}, keys: [] });
    rec.total++;
    rec.bySource[d.source] = (rec.bySource[d.source] || 0) + 1;
    rec.keys.push({ source: d.source, key: d.key });
  }
  for (const rec of Object.values(byNs)) {
    rec.keys.sort((a, b) => a.key.localeCompare(b.key) || a.source.localeCompare(b.source));
    rec.unique = new Set(rec.keys.map((k) => k.key)).size;
  }
  return Object.fromEntries(Object.entries(byNs).sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0])));
}

/** 复数成对统计（A3b）：按 base key 聚合 _one/_other 等后缀 */
function pluralStats(cat) {
  const families = new Map();
  const suffixCounts = { zero: 0, one: 0, two: 0, few: 0, many: 0, other: 0 };
  for (const [ns, node] of Object.entries(cat || {})) {
    if (!node || typeof node !== 'object') continue;
    for (const key of Object.keys(node)) {
      const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(key);
      if (!m) continue;
      suffixCounts[m[2]]++;
      const id = `${ns}\u0000${m[1]}`;
      let rec = families.get(id);
      if (!rec) families.set(id, (rec = { ns, base: m[1], suffixes: new Set() }));
      rec.suffixes.add(m[2]);
    }
  }
  let halfPairs = 0;
  const details = [];
  for (const rec of families.values()) {
    const hasOne = rec.suffixes.has('one');
    const hasOther = rec.suffixes.has('other');
    if (hasOne === hasOther) continue;
    halfPairs++;
    details.push({
      ns: rec.ns,
      base: rec.base,
      action: hasOther ? 'copy_other_to_one' : 'copy_one_to_other',
      suffixes: [...rec.suffixes].sort(),
    });
  }
  details.sort((a, b) => a.ns.localeCompare(b.ns) || a.base.localeCompare(b.base));
  return {
    families: families.size,
    paired: families.size - halfPairs,
    halfPairs,
    details,
    suffixCounts,
  };
}

function readJsonMaybe(file) {
  try {
    return exists(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, obj, space = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, space));
  fs.renameSync(tmp, file);
}

function newLayerStats() {
  return { in: 0, hit: 0, bad: 0, extra: 0, dup: 0, multiPair: 0, misaligned: 0, punctNormalized: 0, byReason: {} };
}

/* ------------------------------ 入口 ------------------------------ */

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  try {
    const { totals, packLooksPatched } = await deriveGaps(opts);
    console.log(JSON.stringify({ ...totals, packLooksPatched }));
  } catch (e) {
    console.error(`错误：${e.message}`);
    process.exit(6);
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
