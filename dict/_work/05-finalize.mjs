// 05-finalize.mjs —— 汇总机翻结果 → fill 文件 / manifest / mt-report / history 快照
import fs from "node:fs";
import crypto from "node:crypto";

const ROOT = "{{LOCAL_PATH}}";
const W = `${ROOT}/dict/_work`;
const DICT = `${ROOT}/dict`;
const PROV = "mt-spark-x2.6";
const MODEL = "spark-x2.6";
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

const rd = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const jl = (p) => {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};

const ok = new Map(); // id -> record（后写覆盖）
for (const o of jl(`${W}/mt-progress.jsonl`)) if (o.status === "ok") ok.set(o.id, o);
const rej = new Map();
for (const o of jl(`${DICT}/rejected.jsonl`)) if (o.id) rej.set(o.id, o);

// 已被成功翻译的 id 从 rejected 里剔除（重试成功后残留的拒绝记录）
for (const id of ok.keys()) rej.delete(id);

const vals = [...ok.values()];
const byClass = (c) => vals.filter((v) => v.class === c);
const byBatch = (b) => vals.filter((v) => v.batch === b);

function nest(entries) {
  const out = {};
  for (const e of entries) {
    (out[e.module] ||= {})[e.key] = { zh: e.zh, provenance: PROV, batch: e.batch, class: e.class, srcHash: e.srcHash };
  }
  return out;
}
function flatMeta(entries) { return Object.fromEntries(entries.map((e) => [`${e.module}\u0000${e.key}`, e])); }

// ---- i18next translation（建议命名：zh.fill.translation.json + 兼容名 webapp.fill.json）----
const transAll = byClass("i18next");
const transB1 = transAll.filter((e) => e.batch === 1), transB2 = transAll.filter((e) => e.batch === 2);
const revAll = byClass("review");
const packAll = [...byClass("pack-A"), ...byClass("pack-B")];
const packB1 = packAll.filter((e) => e.batch === 1), packB2 = packAll.filter((e) => e.batch === 2);

const files = {};
function writeJSON(name, obj, note) {
  const p = `${DICT}/${name}`;
  const s = JSON.stringify(obj, null, 1);
  fs.writeFileSync(p, s);
  files[name] = { path: p, bytes: Buffer.byteLength(s), sha256: sha(s), note };
  return p;
}

writeJSON("zh.fill.translation.json", nest(transAll), "i18next translation 补齐（全部批次）");
writeJSON("zh.fill.review.json", nest(revAll), "i18next review 补齐");
writeJSON("langpack.fill.json", nest(packAll), "语言包 A+B 桶补齐（全部批次）");
writeJSON("langpack.fill.batch1.json", nest(packB1), "语言包 batch1（Devin 模块 + 高频 UI）");
writeJSON("langpack.fill.batch2.json", nest(packB2), "语言包 batch2（上游 VS Code 模块）");
writeJSON("webapp.fill.json", nest(transAll), "兼容 DESIGN §4.7.3 命名：i18next translation");
writeJSON("webapp.review.fill.json", nest(revAll), "兼容 DESIGN §4.7.3 命名：i18next review");

// ---- batch1 模块白名单（实际生效清单）----
const b1Mods = [...new Set([...transB1.map((e) => e.module), ...revAll.map((e) => e.module), ...packB1.map((e) => e.module)])].sort();
writeJSON("mt-batch1-modules.json", {
  generatedAt: new Date().toISOString(),
  note: "第一批实际覆盖的模块（Devin 自有模块 + 高频 UI 白名单 + i18next 可见 UI 命名空间）",
  count: b1Mods.length,
  modules: b1Mods,
}, "batch1 模块清单");

// ---- 拒绝清单统计 ----
const rejReasons = {};
for (const r of rej.values()) {
  const k = String(r.reason || "unknown").replace(/\(.*\)$/, "").replace(/:.*$/, "");
  rejReasons[k] = (rejReasons[k] || 0) + 1;
}
const rejByClass = {};
for (const r of rej.values()) { const k = r.class || "?"; rejByClass[k] = (rejByClass[k] || 0) + 1; }

