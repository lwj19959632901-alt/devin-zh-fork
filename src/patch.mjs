// T18：总编排 —— 门禁 → 环境检查 → 迁移门禁 → 幂等/还原 → 词库 → 暂存（注入/NLS/语言包/DOM/checksums）
// → acorn 门禁 → 单事务提交 → state/manifest → 缓存清理。
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {
  exists,
  sha256FileSync,
  fileSize,
  readJsonIfExists,
  writeFileAtomicSync,
  countOccurrences,
  freeSpaceBytes,
  freeMemBytes,
  copyFileStream,
  streamChecksum,
  ensureDir,
} from './fsx.mjs';
import { EXIT, MARKER, DOM_MARKER, CHECKSUM_ALLOWED, LAYERS } from './consts.mjs';
import { PatchError, gateError, anchorError, envError, validateError, usageError } from './errors.mjs';
import { runGate } from './gate.mjs';
import { loadBuilds, getBuild, officialFor, OFFICIAL_KEYS } from './builds.mjs';
import { discoverTargets, detectLegacyState } from './targets.mjs';
import { runMigrateGate } from './migrate.mjs';
import { reconcileJournal } from './journal.mjs';
import { createStageDir, cleanupStage, commitStaged, snapshotBefore } from './commit.mjs';
import { readState, writeState, removeState, buildState, readManifest, writeManifest, emptyManifest } from './state.mjs';
import { extractCatalogs, loadNlsKeys, loadNlsMetadata } from './catalog.mjs';
import { buildWebappDict } from './dict-webapp.mjs';
import { buildNlsDict, loadPackContents, buildEnIndex } from './dict-nls.mjs';
import { buildDomDict } from './dict-dom.mjs';
import { injectBundle, appendDomRuntime, parseWithAcorn } from './inject.mjs';
import { stageNlsMessages, stageLanguagePack } from './nls.mjs';
import { stageProductJsonFromFiles } from './restore.mjs';
import { clearCaches } from './cache.mjs';
import { loadFill, stableDictHash, countEntries } from './dict.mjs';
import { findRunning } from './launch.mjs';
import { packHashFromLanguagePacks } from './restore.mjs';

const MIN_DISK_BYTES = 3 * 1024 * 1024 * 1024;
const MIN_MEM_BYTES = 2 * 1024 * 1024 * 1024;

/* ------------------------------ 环境检查 ------------------------------ */

export async function checkEnvironment({ paths, log, opts = {} }) {
  if (!opts.skipProcessCheck) {
    const running = findRunning([paths.exePath, paths.updaterPath]);
    if (running.length) {
      throw envError(
        `Devin 或更新器正在运行（${running.map((r) => r.name).join(', ')}）：请完全退出后再打补丁（写入运行中的 54 MB bundle 会失败或半截）。`,
        { running },
      );
    }
  }
  const free = freeSpaceBytes(paths.outDir);
  if (free !== null && free < MIN_DISK_BYTES) {
    throw envError(`磁盘剩余 ${(free / 1073741824).toFixed(2)} GB < 3 GB 门限：中止，0 写入`, { free });
  }
  const mem = freeMemBytes();
  if (mem !== null && mem < MIN_MEM_BYTES) {
    throw envError(`可用内存 ${(mem / 1073741824).toFixed(2)} GB < 2 GB 门限：中止，0 写入`, { mem });
  }
  log?.debug?.('环境检查通过', {
    freeDiskGB: free === null ? 'unknown' : (free / 1073741824).toFixed(2),
    freeMemGB: mem === null ? 'unknown' : (mem / 1073741824).toFixed(2),
  });
}

/* --------------------------- 官方/原版源选择 --------------------------- */

function officialKeyFor(rel) {
  return rel === 'language-pack/main.i18n.json' ? 'language-pack/main.i18n.json' : `out/${rel}`;
}

