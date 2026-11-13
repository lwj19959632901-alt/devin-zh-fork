// T13：还原器 —— 官方哈希优先；拿不到官方哈希即拒绝（P1-2），绝不把自证备份当官方写回。
import path from 'node:path';
import {
  exists,
  sha256FileSync,
  streamChecksum,
  readJsonIfExists,
  writeFileAtomicSync,
  copyFileStream,
} from './fsx.mjs';
import { gateError, validateError } from './errors.mjs';
import { loadBuilds, getBuild, assertOfficialVerified } from './builds.mjs';
import { discoverTargets } from './targets.mjs';
import { readState, removeState, writeManifest, readManifest, emptyManifest } from './state.mjs';
import { createStageDir, snapshotBefore, commitStaged, cleanupStage } from './commit.mjs';
import { clearCaches } from './cache.mjs';
import { stageProductJson } from './checksums.mjs';
import { CHECKSUM_ALLOWED } from './consts.mjs';

export function officialKeyFor(rel) {
  return rel === 'language-pack/main.i18n.json' ? 'language-pack/main.i18n.json' : `out/${rel}`;
}

/**
 * 计算还原计划，不写盘。
 * @returns {{plan:Array, skipped:Array, errors:Array}}
 */
export function planRestore({ paths, targets, official }) {
  const plan = [];
  const skipped = [];
  const errors = [];

  const push = (t) => {
    const file = t.file;
    const state = readState(file);
    const backup = file + '.en-backup';
    const key = officialKeyFor(t.rel);
    const officialHash = official[key];

    if (!state) {
      skipped.push({ rel: t.rel, reason: 'no-state' });
      return;
    }
    if (state.__corrupt) {
      errors.push({ rel: t.rel, reason: 'state-corrupt' });
      return;
    }
    if (!exists(backup)) {
      errors.push({ rel: t.rel, reason: 'backup-missing' });
      return;
    }
    const backupHash = sha256FileSync(backup);
    if (state.sourceHash && backupHash !== state.sourceHash) {
      errors.push({ rel: t.rel, reason: 'backup-mismatch', expected: state.sourceHash, actual: backupHash });
      return;
    }
    if (!officialHash) {
      errors.push({ rel: t.rel, reason: 'official-missing' });
      return;
    }
    if (backupHash !== officialHash) {
      errors.push({ rel: t.rel, reason: 'backup-not-official', expected: officialHash, actual: backupHash });
      return;
    }
    const currentHash = exists(file) ? sha256FileSync(file) : null;
    if (currentHash !== state.patchedHash && currentHash !== state.sourceHash) {
      errors.push({ rel: t.rel, reason: 'current-modified', expected: state.patchedHash, actual: currentHash });
      return;
    }
    plan.push({
      rel: t.rel,
      file,
      backup,
      backupHash,
      currentHash,
      officialHash,
      statePatchedHash: state.patchedHash,
      alreadyOfficial: currentHash === state.sourceHash,
    });
  };

  for (const t of targets.all) {
    if (t.id === 'pack' && !t.file) continue;
    push(t);
  }
  return { plan, skipped, errors };
}

/**
 * 执行还原（单事务：暂存 → journal → rename → checksums 最后）。
 */
