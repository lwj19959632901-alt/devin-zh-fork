// 04-mt.mjs —— spark-x2.6 机翻执行器（jsonl 增量 + 断点续跑 + 并发 2 + 重试）
// 用法：node 04-mt.mjs --batch=1 [--limit=N] [--dry]
import fs from "node:fs";
import { spawn } from "node:child_process";
import crypto from "node:crypto";

const ROOT = "{{LOCAL_PATH}}";
const W = `${ROOT}/dict/_work`;
const QUEUE = `${ROOT}/dict/mt-queue.json`;
const OUT = `${W}/mt-progress.jsonl`;
const REJ = `${ROOT}/dict/rejected.jsonl`;
const LLM = "C:/Users/<user>/.zcode/skills/local-ai/llm.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true];
}));
const BATCH = Number(args.batch || 1);
const LIMIT = args.limit ? Number(args.limit) : Infinity;
const DRY = !!args.dry;
const CONCURRENCY = Number(args.conc || 2);
const PER_BATCH = Number(args.size || 30);
const MAX_CHARS = Number(args.maxchars || 4200);

const hasCJK = (s) => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
const BRAND_OK = /^(Devin|Slack|MCP|ACU|URL|GitHub|GitLab|API|AI|CLI|VS Code|Windows|macOS|Linux|npm|Node(\.js)?|Python|Docker|Kubernetes|JSON|YAML|HTTP|HTTPS|SSH|PR|CI|CD|ID|OK|SSO|SAML|OAuth|Jira|Linear|Notion|Figma|Sentry|Datadog|PagerDuty|Google|Microsoft|Apple|Azure|AWS|GCP)$/i;
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;

