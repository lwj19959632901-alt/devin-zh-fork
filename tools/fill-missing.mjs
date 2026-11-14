#!/usr/bin/env node
// fill-missing.mjs —— 按 gaps.json 批量机翻缺口，产出 fill 层与词库清单
//
// 车道：node <llm 适配器> chat --cloud <model> "<prompt>"（默认 llm.mjs + spark-x2.6）
//   manifest / 记录里的 lane、provenance、model 必须反映**真实车道**：--lane / --provenance /
//   --model 显式指定，否则由 --llm 与 MT_MODEL / MT_PROVIDER 推导（shim 不会记成 spark）。
// 产出：
//   dict/zh.fill.translation.json   i18next translation 补空
//   dict/zh.fill.review.json        i18next review 补空
//   dict/langpack.fill.json         语言包 A+B 两桶补空
//   dict/dict-manifest.json         词库清单（sha256，供 src/dict.mjs 核对是否被手改）
//   dict/_work/fill-*.jsonl         增量进度（断点续跑依据）
//   dict/_work/rejected.jsonl       未过关条目（带 reason + candidate）
//
// 硬规则（题面）：{{x}} / {0} / <tag> / &&F 助记符必须逐条对齐；不过关进 rejected.jsonl。
// 断点续跑：id 带「时间戳-pid」前缀保证唯一，但续跑匹配用内容键
//          (class, module, key, srcHash)——id 跨进程必然不同，不能拿它当幂等键。
//
// 用法：node tools/fill-missing.mjs [--batch devin|rest|all] [--resume] [--dry]
//                                   [--size 20..40] [--conc 2] [--limit N] [--gaps <file>]
//                                   [--llm <adapter>] [--lane <label>] [--provenance <label>]
//                                   [--model <name>]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_PROVENANCE = 'mt-spark-x2.6';
const DEFAULT_MODEL = 'spark-x2.6';
const DEFAULT_LLM = 'C:/Users/<user>/.zcode/skills/local-ai/llm.mjs';

/** 当前生效的车道元数据（main 里按 CLI/环境变量解析；finalize 与 manifest 共用） */
const LANE = { provenance: DEFAULT_PROVENANCE, model: DEFAULT_MODEL, lane: `node ${DEFAULT_LLM} chat --cloud spark "<prompt>"` };
const slugModel = (m) => String(m).trim().toLowerCase().replace(/[^a-z0-9.+-]+/g, '-').replace(/^-+|-+$/g, '');

/* ------------------------------ CLI ------------------------------ */

const USAGE = `fill-missing.mjs —— 批量机翻缺口

用法：
  node tools/fill-missing.mjs [选项]

选项：
  --batch <devin|rest|all>  只做 Devin 模块与可见 UI 命名空间 / 只做其余 / 全部（默认 all）
  --resume                  跳过 dict/_work/fill-*.jsonl 里已成功的条目（内容键匹配）
  --dry                     只切批并打印首批预览，不调用 LLM
  --size <N>                每批条数，20..40（默认 30）
  --conc <N>                并发批数（默认 2）
  --limit <N>               本次最多处理 N 条（自测用）
  --gaps <file>             gaps.json（默认 <repo>/dict/gaps.json）
  --dict <dir>              输出目录（默认 <repo>/dict）
  --llm <file>              llm 适配器路径（默认 ${DEFAULT_LLM}）
  --lane <label>            写进 manifest 的车道描述（默认按 --llm / MT_MODEL / MT_PROVIDER 推导）
  --provenance <label>      写入 fill 的 provenance（默认 mt-<model>；spark 即 mt-spark-x2.6）
  --model <name>            车道模型名（默认 $MT_MODEL 或 spark-x2.6）
  --timeout <ms>            单批总超时（默认 240000）
  --idle-timeout <ms>       单批空闲看门狗（默认 90000；无任何输出即 kill）
  -h, --help                本帮助

退出码：0 成功  2 用法错误  3 车道不可用  6 环境错误（gaps.json 缺失等）`;