/** 返回 pristine 源文件（backup 优先且必须是官方哈希；否则当前文件必须是官方哈希） */
export function pristineSource(target, officialHash) {
  const bak = target.file + '.en-backup';
  if (exists(bak)) {
    const h = sha256FileSync(bak);
    if (h === officialHash) return { file: bak, hash: h, kind: 'backup' };
  }
  if (exists(target.file)) {
    const h = sha256FileSync(target.file);
    if (h === officialHash) return { file: target.file, hash: h, kind: 'current' };
  }
  return null;
}

/** 前置还原（旧扩展补丁态 / 上一版本补丁态）：只允许用“官方哈希已核验”的备份 */
async function preRestoreToOfficial({ paths, targets, official, log, opts }) {
  const todo = [];
  for (const t of targets.all) {
    if (t.id === 'pack' && !t.file) continue;
    const key = officialKeyFor(t.rel);
    const off = official[key];
    if (!exists(t.file)) continue;
    const cur = sha256FileSync(t.file);
    if (cur === off) continue;
    const bak = t.file + '.en-backup';
    if (!exists(bak)) {
      throw gateError(
        `文件既非官方原版、也没有可用备份：${t.rel}。\n` +
          '请重装或修复安装到官方 3.12.59，再运行 patch --record-official --from-install-dir <干净安装目录>。',
        { rel: t.rel },
      );
    }
    const bh = sha256FileSync(bak);
    if (bh !== off) {
      throw gateError(
        `备份的哈希不等于官方值，不能作为还原源：${t.rel}\n（备份 ${bh.slice(0, 12)}… 官方 ${String(off).slice(0, 12)}…）\n` +
          '请重装或修复安装到官方 3.12.59。',
        { rel: t.rel, backup: bh, official: off },
      );
    }
    todo.push({ target: t, key, off, backup: bak, current: cur });
  }
  if (!todo.length) return { restored: [] };

  if (opts.dryRun) {
    log?.warn?.('dry-run：检测到非官方态文件，正式运行时会先还原到官方再打补丁', { files: todo.map((x) => x.target.rel) });
    return { restored: todo.map((x) => x.target.rel), dryRun: true };
  }

  const stageDir = createStageDir(paths, `prerestore-${Date.now().toString(36)}`);
  const entries = [];
  try {
    for (const item of todo) {
      const id = item.target.rel.replace(/[\\/]/g, '_');
      const before = await snapshotBefore(stageDir, id, item.target.file);
      const stagedFile = path.join(stageDir, `${id}.new`);
      await copyFileStream(item.backup, stagedFile);
      entries.push({
        id: item.target.rel,
        rel: item.target.rel,
        target: item.target.file,
        stagedFile,
        beforeCopy: before.path,
        beforeHash: before.hash,
        afterHash: sha256FileSync(stagedFile),
      });
    }
    // checksums 按官方值重算（只回写白名单内的两条）
    const relHashes = {};
    for (const item of todo) {
      if (!CHECKSUM_ALLOWED.includes(item.target.rel)) continue;
      const { streamChecksum } = await import('./fsx.mjs');
      relHashes[item.target.rel] = await streamChecksum(item.backup);
    }
    if (Object.keys(relHashes).length) {
      const stagedProduct = path.join(stageDir, 'product.json.new');
      const pj = readJsonIfExists(paths.productJson);
      let changed = 0;
      for (const [rel, h] of Object.entries(relHashes)) {
        if (!Object.hasOwn(pj.checksums || {}, rel)) continue;
        if (pj.checksums[rel] !== h) {
          pj.checksums[rel] = h;
          changed++;
        }
      }
      if (changed) {
        writeFileAtomicSync(stagedProduct, JSON.stringify(pj, null, '\t') + '\n');
        const before = await snapshotBefore(stageDir, 'product.json', paths.productJson);
        entries.push({
          id: 'product.json',
          rel: 'product.json',
          target: paths.productJson,
          stagedFile: stagedProduct,
          beforeCopy: before.path,
          beforeHash: before.hash,
          afterHash: sha256FileSync(stagedProduct),
          last: true,
        });
      }
    }
    await commitStaged({ paths, entries, log, stageDir });
    for (const item of todo) {
      removeState(item.target.file);
      // 旧扩展 state 与新补丁无关，保留不动（只读语义）
    }
    log?.warn?.('已先把非官方态文件还原到官方原版（为满足“不在补丁态上叠加”）', { files: todo.map((x) => x.target.rel) });
    return { restored: todo.map((x) => x.target.rel) };
  } finally {
    cleanupStage(stageDir);
  }
}

