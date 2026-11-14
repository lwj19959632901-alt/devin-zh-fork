// 离线词库构建（T04–T07 的产物入口）：L2/L3 + L1/L5 + L4 + 校验报告 + 机翻队列。
// 只读 install 目录（不写 C:\Devin）。fill 缺文件时降级为“不补全”。
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { exists, readJsonIfExists, writeFileAtomicSync, sha256FileSync, ensureDir } from './fsx.mjs';
import { loadBuilds, getBuild, officialFor } from './builds.mjs';
import { discoverTargets } from './targets.mjs';
import { extractCatalogs, loadNlsKeys, loadNlsMetadata } from './catalog.mjs';
import { buildWebappDict, writeDictProducts } from './dict-webapp.mjs';
import { buildNlsDict, loadPackContents, buildEnIndex } from './dict-nls.mjs';
import { buildDomDict, writeDomProduct } from './dict-dom.mjs';
import { pristineSource, writeDroppedKeys } from './patch.mjs';
import { countEntries, countStringLeaves, stableDictHash, flattenCatalog } from './dict.mjs';
import { validateError, gateError } from './errors.mjs';
import { loadFill as loadFillImpl } from './dict.mjs';

export async function buildAllDicts({ paths, log, opts = {} }) {
  const doc = loadBuilds(paths.buildsPath);
  const build = getBuild(doc, paths.product.commit);
  if (!build) throw gateError(`builds.json 未登记 commit ${paths.product.commit}`);
  const { official } = officialFor(doc, paths.product.commit);
  const targets = discoverTargets(paths, { log });

  const pick = (t) => {
    const key = t.rel === 'language-pack/main.i18n.json' ? 'language-pack/main.i18n.json' : `out/${t.rel}`;
    const src = pristineSource(t, official[key]);
    if (src) return src;
    if (exists(t.file)) return { file: t.file, kind: 'current-unverified' };
    throw validateError(`找不到可用源：${t.rel}`);
  };

  const sessSrc = pick(targets.sessions);
  const chatSrc = pick(targets.chat);
  const nlsSrc = pick(targets.nls);
  const packSrc = targets.pack.file ? pick(targets.pack) : null;
  if (!packSrc) throw validateError('语言包缺失：无法构建 L1/L5 词库');

  log?.info?.('源文件选择', {
    sessions: sessSrc.kind,
    chat: chatSrc.kind,
    nls: nlsSrc.kind,
    pack: packSrc.kind,
  });

  const catalogs = extractCatalogs(sessSrc.file, { log });
  const chatCatalogs = extractCatalogs(chatSrc.file, { log });
  const canonical = { translation: catalogs.translation, review: catalogs.review };

  const webapp = buildWebappDict({ paths, canonical, log, opts });
  const packDoc = loadPackContents(packSrc.file);
  const nlsKeys = loadNlsKeys(paths);
  const metadata = loadNlsMetadata(paths);
  const canonicalEn = buildEnIndex(metadata, nlsKeys.modules.map(([m]) => m));
  const nls = buildNlsDict({ paths, canonicalEn, packDoc, log, opts });
  const dom = buildDomDict({ paths, log });

  // ---- 机翻队列（给译线：class/module/key/en/srcHash）----
  const queue = buildMtQueue({ paths, canonical, nlsKeys, canonicalEn, webapp, nls, packDoc, opts });

  // ---- 报告 ----
  // report.json 是 derive-gaps 与 dict 两个工具共写的产物：derive 拥有
  // schema/inputs/translation/review/langpack/totals/scopeCounts/droppedKeys/plural，
  // dict 拥有 webapp/nls/dom/mtQueue/dictHash/rejected。这里保留 derive 段（否则覆盖率
  // 与 gaps 的跨产物对账会失真），只覆盖 dict 自己拥有的段；nls 按字段合并以保住 gapA/gapB。
  const reportPath = path.join(paths.dictDir, 'report.json');
  const prevReport = exists(reportPath) ? readJsonIfExists(reportPath) || {} : {};
  const report = mergeReportSections(prevReport, {
    generatedAt: new Date().toISOString(),
    build: { version: paths.product.version, commit: paths.product.commit },
    catalogs: {
      translationKeys: countStringLeaves(canonical.translation),
      reviewKeys: countStringLeaves(canonical.review),
      chatEqual: {
        translation: countEntries(chatCatalogs.translation) === countEntries(canonical.translation),
        review: countEntries(chatCatalogs.review) === countEntries(canonical.review),
      },
    },
    webapp: webapp.report.webapp,
    nls: nls.report.nls,
    dom: dom.report.dom,
    mtQueue: queue.stats,
    dictHash: stableDictHash({ translation: webapp.translation, review: webapp.review, dom: dom.values }),
    rejected: { webapp: webapp.rejected.length, nls: nls.rejected.length, dom: dom.rejected.length },
  });

  ensureDir(paths.dictDir);
  const w = (name, data) => {
    const f = path.join(paths.dictDir, name);
    writeFileAtomicSync(f, typeof data === 'string' ? data : JSON.stringify(data, null, 0) + '\n', { fallback: 'copy' });
    return f;
  };
  const files = [];
  files.push(w('webapp.translation.json', webapp.translation));
  files.push(w('webapp.review.json', webapp.review));
  files.push(w('nls.devin.json', nls.devin));
  files.push(w('nls.pack-fill.json', nls.packMerge));
  files.push(w('dom.json', { entries: dom.values }));
  files.push(w('report.json', report));
  files.push(w('plural-report.json', buildPluralReportDoc(webapp)));
  files.push(w('term-lint.json', collectTermChanges({ webapp, nls })));
  files.push(w('mt-queue.json', queue.queue));
  files.push(w('rejected.jsonl', [...webapp.rejected, ...nls.rejected, ...dom.rejected].map((r) => JSON.stringify(r)).join('\n') + '\n'));

  // H7 丢弃键留痕：src 侧 schema（devin-zh-dropped-keys/src-v1）；tools 属主文件存在时不覆盖
  files.push(writeDroppedKeys({ paths, webappDict: webapp, nlsBuilt: nls, log }).file);

  // dict-manifest.json：tools 管线（fill-missing/merge-fills）是属主（schema
  // devin-zh-dict-manifest/v1）。dict 重建不改 schema/计数/provenance（那些是 tools 的口径），
  // 但必须刷新 files/evidence 指纹 —— 否则 --verify 与 H6 对账会拿旧哈希去比新产物。
  const manifestPath = path.join(paths.dictDir, 'dict-manifest.json');
  const existingManifest = exists(manifestPath) ? readJsonIfExists(manifestPath) : null;
  if (existingManifest?.schema && String(existingManifest.schema).startsWith('devin-zh-')) {
    const r = refreshManifestFingerprints({ paths, manifest: existingManifest, report, log });
    log?.info?.('dict-manifest.json 由 tools 管线持有：已刷新指纹', { schema: existingManifest.schema, ...r });
    files.push(manifestPath);
  } else {
    files.push(w('dict-manifest.json', buildDictManifest(paths, { webapp, nls, dom, queue })));
  }

  log?.info?.('词库产物已写出', { count: files.length });
  return { files, report, queue: queue.stats, dictHash: report.dictHash };
}