function parseArgs(argv) {
  const o = {
    batch: 'all',
    resume: false,
    dry: false,
    size: 30,
    conc: 2,
    limit: Infinity,
    gaps: null,
    dict: null,
    llm: DEFAULT_LLM,
    lane: null,
    provenance: null,
    model: null,
    timeout: 240000,
    idleTimeout: 90000,
    help: false,
  };
  const need = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} 缺少值`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--batch') o.batch = need(i, '--batch'), i++;
    else if (a.startsWith('--batch=')) o.batch = a.slice(8);
    else if (a === '--resume') o.resume = true;
    else if (a === '--dry') o.dry = true;
    else if (a === '--size') o.size = Number(need(i, '--size')), i++;
    else if (a.startsWith('--size=')) o.size = Number(a.slice(7));
    else if (a === '--conc') o.conc = Number(need(i, '--conc')), i++;
    else if (a.startsWith('--conc=')) o.conc = Number(a.slice(7));
    else if (a === '--limit') o.limit = Number(need(i, '--limit')), i++;
    else if (a.startsWith('--limit=')) o.limit = Number(a.slice(8));
    else if (a === '--gaps') o.gaps = need(i, '--gaps'), i++;
    else if (a.startsWith('--gaps=')) o.gaps = a.slice(7);
    else if (a === '--dict') o.dict = need(i, '--dict'), i++;
    else if (a.startsWith('--dict=')) o.dict = a.slice(7);
    else if (a === '--llm') o.llm = need(i, '--llm'), i++;
    else if (a.startsWith('--llm=')) o.llm = a.slice(6);
    else if (a === '--lane') o.lane = need(i, '--lane'), i++;
    else if (a.startsWith('--lane=')) o.lane = a.slice(7);
    else if (a === '--provenance') o.provenance = need(i, '--provenance'), i++;
    else if (a.startsWith('--provenance=')) o.provenance = a.slice(13);
    else if (a === '--model') o.model = need(i, '--model'), i++;
    else if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a === '--timeout') o.timeout = Number(need(i, '--timeout')), i++;
    else if (a.startsWith('--timeout=')) o.timeout = Number(a.slice(10));
    else if (a === '--idle-timeout') o.idleTimeout = Number(need(i, '--idle-timeout')), i++;
    else if (a.startsWith('--idle-timeout=')) o.idleTimeout = Number(a.slice(15));
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!['devin', 'rest', 'all'].includes(o.batch)) throw new Error(`--batch 只能是 devin|rest|all，收到 ${o.batch}`);
  if (!Number.isFinite(o.size) || o.size < 20 || o.size > 40) throw new Error(`--size 必须在 20..40，收到 ${o.size}`);
  if (!Number.isFinite(o.conc) || o.conc < 1 || o.conc > 8) throw new Error(`--conc 必须在 1..8，收到 ${o.conc}`);
  if (!Number.isFinite(o.timeout) || o.timeout < 1000) throw new Error(`--timeout 必须 ≥1000ms，收到 ${o.timeout}`);
  if (!Number.isFinite(o.idleTimeout) || o.idleTimeout < 1000) throw new Error(`--idle-timeout 必须 ≥1000ms，收到 ${o.idleTimeout}`);
  return o;
}

/* ------------------------------ 校验 ------------------------------ */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const BRAND_OK =
  /^(Devin|Slack|MCP|ACU|URL|GitHub|GitLab|API|AI|CLI|VS Code|Windows|macOS|Linux|npm|Node(\.js)?|Python|Docker|Kubernetes|JSON|YAML|HTTP|HTTPS|SSH|PR|CI|CD|ID|OK|SSO|SAML|OAuth|Jira|Linear|Notion|Figma|Sentry|Datadog|PagerDuty|Google|Microsoft|Apple|Azure|AWS|GCP)$/i;

/* --------------------------- H8 标点归一 --------------------------- */

const PUNCT_MAP = new Map([
  [0x2018, "'"],
  [0x2019, "'"],
  [0x201c, '"'],
  [0x201d, '"'],
  [0x2013, '-'],
  [0x2014, '-'],
]);
const PUNCT_RE = /[\u2018\u2019\u201c\u201d\u2013\u2014]/;

/** 只用于匹配与审计，不改写最终译文 */
export function normalizePunct(s) {
  const str = String(s);
  if (!PUNCT_RE.test(str)) return str;
  let out = '';
  for (const ch of str) out += PUNCT_MAP.get(ch.codePointAt(0)) ?? ch;
  return out;
}
/** 返回 null（无归一）或审计记录 */
export function punctAudit(en, zh) {
  const enN = normalizePunct(en);
  const zhN = normalizePunct(zh);
  if (enN === en && zhN === zh) return null;
  return {
    en: en !== enN ? { from: en, to: enN } : null,
    zh: zh !== zhN ? { from: zh, to: zhN } : null,
  };
}

/* --------------------------- H9 品牌 lint --------------------------- */

const BRAND_SWAP_RE = /\b(VS\s*Code|Windsurf|Cursor)\b/i;
/** 英文带 Devin、译文却换成竞品名 = 拒收 */
export function brandLint(en, zh) {
  return /\bDevin\b/i.test(en) && BRAND_SWAP_RE.test(zh) ? 'brand-swapped' : null;
}

/** 双花括号 {{x}} 与单花括号 {0}/{name} */
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;
const TOK_URL = /https?:\/\/[^\s"'<>）)]+/g;
const TOK_TICK = /`[^`]+`/g;
const TOK_KEY = /\b(?:Ctrl|Cmd|Alt|Shift|Meta|Opt|Super)\+[A-Za-z0-9+]+/g;
const TOK_FLAG = /(?:^|\s)--[a-z][\w-]+/g;
const TOK_PATH = /(?:[A-Za-z]:)?(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]{1,6}\b/g;

const sortedTokens = (s, re) => [...s.matchAll(re)].map((m) => m[0]).sort().join('\u0001');
const placeholders = (s) => sortedTokens(s, PLACE_RE);
function tagSig(s) {
  const m = new Map();
  for (const x of s.matchAll(TAG_RE)) {
    const n = x[1].toLowerCase();
    m.set(n, (m.get(n) || 0) + 1);
  }
  return [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(',');
}
/** 助记符：英文 &&F 与中文 (&F) 都算 1 个；自家输出要求严格等量 */
const mnemonicCount = (s) => (s.match(/&&[A-Za-z0-9]/g) || []).length + (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;

/** 返回 null（过关）或拒绝原因 */
export function gate(en, zh) {
  if (typeof zh !== 'string' || !zh.trim()) return 'empty';
  const raw = zh.trim();
  const t = normalizePunct(raw);
  const e = normalizePunct(en);
  if (t === e) return 'identity';
  // H9：英文含 Devin 而译文出现竞品名，直接拒收
  const brand = brandLint(en, raw);
  if (brand) return brand;
  if (/```/.test(raw)) return 'code-fence';
  if (/^(译文|翻译)[：:]\s*/.test(raw)) return 'explanation-prefix';
  if (/^["“「'].*["”」']$/s.test(raw) && !/^["“「']/.test(en.trim())) return 'wrapped-quotes';
  if (/\n\s*\n/.test(raw) && !/\n\s*\n/.test(en)) return 'multi-paragraph';
  if (!CJK.test(t) && !BRAND_OK.test(t)) return 'no-cjk';
  if (/\u0000|[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) return 'control-char';
  if ((t.match(/\{\{/g) || []).length !== (t.match(/\}\}/g) || []).length) return 'unbalanced-braces';
  // 占位符逐条对齐（多重集，顺序不计）
  if (placeholders(e) !== placeholders(t)) return 'placeholder-mismatch';
  // 标签成对与数量
  if (tagSig(e) !== tagSig(t)) return 'tag-mismatch';
  if ((e.match(/%%/g) || []).length !== (t.match(/%%/g) || []).length) return 'percent-mismatch';
  if ((e.match(/%s/g) || []).length !== (t.match(/%s/g) || []).length) return 'percent-s-mismatch';
  // 助记符：严格等量（&&F ↔ (&F) 均计 1）
  if (mnemonicCount(e) !== mnemonicCount(t)) return 'mnemonic-mismatch';
  for (const re of [TOK_URL, TOK_TICK, TOK_KEY, TOK_FLAG]) {
    if (sortedTokens(e, re) !== sortedTokens(t, re)) return 'identifier-changed';
  }
  const ep = sortedTokens(e, TOK_PATH);
  if (ep && ep !== sortedTokens(t, TOK_PATH)) return 'path-changed';
  const maxLen = Math.max(12, en.length * 2 + 10);
  if (raw.length > maxLen) return `too-long(${raw.length}>${maxLen})`;
  return null;
}

/* ---------------------------- 术语归一 ---------------------------- */

const TERMS = [
  [/\bagents?\b/i, '代理', '智能体'],
  [/\bsub-?agents?\b/i, '代理', '子智能体'],
  [/\b(repositor(?:y|ies)|repos?)\b/i, '代码库', '仓库'],
  [/\breview(s|ed|ing)?\b/i, '评审', '审查'],
  [/\bchat(s|ted|ting)?\b/i, '聊天', '对话'],
  [/\baccounts?\b/i, '帐户', '账户'],
  [/\busage\b/i, '使用量', '用量'],
];
export function termFix(en, zh) {
  let out = zh;
  const fixes = [];
  for (const [re, bad, good] of TERMS) {
    if (!re.test(en)) continue;
    if (out.includes(bad)) {
      out = out.split(bad).join(good);
      fixes.push(`${bad}→${good}`);
    }
  }
  return { zh: out, fixes };
}

/* ------------------------------ Prompt ------------------------------ */

const PROMPT_HEAD = `你是专业软件本地化译者，把下面的英文 UI 文案翻译成简体中文。

规则：
1. 只输出一个 JSON 对象，格式 {"编号":"译文"}，编号与输入完全一致；不要输出任何解释、Markdown 代码块或多余字符。
2. 术语固定：Session=会话，Agent=智能体，subagent=子智能体，Repository/repo=仓库（禁用"代码库"），Review=审查（禁用"评审"），Usage & limits=用量与限制，New session=新建会话，Automation=自动化，Workspace=工作区，Budget=预算，Account=账户（禁用"帐户"），Chat=对话（禁用"聊天"），Settings=设置，Preferences=首选项，Extension=扩展，Notification=通知，Member=成员，Membership=成员资格，Invite=邀请，Team=团队，Permission=权限，Sign in=登录，Sign out=退出登录，Tab=标签页，Artifact=产物，Connection=连接，General=通用，Security=安全，Knowledge=知识，Knowledge base=知识库，Command palette=命令面板，Sidebar=侧边栏，Template=模板，Invoice=发票，Onboarding=入门引导，Diff=差异，Commit=提交。
3. 逐字保留：{{name}} 这类双花括号占位符、{0} 这类单花括号占位符、%s、%%、<tag>...</tag> 标签、反引号内的代码、URL、文件路径、快捷键（如 Ctrl+Shift+P）、CLI 参数（如 --verbose）。
4. &&F 是 Windows 助记符，译成"中文(&F)"，字母不变、个数不变；例如 "&&File" → "文件(&F)"。原文没有助记符就不要新增。
5. 不翻译代码标识符、产品名（Devin、Slack、GitHub、VS Code 等）、文件名。
6. UI 用语要短；原文没有句号就不要加句号；不要用引号包裹译文；不要解释。
7. 纯符号或无法翻译的条目原样返回。
输入 JSON（编号→英文）：`;

export function buildPrompt(items) {
  const obj = {};
  items.forEach((it, i) => {
    obj[String(i + 1)] = it.en;
  });
  return `${PROMPT_HEAD}\n${JSON.stringify(obj)}`;
}

/* ------------------------------ 车道 ------------------------------ */

function runLLM(llmPath, prompt, { timeoutMs, idleMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [llmPath, 'chat', '--cloud', 'spark', prompt], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: -1, out: '', err: String(e), killed: 'spawn-error' });
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    let killed = null;
    let lastData = Date.now();
    let overallTimer = null;
    let idleTimer = null;

    const cleanup = () => {
      if (overallTimer) clearTimeout(overallTimer);
      if (idleTimer) clearInterval(idleTimer);
      overallTimer = null;
      idleTimer = null;
    };
    const finish = (res) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(res);
    };
    // H11：超时看门狗 + 空闲看门狗。任一命中都 kill 子进程，绝不把 wrapper 卡死。
    const kill = (reason) => {
      if (done || killed) return;
      killed = reason;
      err += `\n[watchdog:${reason}] no output for ${Date.now() - lastData}ms`;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
      // 某些 Windows 子树在 SIGKILL 后仍不触发 close；最多等 2 秒后强制收尾
      setTimeout(() => finish({ code: -1, out, err, killed: reason }), 2000).unref?.();
    };

    overallTimer = setTimeout(() => kill('timeout'), timeoutMs);
    const tick = Math.max(250, Math.min(1000, Math.floor(idleMs / 4) || 250));
    idleTimer = setInterval(() => {
      if (Date.now() - lastData > idleMs) kill('idle');
    }, tick);

    child.stdout.on('data', (d) => {
      lastData = Date.now();
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      lastData = Date.now();
      err += d.toString('utf8');
    });
    child.on('close', (code) => finish({ code, out, err, killed }));
    child.on('error', (e) => finish({ code: -1, out, err: String(e), killed: 'spawn-error' }));
  });
}

/** 剥掉首行车道横幅（`[cloud:spark-x2.6（讯飞 MaaS 免费额度）]`），并去掉代码围栏 */
export function stripBanner(s) {
  const lines = String(s).replace(/\r/g, '').split('\n');
  while (lines.length && /^\[cloud:[^\]]*\]$/.test(lines[0].trim())) lines.shift();
  return lines.join('\n').trim();
}

export function parseJsonLoose(s) {
  let t = stripBanner(s);
  t = t.replace(/^```(?:json)?/i, '').replace(/```\s*$/m, '').trim();
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  const cand = t.slice(i, j + 1);
  try {
    return JSON.parse(cand);
  } catch {
    /* 继续尝试容错 */
  }
  try {
    return JSON.parse(cand.replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return null;
  }
}

/* ------------------------------ 数据 ------------------------------ */

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const idKey = (e) => `${e.class}\u0000${e.module}\u0000${e.key}\u0000${e.srcHash}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 从 gaps.json 展平成统一条目列表 */
export function flattenGaps(doc) {
  const out = [];
  for (const e of doc?.translation?.entries || []) out.push({ ...e, class: 'i18next' });
  for (const e of doc?.review?.entries || []) out.push({ ...e, class: 'review' });
  for (const e of doc?.langpack?.gapA || []) out.push({ ...e, class: 'pack-A' });
  for (const e of doc?.langpack?.gapB || []) out.push({ ...e, class: 'pack-B' });
  for (const e of out) {
    if (!e.srcHash) e.srcHash = sha(`${e.module}\u0000${e.key}\u0000${e.en}`);
    if (!e.scope) e.scope = 'rest';
  }
  return out;
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 半行（进程被杀）忽略 */
    }
  }
  return out;
}

/** 已完成的内容键集合（跨所有 fill-*.jsonl） */
function loadDone(workDir) {
  const done = new Set();
  if (!fs.existsSync(workDir)) return done;
  for (const f of fs.readdirSync(workDir)) {
    if (!/^fill-.*\.jsonl$/.test(f)) continue;
    for (const r of readJsonl(path.join(workDir, f))) {
      if (r.status === 'ok' && r.zh) done.add(idKey(r));
    }
  }
  return done;
}

/** 把条目按 class+module 聚批，兼顾条数与字符预算；超长条目单独成批 */
function makeBatches(items, perBatch, maxChars) {
  const sorted = [...items].sort((a, b) => (a.class === b.class ? 0 : a.class < b.class ? -1 : 1) || (a.module === b.module ? 0 : a.module < b.module ? -1 : 1) || a.key.localeCompare(b.key));
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const it of sorted) {
    const cost = it.en.length + it.key.length + 24;
    const tooBig = cost > maxChars;
    if (cur.length && (cur.length >= perBatch || chars + cost > maxChars || cur[0].class !== it.class || cur[0].module !== it.module)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += cost;
    if (tooBig && cur.length === 1) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
  }
  if (cur.length) batches.push(cur);
  return batches;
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

  // 解析真实车道：CLI 显式 > 环境变量（MT_MODEL/MT_PROVIDER）> 默认 spark。
  // 这样用 shim 跑批时，manifest 里不会再出现 "spark" 的谎话。
  const envModel = process.env.MT_MODEL ? String(process.env.MT_MODEL).trim() : '';
  const envProvider = process.env.MT_PROVIDER ? String(process.env.MT_PROVIDER).trim() : '';
  const usedDefaultAdapter = path.resolve(o.llm) === path.resolve(DEFAULT_LLM);
  const model = o.model || envModel || (usedDefaultAdapter ? DEFAULT_MODEL : 'custom');
  LANE.model = model;
  LANE.provenance = o.provenance || `mt-${slugModel(model) || 'custom'}`;
  LANE.lane =
    o.lane ||
    `node ${o.llm} chat${envProvider ? ` --provider "${envProvider}"` : ''} --cloud ${model} "<prompt>"`;

  const gapsFile = path.resolve(o.gaps || path.join(REPO_ROOT, 'dict', 'gaps.json'));
  const dictDir = path.resolve(o.dict || path.join(REPO_ROOT, 'dict'));
  const workDir = path.join(dictDir, '_work');
  if (!fs.existsSync(gapsFile)) {
    console.error(`缺少 gaps.json：${gapsFile}（先跑 node tools/derive-gaps.mjs）`);
    process.exit(6);
  }
  if (!o.dry && !fs.existsSync(o.llm)) {
    console.error(`车道不可用：找不到 ${o.llm}`);
    process.exit(3);
  }
  fs.mkdirSync(workDir, { recursive: true });

  const gaps = JSON.parse(fs.readFileSync(gapsFile, 'utf8'));
  let all = flattenGaps(gaps);
  const totalGaps = all.length;

  if (o.batch !== 'all') all = all.filter((e) => e.scope === o.batch);
  const done = o.resume ? loadDone(workDir) : new Set();
  // 注意：resumedSkipped 必须在 --limit 之前算——先算 todo 再减，会把「被 limit 截断的」算成「续跑跳过」
  const afterResume = o.resume ? all.filter((e) => !done.has(idKey(e))) : all;
  const resumedSkipped = all.length - afterResume.length;
  let todo = afterResume;
  if (Number.isFinite(o.limit)) todo = todo.slice(0, o.limit);
  // 没有批可跑时（全部续跑跳过 / --limit 0）也要如实报剩余量
  const remainingAfterResume = all.filter((e) => !done.has(idKey(e))).length;

  const batches = makeBatches(todo, o.size, 4200);
  const runTag = `${Date.now()}`;
  const progressFile = path.join(workDir, `fill-${runTag}-${process.pid}.jsonl`);
  const rejFile = path.join(workDir, 'rejected.jsonl');

  console.error(
    JSON.stringify({
      gaps: totalGaps,
      batch: o.batch,
      selected: all.length,
      resumedSkipped,
      todo: todo.length,
      batches: batches.length,
      size: o.size,
      conc: o.conc,
      dry: o.dry,
      lane: LANE.lane,
      model: LANE.model,
      provenance: LANE.provenance,
      progress: path.basename(progressFile),
    }),
  );

  if (o.dry) {
    console.log(JSON.stringify({ dry: true, todo: todo.length, batches: batches.length, lane: LANE, firstBatch: batches[0]?.slice(0, 3) }, null, 1));
    return;
  }
  if (!batches.length) {
    console.log(
      JSON.stringify({
        batch: o.batch,
        done: 0,
        rejected: 0,
        remaining: remainingAfterResume,
        note: '没有待处理条目（gap 为空或都已续跑跳过）',
      }),
    );
    return;
  }

  const outFd = fs.openSync(progressFile, 'a');
  const rejFd = fs.openSync(rejFile, 'a');
  const write = (fd, obj) => fs.writeSync(fd, JSON.stringify(obj) + '\n');

  let next = 0;
  let okCount = 0;
  let rejCount = 0;
  let batchFail = 0;
  let emptyStreak = 0;
  let stopped = false;
  let termFixCount = 0;
  let punctCount = 0;
  const punctSamples = [];

  async function doBatch(items, idx) {
    if (stopped) return;
    const prompt = buildPrompt(items);
    let attempt = 0;
    let parsed = null;
    let lastErr = '';
    while (attempt < 3) {
      attempt++;
      const { code, out, err, killed } = await runLLM(o.llm, prompt, { timeoutMs: o.timeout, idleMs: o.idleTimeout });
      // 车道进程非零退出 = 适配器/凭据/端点错误：原样打印 stderr 并**立即停止**，
      // 不重试、不静默（重试只会把同一个错误掩盖成 "empty"）。
      if (!killed && code !== 0) {
        const rawErr = String(err || '').trim() || '(stderr 为空)';
        console.error(`[lane-error] exit=${code} lane=${LANE.lane}\n${rawErr}`);
        batchFail++;
        for (const it of items) {
          write(rejFd, { ...rec(it, idx), status: 'rejected', reason: `lane-error:exit=${code}`, attempt });
          rejCount++;
        }
        stopped = true;
        console.error(`STOP：车道报错，已停止后续批次（batch#${idx + 1}，${items.length} 条）`);
        return;
      }
      const body = stripBanner(out || '');
      if (!body) {
        emptyStreak++;
        lastErr = `${killed ? `watchdog-${killed}` : `empty(code=${code})`} ${String(err).slice(0, 160).replace(/\n/g, ' ')}`;
        console.error(`batch#${idx + 1} attempt ${attempt}/3 空回答：${lastErr}`);
        if (emptyStreak >= 20) {
          stopped = true;
          console.error('STOP：连续 20 批空回答，疑似车道不可用');
          return;
        }
        await sleep(2000 * attempt);
        continue;
      }
      emptyStreak = 0;
      const obj = parseJsonLoose(out);
      if (!obj || typeof obj !== 'object') {
        lastErr = `parse-fail ${body.slice(0, 140).replace(/\n/g, ' ')}`;
        console.error(`batch#${idx + 1} attempt ${attempt}/3 JSON 解析失败：${lastErr}`);
        await sleep(1500 * attempt);
        continue;
      }
      parsed = obj;
      break;
    }

    if (!parsed) {
      batchFail++;
      for (const it of items) {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason: `batch-failed:${lastErr}`, attempt });
        rejCount++;
      }
      console.error(`batch#${idx + 1} FAILED ${items.length} 条：${lastErr}`);
      return;
    }

    items.forEach((it, i) => {
      const raw = parsed[String(i + 1)] ?? parsed[i + 1];
      if (typeof raw !== 'string') {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason: 'missing-in-response', attempt });
        rejCount++;
        return;
      }
      const { zh: fixed, fixes } = termFix(it.en, raw.trim());
      if (fixes.length) termFixCount++;
      // H8：标点归一审计（比如 en 用 U+2019、模型回 U+0027），只记录不改写
      const pa = punctAudit(it.en, fixed);
      if (pa) {
        punctCount++;
        if (punctSamples.length < 20) punctSamples.push({ class: it.class, module: it.module, key: it.key, ...pa });
      }
      const reason = gate(it.en, fixed);
      if (reason) {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason, candidate: fixed.slice(0, 300), attempt });
        rejCount++;
        return;
      }
      write(outFd, { ...rec(it, idx), zh: fixed, status: 'ok', termFix: fixes.length ? fixes : undefined, punctNormalized: pa ? true : undefined });
      okCount++;
    });
    if ((idx + 1) % 5 === 0) {
      console.error(`progress batch#${idx + 1}/${batches.length} ok=${okCount} rej=${rejCount} fail=${batchFail}`);
    }
  }

  function rec(it, idx) {
    return {
      id: `${runTag}-${process.pid}-${sha(idKey(it)).slice(0, 12)}`,
      class: it.class,
      module: it.module,
      key: it.key,
      en: it.en,
      srcHash: it.srcHash,
      scope: it.scope,
      batch: idx + 1,
      at: new Date().toISOString(),
      provenance: LANE.provenance,
      model: LANE.model,
      lane: LANE.lane,
    };
  }

  async function worker() {
    while (!stopped) {
      const i = next++;
      if (i >= batches.length) return;
      await doBatch(batches[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.conc, batches.length) }, () => worker()));

  fs.closeSync(outFd);
  fs.closeSync(rejFd);
  console.error(`progress done: ok=${okCount} rej=${rejCount} batchFail=${batchFail} stopped=${stopped}`);

  const summary = finalize({
    dictDir,
    workDir,
    runTag,
    okCount,
    rejCount,
    batchFail,
    termFixCount,
    punctCount,
    punctSamples,
    totalGaps,
    gapsFile,
    batch: o.batch,
    selectedEntries: all,
  });
  console.log(JSON.stringify(summary, null, 1));
}

