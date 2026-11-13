// 每文件状态（.zh-desktop-state.json）与全局 manifest。
// P2-13：状态文件名独立，绝不复用旧扩展的 .zh-state.json（只读解析）。
import path from 'node:path';
import { statSync } from 'node:fs';
import {
  exists,
  readJsonIfExists,
  writeFileAtomicSync,
  ensureDir,
  removeIfExists,
  sha256FileSync,
} from './fsx.mjs';
import { ENGINE, ENGINE_VERSION, MARKER, STATE_SUFFIX, LEGACY_STATE_SUFFIX, LAYER_STATE, LANG_KEY, LANG_BACKUP_KEY, LANG_RESET_FLAG } from './consts.mjs';

/**
 * H4 层状态三态：布尔 → ok/degraded/skipped（旧布尔兼容：true→ok，false→skipped）。
 * 返回 { i18n, dom, nls, layerFiles, degraded }。
 */
export function normalizeLayers({ layers, layerFiles = {}, degraded = [] } = {}) {
  const toState = (v) => {
    if (v === true) return LAYER_STATE.OK;
    if (v === false || v === undefined || v === null) return LAYER_STATE.SKIPPED;
    if ([LAYER_STATE.OK, LAYER_STATE.DEGRADED, LAYER_STATE.SKIPPED].includes(v)) return v;
    return LAYER_STATE.DEGRADED;
  };
  const out = {
    i18n: toState(layers?.i18n),
    dom: toState(layers?.dom),
    nls: toState(layers?.nls),
  };
  const files = {};
  for (const [k, v] of Object.entries(layerFiles || {})) files[k] = Array.isArray(v) ? v : [];
  return { ...out, layerFiles: files, degraded: Array.isArray(degraded) ? degraded : [] };
}

/** H10 语言偏好记录（state/manifest 共用形状） */
export function languagePrefRecord() {
  return {
    storageKey: LANG_KEY,
    backupKey: LANG_BACKUP_KEY,
    resetFlag: LANG_RESET_FLAG,
    behavior: 'runtime-normalize-non-en-to-en',
    reversible: true,
    note: `启动时把 ${LANG_KEY} 的非 en 值归一为 en；原值写入独立 key ${LANG_BACKUP_KEY}（仅首次），恢复方式见 --restore 输出或 docs/known-limitations.md`,
  };
}

export function buildState({
  sourceHash,
  officialHash,
  patchedHash,
  dictHash,
  layers,
  layerFiles,
  degraded,
  injectedBytes,
  dom,
  pack,
  mt,
  build,
  languagePref,
  extra,
}) {
  const lay = normalizeLayers({ layers, layerFiles, degraded });
  return {
    engine: ENGINE,
    engineVersion: ENGINE_VERSION,
    sourceHash,
    officialHash,
    patchedHash,
    dictHash,
    marker: MARKER,
    markerCount: 1,
    layers: { i18n: lay.i18n, dom: lay.dom, nls: lay.nls },
    layerFiles: lay.layerFiles,
    degraded: lay.degraded,
    languagePref: languagePref || languagePrefRecord(),
    injectedBytes: injectedBytes ?? null,
    ...(dom ? { dom } : {}),
    ...(pack ? { pack } : {}),
    ...(mt ? { mt } : {}),
    build,
    ...(extra || {}),
    updatedAt: new Date().toISOString(),
  };
}

export function readState(targetFile) {
  const f = targetFile + STATE_SUFFIX;
  if (!exists(f)) return null;
  try {
    return readJsonIfExists(f);
  } catch {
    return { __corrupt: true };
  }
}

export function writeState(targetFile, state) {
  const f = targetFile + STATE_SUFFIX;
  writeFileAtomicSync(f, JSON.stringify(state, null, 2) + '\n');
  return f;
}

export function removeState(targetFile) {
  return removeIfExists(targetFile + STATE_SUFFIX);
}

/** 旧扩展状态只读（T15：只解析，不写不改） */
export function readLegacyState(targetFile) {
  const f = targetFile + LEGACY_STATE_SUFFIX;
  if (!exists(f)) return null;
  try {
    return readJsonIfExists(f);
  } catch {
    return null;
  }
}

/* ------------------------------ manifest ------------------------------ */

export function readManifest(paths) {
  return readJsonIfExists(paths.manifestPath);
}

export function writeManifest(paths, manifest) {
  ensureDir(paths.manifestDir);
  const doc = { ...manifest, engine: ENGINE, engineVersion: ENGINE_VERSION, updatedAt: new Date().toISOString() };
  writeFileAtomicSync(paths.manifestPath, JSON.stringify(doc, null, 2) + '\n');
  return doc;
}

export function emptyManifest(paths) {
  const commit = paths.product?.commit || null;
  return {
    engine: ENGINE,
    engineVersion: ENGINE_VERSION,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    build: {
      version: paths.product?.version || null,
      windsurfVersion: paths.product?.windsurfVersion || null,
      commit,
    },
    dictHash: null,
    layers: {},
    files: {},
    mt: { provenance: null, layers: {}, entries: {}, disabled: [] },
    pack: null,
    journal: null,
    warnings: [],
    gateForced: false,
  };
}

export function fileRecord({ kind, rel, file, officialHash, sourceHash, patchedHash, markerCount, injectedBytes, extra }) {
  const present = exists(file);
  return {
    kind,
    rel,
    file,
    officialHash: officialHash || null,
    sourceHash: sourceHash || null,
    patchedHash: patchedHash || null,
    currentHash: present ? sha256FileSync(file) : null,
    size: present ? fileSizeSyncSafe(file) : null,
    markerCount: markerCount ?? null,
    injectedBytes: injectedBytes ?? null,
    ...(extra || {}),
    at: new Date().toISOString(),
  };
}

function fileSizeSyncSafe(file) {
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
}

/** 重新计算 manifest 里每个文件的 currentHash（--verify / 对账用） */
export function refreshManifestHashes(paths, manifest) {
  for (const rec of Object.values(manifest.files || {})) {
    if (rec.file && exists(rec.file)) rec.currentHash = sha256FileSync(rec.file);
    else rec.currentHash = null;
  }
  return manifest;
}

/** 语言包/机翻层摘要写入 manifest（A18 溯源） */
export function recordMtLayers(manifest, layers) {
  manifest.mt = { ...(manifest.mt || {}), ...layers };
  return manifest;
}

export function manifestPathOf(paths, targetFile) {
  return path.basename(targetFile) + STATE_SUFFIX;
}