function placeholders(s) { const o = []; for (const m of s.matchAll(PLACE_RE)) o.push(m[0]); return o.sort().join("\u0001"); }
function tagSig(s) {
  const m = new Map();
  for (const x of s.matchAll(TAG_RE)) { const n = x[1].toLowerCase(); m.set(n, (m.get(n) || 0) + 1); }
  return [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(",");
}
function mnemonicCount(s) {
  return (s.match(/&&[A-Za-z0-9]/g) || []).length + (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;
}
function toks(s, re) { return [...s.matchAll(re)].map((m) => m[0]).sort().join("\u0001"); }
const TOK_URL = /https?:\/\/[^\s"'<>）)]+/g;
const TOK_TICK = /`[^`]+`/g;
const TOK_KEY = /\b(?:Ctrl|Cmd|Alt|Shift|Meta|Opt|Super)\+[A-Za-z0-9+]+/g;
const TOK_FLAG = /(?:^|\s)--[a-z][\w-]+/g;
const TOK_PATH = /(?:[A-Za-z]:)?(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]{1,6}\b/g;

const TERMS = [
  [/\bagents?\b/i, "代理", "智能体"],
  [/\bsub-?agents?\b/i, "代理", "子智能体"],
  [/\b(repositor(?:y|ies)|repos?)\b/i, "代码库", "仓库"],
  [/\breview(s|ed|ing)?\b/i, "评审", "审查"],
  [/\bchat(s|ted|ting)?\b/i, "聊天", "对话"],
  [/\baccounts?\b/i, "帐户", "账户"],
  [/\busage\b/i, "使用量", "用量"],
];

// 校验：返回 null 或原因
function gate(en, zh) {
  if (typeof zh !== "string" || !zh.trim()) return "empty";
  if (zh.trim() === en.trim()) return en.trim() === "" ? "empty" : "identity";
  const t = zh.trim();
  if (/^```/.test(t) || /```/.test(t)) return "code-fence";
  if (/^(译文|翻译)[：:]\s*/.test(t)) return "explanation-prefix";
  if (/^["“「'].*["”」']$/s.test(t) && !/^["“「']/.test(en.trim())) return "wrapped-quotes";
  if (/\n\s*\n/.test(t) && !/\n\s*\n/.test(en)) return "multi-paragraph";
  if (!hasCJK(t) && !BRAND_OK.test(t)) return "no-cjk";
  if (/\u0000|[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(t)) return "control-char";
  if ((t.match(/\{\{/g) || []).length !== (t.match(/\}\}/g) || []).length) return "unbalanced-braces";
  if (placeholders(en) !== placeholders(t)) return "placeholder-mismatch";
  if (tagSig(en) !== tagSig(t)) return "tag-mismatch";
  if ((en.match(/%%/g) || []).length !== (t.match(/%%/g) || []).length) return "percent-mismatch";
  if ((en.match(/%s/g) || []).length !== (t.match(/%s/g) || []).length) return "percent-s-mismatch";
  if (mnemonicCount(en) !== mnemonicCount(t)) return "mnemonic-mismatch";
  for (const re of [TOK_URL, TOK_TICK, TOK_KEY, TOK_FLAG]) {
    if (toks(en, re) !== toks(t, re)) return "identifier-changed";
  }
  const ep = [...en.matchAll(TOK_PATH)].map((m) => m[0]).sort().join("\u0001");
  const tp = [...t.matchAll(TOK_PATH)].map((m) => m[0]).sort().join("\u0001");
  if (ep && ep !== tp) return "path-changed";
  const maxLen = Math.max(12, en.length * 2 + 10);
  if (t.length > maxLen) return `too-long(${t.length}>${maxLen})`;
  return null;
}
// 术语归一（源感知）：记录 before/after
const termLog = [];
function termFix(en, zh) {
  let out = zh;
  for (const [re, bad, good] of TERMS) {
    if (!re.test(en)) continue;
    if (out.includes(bad)) { termLog.push({ en, before: out, after: out.split(bad).join(good), rule: `${bad}→${good}` }); out = out.split(bad).join(good); }
  }
  return out;
}

const PROMPT_HEAD = `你是专业软件本地化译者，把下面的英文 UI 文案翻译成简体中文。

规则：
1. 只输出一个 JSON 对象，格式 {"编号":"译文"}，编号与输入完全一致；不要输出任何解释、Markdown 代码块或多余字符。
2. 术语固定：Session=会话，Agent=智能体，subagent=子智能体，Repository/repo=仓库（禁用"代码库"），Review=审查（禁用"评审"），Usage & limits=用量与限制，New session=新建会话，Automation=自动化，Workspace=工作区，Budget=预算，Account=账户（禁用"帐户"），Chat=对话（禁用"聊天"），Settings=设置，Preferences=首选项，Extension=扩展，Notification=通知，Member=成员，Membership=成员资格，Invite=邀请，Team=团队，Permission=权限，Sign in=登录，Sign out=退出登录，Tab=标签页，Artifact=产物，Connection=连接，General=通用，Security=安全，Knowledge=知识，Knowledge base=知识库，Command palette=命令面板，Sidebar=侧边栏，Template=模板，Invoice=发票，Onboarding=入门引导，Diff=差异，Commit=提交，Automation=自动化。
3. 逐字保留：{{name}} 这类双花括号占位符、{0} 这类单花括号占位符、%s、%%、<tag>...</tag> 标签、反引号内的代码、URL、文件路径、快捷键（如 Ctrl+Shift+P）、CLI 参数（如 --verbose）。
4. &&F 是 Windows 助记符，译成"中文(&F)"，字母不变；例如 "&&File" → "文件(&F)"。
5. 不翻译代码标识符、产品名（Devin、Slack、GitHub、VS Code 等）、文件名。
6. UI 用语要短；原文没有句号就不要加句号；不要用引号包裹译文；不要解释。
7. 纯符号或无法翻译的条目原样返回。
输入 JSON（编号→英文）：`;

function buildPrompt(items) {
  const obj = {};
  items.forEach((it, i) => { obj[String(i + 1)] = it.en; });
  return `${PROMPT_HEAD}\n${JSON.stringify(obj)}`;
}

function runLLM(prompt, timeoutMs = 240000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [LLM, "chat", "--cloud", "spark", prompt], {
      cwd: W, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.stderr.on("data", (d) => (err += d.toString("utf8")));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e) }); });
  });
}

function stripBanner(s) {
  const lines = s.replace(/\r/g, "").split("\n");
  if (lines[0] && /^\[cloud:spark-x2\.6/.test(lines[0].trim())) lines.shift();
  return lines.join("\n").trim();
}
function parseJSONLoose(s) {
  let t = stripBanner(s);
  t = t.replace(/^```(?:json)?/i, "").replace(/```$/m, "").trim();
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  const cand = t.slice(i, j + 1);
  try { return JSON.parse(cand); } catch {}
  // 去掉行尾逗号
  try { return JSON.parse(cand.replace(/,\s*([}\]])/g, "$1")); } catch {}
  return null;
}

const queue = JSON.parse(fs.readFileSync(QUEUE, "utf8"));
const done = new Set();
if (fs.existsSync(OUT)) {
  for (const line of fs.readFileSync(OUT, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const o = JSON.parse(line); if (o.status === "ok" || o.status === "rejected") done.add(o.id); } catch {}
  }
}
let todo = queue.filter((q) => q.batch === BATCH && !done.has(q.id));
if (Number.isFinite(LIMIT)) todo = todo.slice(0, LIMIT);
// 同模块相邻，长文本单独成批
todo.sort((a, b) => (a.module === b.module ? 0 : a.module < b.module ? -1 : 1) || a.key.localeCompare(b.key));

const batches = [];
let cur = [], curChars = 0;
for (const it of todo) {
  const c = it.en.length + it.key.length + 24;
  if (cur.length && (cur.length >= PER_BATCH || curChars + c > MAX_CHARS)) { batches.push(cur); cur = []; curChars = 0; }
  cur.push(it); curChars += c;
}
if (cur.length) batches.push(cur);

console.log(JSON.stringify({ batch: BATCH, todo: todo.length, batches: batches.length, perBatch: PER_BATCH, conc: CONCURRENCY, dry: DRY }));
if (DRY) { console.log(JSON.stringify(batches[0]?.slice(0, 5), null, 1)); process.exit(0); }

const outFd = fs.openSync(OUT, "a");
const rejFd = fs.openSync(REJ, "a");
const write = (fd, obj) => fs.writeSync(fd, JSON.stringify(obj) + "\n");
let okCount = 0, rejCount = 0, batchFail = 0, emptyStreak = 0, stopped = false;
let bi = 0;

async function doBatch(items, idx) {
  if (stopped) return;
  const prompt = buildPrompt(items);
  let attempt = 0, result = null, lastErr = "";
  while (attempt < 3) {
    attempt++;
    const { code, out, err } = await runLLM(prompt);
    const body = stripBanner(out || "");
    if (!body) { emptyStreak++; lastErr = `empty(code=${code}) ${String(err).slice(0, 120)}`; if (emptyStreak >= 20) { stopped = true; console.error("STOP: 连续 20 批空回答"); return; } await sleep(2000 * attempt); continue; }
    emptyStreak = 0;
    const obj = parseJSONLoose(out);
    if (!obj || typeof obj !== "object") { lastErr = `parse-fail ${body.slice(0, 120).replace(/\n/g, " ")}`; await sleep(1500 * attempt); continue; }
    result = obj; break;
  }
  if (!result) {
    batchFail++;
    for (const it of items) {
      write(rejFd, { id: it.id, class: it.class, module: it.module, key: it.key, en: it.en, srcHash: it.srcHash, reason: `batch-failed:${lastErr}`, batch: BATCH, at: new Date().toISOString() });
      rejCount++;
    }
    console.error(`batch#${idx} FAILED ${items.length} items: ${lastErr}`);
    return;
  }
  items.forEach((it, i) => {
    const raw = result[String(i + 1)];
    if (typeof raw !== "string") {
      write(rejFd, { id: it.id, class: it.class, module: it.module, key: it.key, en: it.en, srcHash: it.srcHash, reason: "missing-in-response", batch: BATCH, at: new Date().toISOString() });
      rejCount++; return;
    }
    let zh = raw.trim();
    zh = termFix(it.en, zh);
    const reason = gate(it.en, zh);
    if (reason) {
      write(rejFd, { id: it.id, class: it.class, module: it.module, key: it.key, en: it.en, srcHash: it.srcHash, reason, candidate: zh.slice(0, 300), batch: BATCH, at: new Date().toISOString() });
      rejCount++; return;
    }
    write(outFd, { id: it.id, class: it.class, module: it.module, key: it.key, en: it.en, srcHash: it.srcHash, zh, status: "ok", batch: BATCH, at: new Date().toISOString() });
    okCount++;
  });
  if ((idx + 1) % 5 === 0) console.log(`progress batch#${idx + 1}/${batches.length} ok=${okCount} rej=${rejCount} fail=${batchFail}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 调度：两个 worker 从共享计数器取批
let next = 0;
async function worker2() {
  while (!stopped) {
    const i = next++;
    if (i >= batches.length) return;
    await doBatch(batches[i], i);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker2()));

fs.closeSync(outFd); fs.closeSync(rejFd);
if (termLog.length) {
  const p = `${ROOT}/dict/term-lint.json`;
  const prev = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : [];
  fs.writeFileSync(p, JSON.stringify(prev.concat(termLog), null, 1));
}
console.log(JSON.stringify({ done: true, batch: BATCH, ok: okCount, rejected: rejCount, batchFailed: batchFail, stopped, termFixes: termLog.length }));