/* ------------------------------ 幂等判定 ------------------------------ */

/**
 * A6 / P2-19：只有全部满足才 changed=0。
 */
export function checkIdempotent({ paths, targets, build, official, dictHash, mtHashes, manifest }) {
  const reasons = [];
  for (const t of targets.all) {
    if (t.id === 'pack' && !t.file) {
      reasons.push('pack-missing');
      continue;
    }
    const st = readState(t.file);
    if (!st) {
      reasons.push(`${t.rel}:no-state`);
      continue;
    }
    const cur = exists(t.file) ? sha256FileSync(t.file) : null;
    if (cur !== st.patchedHash) {
      reasons.push(`${t.rel}:current!=patched`);
      continue;
    }
    if (st.dictHash !== dictHash) reasons.push(`${t.rel}:dict-hash`);
    if (st.build?.commit !== paths.product.commit) reasons.push(`${t.rel}:build`);
    if (st.pack && t.id === 'pack') {
      const pkg = paths.packJson && exists(paths.packJson) ? readJsonIfExists(paths.packJson) : null;
      if (pkg?.version !== st.pack.version) reasons.push('pack:version');
      if (exists(paths.packMain) && sha256FileSync(paths.packMain) !== st.pack.contentHash) reasons.push('pack:content');
    }
    if (t.id !== 'pack' && t.id !== 'nls') {
      const mc = countOccurrencesSync(t.file, `/*${MARKER}*/`);
      if (mc !== 1) reasons.push(`${t.rel}:marker=${mc}`);
    }
  }
  const recMt = manifest?.mt?.layers?.[LAYERS.MT_BATCH1];
  if (recMt?.sha256 && recMt.sha256 !== mtHashes) reasons.push('mt:batch1-hash');
  return { idempotent: reasons.length === 0, reasons };
}

function countOccurrencesSync(file, needle) {
  const buf = fs.readFileSync(file);
  const nb = Buffer.from(needle);
  let n = 0;
  let i = 0;
  for (;;) {
    const hit = buf.indexOf(nb, i);
    if (hit < 0) break;
    n++;
    i = hit + nb.length;
  }
  return n;
}

/* ------------------------------ 主流程 ------------------------------ */