export async function restore({ paths, log, opts = {} }) {
  const doc = loadBuilds(paths.buildsPath);
  const build = getBuild(doc, paths.product.commit);
  if (!build) throw gateError(`builds.json 未登记该 commit：${paths.product.commit}`);
  const official = assertOfficialVerified(doc, paths.product.commit);

  const targets = discoverTargets(paths, { log });
  const { plan, skipped, errors } = planRestore({ paths, targets, official });

  if (errors.length) {
    const detail = errors
      .map((e) => `  - ${e.rel}: ${e.reason}${e.expected ? `（期望 ${String(e.expected).slice(0, 12)}… 实际 ${String(e.actual).slice(0, 12)}…）` : ''}`)
      .join('\n');
    throw gateError(
      '还原被拒绝：备份或当前状态无法证明是官方原件（P1-2）。\n' +
        detail +
        '\n处置：重装或修复安装到官方 3.12.59，再运行 patch --record-official --from-install-dir <干净安装目录>。',
      { errors },
    );
  }
  if (!plan.length) {
    log?.info?.('没有需要还原的受管文件（无 state 或已是官方值）', { skipped: skipped.length });
    return { restored: [], skipped, dryRun: !!opts.dryRun };
  }

  if (opts.dryRun) {
    log?.out?.('还原计划（dry-run，不写盘）:');
    for (const p of plan) log?.out?.(`  ${p.alreadyOfficial ? '[已是官方]' : '[待还原]'} ${p.rel}`);
    return { restored: plan.map((p) => p.rel), skipped, dryRun: true };
  }

  const stageDir = createStageDir(paths, `restore-${Date.now().toString(36)}`);
  const entries = [];
  try {
    for (const p of plan) {
      const before = await snapshotBefore(stageDir, p.rel.replace(/[\\/]/g, '_'), p.file);
      // 直接把 .en-backup 复制进 stage（流式），作为提交内容
      const stagedFile = path.join(stageDir, p.rel.replace(/[\\/]/g, '_') + '.new');
      await copyFileStream(p.backup, stagedFile);
      const afterHash = sha256FileSync(stagedFile);
      if (afterHash !== p.officialHash) {
        throw validateError(`暂存还原内容哈希不等于官方值：${p.rel}`, { expected: p.officialHash, actual: afterHash });
      }
      entries.push({
        id: p.rel,
        rel: p.rel,
        target: p.file,
        stagedFile,
        beforeCopy: before.path,
        beforeHash: before.hash,
        afterHash,
      });
    }

    // product.json：两个受校验 bundle 按还原后的内容重算（模式 B 的“零 = 相对官方值”）
    const restoredRels = plan.filter((p) => CHECKSUM_ALLOWED.includes(p.rel)).map((p) => p.rel);
    if (restoredRels.length) {
      const stagedProduct = path.join(stageDir, 'product.json.new');
      const prod = await stageProductJsonFromFiles({
        productJsonFile: paths.productJson,
        stagedFile: stagedProduct,
        relHashes: Object.fromEntries(await Promise.all(
          plan.filter((p) => CHECKSUM_ALLOWED.includes(p.rel)).map(async (p) => [p.rel, await streamChecksum(p.backup)]),
        )),
        allowed: CHECKSUM_ALLOWED,
      });
      if (prod.changed) {
        const before = await snapshotBefore(stageDir, 'product.json', paths.productJson);
        entries.push({
          id: 'product.json',
          rel: 'product.json',
          target: paths.productJson,
          stagedFile: stagedProduct,
          beforeCopy: before.path,
          beforeHash: before.hash,
          afterHash: prod.afterHash,
          last: true,
        });
      }
    }

    const committed = await commitStaged({ paths, entries, log, stageDir, dictHash: null });
    for (const p of plan) removeState(p.file);

    // 语言包被还原后必须清 clp（缓存 = 默认消息 ⊕ 语言包）
    const packHash = packHashFromLanguagePacks(paths.userDataDir);
    const cache = clearCaches({ paths, packHash, log });

    const manifest = readManifest(paths) || emptyManifest(paths);
    manifest.layers = {};
    manifest.dictHash = null;
    manifest.mt = { provenance: null, layers: {}, entries: {}, disabled: manifest.mt?.disabled || [] };
    manifest.restoredAt = new Date().toISOString();
    manifest.files = {};
    for (const p of plan) {
      manifest.files[p.rel] = { kind: 'restored', rel: p.rel, file: p.file, officialHash: p.officialHash, currentHash: sha256FileSync(p.file) };
    }
    writeManifest(paths, manifest);

    log?.info?.('还原完成', { restored: plan.map((p) => p.rel), cacheDirs: cache.removed.length });
    return { restored: plan.map((p) => p.rel), skipped, committed: committed.committed, cache };
  } finally {
    cleanupStage(stageDir);
  }
}

/** 用给定的 rel→base64 哈希生成 product.json（不读目标文件，用于还原路径） */
export async function stageProductJsonFromFiles({ productJsonFile, stagedFile, relHashes, allowed }) {
  const pj = readJsonIfExists(productJsonFile);
  let changed = 0;
  for (const [rel, hash] of Object.entries(relHashes)) {
    if (!Object.hasOwn(pj.checksums || {}, rel)) continue;
    if (!allowed.includes(rel)) throw validateError(`拒绝改动非汉化目标的校验和：${rel}`);
    if (pj.checksums[rel] !== hash) {
      pj.checksums[rel] = hash;
      changed++;
    }
  }
  const out = JSON.stringify(pj, null, '\t') + '\n';
  writeFileAtomicSync(stagedFile, out, { fsync: true });
  return { staged: stagedFile, changed, afterHash: sha256FileSync(stagedFile) };
}

/** 从 languagepacks.json 里取当前 zh-cn 的 pack hash（clp 目录前缀） */
export function packHashFromLanguagePacks(userDataDir) {
  const f = path.join(userDataDir, 'languagepacks.json');
  if (!exists(f)) return null;
  try {
    const doc = readJsonIfExists(f);
    const entry = doc?.['zh-cn'] || doc?.['zh-hans'];
    return entry?.hash || null;
  } catch {
    return null;
  }
}
