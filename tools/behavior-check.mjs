#!/usr/bin/env node
// behavior-check.mjs —— 打补丁后的行为级验收（只读 bundle，不写 C:/Devin）
//
// 断言（题面 §4）：
//   1) 350 个命名空间全覆盖；
//   2) 抽样 200 个 key 的译文含 CJK；
//   3) 抽样 50 条占位符/标签/助记符格式不变；
//   4) DOM 层白名单样例命中，聊天/代码区不命中。
//
// 实现方式：
//   - i18n：从 bundle 里取原始 en 目录（两个 JSON.parse(`…`) 字面量）与注入的
//     `const P={...}` 载荷，按命名空间/键对账；
//   - DOM：抽取追加的 IIFE，在 node:vm + 极简假 DOM 里真实执行，验证
//     `visit()`/MutationObserver 的命中与 SKIP（pre/code/textarea/.monaco-editor/
//     [contenteditable]）行为，而不是只看字符串。
//
// 输出：{checks, failures, ...}；failures>0 → 退出码 1。
// 用法：node tools/behavior-check.mjs [--json] [--bundle <file>] [--app <dir>]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { findLiteralStarts, readCatalogAt } from './derive-gaps.mjs';
import { flattenStringLeaves, flattenCatalog, countStringLeaves, NESTED_SEP } from '../src/dict.mjs';

import { DEFAULT_APP_DIR } from '../src/consts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_APP = DEFAULT_APP_DIR;
const DEFAULT_BUNDLE = path.join(DEFAULT_APP, 'out', 'vs', 'sessions', 'sessions.desktop.main.js');
const I18N_MARKER = '/*devin-zh-desktop:v1*/';
const DOM_MARKER = '/*devin-zh-desktop:dom:v1*/';
const CHUNK = 4 * 1024 * 1024;
const MIN_NAMESPACES = 350;

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const BRAND_OK =
  /^(Devin|Slack|MCP|ACU|URL|GitHub|GitLab|API|AI|CLI|VS Code|Windows|macOS|Linux|npm|Node(\.js)?|Python|Docker|Kubernetes|JSON|YAML|HTTP|HTTPS|SSH|PR|CI|CD|ID|OK|SSO|SAML|OAuth|Jira|Linear|Notion|Figma|Sentry|Datadog|PagerDuty|Google|Microsoft|Apple|Azure|AWS|GCP)$/i;
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;
const FORMAT_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}|<\/?[A-Za-z][\w:.-]*(?:\s[^>]*)?\/?>|&&[A-Za-z0-9]|%s|%%/;

/* --------------------------- 抽样口径（嵌套） --------------------------- */

/**
 * 把 en 目录与注入 payload 都按 `~>` 展平后配对，返回可用于 CJK/格式抽样的条目。
 * 嵌套命名空间（schedules/botOverview/…）的叶子因此也会被抽到，而不是永远看不见。
 *
 * @param {object} enCatalog 原 en 目录 {ns:{key:en}}（可含嵌套对象）
 * @param {object} zhPayload 注入载荷的 translation 段 {ns:{key:zh}}（可含嵌套对象）
 * @returns {{entries:Array<{ns:string,key:string,en:string,zh:string}>,
 *            nested:{leaves:number,payloadLeaves:number,namespaces:number}}}
 *   nested.leaves = payload 里键含 `~>` 的字符串叶子数；payloadLeaves = payload 全部字符串叶子数
 */
export function collectTransEntries(enCatalog, zhPayload) {
  const enFlat = flattenCatalog(enCatalog);
  const zhFlat = flattenCatalog(zhPayload);
  const entries = [];
  for (const ns of Object.keys(enFlat)) {
    const zhNode = zhFlat[ns];
    if (!zhNode) continue;
    for (const [key, en] of Object.entries(enFlat[ns])) {
      const zh = zhNode[key];
      if (typeof en !== 'string' || typeof zh !== 'string') continue;
      if (!/[A-Za-z]/.test(en) || /\\u[0-9a-fA-F]{4}/.test(en)) continue;
      entries.push({ ns, key, en, zh });
    }
  }
  let payloadLeaves = 0;
  let nestedLeaves = 0;
  const nestedNs = new Set();
  for (const [ns, node] of Object.entries(zhPayload || {})) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    for (const leaf of flattenStringLeaves(node)) {
      payloadLeaves++;
      if (leaf.key.includes(NESTED_SEP)) {
        nestedLeaves++;
        nestedNs.add(ns);
      }
    }
  }
  return { entries, nested: { leaves: nestedLeaves, payloadLeaves, namespaces: nestedNs.size } };
}