export async function runPatch({ paths, log, opts = {} }) {
  const started = Date.now();
  const result = { changed: 0, layers: {}, warnings: [], restoredFirst: [], dryRun: !!opts.dryRun };

  // 0) journal 对账（在任何判断之前）
  const rec = reconcileJournal(paths.journalPath, { log, dryRun: !!opts.dryRun });
  if (rec.action === 'rolledback') result.warnings.push('检测到上次未完提交，已按 journal 回滚');
  if (rec.action === 'manual') throw validateError('journal 无法自动对账，请人工检查后删除 journal', { rec });

  // 1) 门禁（含官方哈希）；--record-official 走单独分支
  const gate = await runGate({ paths, log, opts: { ...opts, forceUnknown: !!opts.forceUnknown } });
  const doc = gate.doc;
  const build = getBuild(doc, paths.product.commit);
  const { official } = officialFor(doc, paths.product.commit);

  // 2) 环境 + 迁移门禁
  await checkEnvironment({ paths, log, opts });
  const targets = discoverTargets(paths, { log });
  const migrate = runMigrateGate({ paths, targets, log, opts });

  // 3) 非官方态先还原（不在补丁态上叠加）
  const pre = await preRestoreToOfficial({ paths, targets, official, log, opts });
  result.restoredFirst = pre.restored;

  // 4) 词库构建（读 pristine 源）
  const pristine = {};
  for (const t of targets.all) {
    if (t.id === 'pack' && !t.file) continue;
    const key = officialKeyFor(t.rel);
    const src = pristineSource(t, official[key]);
    if (!src) {
      throw gateError(
        `无法证明 ${t.rel} 是官方原版（备份与当前文件都不等于官方哈希）。\n` +
          '请重装/修复安装到官方 3.12.59 后 patch --record-official。',
        { rel: t.rel },
      );
    }
    pristine[t.id] = src;
  }

  const catalogs = extractCatalogs(pristine.sessions.file, { log });
  const canonical = {
    translation: catalogs.translation,
    review: catalogs.review,
  };
  // sessions / chat 目录逐键断言（P2-18）
  const chatCatalogs = extractCatalogs(pristine.chat.file, { log });
  const catalogDrift = diffCatalogs(canonical, chatCatalogs);
  if (catalogDrift.missingInChat || catalogDrift.extraInChat) {
    log?.warn?.('chat 与 sessions 目录存在键差（按目标过滤，不影响正确性）', catalogDrift);
    result.warnings.push('chat/sessions 目录键差：已按各自目录过滤');
  }

  const webappDict = buildWebappDict({ paths, canonical, log, opts });
  const packDoc = loadPackContents(pristine.pack.file);
  const nlsKeys = loadNlsKeys(paths);
  const metadata = loadNlsMetadata(paths);
  const canonicalEn = buildEnIndex(metadata, nlsKeys.modules.map(([m]) => m));
  const nlsBuilt = buildNlsDict({ paths, canonicalEn, packDoc, log, opts });
  const domBuilt = buildDomDict({ paths, log });

  const dictPayload = { translation: webappDict.translation, review: webappDict.review };
  const dictHash = stableDictHash({ ...dictPayload, dom: domBuilt.values });

  // 机翻层哈希（A18 溯源 / 幂等）；被 --rollback-dict 禁用的层不参与构建
  const manifestPrev = readManifest(paths);
  const mtDisabled = new Set(manifestPrev?.mt?.disabled || []);
  const mtLayersOn = !mtDisabled.has(LAYERS.MT_BATCH1);
  const mtHashes = {};
  const mtEntries = {};
  const fills = mtLayersOn
    ? {
        translation: loadFill(paths, 'translation'),
        review: loadFill(paths, 'review'),
        langpack: loadFill(paths, 'langpack'),
      }
    : {
        translation: { present: false, file: null, values: {}, entries: 0, sha256: null },
        review: { present: false, file: null, values: {}, entries: 0, sha256: null },
        langpack: { present: false, file: null, values: {}, entries: 0, sha256: null },
      };
  for (const [kind, f] of Object.entries(fills)) {
    if (f.present) {
      mtHashes[`mt-${kind}`] = f.sha256;
      mtEntries[kind] = f.entries;
    }
  }
  const mtLayerHash = stableDictHash(mtHashes);

  // 5) 幂等判定（全部满足 → changed=0，0 写入、不清缓存）
  const idem = checkIdempotent({
    paths,
    targets,
    build,
    official,
    dictHash,
    mtHashes: mtLayerHash,
    manifest: manifestPrev,
  });
  if (idem.idempotent && !pre.restored?.length && !opts.force) {
    log?.info?.('补丁已是最新（changed=0）', { dictHash: dictHash.slice(0, 12) });
    if (opts.verifyAfter) await maybeVerify({ paths, log });
    return { ...result, changed: 0, idempotent: true, dictHash };
  }
  log?.debug?.('需要重打', { reasons: idem.reasons.slice(0, 10) });

  // 6) 暂存全部输出
  const stageDir = createStageDir(paths, `patch-${Date.now().toString(36)}`);
  const stagePlan = [];
  try {
    // 6a) 备份（首次）：把 pristine 源复制为 .en-backup
    const backupEntries = [];
    for (const t of targets.all) {
      if (t.id === 'pack' && !t.file) continue;
      const bak = t.file + '.en-backup';
      if (exists(bak)) continue;
      const staged = path.join(stageDir, `${t.id}.en-backup`);
      await copyFileStream(pristine[t.id].file, staged);
      const afterHash = sha256FileSync(staged);
      backupEntries.push({
        id: `${t.id}:backup`,
        rel: `${t.rel}.en-backup`,
        target: bak,
        stagedFile: staged,
        beforeCopy: null,
        beforeHash: null,
        afterHash,
      });
    }
    // 备份先提交（单独一个 journal 提交，避免“有 state 无备份”）
    if (backupEntries.length && !opts.dryRun) {
      await commitStaged({ paths, entries: backupEntries, log, stageDir: null });
      log?.info?.('已创建官方备份', { count: backupEntries.length });
    }

    // 6b) 三个 bundle：注入 + DOM 追加
    const bundleTargets = [targets.sessions, targets.chat, targets.webapp];
    for (const t of bundleTargets) {
      const src = pristine[t.id].file;
      const i18nOut = path.join(stageDir, `${t.id}.i18n.js`);
      const inj = await injectBundle({ srcFile: src, stagedFile: i18nOut, payload: dictPayload, log });
      let finalStaged = i18nOut;
      let domStats = null;
      let injectedBytes = inj.injectedBytes;
      if (opts.domLayer !== false) {
        const domOut = path.join(stageDir, `${t.id}.dom.js`);
        const dom = await appendDomRuntime({ srcFile: i18nOut, stagedFile: domOut, domEntries: domBuilt.values, log });
        finalStaged = domOut;
        domStats = dom.domStats;
        injectedBytes += dom.injectedBytes;
      }
      stagePlan.push({
        id: t.id,
        rel: t.rel,
        target: t.file,
        stagedFile: finalStaged,
        beforeHash: inj.beforeHash,
        afterHash: sha256FileSync(finalStaged),
        injectedBytes,
        offset: inj.offset,
        vars: inj.vars,
        domStats,
      });
    }

    // 6c) acorn 门禁（子进程，4 GB heap）
    if (opts.acorn !== false) {
      for (const e of stagePlan) {
        await parseWithAcorn(e.stagedFile, { log });
      }
    }

    // 6d) NLS：nls.messages.json + 语言包
    if (opts.nlsLayer !== false) {
      const stagedNls = path.join(stageDir, 'nls.messages.json');
      const nlsRes = stageNlsMessages({
        srcFile: pristine.nls.file,
        stagedFile: stagedNls,
        dictDevin: nlsBuilt.devin,
        keysIndex: nlsKeys,
      });
      stagePlan.push({
        id: 'nls',
        rel: 'nls.messages.json',
        target: targets.nls.file,
        stagedFile: stagedNls,
        beforeHash: nlsRes.beforeHash,
        afterHash: nlsRes.afterHash,
        injectedBytes: null,
        nlsChanged: nlsRes.changed,
      });

      if (targets.pack.file) {
        const stagedPack = path.join(stageDir, 'pack.i18n.json');
        const packRes = stageLanguagePack({
          srcFile: pristine.pack.file,
          stagedFile: stagedPack,
          packMerge: nlsBuilt.packMerge,
          fill: {},
        });
        stagePlan.push({
          id: 'pack',
          rel: 'language-pack/main.i18n.json',
          target: targets.pack.file,
          stagedFile: stagedPack,
          beforeHash: packRes.beforeHash,
          afterHash: packRes.afterHash,
          injectedBytes: null,
          packStats: packRes.stats,
        });
      }
    }

    // 6e) checksums（最后）：只回写两个白名单旧 bundle；按**暂存内容**计算（不是当前目标）
    const relHashes = {};
    for (const e of stagePlan) {
      if (!CHECKSUM_ALLOWED.includes(e.rel)) continue;
      relHashes[e.rel] = await streamChecksum(e.stagedFile);
    }
    const stagedProduct = path.join(stageDir, 'product.json.new');
    const prod = await stageProductJsonFromFiles({
      productJsonFile: paths.productJson,
      stagedFile: stagedProduct,
      relHashes,
      allowed: CHECKSUM_ALLOWED,
    });
    if (prod.changed > 0) {
      stagePlan.push({
        id: 'product.json',
        rel: 'product.json',
        target: paths.productJson,
        stagedFile: stagedProduct,
        beforeHash: sha256FileSync(paths.productJson),
        afterHash: prod.afterHash,
        injectedBytes: null,
        checksumRows: relHashes,
        last: true,
      });
    }

    // 6f) 12/12 自洽预演：用暂存内容计算（避免提交后才发现不一致）
    await assertChecksumsWouldMatch({ paths, stagePlan });

    if (opts.dryRun) {
      log?.out?.('dry-run：以下文件本应写入（未写入）:');
      for (const e of stagePlan) log?.out?.(`  ${e.rel}  (${fileSize(e.stagedFile)} B)`);
      log?.info?.('dry-run 完成（含锚点唯一 + 注入 + acorn + checksums 预演）', {
        dictHash: dictHash.slice(0, 12),
        files: stagePlan.length,
      });
      return { ...result, changed: stagePlan.length, dryRun: true, dictHash, stagePlan: stagePlan.map(simplifyPlan), reports: collectReports(webappDict, nlsBuilt, domBuilt) };
    }

    // 6g) 提交（checksums/product.json 最后）
    const entries = [];
    for (const e of stagePlan) {
      const before = await snapshotBefore(stageDir, e.id, e.target);
      entries.push({
        id: e.id,
        rel: e.rel,
        target: e.target,
        stagedFile: e.stagedFile,
        beforeCopy: before.path,
        beforeHash: before.hash,
        afterHash: e.afterHash,
        last: !!e.last,
      });
    }
    const committed = await commitStaged({ paths, entries, log, stageDir, dictHash });

    // 6h) state + manifest
    const packPkg = paths.packJson && exists(paths.packJson) ? readJsonIfExists(paths.packJson) : null;
    const packContentHash = targets.pack.file && exists(targets.pack.file) ? sha256FileSync(targets.pack.file) : null;
    for (const e of stagePlan) {
      if (e.id === 'product.json') continue;
      const st = buildState({
        sourceHash: exists(e.target + '.en-backup') ? sha256FileSync(e.target + '.en-backup') : e.beforeHash,
        officialHash: e.id === 'pack' ? official['language-pack/main.i18n.json'] : official[`out/${e.rel}`],
        patchedHash: sha256FileSync(e.target),
        dictHash,
        layers: { i18n: e.id !== 'nls' && e.id !== 'pack', dom: !!e.domStats, nls: e.id === 'nls' || e.id === 'pack' },
        injectedBytes: e.injectedBytes,
        dom: e.domStats || undefined,
        pack: e.id === 'pack' ? { version: packPkg?.version || null, contentHash: packContentHash } : undefined,
        build: { version: paths.product.version, commit: paths.product.commit },
        extra: e.offset ? { anchor: { index: e.offset, unit: 'bytes' }, vars: e.vars } : {},
      });
      writeState(e.target, st);
    }

    const manifest = manifestPrev || emptyManifest(paths);
    manifest.build = { version: paths.product.version, windsurfVersion: paths.product.windsurfVersion, commit: paths.product.commit };
    manifest.dictHash = dictHash;
    manifest.layers = { i18n: true, dom: opts.domLayer !== false, nls: opts.nlsLayer !== false };
    manifest.pack = targets.pack.file
      ? { version: packPkg?.version || null, contentHash: packContentHash, officialContentHash: official['language-pack/main.i18n.json'] }
      : null;
    manifest.files = {};
    for (const e of stagePlan) {
      if (e.id === 'product.json') continue;
      manifest.files[e.rel] = {
        kind: e.id === 'pack' ? 'pack' : e.id === 'nls' ? 'nls' : 'bundle',
        rel: e.rel,
        file: e.target,
        officialHash: e.id === 'pack' ? official['language-pack/main.i18n.json'] : official[`out/${e.rel}`],
        patchedHash: sha256FileSync(e.target),
        currentHash: sha256FileSync(e.target),
        injectedBytes: e.injectedBytes ?? null,
        dom: e.domStats || null,
        at: new Date().toISOString(),
      };
    }
    manifest.mt = {
      provenance: 'mt-spark-x2.6',
      layers: buildMtLayerRecord(fills, mtLayerHash, mtDisabled),
      entries: mtEntries,
      disabled: [...mtDisabled],
    };
    manifest.gateForced = !!gate.forced;
    manifest.warnings = [...(manifest.warnings || []), ...result.warnings];
    manifest.lastPatchAt = new Date().toISOString();
    writeManifest(paths, manifest);

    // 6i) 缓存清理
    const packHash = packHashFromLanguagePacks(paths.userDataDir);
    const cache = clearCaches({ paths, packHash, log });

    result.changed = stagePlan.length;
    result.dictHash = dictHash;
    result.packHash = packHashFromLanguagePacks(paths.userDataDir);
    result.committed = committed.committed;
    result.cacheDirs = cache.removed.length;
    result.reports = collectReports(webappDict, nlsBuilt, domBuilt);
    result.elapsedMs = Date.now() - started;
    result.manifest = manifest;

    log?.info?.('补丁应用完成', {
      changed: result.changed,
      dictHash: dictHash.slice(0, 12),
      layers: manifest.layers,
      elapsedMs: result.elapsedMs,
      cacheDirs: result.cacheDirs,
    });

    if (opts.verifyAfter) await maybeVerify({ paths, log });
    return result;
  } catch (err) {
    log?.error?.('patch 失败（暂存已清理，目标未被半提交）', { error: err.message, code: err.code });
    throw err;
  } finally {
    cleanupStage(stageDir);
  }
}

