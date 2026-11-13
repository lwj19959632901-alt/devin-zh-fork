// 06-spotcheck.mjs —— 抽样复核：每类按约每 500 条抽 10 条，共 30 条
import fs from "node:fs";
import crypto from "node:crypto";

const ROOT = "{{LOCAL_PATH}}";
const W = `${ROOT}/dict/_work`;
const DICT = `${ROOT}/dict`;
const PROV = "mt-spark-x2.6";
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const jl = (p) => fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
const ok = new Map();
for (const o of jl(`${W}/mt-progress.jsonl`)) if (o.status === "ok") ok.set(o.id, o);
const vals = [...ok.values()];

const hasCJK = (s) => /[\u3400-\u4dbf\u4e00-\u9fff]/.test(s);
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;
const ph = (s) => [...s.matchAll(PLACE_RE)].map((m) => m[0]).sort().join("|");
const tg = (s) => { const m = new Map(); for (const x of s.matchAll(TAG_RE)) { const n = x[1].toLowerCase(); m.set(n, (m.get(n) || 0) + 1); } return [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(","); };
const mn = (s) => (s.match(/&&[A-Za-z0-9]/g) || []).length + (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;

function autoVerdict(e) {
  const problems = [];
  if (!hasCJK(e.zh)) problems.push("无中文");
  if (ph(e.en) !== ph(e.zh)) problems.push("占位符不一致");
  if (tg(e.en) !== tg(e.zh)) problems.push("标签不一致");
  if (mn(e.en) !== mn(e.zh)) problems.push("助记符不一致");
  if (e.zh.length > Math.max(12, e.en.length * 2 + 10)) problems.push("超长");
  // 术语抽查（源感知黑名单）
  const term = [[/\bagents?\b/i, "代理"], [/\b(repositor(?:y|ies)|repos?)\b/i, "代码库"], [/\breview(s|ed|ing)?\b/i, "评审"], [/\bchat(s|ted|ting)?\b/i, "聊天"], [/\baccounts?\b/i, "帐户"], [/\busage\b/i, "使用量"]];
  for (const [re, bad] of term) if (re.test(e.en) && e.zh.includes(bad)) problems.push(`术语:${bad}`);
  return problems.length ? problems.join("；") : "PASS";
}

// 分层抽样：每类按“排序后每 500 条取 10 条”的比例抽，合计 30
const plan = [
  ["i18next", 10], ["review", 3], ["pack-A", 8], ["pack-B", 9],
];
const sampled = [];
for (const [cls, n] of plan) {
  const list = vals.filter((v) => v.class === cls).sort((a, b) => (a.module + a.key).localeCompare(b.module + b.key));
  if (!list.length) continue;
  const step = Math.max(1, Math.floor(list.length / n));
  let picked = 0;
  for (let i = Math.floor(step / 2); i < list.length && picked < n; i += step) { sampled.push(list[i]); picked++; }
  // 不足则从头部补
  for (let i = 0; i < list.length && picked < n; i++) { if (!sampled.includes(list[i])) { sampled.push(list[i]); picked++; } }
}

const rows = sampled.map((e, i) => ({
  i: i + 1, class: e.class, batch: e.batch, module: e.module, key: e.key,
  en: e.en, zh: e.zh, auto: autoVerdict(e), srcHash: e.srcHash,
}));

// 统计自动门
const autoPass = rows.filter((r) => r.auto === "PASS").length;
const byClassTotals = {};
for (const [cls] of plan) byClassTotals[cls] = vals.filter((v) => v.class === cls).length;

const md = [];
md.push("# 机翻抽样复核（spot-check）");
md.push("");
md.push(`- 生成时间：${new Date().toISOString()}`);
md.push(`- 车道：\`llm.mjs chat --cloud spark\`（模型 spark-x2.6，provenance \`${PROV}\`）`);
md.push(`- 已写入条目：${vals.length}（i18next ${byClassTotals.i18next || 0} / review ${byClassTotals.review || 0} / pack-A ${byClassTotals["pack-A"] || 0} / pack-B ${byClassTotals["pack-B"] || 0}）`);
md.push(`- 抽样方法：按 class 分层，类内按 module+key 排序后等距抽样（约每 500 条抽 10 条的比例），共 ${rows.length} 条`);
md.push(`- 自动质量门：${autoPass}/${rows.length} PASS（占位符/标签/助记符/长度/术语黑名单）`);
md.push("");
md.push("| # | class | batch | module.key | 原文 | 译文 | 自动门 | 人工判定 |");
md.push("|---:|---|---:|---|---|---|---|---|");
for (const r of rows) {
  const clean = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, "↵");
  md.push(`| ${r.i} | ${r.class} | ${r.batch} | \`${r.module}.${r.key}\` | ${clean(r.en)} | ${clean(r.zh)} | ${r.auto} | PENDING |`);
}
md.push("");
md.push("## 结论");
md.push("");
md.push("- 自动门结果见上表；人工判定在复核后填写（通过率 < 90% 则该批不发布）。");
fs.writeFileSync(`${DICT}/spot-check.md`, md.join("\n"));
fs.writeFileSync(`${W}/spot-samples.json`, JSON.stringify(rows, null, 1));
console.log(JSON.stringify({ sampled: rows.length, autoPass, byClassTotals, autoFail: rows.filter((r) => r.auto !== "PASS").map((r) => [r.module, r.key, r.auto]) }, null, 1));