/* ------------------------------ 汇总 ------------------------------ */

function finalize({
  dictDir,
  workDir,
  runTag,
  okCount,
  rejCount,
  batchFail,
  termFixCount,
  punctCount,
  punctSamples,
  totalGaps,
  gapsFile,
  batch,
  selectedEntries,
}) {
  // 合并所有 ok 记录（后写覆盖：同内容键重试成功后以最新为准）
  const ok = new Map();
  for (const f of fs.readdirSync(workDir)) {
    if (!/^fill-.*\.jsonl$/.test(f)) continue;
    for (const r of readJsonl(path.join(workDir, f))) if (r.status === 'ok' && r.zh) ok.set(idKey(r), r);
  }
  // 拒绝记录也按内容键索引：重试成功后能清掉跨 run 的残留拒绝
  const rej = new Map();
  for (const r of readJsonl(path.join(workDir, 'rejected.jsonl'))) {
    if (r.status === 'rejected' && r.class && r.module && r.key) rej.set(idKey(r), r);
  }
  for (const r of ok.values()) rej.delete(idKey(r));

  const vals = [...ok.values()];
  const byClass = (c) => vals.filter((v) => v.class === c);

  const nest = (entries) => {
    const out = {};
    for (const e of entries) {
      (out[e.module] ||= {})[e.key] = {
        zh: e.zh,
        // 逐条沿用记录里的真实 provenance（续跑可混车道；缺省才回落到本次车道）
        provenance: e.provenance || LANE.provenance,
        model: e.model || LANE.model,
        class: e.class,
        srcHash: e.srcHash,
        batch: e.batch,
        at: e.at,
      };
    }
    return out;
  };

  const files = {};
  const writeJSON = (name, obj) => {
    const p = path.join(dictDir, name);
    const s = JSON.stringify(obj, null, 1);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, s);
    fs.renameSync(tmp, p);
    files[name] = { sha256: sha(s), bytes: Buffer.byteLength(s), role: 'mt-fill' };
    return { name, entries: countLeaves(obj) };
  };

  const trans = writeJSON('zh.fill.translation.json', nest(byClass('i18next')));
  const review = writeJSON('zh.fill.review.json', nest(byClass('review')));
  const pack = writeJSON('langpack.fill.json', nest([...byClass('pack-A'), ...byClass('pack-B')]));

  // 清单：保留既有被跟踪文件的指纹（src/dict.mjs 用它核对 fill 是否被手改）
  const tracked = [
    'webapp.translation.json',
    'webapp.review.json',
    'nls.devin.json',
    'nls.pack-fill.json',
    'dom.json',
    'mt-queue.json',
    'gaps.json',
    'report.json',
    'plural-report.json',
    'dropped-keys.json',
  ];
  for (const name of tracked) {
    const f = path.join(dictDir, name);
    if (!fs.existsSync(f)) continue;
    if (files[name]) continue;
    const buf = fs.readFileSync(f);
    files[name] = { sha256: sha(buf), bytes: buf.length, role: 'dict' };
  }

  const rejByReason = {};
  for (const r of rej.values()) {
    const k = String(r.reason || 'unknown').replace(/\(.*\)$/, '').replace(/:.*$/, '');
    rejByReason[k] = (rejByReason[k] || 0) + 1;
  }
  const rejByClass = {};
  for (const r of rej.values()) rejByClass[r.class || '?'] = (rejByClass[r.class || '?'] || 0) + 1;

  // H7：unknown-key 丢弃留痕（derive-gaps 产出；缺文件时明确 present=false，不静默）
  const droppedPath = path.join(dictDir, 'dropped-keys.json');
  let dropped = { present: false, file: droppedPath, total: 0, bySource: {}, namespaces: 0, samples: [] };
  if (fs.existsSync(droppedPath)) {
    try {
      const doc = JSON.parse(fs.readFileSync(droppedPath, 'utf8'));
      dropped = {
        present: true,
        file: droppedPath,
        sha256: sha(fs.readFileSync(droppedPath)),
        total: doc.total ?? 0,
        uniqueTotal: doc.uniqueTotal ?? null,
        bySource: doc.bySource || {},
        namespaces: Object.keys(doc.namespaces || {}).length,
        samples: (doc.samples || []).slice(0, 10),
      };
    } catch (e) {
      dropped = { present: true, file: droppedPath, error: e.message, total: 0, bySource: {}, namespaces: 0, samples: [] };
    }
  }

  // H6：记录本轮断言所依赖的产物指纹与实际数字，验收从产物读，不写死散文数字
  const evidence = {};
  for (const name of ['gaps.json', 'report.json', 'plural-report.json']) {
    const f = path.join(dictDir, name);
    if (!fs.existsSync(f)) continue;
    const buf = fs.readFileSync(f);
    const rec = { sha256: sha(buf), bytes: buf.length };
    if (name === 'gaps.json') {
      try {
        rec.totals = JSON.parse(buf.toString('utf8')).totals || null;
      } catch {
        /* 保留指纹 */
      }
    }
    if (name === 'report.json') {
      try {
        const doc = JSON.parse(buf.toString('utf8'));
        rec.totals = doc.totals || null;
        rec.pluralHalfPairs = doc.plural?.translation?.halfPairs ?? null;
        rec.droppedTotal = doc.droppedKeys?.total ?? null;
      } catch {
        /* 保留指纹 */
      }
    }
    evidence[name] = rec;
  }

  const remaining = selectedEntries.filter((e) => !ok.has(idKey(e))).length;

  const manifest = {
    schema: 'devin-zh-dict-manifest/v1',
    generatedAt: new Date().toISOString(),
    model: LANE.model,
    provenance: LANE.provenance,
    // 续跑可能混车道：把本轮实际用到的 provenance 全列出来（单车道时只有一个）
    provenanceSources: [...new Set(vals.map((v) => v.provenance || LANE.provenance))].sort(),
    tools: {
      lane: LANE.lane,
      gaps: 'tools/derive-gaps.mjs',
      filler: 'tools/fill-missing.mjs',
      gate: 'tools/gate-check.mjs',
    },
    gapsSource: { file: gapsFile, entries: totalGaps },
    evidence,
    counts: {
      filled: vals.length,
      byClass: {
        i18next: byClass('i18next').length,
        review: byClass('review').length,
        'pack-A': byClass('pack-A').length,
        'pack-B': byClass('pack-B').length,
      },
      rejected: rej.size,
      rejectedByClass: rejByClass,
      rejectedByReason: rejByReason,
      brandRejected: rejByReason['brand-swapped'] || 0,
      termFixes: termFixCount,
      punctNormalized: punctCount,
      remaining,
      thisRun: { batch, runTag, ok: okCount, rejected: rejCount, batchFailed: batchFail },
    },
    droppedKeys: dropped,
    punctNormalization: {
      entries: punctCount,
      samples: punctSamples,
      note: 'U+2018/2019/201C/201D/2013/2014 仅用于匹配归一；译文原样落盘',
    },
    files,
    fills: { translation: trans, review, langpack: pack },
    validation: {
      rules: [
        'placeholder-multiset: {{x}} 与 {0}/{name} 多重集逐条相等',
        'tag-count: <tag> 名称×次数相等',
        'mnemonic-equal: &&F 与 (&F) 均计 1，总数严格相等',
        'percent: %s / %% 计数相等',
        'identifier: URL/反引号代码/快捷键/CLI 参数/路径 逐字保留',
        'no-explanation / no-code-fence / no-wrapped-quotes / single-paragraph',
        'no-cjk-or-brand / control-char / length<=max(12,2n+10)',
        'brand-lint: 英文含 Devin 而译文含 VS Code/Windsurf/Cursor → brand-swapped',
        'punct-normalize: 引号/破折号归一后匹配并留痕',
      ],
      rejectedFile: path.join(workDir, 'rejected.jsonl'),
      watchdog: { timeoutMs: '--timeout', idleMs: '--idle-timeout', action: 'kill child + batch-failed' },
    },
  };
  const mName = 'dict-manifest.json';
  const mStr = JSON.stringify(manifest, null, 1);
  const mPath = path.join(dictDir, mName);
  const tmp = `${mPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, mStr);
  fs.renameSync(tmp, mPath);

  return {
    batch,
    lane: LANE,
    done: okCount,
    rejected: rejCount,
    remaining,
    runTag,
    filled: vals.length,
    byClass: manifest.counts.byClass,
    rejectedTotal: rej.size,
    rejectedByReason: rejByReason,
    termFixes: termFixCount,
    punctNormalized: punctCount,
    thisRun: { ok: okCount, rejected: rejCount, batchFailed: batchFail },
    files: { 'zh.fill.translation.json': trans.entries, 'zh.fill.review.json': review.entries, 'langpack.fill.json': pack.entries },
    manifest: { file: mPath, sha256: sha(mStr), bytes: Buffer.byteLength(mStr) },
  };
}

function countLeaves(obj) {
  let n = 0;
  for (const v of Object.values(obj || {})) if (v && typeof v === 'object') n += Object.keys(v).length;
  return n;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`未捕获错误：${e.stack || e.message}`);
    process.exit(6);
  });
}
