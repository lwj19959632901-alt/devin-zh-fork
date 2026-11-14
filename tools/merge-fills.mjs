#!/usr/bin/env node
// merge-fills.mjs —— 汇总多机器/多次运行的 jsonl，单机生成三份 fill JSON + dict-manifest.json
//
// 输入：dict/_work/fill-*.jsonl（fill-missing.mjs 产物）与 shard-*.jsonl（shard-fill.mjs 产物）
// 去重：class|module|key；status=ok 优先；同键多条时保留 at 最晚的一条（冲突计数）。
// 校验：占位符 {{x}}/{0}/{name} 与 <tag> 对照 gaps.json 源文一致、en===zh 剔除、
//       品牌 lint（英文含 Devin 而译文含 VS Code/Windsurf/Cursor 拒收）。
//
// 用法：
//   node tools/merge-fills.mjs --dry-run     只统计不写盘
//   node tools/merge-fills.mjs               写 fill JSON + manifest
//
// 本工具只读 jsonl；不调用模型；不改 tools/fill-missing.mjs。
// 复用来源：tools/fill-missing.mjs（未修改）
//   - import：flattenGaps（fill-missing.mjs:355-366）、normalizePunct（:126-132）、brandLint（:148-150）
//   - 复制：占位符/标签正则与签名（fill-missing.mjs:153-170）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { flattenGaps, normalizePunct, brandLint } from './fill-missing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const PROVENANCE = 'mt-spark-x2.6';
const MODEL = 'spark-x2.6';
const DEFAULT_LLM = 'C:/Users/<user>/.zcode/skills/local-ai/llm.mjs';

const USAGE = `merge-fills.mjs —— 汇总 jsonl 为 fill JSON + manifest

用法：
  node tools/merge-fills.mjs [选项]

选项：
  --dry-run              只统计并打印，不写任何文件
  --dict <dir>           词典目录（默认 <repo>/dict）
  --gaps <file>          gaps.json（默认 <repo>/dict/gaps.json）
  --provenance <label>   覆盖 manifest 的 provenance（默认取 jsonl 记录里的真实值）
  --model <name>         覆盖 manifest 的 model（默认取 jsonl 记录里的真实值）
  --lane <label>         覆盖 manifest 的 tools.lane（默认取 jsonl 记录里的真实值）
  -h, --help             本帮助

输入：dict/_work/fill-*.jsonl + dict/_work/shard-*.jsonl + dict/_work/rejected.jsonl
输出：dict/zh.fill.translation.json、dict/zh.fill.review.json、dict/langpack.fill.json、
      dict/dict-manifest.json

退出码：0 成功  2 用法错误  6 环境错误`;