function mapLayerHashes(layers) {
  const out = {};
  for (const [k, v] of Object.entries(layers)) if (v?.sha256) out[k] = v.sha256;
  return out;
}

function buildMtLayerRecord(fills, layerHash, disabled) {
  const files = {};
  let entries = 0;
  for (const [kind, f] of Object.entries(fills)) {
    if (!f.present) continue;
    files[kind] = { file: path.basename(f.file), sha256: f.sha256, entries: f.entries };
    entries += f.entries;
  }
  const rec = {};
  rec[LAYERS.MT_BATCH1] = {
    provenance: 'mt-spark-x2.6',
    sha256: layerHash,
    entries,
    files,
    disabled: disabled.has(LAYERS.MT_BATCH1),
    recordedAt: new Date().toISOString(),
  };
  return rec;
}

/** 预演 12/12：用暂存文件哈希替换 product.json 的对应项后，逐条比对 */
async function assertChecksumsWouldMatch({ paths, stagePlan }) {
  const staged = new Map(stagePlan.map((e) => [e.rel, e.stagedFile]));
  const pj = readJsonIfExists(paths.productJson);
  const rows = [];
  for (const [rel, expected] of Object.entries(pj.checksums || {})) {
    let actual;
    if (staged.has(rel)) actual = await streamChecksum(staged.get(rel));
    else if (exists(path.join(paths.appDir, 'out', rel))) actual = await streamChecksum(path.join(paths.appDir, 'out', rel));
    else {
      rows.push({ rel, ok: false, reason: 'missing' });
      continue;
    }
    rows.push({ rel, ok: actual === expected, expected, actual });
  }
  const bad = rows.filter((r) => !r.ok);
  if (bad.length) {
    throw validateError(`checksums 预演失败（${bad.length} 条不匹配）：${bad.map((b) => b.rel).join(', ')}`, { rows: bad });
  }
}