/** report.json 双属主合并：保留 derive-gaps 的段，覆盖 dict 的段；nls 按字段合并（保住 gapA/gapB） */
export function mergeReportSections(prev, fresh) {
  return {
    ...(prev || {}),
    ...(fresh || {}),
    nls: { ...((prev || {}).nls || {}), ...((fresh || {}).nls || {}) },
  };
}

/** plural-report 产物（与 derive-gaps 的 schema/字段兼容：translation[] 带 suffixes） */
export function buildPluralReportDoc(webapp) {
  const all = webapp?.pluralHalfPairs || [];
  const pick = (e) => ({ ns: e.ns, base: e.base, action: e.action, suffixes: e.suffixes || [] });
  return {
    schema: 'devin-zh-plural-report/v1',
    generatedAt: new Date().toISOString(),
    // 与 derive-gaps 口径一致：translation 只放 translation 目录的补对明细
    translation: all.filter((e) => e.kind === 'translation').map(pick),
    review: all.filter((e) => e.kind !== 'translation').map(pick),
    families: webapp?.report?.webapp?.plural || {},
  };
}

export function buildMtQueue({ paths, canonical, nlsKeys, canonicalEn, webapp, nls, packDoc, opts }) {
  const hash = (a, b, c) => createHash('sha256').update(`${a}\u0000${b}\u0000${c}`).digest('hex').slice(0, 32);
  const classes = { 'pack-A': [], 'pack-B': [], i18next: [], review: [] };
  const contents = packDoc.contents || {};

  // 语言包缺口：A = 模块在、缺键；B = 模块不在
  const have = (mod, key) => {
    const node = contents[mod];
    if (!node || !Object.hasOwn(node, key)) return false;
    return typeof node[key] === 'string' && node[key].trim() !== '';
  };
  for (const { module: mod, key } of nlsKeys.flat) {
    if (have(mod, key)) continue;
    // 缺口口径：只扣 klarkxy 字典层（packDict），不扣机翻 fill ——
    // 这样 mt-queue 与 derive-gaps 的 gaps.json 同源（否则填过的键被扣掉，queue 会远小于 gaps）
    const inPackDict = nls.packDict?.[mod]?.[key];
    if (inPackDict) continue; // klarkxy 已补
    const en = canonicalEn[mod]?.[key];
    if (typeof en !== 'string') continue;
    const cls = contents[mod] ? 'pack-A' : 'pack-B';
    classes[cls].push({ class: cls, module: mod, key, en, srcHash: hash(mod, key, en), batch: 1 });
  }

  // i18next 缺口（嵌套命名空间递归展开，键用 `~>`；与词库的展平口径一致）
  // 用 dictionary（社区词典层，排除 fill）而不是 translation（含 fill）：与 gaps.json 同口径
  for (const [ns, node] of Object.entries(flattenCatalog(canonical.translation))) {
    for (const [key, en] of Object.entries(node || {})) {
      if (typeof en !== 'string') continue;
      if (webapp.dictionary?.translation?.[ns]?.[key]) continue;
      classes.i18next.push({ class: 'i18next', module: ns, key, en, srcHash: hash(ns, key, en), batch: 1 });
    }
  }
  for (const [ns, node] of Object.entries(flattenCatalog(canonical.review))) {
    for (const [key, en] of Object.entries(node || {})) {
      if (typeof en !== 'string') continue;
      if (webapp.dictionary?.review?.[ns]?.[key]) continue;
      classes.review.push({ class: 'review', module: ns, key, en, srcHash: hash(ns, key, en), batch: 1 });
    }
  }

  const stats = Object.fromEntries(Object.entries(classes).map(([k, v]) => [k, v.length]));
  stats.total = Object.values(stats).reduce((a, b) => a + b, 0);
  return { queue: { generatedAt: new Date().toISOString(), provenanceTarget: 'mt-spark-x2.6', stats, classes }, stats };
}