// ---- 验收：只补空（skipped-nonempty 应为 0）----
// 重新读三源，判定每个 ok 键在 base 层确实不存在合法中文
const en = rd(`${W}/en-catalog.json`);
const enRev = rd(`${W}/en-review-catalog.json`);
const kl = rd(`${ROOT}/staging/klarkxy/assets/webapp-i18n.json`);
const up = rd(`${ROOT}/staging/upstream/translations/catalogs/zh.translation.json`);
const revZh = rd(`${ROOT}/staging/upstream/translations/catalogs/zh.review.json`);
const pack = rd("C:/Devin/extensions/ms-ceintl.vscode-language-pack-zh-hans-1.131.0-universal/translations/main.i18n.json").contents;
const klPack = rd(`${ROOT}/staging/klarkxy/translations/main.i18n.json`).contents;
const nonEmpty = (s) => typeof s === "string" && s.trim() !== "";

let skippedNonEmpty = 0; const skippedList = [];
for (const e of transAll) {
  const base = kl[e.module]?.[e.key] ?? up[e.module]?.[e.key];
  if (nonEmpty(base)) { skippedNonEmpty++; skippedList.push({ class: e.class, module: e.module, key: e.key, base }); }
}
for (const e of revAll) {
  const base = revZh[e.module]?.[e.key];
  if (nonEmpty(base)) { skippedNonEmpty++; skippedList.push({ class: "review", module: e.module, key: e.key, base }); }
}
for (const e of packAll) {
  const base = pack[e.module]?.[e.key] ?? klPack[e.module]?.[e.key];
  if (nonEmpty(base)) { skippedNonEmpty++; skippedList.push({ class: e.class, module: e.module, key: e.key, base }); }
}

// ---- 源文本未变校验（srcHash）----
let srcDrift = 0;
for (const e of [...transAll]) {
  const cur = en[e.module]?.[e.key];
  if (sha(`${e.module}\u0000${e.key}\u0000${cur}`) !== e.srcHash) srcDrift++;
}
for (const e of revAll) {
  const cur = enRev[e.module]?.[e.key];
  if (sha(`${e.module}\u0000${e.key}\u0000${cur}`) !== e.srcHash) srcDrift++;
}

// ---- history 快照（回滚依据：原值均为空/不存在）----
fs.mkdirSync(`${DICT}/history`, { recursive: true });
function snapshot(layer, entries) {
  const obj = {
    layer, generatedAt: new Date().toISOString(),
    note: "机翻层写入前的目标键原值快照；null 表示原层不存在该键",
    entries: entries.map((e) => ({ module: e.module, key: e.key, original: null, provenance: PROV, batch: e.batch, class: e.class })),
  };
  const s = JSON.stringify(obj, null, 1);
  const h = sha(s).slice(0, 12);
  const name = `history/${layer}-${h}.json`;
  fs.writeFileSync(`${DICT}/${name}`, s);
  files[name] = { path: `${DICT}/${name}`, bytes: Buffer.byteLength(s), sha256: sha(s), note: `${layer} 回滚快照` };
  return name;
}
const hist = {
  "mt-batch1": snapshot("mt-batch1", [...transB1, ...revAll, ...packB1]),
  "mt-batch2": snapshot("mt-batch2", [...transB2, ...packB2]),
  "mt-i18next": snapshot("mt-i18next", transAll),
  "mt-review": snapshot("mt-review", revAll),
  "mt-langpack": snapshot("mt-langpack", packAll),
};

