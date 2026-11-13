// 03-queue.mjs —— 构建 mt-queue：三类缺口（i18next translation / review / langpack A+B）
// 口径：DESIGN v3 §4.2/§4.3/§4.6/§4.7.2
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = "{{LOCAL_PATH}}";
const W = `${ROOT}/dict/_work`;
const DICT = `${ROOT}/dict`;
const DEVIN = "C:/Devin";

fs.mkdirSync(W, { recursive: true });
fs.mkdirSync(DICT, { recursive: true });

const rd = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const hasCJK = (s) => /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
const BRAND_OK = /^(Devin|Slack|MCP|ACU|URL|GitHub|GitLab|API|AI|CLI|VS Code|Windows|macOS|Linux|npm|Node(\.js)?|Python|Docker|Kubernetes|JSON|YAML|HTTP|HTTPS|SSH|PR|CI|CD|ID|OK|SSO|SAML|OAuth|Jira|Linear|Notion|Figma|Sentry|Datadog|PagerDuty|Google|Microsoft|Apple|Azure|AWS|GCP)$/i;
const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;

function sortedJSON(v) { return JSON.stringify(v); }
function placeholderMultiset(s) {
  const out = [];
  for (const m of s.matchAll(PLACE_RE)) out.push(m[0]);
  return out.sort();
}
function tagCounts(s) {
  const m = new Map();
  for (const x of s.matchAll(TAG_RE)) {
    const n = x[1].toLowerCase();
    m.set(n, (m.get(n) || 0) + 1);
  }
  return m;
}
function eqMap(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
// 返回 null 表示通过；否则返回拒绝原因
function validatePair(en, zh) {
  if (typeof zh !== "string" || zh.trim() === "") return "empty";
  if (zh === en) return "identity";
  if (!hasCJK(zh) && !BRAND_OK.test(zh.trim())) return "no-cjk";
  if (/\u0000|[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(zh)) return "control-char";
  if (/\\u[0-9a-fA-F]{4}/.test(zh)) return "literal-unicode-escape";
  if ((zh.match(/\{\{/g) || []).length !== (zh.match(/\}\}/g) || []).length) return "unbalanced-braces";
  if (sortedJSON(placeholderMultiset(en)) !== sortedJSON(placeholderMultiset(zh))) return "placeholder-mismatch";
  if (!eqMap(tagCounts(en), tagCounts(zh))) return "tag-mismatch";
  if ((en.match(/%%/g) || []).length !== (zh.match(/%%/g) || []).length) return "percent-mismatch";
  if ((en.match(/%s/g) || []).length !== (zh.match(/%s/g) || []).length) return "percent-s-mismatch";
  return null;
}
function mnemonicCount(s) {
  // &&X 或 (&X) 各算 1 个助记符
  const amp = (s.match(/&&[A-Za-z0-9]/g) || []).length;
  const paren = (s.match(/\(&&?[A-Za-z0-9]\)/g) || []).length;
  return amp + paren;
}
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// ---------- 1) i18next translation ----------
const en = rd(`${W}/en-catalog.json`);
const enNs = Object.keys(en);
const enPairs = []; // {ns, key, en}
for (const ns of enNs) {
  const v = en[ns];
  if (!v || typeof v !== "object" || Array.isArray(v)) continue;
  for (const [k, s] of Object.entries(v)) if (typeof s === "string") enPairs.push({ ns, key: k, en: s });
}
const enIndex = new Map(enPairs.map((p, i) => [`${p.ns}\u0000${p.key}`, p]));

const kl = rd(`${ROOT}/staging/klarkxy/assets/webapp-i18n.json`);
const up = rd(`${ROOT}/staging/upstream/translations/catalogs/zh.translation.json`);
const gw = rd(`${ROOT}/staging/goodway/data/i18n.mt.json`);

const stats = { kl: { in: 0, hit: 0, bad: 0, extra: 0, reasons: {} }, up: { in: 0, hit: 0, bad: 0, extra: 0, reasons: {} }, gw: { in: 0, hit: 0, bad: 0, extra: 0, multi: 0, misaligned: 0, reasons: {} } };
const merged = new Map(); // key -> {zh, from}
const bump = (o, r) => { o.reasons[r] = (o.reasons[r] || 0) + 1; };

function addSource(label, ns, key, zh) {
  const st = stats[label];
  st.in++;
  const id = `${ns}\u0000${key}`;
  if (!enIndex.has(id)) { st.extra++; return; }
  if (merged.has(id)) { st.hit++; return; } // 已被更高优先级覆盖
  const p = enIndex.get(id);
  const bad = validatePair(p.en, zh);
  if (bad) { st.bad++; bump(st, bad); return; }
  merged.set(id, { zh, from: label });
  st.hit++;
}

for (const ns of Object.keys(kl)) {
  const v = kl[ns];
  if (!v || typeof v !== "object") continue;
  for (const [k, zh] of Object.entries(v)) addSource("kl", ns, k, zh);
}
for (const ns of Object.keys(up)) {
  const v = up[ns];
  if (!v || typeof v !== "object") continue;
  for (const [k, zh] of Object.entries(v)) addSource("up", ns, k, zh);
}
// goodway：扁平 "ns.key" → {en: zh}；只接受单 pair 且 en 与目标源精确一致
const enNsSorted = [...enNs].sort((a, b) => b.length - a.length);
for (const [flat, obj] of Object.entries(gw)) {
  if (!obj || typeof obj !== "object") { stats.gw.in++; continue; }
  const pairs = Object.entries(obj);
  stats.gw.in++;
  if (pairs.length !== 1) { stats.gw.multi++; continue; }
  // 最长 ns 前缀匹配
  let matched = null;
  for (const ns of enNsSorted) {
    if (!flat.startsWith(ns + ".")) continue;
    const key = flat.slice(ns.length + 1);
    if (enIndex.has(`${ns}\u0000${key}`)) { matched = { ns, key }; break; }
  }
  if (!matched) { stats.gw.extra++; continue; }
  const { ns, key } = matched;
  const [gwEn, gwZh] = pairs[0];
  const p = enIndex.get(`${ns}\u0000${key}`);
  if (gwEn !== p.en) { stats.gw.misaligned++; continue; }
  addSource("gw", ns, key, gwZh);
}

// 缺口：无合法中文（含 en 不可翻译的纯符号/无 ASCII 字母 → 单独计数，不进队列）
const transGap = [];
let untranslatable = 0;
for (const p of enPairs) {
  const id = `${p.ns}\u0000${p.key}`;
  if (merged.has(id)) continue;
  if (!/[A-Za-z]/.test(p.en) || /\\u[0-9a-fA-F]{4}/.test(p.en)) { untranslatable++; continue; }
  transGap.push(p);
}

// ---------- 2) i18next review ----------
const enRev = rd(`${W}/en-review-catalog.json`);
const revZh = rd(`${ROOT}/staging/upstream/translations/catalogs/zh.review.json`);
const revPairs = [];
for (const ns of Object.keys(enRev)) {
  const v = enRev[ns];
  if (!v || typeof v !== "object" || Array.isArray(v)) continue;
  for (const [k, s] of Object.entries(v)) if (typeof s === "string") revPairs.push({ ns, key: k, en: s });
}
const revIndex = new Map(revPairs.map((p) => [`${p.ns}\u0000${p.key}`, p]));
const revMerged = new Map();
const revStats = { in: 0, hit: 0, bad: 0, extra: 0, reasons: {} };
for (const ns of Object.keys(revZh)) {
  const v = revZh[ns];
  if (!v || typeof v !== "object") continue;
  for (const [k, zh] of Object.entries(v)) {
    revStats.in++;
    const id = `${ns}\u0000${k}`;
    if (!revIndex.has(id)) { revStats.extra++; continue; }
    if (revMerged.has(id)) { revStats.hit++; continue; }
    const bad = validatePair(revIndex.get(id).en, zh);
    if (bad) { revStats.bad++; bump(revStats, bad); continue; }
    revMerged.set(id, { zh, from: "up" });
    revStats.hit++;
  }
}
const revGap = [];
let revUntranslatable = 0;
for (const p of revPairs) {
  if (revMerged.has(`${p.ns}\u0000${p.key}`)) continue;
  if (!/[A-Za-z]/.test(p.en)) { revUntranslatable++; continue; }
  revGap.push(p);
}

// ---------- 3) langpack ----------
const nlsKeys = rd(`${DEVIN}/App/resources/app/out/nls.keys.json`);
const nlsMsgs = rd(`${DEVIN}/App/resources/app/out/nls.messages.json`);
const flat = [];
let mi = 0;
for (const [mod, keys] of nlsKeys) for (const k of keys) flat.push({ mod, key: k, en: nlsMsgs[mi++] });
if (mi !== nlsMsgs.length) throw new Error(`messages 对位失败 ${mi} != ${nlsMsgs.length}`);

const PACK = `${DEVIN}/extensions/ms-ceintl.vscode-language-pack-zh-hans-1.131.0-universal/translations/main.i18n.json`;
const pack = rd(PACK).contents;
const klPack = rd(`${ROOT}/staging/klarkxy/translations/main.i18n.json`).contents;

const packGapA = [], packGapB = [], packIdentity = [];
let packHit = 0, klCoverA = 0, klCoverB = 0;
const perMod = {};
for (const { mod, key, en: e } of flat) {
  const pv = pack[mod];
  const hasEntry = pv && Object.prototype.hasOwnProperty.call(pv, key) && typeof pv[key] === "string" && pv[key] !== "";
  const kv = klPack[mod];
  const klHas = kv && typeof kv[key] === "string" && kv[key] !== "" && validatePair(e, kv[key]) === null;
  const bucket = pv ? "A" : "B";
  (perMod[mod] ||= { A: 0, B: 0, packHit: 0, gap: 0 });
  if (hasEntry) {
    packHit++;
    perMod[mod].packHit++;
    const zh = pv[key];
    // 入口存在但值为英文/品牌名 → 记 packIdentity，不进队列
    if (zh === e) { packIdentity.push({ module: mod, key, en: e, zh }); }
    else if (!hasCJK(zh) && zh.trim().length > 0 && !BRAND_OK.test(zh.trim())) {
      packIdentity.push({ module: mod, key, en: e, zh, reason: "no-cjk" });
    }
    perMod[mod][bucket]++;
    continue;
  }
  if (klHas) {
    if (bucket === "A") klCoverA++; else klCoverB++;
    perMod[mod][bucket]++;
    continue;
  }
  if (!/[A-Za-z]/.test(e)) continue; // 不可翻译，不入队
  (bucket === "A" ? packGapA : packGapB).push({ mod, key, en: e });
  perMod[mod][bucket]++;
  perMod[mod].gap++;
}

// ---------- Devin 自有模块识别 & 高频 UI 白名单 ----------
const isDevinMod = (m) =>
  /(^|\/)(devin|sessions|klark|windsurf)/i.test(m) ||
  /devin/i.test(m) ||
  m.startsWith("vs/sessions/");

const devinMods = new Set();
for (const m of Object.keys(nlsKeys.reduce((a, [mod]) => (a[mod] = 1, a), {}))) if (isDevinMod(m)) devinMods.add(m);
for (const { mod } of flat) if (isDevinMod(mod)) devinMods.add(mod);

// 高频 UI：顶栏/命令面板/设置首页/常用对话框/通知
const HIGH_FREQ_PREFIXES = [
  "vs/workbench/browser/parts/titlebar",
  "vs/workbench/browser/parts/editor",
  "vs/workbench/browser/parts/statusbar",
  "vs/workbench/browser/parts/activitybar",
  "vs/workbench/browser/parts/sidebar",
  "vs/workbench/browser/parts/notifications",
  "vs/workbench/browser/actions",
  "vs/workbench/services/notification",
  "vs/platform/quickinput",
  "vs/workbench/contrib/quickaccess",
  "vs/workbench/contrib/welcome",
  "vs/workbench/contrib/preferences",
  "vs/workbench/contrib/terminal",
  "vs/workbench/contrib/files",
  "vs/workbench/contrib/search",
  "vs/workbench/contrib/extensions",
  "vs/workbench/contrib/sourceControl",
  "vs/workbench/contrib/update",
  "vs/platform/actionWidget",
  "vs/platform/dialogs",
  "vs/platform/contextview",
  "vs/workbench/browser/parts/dialogs",
  "vs/workbench/browser",
];
const isHighFreq = (m) => HIGH_FREQ_PREFIXES.some((p) => m === p || m.startsWith(p + "/"));

// i18next 可见 UI 命名空间（第一批）
const UI_NS = new Set(["common", "tabs", "sidebar", "headerActions", "header", "nav", "navigation",
  "settings", "preferences", "toasts", "notifications", "notification", "errors", "dialogs", "dialog",
  "actions", "menu", "menus", "shortcuts", "commandPalette", "quickInput", "onboarding", "landing",
  "account", "billing", "usage", "budgets", "workspace", "repositories", "sessions", "session",
  "chat", "composer", "artifacts", "artifactShares", "automations", "automation", "knowledge",
  "members", "orgSettings", "accountTerms", "diffViewer", "ide", "landmarks", "jobProgress",
  "jobError", "agent", "collapsedToolbar", "checksPanel", "merge", "discussion", "overview",
  "connections", "upsell", "digest", "detail", "guide", "newVersionBanner", "endCard", "footer"]);
const isUiNs = (ns) => UI_NS.has(ns) || /^(common|tabs|sidebar|nav|settings|notification)/i.test(ns);

// ---------- 组装队列 ----------
const RUN = process.env.RUN_TAG || `${Date.now()}`;
const uid = (cls, mod, key) => `${RUN}-${process.pid}-${sha(`${cls}\u0000${mod}\u0000${key}`).slice(0, 12)}`;
const queue = [];
for (const p of transGap) queue.push({
  id: uid("i18next", p.ns, p.key), class: "i18next", module: p.ns, key: p.key, en: p.en,
  srcHash: sha(`${p.ns}\u0000${p.key}\u0000${p.en}`), batch: isUiNs(p.ns) ? 1 : 2,
});
for (const p of revGap) queue.push({
  id: uid("review", p.ns, p.key), class: "review", module: p.ns, key: p.key, en: p.en,
  srcHash: sha(`${p.ns}\u0000${p.key}\u0000${p.en}`), batch: 1,
});
for (const g of packGapA) queue.push({
  id: uid("pack-A", g.mod, g.key), class: "pack-A", module: g.mod, key: g.key, en: g.en,
  srcHash: sha(`${g.mod}\u0000${g.key}\u0000${g.en}`), batch: (devinMods.has(g.mod) || isHighFreq(g.mod)) ? 1 : 2,
});
for (const g of packGapB) queue.push({
  id: uid("pack-B", g.mod, g.key), class: "pack-B", module: g.mod, key: g.key, en: g.en,
  srcHash: sha(`${g.mod}\u0000${g.key}\u0000${g.en}`), batch: devinMods.has(g.mod) ? 1 : 2,
});

fs.writeFileSync(`${DICT}/mt-queue.json`, JSON.stringify(queue));
fs.writeFileSync(`${DICT}/packIdentity.json`, JSON.stringify(packIdentity, null, 1));

const byClass = {};
for (const q of queue) byClass[q.class] = (byClass[q.class] || 0) + 1;
const byBatch = { 1: queue.filter((q) => q.batch === 1).length, 2: queue.filter((q) => q.batch === 2).length };
const batchClass = {};
for (const q of queue) { (batchClass[q.batch] ||= {})[q.class] = (batchClass[q.batch][q.class] || 0) + 1; }

const out = {
  runTag: RUN,
  i18next: {
    enNamespaces: enNs.length, enStringKeys: enPairs.length,
    mergedHit: merged.size, targetFromDesign: 10743,
    gap: transGap.length, untranslatableSkipped: untranslatable,
    bySource: { kl: merged.size ? undefined : 0 },
    sources: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { in: v.in, hit: v.hit, bad: v.bad, extra: v.extra, reasons: v.reasons }])),
    fromDist: Object.entries(merged.values()).reduce((a, v) => (a[v.from] = (a[v.from] || 0) + 1, a), {}),
  },
  review: {
    enNamespaces: Object.keys(enRev).length, enStringKeys: revPairs.length,
    mergedHit: revMerged.size, targetFromDesign: 828, gap: revGap.length,
    untranslatableSkipped: revUntranslatable, sources: { up: { in: revStats.in, hit: revStats.hit, bad: revStats.bad, extra: revStats.extra, reasons: revStats.reasons } },
  },
  langpack: {
    modules: nlsKeys.length, keys: flat.length, packModules: Object.keys(pack).length, packEntries: packHit,
    packIdentity: packIdentity.length,
    gapA: packGapA.length, gapB: packGapB.length, gapTotal: packGapA.length + packGapB.length,
    designTargets: { A: 2314, B: 3902, total: 6216 },
    klarkxyCover: { A: klCoverA, B: klCoverB, total: klCoverA + klCoverB },
    devinModules: devinMods.size,
    devinGap: queue.filter((q) => (q.class === "pack-A" || q.class === "pack-B") && devinMods.has(q.module)).length,
  },
  queue: { total: queue.length, byClass, byBatch, batchClass },
  designTotal: 11331,
};
fs.writeFileSync(`${W}/queue-stats.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