function simplifyPlan(e) {
  return { rel: e.rel, bytes: fileSize(e.stagedFile), injectedBytes: e.injectedBytes ?? null, dom: e.domStats || null };
}

function collectReports(webappDict, nlsBuilt, domBuilt) {
  return { webapp: webappDict.report, nls: nlsBuilt.report, dom: domBuilt.report };
}

function diffCatalogs(a, b) {
  const flat = (c) => {
    const s = new Set();
    for (const ns of Object.keys(c)) for (const k of Object.keys(c[ns])) s.add(`${ns}\u0000${k}`);
    return s;
  };
  const A = flat(a.translation);
  const B = flat(b.translation);
  let missingInChat = 0;
  let extraInChat = 0;
  for (const k of A) if (!B.has(k)) missingInChat++;
  for (const k of B) if (!A.has(k)) extraInChat++;
  return { missingInChat, extraInChat, sessions: A.size, chat: B.size };
}

async function maybeVerify({ paths, log }) {
  const { verifyAll } = await import('./verify.mjs');
  const r = await verifyAll({ paths, log });
  if (!r.pass) log?.warn?.('verifyAfter 未全绿', { failed: r.failed.map((f) => f.name) });
  return r;
}

/* --------------------------- 机翻层回滚 --------------------------- */