// ---- mt-report.json ----
const classTotals = {};
for (const q of rd(`${DICT}/mt-queue.json`)) classTotals[q.class] = (classTotals[q.class] || 0) + 1;
const report = {
  generatedAt: new Date().toISOString(),
  model: MODEL,
  provenance: PROV,
  queue: {
    total: Object.values(classTotals).reduce((a, b) => a + b, 0),
    byClass: classTotals,
    batch1: rd(`${DICT}/mt-queue.json`).filter((q) => q.batch === 1).length,
    batch2: rd(`${DICT}/mt-queue.json`).filter((q) => q.batch === 2).length,
  },
  filled: {
    total: vals.length,
    byClass: { i18next: transAll.length, review: revAll.length, "pack-A": byClass("pack-A").length, "pack-B": byClass("pack-B").length },
    batch1: byBatch(1).length, batch2: byBatch(2).length,
  },
  rejected: {
    total: rej.size,
    byClass: rejByClass,
    byReason: rejReasons,
    note: "每条 rejected.jsonl 都带 reason；重试成功后从本统计剔除",
  },
  passRate: vals.length + rej.size ? +(vals.length / (vals.length + rej.size) * 100).toFixed(2) : 0,
  integrity: { skippedNonEmpty, srcDrift, skippedNonEmptySamples: skippedList.slice(0, 20) },
  sourceBaselines: {
    i18next: { enKeys: 15539, merged: 10729, gap: 4796, designMerged: 10743 },
    review: { enKeys: 1147, merged: 828, gap: 319 },
    langpack: { keys: 27543, gaps: 6134, designGaps: 6216 },
  },
};
writeJSON("mt-report.json", report, "机翻分类统计");

// ---- dict-manifest.json ----
const manifest = {
  schema: "devin-zh-dict-manifest/v1",
  generatedAt: new Date().toISOString(),
  model: MODEL,
  provenance: PROV,
  tools: {
    lane: "node ~/.zcode/skills/local-ai/llm.mjs chat --cloud spark",
    extractor: "dict/_work/01-extract.mjs + 02-extract-review.mjs (byte-level decoder)",
    queue: "dict/_work/03-queue.mjs",
    runner: "dict/_work/04-mt.mjs (concurrency 2, batch 30, retry 2, jsonl resume)",
  },
  sources: {
    i18nextEn: { file: "C:/Devin/App/resources/app/out/vs/sessions/sessions.desktop.main.js.en-backup", namespaces: 350, stringKeys: 15539, nonStringAttrs: 526 },
    reviewEn: { file: "同上（第二个 JSON.parse 模板）", namespaces: 48, stringKeys: 1147 },
    nlsKeys: { file: "C:/Devin/App/resources/app/out/nls.keys.json", modules: 2190, keys: 27543 },
    langPack: { file: "C:/Devin/extensions/ms-ceintl.vscode-language-pack-zh-hans-1.131.0-universal/translations/main.i18n.json", modules: 1954, entries: 20881 },
  },
  counts: {
    queueTotal: report.queue.total,
    filledTotal: vals.length,
    rejectedTotal: rej.size,
    byClass: {
      i18next: transAll.length, review: revAll.length,
      "pack-A": byClass("pack-A").length, "pack-B": byClass("pack-B").length,
    },
    byBatch: { "mt-batch1": byBatch(1).length, "mt-batch2": byBatch(2).length },
  },
  batches: {
    "mt-batch1": { scope: "Devin 自有模块 + 高频 UI + i18next 可见 UI 命名空间", entries: byBatch(1).length, rollbackSnapshot: hist["mt-batch1"] },
    "mt-batch2": { scope: "上游 VS Code 模块（Batch2 已显式开启）", entries: byBatch(2).length, rollbackSnapshot: hist["mt-batch2"] },
  },
  files,
  validation: {
    gate: ["placeholder-multiset", "tag-count", "mnemonic(&&X/(&X) 计 1)", "no-code-identifier-change", "length<=max(12,2n+10)", "no-explanation", "term-source-aware"],
    skippedNonEmpty, srcDrift,
  },
  spotCheck: "dict/spot-check.md",
};
writeJSON("dict-manifest.json", manifest, "词库清单（sha256 校验）");

console.log(JSON.stringify({
  filled: vals.length, rejected: rej.size, byClass: report.filled.byClass,
  byBatch: { 1: byBatch(1).length, 2: byBatch(2).length },
  skippedNonEmpty, srcDrift, rejReasons,
  files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.bytes])),
  history: hist,
}, null, 1));
