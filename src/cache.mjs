// T14：缓存清理（clp + CachedData + Code Cache）。只删目标子目录，失败降级为 warning。
import path from 'node:path';
import fs from 'node:fs';
import { exists, isDir, rmrf } from './fsx.mjs';

export function clpDirs(userDataDir, { packHash, lang = 'zh-cn' } = {}) {
  const root = path.join(userDataDir, 'clp');
  if (!isDir(root)) return [];
  const all = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  if (packHash) {
    const want = `${packHash}.${lang}`;
    return all.filter((n) => n === want || n.startsWith(packHash)).map((n) => path.join(root, n));
  }
  return all.filter((n) => n.endsWith(`.${lang}`)).map((n) => path.join(root, n));
}

export function codeCacheDirs(userDataDir, commit) {
  const base = path.join(userDataDir, 'CachedData', commit, 'chrome');
  return ['js', 'wasm'].map((n) => path.join(base, n)).filter((p) => isDir(p));
}

export function renderCacheDirs(userDataDir) {
  return ['js'].map((n) => path.join(userDataDir, 'Code Cache', n)).filter((p) => isDir(p));
}

/**
 * 清理缓存。返回 {removed:[], failed:[], clpMatched}
 * 永不抛错：失败只记 warning（DESIGN T14）。
 */
export function clearCaches({ paths, packHash, log, dryRun = false, includeRenderCache = true }) {
  const targets = [
    ...clpDirs(paths.userDataDir, { packHash }),
    ...codeCacheDirs(paths.userDataDir, paths.product?.commit),
    ...(includeRenderCache ? renderCacheDirs(paths.userDataDir) : []),
  ];
  const removed = [];
  const failed = [];
  for (const t of targets) {
    try {
      if (!dryRun) rmrf(t);
      removed.push(t);
    } catch (e) {
      failed.push({ path: t, error: e.code || e.message });
      log?.warn?.('缓存清理失败（已降级为 warning）', { path: t, error: e.code || e.message });
    }
  }
  if (removed.length) log?.info?.(dryRun ? '将清理缓存（dry-run）' : '已清理缓存', { count: removed.length, dirs: removed.map((p) => path.basename(p)) });
  return { removed, failed };
}

/** clp 是否还存在旧缓存（--verify 用） */
export function hasClpCache(userDataDir, packHash, lang = 'zh-cn') {
  return clpDirs(userDataDir, { packHash, lang }).length > 0;
}

export function listClpCache(userDataDir) {
  const root = path.join(userDataDir, 'clp');
  if (!isDir(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

export { exists };