function collectTermChanges({ webapp, nls }) {
  const rows = [];
  for (const layer of ['translation', 'review']) {
    const node = webapp?.report?.webapp?.layers?.[layer];
    if (node?.byReason) rows.push({ layer, byReason: node.byReason });
  }
  return { note: '术语归一的逐条 before/after 记录在 dict/report.json 的 termChanges 计数中；如需明细请重跑 dict 并开启 --verbose', rows };
}

/**
 * dict 重建后刷新 tools 属主 manifest 的指纹（files/evidence/gapsSource.entries）。
 * 只动哈希与派生计数，保留 schema / provenance / counts / tools / shards 等字段。
 */
export function refreshManifestFingerprints({ paths, manifest, report, log }) {
  const out = JSON.parse(JSON.stringify(manifest || {}));
  let filesUpdated = 0;
  let evidenceUpdated = 0;
  const hashFile = (name) => {
    const f = path.join(paths.dictDir, name);
    if (!exists(f)) return null;
    return { sha256: sha256FileSync(f), bytes: fs.statSync(f).size, file: f };
  };
  for (const [name, rec] of Object.entries(out.files || {})) {
    const h = hashFile(name);
    if (!h) continue;
    if (rec.sha256 !== h.sha256 || rec.bytes !== h.bytes) filesUpdated++;
    rec.sha256 = h.sha256;
    rec.bytes = h.bytes;
  }
  for (const [name, rec] of Object.entries(out.evidence || {})) {
    const h = hashFile(name);
    if (!h) continue;
    rec.sha256 = h.sha256;
    rec.bytes = h.bytes;
    evidenceUpdated++;
    if (name === 'gaps.json') {
      const g = readJsonIfExists(h.file) || {};
      if (g.totals) rec.totals = g.totals;
    } else if (name === 'report.json') {
      const r = readJsonIfExists(h.file) || report || {};
      if (r.totals) rec.totals = r.totals;
      rec.pluralHalfPairs = r.plural?.translation?.halfPairs ?? r.webapp?.plural?.translation?.halfPairs ?? null;
      rec.droppedTotal = r.droppedKeys?.total ?? null;
    }
  }
  const gh = hashFile('gaps.json');
  if (gh) {
    const g = readJsonIfExists(gh.file) || {};
    out.gapsSource = { ...(out.gapsSource || {}), file: path.resolve(gh.file), entries: g.totals?.total ?? out.gapsSource?.entries ?? null };
  }
  writeFileAtomicSync(path.join(paths.dictDir, 'dict-manifest.json'), JSON.stringify(out, null, 1));
  log?.debug?.('manifest 指纹已刷新', { filesUpdated, evidenceUpdated });
  return { filesUpdated, evidenceUpdated };
}

function buildDictManifest(paths, { webapp, nls, dom, queue }) {
  const files = [webapp, nls, dom].map((x) => x?.report).filter(Boolean);
  const list = {};
  const track = [
    'webapp.translation.json',
    'webapp.review.json',
    'nls.devin.json',
    'nls.pack-fill.json',
    'dom.json',
    'mt-queue.json',
  ];
  for (const name of track) {
    const f = path.join(paths.dictDir, name);
    if (!exists(f)) continue;
    list[name] = { sha256: sha256FileSync(f), bytes: undefined };
  }
  for (const name of ['zh.fill.translation.json', 'zh.fill.review.json', 'langpack.fill.json', 'langpack.fill.batch2.json']) {
    const f = path.join(paths.dictDir, name);
    if (!exists(f)) continue;
    list[name] = { sha256: sha256FileSync(f), role: 'mt-fill' };
  }
  const vendor = {};
  for (const v of ['src/vendor/acorn/dist/acorn.mjs', 'src/vendor/acorn/dist/acorn.js']) {
    const f = path.join(paths.repoRoot, v);
    if (exists(f)) vendor[v] = sha256FileSync(f);
  }
  return {
    generatedAt: new Date().toISOString(),
    provenance: 'mt-spark-x2.6',
    files: list,
    vendor,
    entries: { queue: queue.stats.total },
    counts: { domEntries: Object.keys(dom.values).length },
  };
}