/**
 * --rollback-dict --layer mt-batch1|mt-batch2
 * 语义：把该层从 manifest 标记为 disabled，然后 restore → patch（不带该层）重打。
 * 效果：该层写入的键回到原层译文/空值，其它层不受影响（A18）。
 */
export async function rollbackDictLayer({ paths, log, opts }) {
  const layer = opts.layer;
  if (!layer) throw usageError('--rollback-dict 需要 --layer mt-batch1|mt-batch2');
  if (![LAYERS.MT_BATCH1, LAYERS.MT_BATCH2].includes(layer)) {
    throw usageError(`未知机翻层：${layer}（只支持 mt-batch1 / mt-batch2）`);
  }
  if (layer === LAYERS.MT_BATCH2) {
    log?.warn?.('mt-batch2 未在本机构建中启用；按禁用处理（等价于无需回滚）', { layer });
  }
  const manifest = readManifest(paths);
  if (!manifest) throw validateError('没有 manifest：无法回滚机翻层（先跑 patch）');
  const rec = manifest.mt?.layers?.[layer];
  if (!rec) log?.warn?.(`manifest 未记录 ${layer}（可能从未启用），仍按该层禁用重打`, { layer });

  // 快照（审计）
  const historyDir = path.join(paths.dictDir, 'history');
  ensureDir(historyDir);
  const snapFile = path.join(historyDir, `${layer}-${Date.now().toString(36)}.json`);
  writeFileAtomicSync(
    snapFile,
    JSON.stringify({ layer, record: rec || null, disabledAt: new Date().toISOString(), manifestMt: manifest.mt || null }, null, 2) + '\n',
  );

  manifest.mt = manifest.mt || {};
  manifest.mt.disabled = Array.from(new Set([...(manifest.mt.disabled || []), layer]));
  if (manifest.mt.layers) delete manifest.mt.layers[layer];
  writeManifest(paths, manifest);
  log?.info?.(`已禁用机翻层 ${layer}，开始按官方还原后重打`, { snapshot: snapFile });

  // 还原到官方（需要官方哈希）
  const { restore } = await import('./restore.mjs');
  await restore({ paths, log, opts: { ...opts, dryRun: false } });
  const res = await runPatch({ paths, log, opts: { ...opts, force: true } });
  return { layer, snapshot: snapFile, ...res };
}