function parseArgs(argv) {
  const o = { dry: false, dict: null, gaps: null, provenance: null, model: null, lane: null, help: false };
  const need = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} 缺少值`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '--dry') o.dry = true;
    else if (a === '--dict') o.dict = need(i, '--dict'), i++;
    else if (a.startsWith('--dict=')) o.dict = a.slice(7);
    else if (a === '--gaps') o.gaps = need(i, '--gaps'), i++;
    else if (a.startsWith('--gaps=')) o.gaps = a.slice(7);
    else if (a === '--provenance') o.provenance = need(i, '--provenance'), i++;
    else if (a.startsWith('--provenance=')) o.provenance = a.slice(13);
    else if (a === '--model') o.model = need(i, '--model'), i++;
    else if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a === '--lane') o.lane = need(i, '--lane'), i++;
    else if (a.startsWith('--lane=')) o.lane = a.slice(7);
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return o;
}

/* --------------------------- 校验（合并阶段） --------------------------- */
// 常量复制自 tools/fill-missing.mjs:153-170；规则仅取题面要求的三项 + 花括号平衡，
// 不用整条 gate（避免把 fill-missing 已放行的纯符号/品牌条目二次误杀）。

const PLACE_RE = /\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}/g;
const TAG_RE = /<\/?([A-Za-z][\w:.-]*)(\s[^>]*)?\/?>/g;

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

/** null = 通过；否则为拒收原因 */
export function mergeGate(en, zh) {
  if (typeof zh !== 'string' || !zh.trim()) return 'empty';
  const raw = zh.trim();
  if (typeof en !== 'string' || !en.trim()) return 'no-source';
  const e = normalizePunct(en);
  const t = normalizePunct(raw);
  if (t === e) return 'identity';
  const brand = brandLint(en, raw);
  if (brand) return brand;
  if ((t.match(/\{\{/g) || []).length !== (t.match(/\}\}/g) || []).length) return 'unbalanced-braces';
  if (placeholders(e) !== placeholders(t)) return 'placeholder-mismatch';
  if (tagSig(e) !== tagSig(t)) return 'tag-mismatch';
  return null;
}

/* ------------------------------ 工具 ------------------------------ */

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mergeKey = (r) => `${r.class}|${r.module}|${r.key}`;

function readJsonl(file) {
  const out = [];
  let lines;
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return out;
  }
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    try {
      out.push({ rec: JSON.parse(line), line: i });
    } catch {
      /* 半行忽略 */
    }
  });
  return out;
}

function machineOf(rec, file) {
  if (rec.machine) return String(rec.machine);
  const m = /^shard-(.+)-(\d+)of(\d+)\.jsonl$/.exec(file);
  return m ? m[1] : 'main';
}

function reasonClass(reason) {
  return String(reason || 'unknown').replace(/\(.*\)$/, '').replace(/:.*$/, '');
}

function countBy(arr, fn) {
  const out = {};
  for (const x of arr) {
    const k = fn(x);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

function track(dictDir, files, tracked) {
  for (const name of tracked) {
    const f = path.join(dictDir, name);
    if (!fs.existsSync(f)) continue;
    if (files[name]) continue;
    const buf = fs.readFileSync(f);
    files[name] = { sha256: sha(buf), bytes: buf.length, role: 'dict' };
  }
}

function evidenceOf(dictDir) {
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
  return evidence;
}

function droppedKeysOf(dictDir) {
  const droppedPath = path.join(dictDir, 'dropped-keys.json');
  if (!fs.existsSync(droppedPath)) return { present: false, file: droppedPath, total: 0, bySource: {}, namespaces: 0, samples: [] };
  try {
    const doc = JSON.parse(fs.readFileSync(droppedPath, 'utf8'));
    return {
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
    return { present: true, file: droppedPath, error: e.message, total: 0, bySource: {}, namespaces: 0, samples: [] };
  }
}

function nest(entries, provenance = PROVENANCE) {
  const out = {};
  const sorted = [...entries].sort((a, b) =>
    a.module === b.module ? a.key.localeCompare(b.key) : a.module.localeCompare(b.module),
  );
  for (const e of sorted) {
    (out[e.module] ||= {})[e.key] = {
      zh: e.zh,
      // 逐条沿用 jsonl 里的真实 provenance（可能是 shim 车道），缺省才回落到默认
      provenance: e.provenance || provenance,
      model: e.model || undefined,
      class: e.class,
      srcHash: e.srcHash,
      batch: e.batch,
      at: e.at,
      machine: e.machine,
    };
  }
  return out;
}

const countLeaves = (obj) => {
  let n = 0;
  for (const v of Object.values(obj || {})) if (v && typeof v === 'object') n += Object.keys(v).length;
  return n;
};

function infoFromShardName(file) {
  const m = /^shard-(.+)-(\d+)of(\d+)\.jsonl$/.exec(file);
  if (!m) return null;
  return { machine: m[1], i: Number(m[2]), n: Number(m[3]) };
}

/* ------------------------------ 主流程 ------------------------------ */

function main() {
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

  const gapsFile = path.resolve(o.gaps || path.join(REPO_ROOT, 'dict', 'gaps.json'));
  const dictDir = path.resolve(o.dict || path.join(REPO_ROOT, 'dict'));
  const workDir = path.join(dictDir, '_work');
  if (!fs.existsSync(gapsFile)) {
    console.error(`缺少 gaps.json：${gapsFile}`);
    process.exit(6);
  }
  if (!fs.existsSync(workDir)) {
    console.error(`缺少工作目录：${workDir}`);
    process.exit(6);
  }

  const gaps = JSON.parse(fs.readFileSync(gapsFile, 'utf8'));
  const gapEntries = flattenGaps(gaps);
  const totalGaps = gapEntries.length;

  // 源文表：class|module|key → {en, srcHash, class}
  const source = new Map();
  let sourceDuplicates = 0;
  for (const e of gapEntries) {
    const k = mergeKey(e);
    if (source.has(k)) {
      sourceDuplicates++;
      continue;
    }
    source.set(k, { en: e.en, srcHash: e.srcHash, class: e.class });
  }

  /* ---------- 读 jsonl ---------- */
  const workFiles = fs
    .readdirSync(workDir)
    .filter((f) => /^fill-.*\.jsonl$/.test(f) || /^shard-.*\.jsonl$/.test(f))
    .sort();

  const okRecords = []; // {rec, file, machine, orderKey}
  const jsonlRejected = []; // {rec, file, machine, orderKey}
  const shardFileStats = [];

  for (const f of workFiles) {
    const full = path.join(workDir, f);
    const st = fs.statSync(full);
    const rows = readJsonl(full);
    const shardInfo = infoFromShardName(f);
    let okHere = 0;
    let rejHere = 0;
    for (const { rec, line } of rows) {
      if (!rec || rec.type === 'meta') continue;
      if (!rec.class || !rec.module || !rec.key) continue;
      const atMs = Date.parse(rec.at) || 0;
      const orderKey = [atMs || st.mtimeMs, st.mtimeMs, line];
      const machine = machineOf(rec, f);
      if (rec.status === 'ok' && typeof rec.zh === 'string' && rec.zh.trim()) {
        okRecords.push({ rec, file: f, machine, orderKey });
        okHere++;
      } else if (rec.status === 'rejected') {
        jsonlRejected.push({ rec, file: f, machine, orderKey });
        rejHere++;
      }
    }
    shardFileStats.push({
      file: f,
      kind: shardInfo ? 'shard' : 'fill',
      machine: shardInfo ? shardInfo.machine : 'main',
      shard: shardInfo ? `${shardInfo.i}/${shardInfo.n}` : null,
      bytes: st.size,
      rows: rows.length,
      okRecords: okHere,
      rejectedRecords: rejHere,
      mtime: new Date(st.mtimeMs).toISOString(),
    });
  }

  const cmpOrder = (a, b) => a.orderKey[0] - b.orderKey[0] || a.orderKey[1] - b.orderKey[1] || a.orderKey[2] - b.orderKey[2];
  okRecords.sort(cmpOrder);
  jsonlRejected.sort(cmpOrder);

  /* ---------- 按 class|module|key 归并 ---------- */
  const groups = new Map();
  for (const row of okRecords) {
    const k = mergeKey(row.rec);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }

  const merged = [];
  const conflicts = [];
  const sourceChanged = [];
  let duplicates = 0;
  let fallback = 0;
  let validationDropped = 0;
  const validationDroppedByReason = {};
  const validationSamples = [];

  for (const [k, rows] of groups) {
    const src = source.get(k) || null;
    const distinctZh = new Set(rows.map((r) => String(r.rec.zh).trim()));
    if (distinctZh.size > 1) {
      conflicts.push({
        key: k,
        records: rows.length,
        machines: [...new Set(rows.map((r) => r.machine))],
        shards: [...new Set(rows.map((r) => r.file))].slice(0, 6),
        keptAt: rows[rows.length - 1].rec.at || null,
      });
    } else if (rows.length > 1) {
      duplicates++;
    }
    const hashes = new Set(rows.map((r) => r.rec.srcHash).filter(Boolean));
    const srcHashDiff = hashes.size > 1 || (src?.srcHash && [...hashes].some((h) => h !== src.srcHash));
    if (srcHashDiff) sourceChanged.push({ key: k, hashes: [...hashes].slice(0, 4), machines: [...new Set(rows.map((r) => r.machine))] });

    let picked = null;
    let pickedAt = -1;
    let lastReason = null;
    for (let idx = rows.length - 1; idx >= 0; idx--) {
      const row = rows[idx];
      const en = src?.en ?? row.rec.en ?? null;
      const reason = mergeGate(en, row.rec.zh);
      if (!reason) {
        picked = row;
        pickedAt = idx;
        break;
      }
      lastReason = reason;
    }
    if (!picked) {
      validationDropped++;
      const rc = reasonClass(lastReason);
      validationDroppedByReason[rc] = (validationDroppedByReason[rc] || 0) + 1;
      if (validationSamples.length < 10) validationSamples.push({ key: k, reason: lastReason });
      continue;
    }
    if (pickedAt !== rows.length - 1) fallback++;
    const r = picked.rec;
    const cls = src?.class || r.class;
    merged.push({
      class: cls,
      module: r.module,
      key: r.key,
      zh: String(r.zh).trim(),
      srcHash: src?.srcHash || r.srcHash,
      batch: r.batch ?? null,
      at: r.at ?? null,
      machine: picked.machine,
      provenance: r.provenance ?? null,
      model: r.model ?? null,
      lane: r.lane ?? null,
      sourceMissing: !src,
      sourceHashMismatch: !!(src?.srcHash && r.srcHash && src.srcHash !== r.srcHash),
    });
  }

  /* ---------- 拒收（共享 rejected.jsonl + jsonl 内 rejected 行） ---------- */
  const rejRows = [];
  const rejFile = path.join(workDir, 'rejected.jsonl');
  const rejStat = fs.existsSync(rejFile) ? fs.statSync(rejFile) : null;
  for (const { rec, line } of readJsonl(rejFile)) {
    if (!rec || !rec.class || !rec.module || !rec.key) continue;
    const atMs = Date.parse(rec.at) || 0;
    rejRows.push({ rec, file: 'rejected.jsonl', machine: machineOf(rec, 'rejected.jsonl'), orderKey: [atMs || (rejStat?.mtimeMs || 0), rejStat?.mtimeMs || 0, line] });
  }
  for (const row of jsonlRejected) rejRows.push(row);
  rejRows.sort(cmpOrder);

  const mergedKeys = new Set(merged.map((e) => `${e.class}|${e.module}|${e.key}`));
  const rejByKey = new Map();
  for (const row of rejRows) {
    const r = row.rec;
    rejByKey.set(mergeKey(r), { ...r, machine: row.machine, file: row.file });
  }
  for (const k of mergedKeys) rejByKey.delete(k);

  const rejected = [...rejByKey.values()];
  const rejectedByReason = countBy(rejected, (r) => reasonClass(r.reason));
  const rejectedByClass = countBy(rejected, (r) => r.class || '?');

  /* ---------- 分片统计 ---------- */
  const byMachine = {};
  for (const row of okRecords) {
    const m = (byMachine[row.machine] ||= { okRecords: 0, keys: new Set(), files: new Set() });
    m.okRecords++;
    m.keys.add(mergeKey(row.rec));
    m.files.add(row.file);
  }
  for (const [m, v] of Object.entries(byMachine)) {
    byMachine[m] = { okRecords: v.okRecords, keys: v.keys.size, rejectedRecords: 0, files: [...v.files] };
  }
  for (const row of rejected) {
    const m = (byMachine[row.machine] ||= { okRecords: 0, keys: 0, rejectedRecords: 0, files: [] });
    m.rejectedRecords = (m.rejectedRecords || 0) + 1;
  }

  // 每个分片文件的覆盖度：对照 gaps 重算该片应有条目
  const shardTargets = {};
  for (const s of shardFileStats) {
    if (s.kind !== 'shard') continue;
    const info = infoFromShardName(s.file);
    if (!info || info.n < 1) continue;
    const expected = gapEntries.filter((e) => {
      const h = crypto.createHash('sha256').update(`${e.class}|${e.module}|${e.key}`).digest()[0];
      return h % info.n === info.i;
    });
    const expectedKeys = new Set(expected.map((e) => mergeKey(e)));
    const okKeys = new Set(
      okRecords.filter((r) => r.file === s.file).map((r) => mergeKey(r.rec)),
    );
    const rejKeys = new Set(
      jsonlRejected.filter((r) => r.file === s.file).map((r) => mergeKey(r.rec)),
    );
    let covered = 0;
    const missing = [];
    for (const k of expectedKeys) {
      if (okKeys.has(k) || rejKeys.has(k)) covered++;
      else if (missing.length < 5) missing.push(k);
    }
    const target = `${info.i}/${info.n}`;
    const t = (shardTargets[target] ||= { shard: target, entries: expected.length, files: [], covered: new Set(), missingSamples: new Set() });
    t.files.push(s.file);
    for (const k of expectedKeys) if (okKeys.has(k) || rejKeys.has(k)) t.covered.add(k);
    for (const k of missing) t.missingSamples.add(k);
    s.expectedEntries = expected.length;
    s.coveredKeys = covered;
    s.missingKeys = expectedKeys.size - covered;
    s.missingSamples = missing;
    s.complete = expectedKeys.size - covered === 0;
  }
  for (const t of Object.values(shardTargets)) {
    t.covered = t.covered.size;
    t.missing = Math.max(0, t.entries - t.covered);
    t.missingSamples = [...t.missingSamples].slice(0, 5);
    t.complete = t.missing === 0;
  }

  /* ---------- 三份 fill ---------- */
  // 车道元数据：以 jsonl 记录里的真实值为准（shim / 工作流子代理产出都带 provenance），
  // CLI 可覆盖；混车道时明确标 mixed，绝不把非 spark 的产出记成 spark。
  const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort();
  const laneValues = uniq(merged.map((e) => e.lane));
  const modelValues = uniq(merged.map((e) => e.model));
  const provValues = uniq(merged.map((e) => e.provenance));
  const pickOne = (list, fallback) => (list.length === 1 ? list[0] : list.length ? `mixed(${list.join(',')})` : fallback);
  const provenance = o.provenance || pickOne(provValues, PROVENANCE);
  // 外部工作流产出的 jsonl 常只写 provenance（没有 model/lane 字段）：从 mt-<model> 反推，
  // 反推不出就明确说「由外部 jsonl 提供」，绝不回落到 spark 的假 lane。
  const modelFromProv = /^mt-(.+)$/.exec(provValues.length === 1 ? provValues[0] : '');
  const laneMeta = {
    provenance,
    model: o.model || pickOne(modelValues, modelFromProv ? modelFromProv[1] : MODEL),
    lane: o.lane || pickOne(laneValues, `provenance=${provenance}（由外部 jsonl 提供，未记录具体命令）`),
    sources: { provenance: provValues, model: modelValues, lane: laneValues },
  };

  const byClass = (c) => merged.filter((e) => e.class === c);
  const trans = nest(byClass('i18next'), laneMeta.provenance);
  const review = nest(byClass('review'), laneMeta.provenance);
  const pack = nest([...byClass('pack-A'), ...byClass('pack-B')], laneMeta.provenance);
  const unknownClass = merged.filter((e) => !['i18next', 'review', 'pack-A', 'pack-B'].includes(e.class));

  const outDocs = [
    ['zh.fill.translation.json', trans, 'mt-fill'],
    ['zh.fill.review.json', review, 'mt-fill'],
    ['langpack.fill.json', pack, 'mt-fill'],
  ];

  const files = {};
  const fills = {};
  for (const [name, doc, role] of outDocs) {
    const s = JSON.stringify(doc, null, 1);
    files[name] = { sha256: sha(s), bytes: Buffer.byteLength(s), role };
    fills[name === 'zh.fill.translation.json' ? 'translation' : name === 'zh.fill.review.json' ? 'review' : 'langpack'] = {
      name,
      entries: countLeaves(doc),
    };
  }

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
  track(dictDir, files, tracked);

  /* ---------- 剩余量 ---------- */
  const uniqueGap = new Map();
  for (const e of gapEntries) if (!uniqueGap.has(mergeKey(e))) uniqueGap.set(mergeKey(e), e.class);
  const remainingByClass = {};
  let remaining = 0;
  for (const [k, cls] of uniqueGap) {
    if (mergedKeys.has(k)) continue;
    remaining++;
    remainingByClass[cls] = (remainingByClass[cls] || 0) + 1;
  }

  const counts = {
    filled: merged.length,
    byClass: {
      i18next: byClass('i18next').length,
      review: byClass('review').length,
      'pack-A': byClass('pack-A').length,
      'pack-B': byClass('pack-B').length,
      unknown: unknownClass.length,
    },
    okRecords: okRecords.length,
    distinctKeys: groups.size,
    duplicates,
    conflicts: conflicts.length,
    conflictSamples: conflicts.slice(0, 10),
    sourceChanged: sourceChanged.length,
    sourceChangedSamples: sourceChanged.slice(0, 10),
    sourceMissing: merged.filter((e) => e.sourceMissing).length,
    sourceHashMismatch: merged.filter((e) => e.sourceHashMismatch).length,
    fallback,
    validationDropped,
    validationDroppedByReason,
    validationSamples,
    rejected: rejected.length,
    rejectedRecordsRaw: rejRows.length,
    rejectedByClass,
    rejectedByReason,
    brandRejected: rejectedByReason['brand-swapped'] || 0,
    remaining,
    remainingByClass,
  };

  const manifest = {
    schema: 'devin-zh-dict-manifest/v1',
    generatedAt: new Date().toISOString(),
    model: laneMeta.model,
    provenance: laneMeta.provenance,
    provenanceSources: laneMeta.sources.provenance,
    tools: {
      lane: laneMeta.lane,
      gaps: 'tools/derive-gaps.mjs',
      filler: 'tools/shard-fill.mjs',
      merger: 'tools/merge-fills.mjs',
      gate: 'tools/gate-check.mjs',
    },
    gapsSource: { file: gapsFile, entries: totalGaps },
    evidence: evidenceOf(dictDir),
    counts,
    shards: {
      files: shardFileStats,
      targets: Object.values(shardTargets),
      byMachine,
      machineTags: [...new Set(shardFileStats.map((s) => s.machine))],
      rejectedFile: { file: rejFile, present: !!rejStat, bytes: rejStat?.size ?? 0 },
    },
    rejectedSamples: rejected.slice(0, 10).map((r) => ({ class: r.class, module: r.module, key: r.key, reason: r.reason, machine: r.machine })),
    droppedKeys: droppedKeysOf(dictDir),
    punctNormalization: (() => {
      const hits = merged.filter((e) => {
        const row = groups.get(`${e.class}|${e.module}|${e.key}`)?.find((r) => r.rec.zh && String(r.rec.zh).trim() === e.zh);
        return row?.rec.punctNormalized === true;
      });
      // 留痕要求：samples 必须是数组（占位/审计双读），空集也写 []，不能省略字段
      const samples = hits.slice(0, 10).map((e) => {
        const src = source.get(`${e.class}|${e.module}|${e.key}`);
        return {
          class: e.class,
          module: e.module,
          key: e.key,
          en: src ? { from: src.en, to: normalizePunct(src.en) } : null,
          zh: { from: e.zh, to: normalizePunct(e.zh) },
        };
      });
      return {
        entries: hits.length,
        samples,
        note: 'shard-fill/fill-missing 在采集阶段做标点归一匹配；译文原样落盘',
      };
    })(),
    files,
    fills,
    validation: {
      rules: [
        'dedupe-key: class|module|key（优先 status=ok，同键保留 at 最晚的有效记录）',
        'placeholder-multiset: {{x}} 与 {0}/{name} 多重集对照 gaps.json 源文相等',
        'tag-count: <tag> 名称×次数相等',
        'identity-drop: en===zh 剔除',
        'brand-lint: 英文含 Devin 而译文含 VS Code/Windsurf/Cursor → brand-swapped',
        'source-hash: srcHash 与 gaps.json 不一致时留痕（sourceHashMismatch）',
      ],
      rejectedFile: rejFile,
      conflicts: '同一内容键多条 ok 且译文不同 → 保留 at 最晚；计数见 counts.conflicts',
    },
  };

  const mStr = JSON.stringify(manifest, null, 1);
  const mSha = sha(mStr);
  const mBytes = Buffer.byteLength(mStr);

  if (!o.dry) {
    const writeAtomic = (name, s) => {
      const p = path.join(dictDir, name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, s);
      fs.renameSync(tmp, p);
    };
    for (const [name, doc] of outDocs) writeAtomic(name, JSON.stringify(doc, null, 1));
    writeAtomic('dict-manifest.json', mStr);
  }

  const summary = {
    tool: 'merge-fills.mjs',
    dryRun: o.dry,
    workFiles: workFiles.length,
    okRecords: counts.okRecords,
    distinctKeys: counts.distinctKeys,
    filled: counts.filled,
    byClass: counts.byClass,
    conflicts: counts.conflicts,
    duplicates: counts.duplicates,
    fallback: counts.fallback,
    validationDropped: counts.validationDropped,
    validationDroppedByReason: counts.validationDroppedByReason,
    rejected: counts.rejected,
    rejectedByReason: counts.rejectedByReason,
    remaining: counts.remaining,
    remainingByClass: counts.remainingByClass,
    machines: manifest.shards.byMachine,
    shardCoverage: manifest.shards.targets,
    files: o.dry ? undefined : files,
    manifest: { file: path.join(dictDir, 'dict-manifest.json'), sha256: mSha, bytes: mBytes, written: !o.dry },
    fills,
  };
  console.log(JSON.stringify(summary, null, 1));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