/* ------------------------- 命名空间豁免（E7） ------------------------- */

/** 纯标识符/占位值/品牌缩写：整个叶子只有字母数字与 ._@:/#-（如 acme / ACU / PRs / UTC / API） */
const IDENTIFIER_ONLY = /^[A-Za-z0-9_.@:/#-]+$/;

/**
 * 单个叶子是否“不可译”。返回 null 表示可译，否则返回原因。
 * 判定是通用谓词（非命名空间特例名单）：
 *   empty     —— 空串/纯空白
 *   no-letters —— 不含任何 ASCII 字母（纯标点/数字/符号，如 “ ”）
 *   identifier —— 整体匹配纯标识符/占位值/品牌缩写
 */
export function leafExemptionReason(value) {
  if (typeof value !== 'string' || value.trim() === '') return 'empty';
  if (!/[A-Za-z]/.test(value)) return 'no-letters';
  if (IDENTIFIER_ONLY.test(value.trim())) return 'identifier';
  return null;
}

/** 整组叶子都不可译时返回 {leaves, reason}，否则 null */
export function namespaceExemption(enNode) {
  const leaves = flattenStringLeaves(enNode || {});
  if (!leaves.length) return null;
  const reasons = new Set();
  for (const leaf of leaves) {
    const r = leafExemptionReason(leaf.value);
    if (!r) return null;
    reasons.add(r);
  }
  return { leaves: leaves.length, reason: [...reasons].sort().join('+') };
}

/** 整条只有单位/缩写 + 占位符/标签：去掉占位符与标签后，所有词都是缩写或品牌 */
const UNIT_TOKEN = /^[A-Z]{2,}[a-z]{0,2}$/;

export function isUnitOnlyEntry(en) {
  const str = String(en ?? '');
  const stripped = str.replace(PLACE_RE, ' ').replace(TAG_RE, ' ');
  if (!/[A-Za-z]/.test(stripped)) return true;
  const tokens = stripped.split(/[^A-Za-z]+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => UNIT_TOKEN.test(t) || BRAND_OK.test(t));
}

/**
 * 命名空间覆盖评估：缺失的 ns 若整组不可译则豁免并计入 covered
 * （分母不减，exempt 列表给出原因，便于审计）。
 */
export function assessNamespaces(enCatalog, zhPayload, minNamespaces) {
  const enNs = Object.keys(enCatalog || {});
  const zhNs = new Set(
    Object.keys(zhPayload || {}).filter((ns) => zhPayload[ns] && typeof zhPayload[ns] === 'object' && Object.keys(zhPayload[ns]).length > 0),
  );
  const missing = [];
  const exempt = [];
  let covered = 0;
  for (const ns of enNs) {
    if (zhNs.has(ns)) {
      covered++;
      continue;
    }
    const ex = namespaceExemption(enCatalog[ns]);
    if (ex) {
      covered++;
      exempt.push({ ns, ...ex });
      continue;
    }
    missing.push(ns);
  }
  return {
    expected: enNs.length,
    covered,
    missing,
    exempt,
    ok: missing.length === 0 && enNs.length >= minNamespaces,
  };
}

/* ------------------------------ CLI ------------------------------ */

const USAGE = `behavior-check.mjs —— 打补丁后的行为级验收

用法：
  node tools/behavior-check.mjs [--json] [--bundle <file>] [--app <dir>]

选项：
  --json             输出机器可读 JSON（stdout 只有 JSON）
  --bundle <file>    打补丁后的 sessions bundle
                     默认 <app>/out/vs/sessions/sessions.desktop.main.js
  --app <dir>        安装目录（默认 ${DEFAULT_APP}）
  --min-namespaces N 命名空间下限（默认 350；fixture 可调小）
  --cjk-sample N     CJK 抽样条数（默认 200）
  --placeholder-sample N  格式抽样条数（默认 50）
  --dom-sample N     DOM 白名单抽样条数（默认 10）
  -h, --help         本帮助

检查：
  1. 命名空间全覆盖（bundle 里的 en 目录 vs 注入载荷）
  2. 抽样 200 个 key：译文含 CJK（或纯品牌/符号）
  3. 抽样 50 条格式：{{x}} / {0} / <tag> / &&F / %s / %% 不变
  4. DOM 层：白名单命中；pre/code/textarea/.monaco-editor/[contenteditable]
     与聊天文本不命中（在 vm + 假 DOM 中真实执行 IIFE）

退出码：0 全通过  1 有失败  2 用法错误  6 环境错误（bundle 缺失等）`;

function parseArgs(argv) {
  const o = {
    json: false,
    bundle: null,
    app: null,
    help: false,
    minNamespaces: MIN_NAMESPACES,
    cjkSample: 200,
    placeholderSample: 50,
    domSample: 10,
  };
  const need = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} 缺少值`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--bundle') o.bundle = need(i, '--bundle'), i++;
    else if (a.startsWith('--bundle=')) o.bundle = a.slice(9);
    else if (a === '--app') o.app = need(i, '--app'), i++;
    else if (a.startsWith('--app=')) o.app = a.slice(6);
    else if (a === '--min-namespaces') o.minNamespaces = Number(need(i, '--min-namespaces')), i++;
    else if (a.startsWith('--min-namespaces=')) o.minNamespaces = Number(a.slice(17));
    else if (a === '--cjk-sample') o.cjkSample = Number(need(i, '--cjk-sample')), i++;
    else if (a.startsWith('--cjk-sample=')) o.cjkSample = Number(a.slice(13));
    else if (a === '--placeholder-sample') o.placeholderSample = Number(need(i, '--placeholder-sample')), i++;
    else if (a.startsWith('--placeholder-sample=')) o.placeholderSample = Number(a.slice(21));
    else if (a === '--dom-sample') o.domSample = Number(need(i, '--dom-sample')), i++;
    else if (a.startsWith('--dom-sample=')) o.domSample = Number(a.slice(13));
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  for (const [k, v] of [
    ['--min-namespaces', o.minNamespaces],
    ['--cjk-sample', o.cjkSample],
    ['--placeholder-sample', o.placeholderSample],
    ['--dom-sample', o.domSample],
  ]) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`${k} 必须是非负数字`);
  }
  return o;
}

/* --------------------------- 字节级定位 --------------------------- */

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 流式找 marker，返回字节偏移或 -1 */
export function findMarker(file, marker) {
  const needle = Buffer.from(marker, 'utf8');
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    let off = 0;
    let carry = Buffer.alloc(0);
    while (off < size) {
      const n = Math.min(CHUNK, size - off);
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, off);
      if (got <= 0) break;
      const window = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
      const at = window.indexOf(needle);
      if (at >= 0) return off - carry.length + at;
      carry = Buffer.from(window.subarray(Math.max(0, window.length - (needle.length - 1))));
      off += got;
    }
    return -1;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 从 fromByte 起找到 decl（如 `const P=` / `var P=`），随后按 JSON 花括号配对取对象。
 * 全程 latin1 读字节（1 char = 1 byte），最后一次性按 UTF-8 解码；跨块的 `\u` 不会被劈开。
 */
export function extractJsonObjectAfter(file, fromByte, decl) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    let off = fromByte;
    let pending = '';
    let stage = 0; // 0=找 decl，1=跳过空白等 '{'，2=收集对象
    let depth = 0;
    let inStr = false;
    let esc = false;
    let out = '';
    while (off < size) {
      const n = Math.min(CHUNK, size - off);
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, off);
      if (got <= 0) break;
      let s = pending + buf.toString('latin1', 0, got);
      pending = '';
      if (stage === 0) {
        const at = s.indexOf(decl);
        if (at < 0) {
          pending = s.slice(Math.max(0, s.length - (decl.length - 1)));
          off += got;
          continue;
        }
        s = s.slice(at + decl.length);
        stage = 1;
      }
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (stage === 1) {
          if (/\s/.test(c)) continue;
          if (c !== '{') throw new Error(`${decl} 后不是 JSON 对象（遇到 ${JSON.stringify(c)}）`);
          stage = 2;
          depth = 1;
          out = '{';
          continue;
        }
        out += c;
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') {
          inStr = true;
          continue;
        }
        if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) {
            return { json: Buffer.from(out, 'latin1').toString('utf8'), bytes: out.length };
          }
        }
      }
      off += got;
    }
    throw new Error(`未找到完整的 JSON 对象（${decl} @${fromByte}）`);
  } finally {
    fs.closeSync(fd);
  }
}

function readFrom(file, offset, maxBytes = 32 * 1024 * 1024) {
  const size = fs.statSync(file).size;
  const len = Math.min(maxBytes, Math.max(0, size - offset));
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, offset + got);
      if (n <= 0) break;
      got += n;
    }
    return buf.subarray(0, got).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/* ---------------------------- 抽样工具 ---------------------------- */

export function sampleEvery(list, n) {
  if (list.length <= n) return [...list];
  // 固定种子洗牌：避免「等距取样」与 key 排序周期同相（例如每 ns 恰好 2 个
  // 占位符键时，step=14 会永远只取到同一类键）。确定性保证复跑结果一致。
  const idx = [...list.keys()];
  let seed = 0x9e3779b9;
  for (let i = idx.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, n).map((i) => list[i]);
}

function placeholderSig(s) {
  const out = [];
  for (const m of s.matchAll(PLACE_RE)) out.push(m[0]);
  return out.sort().join('\u0001');
}
function tagSig(s) {
  const m = new Map();
  for (const x of s.matchAll(TAG_RE)) {
    const n = x[1].toLowerCase();
    m.set(n, (m.get(n) || 0) + 1);
  }
  return [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(',');
}
const mnemonicCount = (s) => (s.match(/&&[A-Za-z0-9]/g) || []).length + (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;
const countOf = (s, re) => (s.match(re) || []).length;

/* ---------------------------- 假 DOM ---------------------------- */

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentNode = null;
    this.nextSibling = null;
  }
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.childNodes = [];
    this.parentNode = null;
    this.nextSibling = null;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  append(...nodes) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
    }
    for (let i = 0; i < this.childNodes.length; i++) this.childNodes[i].nextSibling = this.childNodes[i + 1] || null;
    return this;
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  matches(selectorList) {
    for (const raw of String(selectorList).split(',')) {
      const s = raw.trim();
      if (!s) continue;
      if (s === '*') return true;
      if (s.startsWith('.')) {
        const cls = String(this.attrs.get('class') || '')
          .split(/\s+/)
          .filter(Boolean);
        if (cls.includes(s.slice(1))) return true;
      } else if (s.startsWith('[')) {
        const m = /^\[([\w-]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(s);
        if (m && this.attrs.has(m[1]) && (m[2] === undefined || this.attrs.get(m[1]) === m[2])) return true;
      } else if (/^[A-Za-z][\w-]*$/.test(s)) {
        if (this.tagName === s.toUpperCase()) return true;
      }
    }
    return false;
  }
  closest(selectorList) {
    let n = this;
    while (n && n.nodeType === 1) {
      if (n.matches(selectorList)) return n;
      n = n.parentNode;
    }
    return null;
  }
  querySelectorAll(selectorList) {
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType !== 1) continue;
        if (c.matches(selectorList)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

function makeDomHarness() {
  const root = new FakeElement('html');
  const body = new FakeElement('body');
  root.append(body);
  const state = { inst: null };
  class FakeMO {
    constructor(cb) {
      this.cb = cb;
      state.inst = this;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const windowObj = {};
  const documentObj = { documentElement: root, body };
  return { root, body, windowObj, documentObj, FakeMO, state };
}

/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (o.help) {
    console.log(USAGE);
    return;
  }

  const appDir = path.resolve(o.app || DEFAULT_APP);
  const bundle = path.resolve(o.bundle || path.join(appDir, 'out', 'vs', 'sessions', 'sessions.desktop.main.js'));
  if (!exists(bundle)) {
    const out = { checks: 0, failures: 1, ok: false, exitCode: 6, bundle, error: `bundle 不存在：${bundle}` };
    console.log(o.json ? JSON.stringify(out, null, 2) : JSON.stringify(out));
    process.exit(6);
  }

  let passed = 0;
  const failures = [];
  const assert = (name, ok, detail) => {
    if (ok) passed++;
    else failures.push({ name, ...detail });
  };
  const summary = {
    bundle,
    marker: { i18n: false, dom: false },
    namespaces: null,
    nested: { leaves: 0, payloadLeaves: 0, namespaces: 0 },
    samples: { cjk: null, placeholder: null, dom: null },
  };

  // 1) marker
  const i18nAt = findMarker(bundle, I18N_MARKER);
  const domAt = findMarker(bundle, DOM_MARKER);
  summary.marker = { i18n: i18nAt >= 0, dom: domAt >= 0 };
  assert('bundle-patched:i18n-marker', i18nAt >= 0, { bundle, marker: I18N_MARKER });
  if (i18nAt < 0) {
    return finish(o, summary, passed, failures);
  }

  // 2) 注入载荷
  let payload;
  try {
    payload = JSON.parse(extractJsonObjectAfter(bundle, i18nAt, 'const P=').json);
  } catch (e) {
    assert('payload-parse', false, { error: e.message });
    return finish(o, summary, passed, failures);
  }
  const zhTrans = payload?.translation && typeof payload.translation === 'object' ? payload.translation : null;
  assert('payload-shape:translation', !!zhTrans, { keys: payload && typeof payload === 'object' ? Object.keys(payload) : [] });
  if (!zhTrans) return finish(o, summary, passed, failures);

  // 3) 原 en 目录（注入不删除原字面量，只在其前面/旁边加脚手架）
  const cats = [];
  let starts = [];
  try {
    starts = findLiteralStarts(bundle);
    for (const start of starts) {
      try {
        const { cat } = readCatalogAt(bundle, start);
        if (!cat || typeof cat !== 'object' || Array.isArray(cat)) continue;
        // 字符串叶子递归计数（嵌套 ns 计入；否则排序口径会比注入载荷少一成）
        const strings = countStringLeaves(cat);
        if (strings) cats.push({ cat, strings, start });
      } catch {
        /* 非目录字面量 */
      }
    }
  } catch (e) {
    assert('en-catalog-parse', false, { error: e.message, starts: starts.length });
    return finish(o, summary, passed, failures);
  }
  cats.sort((a, b) => b.strings - a.strings);
  assert('en-catalog-count', cats.length >= 2, { found: cats.length, starts: starts.length });
  if (!cats.length) return finish(o, summary, passed, failures);
  const enTrans = cats[0];
  // 命名空间覆盖：缺中文的 ns 若整组叶子都不可译（纯标点/纯标识符），计入 covered 并进 exempt
  const nsAssess = assessNamespaces(enTrans.cat, zhTrans, o.minNamespaces);
  summary.namespaces = {
    expected: nsAssess.expected,
    covered: nsAssess.covered,
    missing: nsAssess.missing.length,
    exempt: nsAssess.exempt,
  };
  assert('namespaces:full-coverage', nsAssess.ok, {
    expected: nsAssess.expected,
    covered: nsAssess.covered,
    missing: nsAssess.missing.slice(0, 30),
    exempt: nsAssess.exempt,
    min: o.minNamespaces,
  });

  // 4) 抽样 200 key：译文含 CJK（或纯品牌/符号）
  // 两侧都按 `~>` 展平后再配对：嵌套命名空间的叶子也进入抽样，不再只覆盖 payload 顶层
  const collected = collectTransEntries(enTrans.cat, zhTrans);
  const transEntries = collected.entries;
  summary.nested = collected.nested;
  transEntries.sort((a, b) => a.ns.localeCompare(b.ns) || a.key.localeCompare(b.key));
  const cjkSample = sampleEvery(transEntries, o.cjkSample);
  let cjkBad = 0;
  let cjkExempt = 0;
  const cjkExemptSamples = [];
  for (const e of cjkSample) {
    // 单位/缩写 + 占位符（如 `ACUs ({{label}})`）不含可译单词，zh 无 CJK 是正常的
    if (isUnitOnlyEntry(e.en)) {
      cjkExempt++;
      if (cjkExemptSamples.length < 8) cjkExemptSamples.push({ ns: e.ns, key: e.key, en: e.en.slice(0, 120), zh: e.zh.slice(0, 120) });
      continue;
    }
    const ok = CJK.test(e.zh) || BRAND_OK.test(e.zh.trim());
    if (!ok) cjkBad++;
    assert(`cjk:${e.ns}.${e.key}`, ok, { en: e.en.slice(0, 120), zh: e.zh.slice(0, 120) });
  }
  summary.samples.cjk = {
    requested: o.cjkSample,
    sampled: cjkSample.length,
    failed: cjkBad,
    exempt: cjkExempt,
    exemptSamples: cjkExemptSamples,
    candidates: transEntries.length,
  };
  if (cjkSample.length < o.cjkSample) {
    assert('cjk-sample-size', false, { requested: o.cjkSample, sampled: cjkSample.length, candidates: transEntries.length });
  }

  // 5) 抽样 50 条格式：占位符/标签/助记符/百分号
  const formatCandidates = transEntries.filter((e) => FORMAT_RE.test(e.en));
  const fmtSample = sampleEvery(formatCandidates, o.placeholderSample);
  let fmtBad = 0;
  for (const e of fmtSample) {
    let reason = null;
    if (placeholderSig(e.en) !== placeholderSig(e.zh)) reason = 'placeholder-mismatch';
    else if (tagSig(e.en) !== tagSig(e.zh)) reason = 'tag-mismatch';
    else if (countOf(e.en, /%%/g) !== countOf(e.zh, /%%/g)) reason = 'percent-mismatch';
    else if (countOf(e.en, /%s/g) !== countOf(e.zh, /%s/g)) reason = 'percent-s-mismatch';
    else if (mnemonicCount(e.en) !== mnemonicCount(e.zh)) reason = 'mnemonic-mismatch';
    if (reason) fmtBad++;
    assert(`format:${e.ns}.${e.key}`, !reason, { reason, en: e.en.slice(0, 160), zh: e.zh.slice(0, 160) });
  }
  summary.samples.placeholder = {
    requested: o.placeholderSample,
    sampled: fmtSample.length,
    failed: fmtBad,
    candidates: formatCandidates.length,
  };
  if (fmtSample.length < o.placeholderSample) {
    assert('placeholder-sample-size', false, { requested: o.placeholderSample, sampled: fmtSample.length, candidates: formatCandidates.length });
  }

  // 6) DOM 层：真实执行追加的 IIFE
  if (domAt < 0) {
    assert('bundle-patched:dom-marker', false, { marker: DOM_MARKER, need: 'DOM 层缺失（--verify 应同时检查）' });
  } else {
    let domCode = '';
    let domPayload = null;
    try {
      domCode = readFrom(bundle, domAt);
      domPayload = JSON.parse(extractJsonObjectAfter(bundle, domAt, 'var P=').json);
    } catch (e) {
      assert('dom-payload-parse', false, { error: e.message });
    }
    if (domPayload) {
      const harness = makeDomHarness();
      let domError = null;
      try {
        const sandbox = {
          document: harness.documentObj,
          window: harness.windowObj,
          MutationObserver: harness.FakeMO,
          console: { log() {}, warn() {}, error() {} },
        };
        vm.createContext(sandbox);
        new vm.Script(domCode, { filename: 'devin-zh-dom.js' }).runInContext(sandbox);
      } catch (e) {
        domError = e.message;
      }
      const api = harness.windowObj.__devinZhDom;
      assert('dom:runtime-initialized', !domError && !!api, { error: domError, api });
      if (!domError && api) {
        const exact = domPayload.exact && typeof domPayload.exact === 'object' ? domPayload.exact : {};
        const pairs = Object.entries(exact)
          .filter(([en, zh]) => typeof zh === 'string' && CJK.test(zh) && en.length >= 4 && en.length <= 60)
          .filter(([en]) => !/[{}<>%$]|&&|\n|\r/.test(en) && en.trim() === en)
          .slice(0, o.domSample);
        let domHit = 0;
        for (const [en, zh] of pairs) {
          const host = new FakeElement('div');
          const button = new FakeElement('button');
          button.append(new FakeText(en));
          host.append(button);
          harness.body.append(host);
          try {
            harness.state.inst.cb([{ addedNodes: [host] }]);
          } catch {
            /* 断言会记录 */
          }
          const got = button.firstChild ? button.firstChild.nodeValue : null;
          const ok = got === zh;
          if (ok) domHit++;
          assert(`dom-hit:${en.slice(0, 40)}`, ok, { en, expect: zh, got });
        }
        summary.samples.dom = { requested: o.domSample, sampled: pairs.length, hit: domHit, exact: Object.keys(exact).length, templates: (domPayload.tpl || []).length };
        if (!pairs.length && o.domSample > 0) assert('dom-sample-size', false, { exact: Object.keys(exact).length });

        // 代码区/可编辑区：同一个白名单键放在 SKIP 容器里必须不译
        const codePair = pairs[0] || ['Settings', '设置'];
        const skipCases = [
          ['pre-code', 'pre', [['code', null]], codePair[0]],
          ['monaco', 'div', [['div', { class: 'monaco-editor' }]], codePair[0]],
          ['contenteditable', 'div', [['span', { contenteditable: 'true' }]], codePair[0]],
          ['textarea', 'textarea', [], codePair[0]],
        ];
        for (const [name, outerTag, inner, text] of skipCases) {
          const host = new FakeElement('div');
          let node = null;
          if (inner.length) {
            node = new FakeElement(inner[0][0], inner[0][1] || {});
            node.append(new FakeText(text));
            if (outerTag === 'pre') {
              const pre = new FakeElement('pre');
              pre.append(node);
              host.append(pre);
            } else {
              host.append(node);
            }
          } else {
            node = new FakeElement(outerTag);
            node.append(new FakeText(text));
            host.append(node);
          }
          harness.body.append(host);
          try {
            harness.state.inst.cb([{ addedNodes: [host] }]);
          } catch {
            /* ignore */
          }
          const got = node.firstChild ? node.firstChild.nodeValue : null;
          assert(`dom-skip:${name}`, got === text, { text, got });
        }

        // 聊天/转录区：任意消息文本不得被 DOM 层改写
        const chatCases = [
          'User: how do I refactor this function?',
          `${codePair[0]} for this chat session`,
          'Here is the diff:\n- old\n+ new',
        ];
        for (let i = 0; i < chatCases.length; i++) {
          const host = new FakeElement('div', { class: 'chat-transcript' });
          const p = new FakeElement('p');
          p.append(new FakeText(chatCases[i]));
          host.append(p);
          harness.body.append(host);
          try {
            harness.state.inst.cb([{ addedNodes: [host] }]);
          } catch {
            /* ignore */
          }
          const got = p.firstChild ? p.firstChild.nodeValue : null;
          assert(`dom-chat:${i}`, got === chatCases[i], { text: chatCases[i], got });
        }
      }
    }
  }

  return finish(o, summary, passed, failures);
}

function finish(o, summary, passed, failures) {
  const out = {
    checks: passed,
    failures: failures.length,
    ok: failures.length === 0,
    exitCode: failures.length ? 1 : 0,
    bundle: summary.bundle,
    marker: summary.marker,
    namespaces: summary.namespaces,
    nested: summary.nested,
    samples: summary.samples,
    failureList: failures.slice(0, 60),
    generatedAt: new Date().toISOString(),
  };
  if (o.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    const lines = [];
    lines.push(`bundle      ${out.bundle}`);
    lines.push(`markers     i18n=${out.marker.i18n} dom=${out.marker.dom}`);
    if (out.namespaces) {
      const ex = out.namespaces.exempt?.length ? ` exempt=${out.namespaces.exempt.length}` : '';
      lines.push(`namespaces  ${out.namespaces.covered}/${out.namespaces.expected} (missing ${out.namespaces.missing}${ex})`);
    }
    if (out.nested) lines.push(`nested      leaves=${out.nested.leaves} / payloadLeaves=${out.nested.payloadLeaves} (${out.nested.namespaces} ns)`);
    if (out.samples.cjk) lines.push(`cjk sample  ${out.samples.cjk.sampled - out.samples.cjk.failed}/${out.samples.cjk.sampled}`);
    if (out.samples.placeholder) lines.push(`fmt sample  ${out.samples.placeholder.sampled - out.samples.placeholder.failed}/${out.samples.placeholder.sampled}`);
    if (out.samples.dom) lines.push(`dom sample  hit=${out.samples.dom.hit}/${out.samples.dom.sampled} exact=${out.samples.dom.exact}`);
    lines.push(`result      checks=${out.checks} failures=${out.failures}`);
    for (const f of out.failureList) lines.push(`  FAIL ${f.name} ${JSON.stringify({ ...f, name: undefined })}`);
    console.log(lines.join('\n'));
  }
  process.exit(failures.length ? 1 : 0);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`未捕获错误：${e.stack || e.message}`);
    process.exit(6);
  });
}
