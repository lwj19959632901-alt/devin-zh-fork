// T12：校验和管理器（顺序修正版，P1-10）。
// 顺序：先过滤“受校验目标集合” → `if (!(rel in pj.checksums)) continue` → 白名单外才 throw → 只写变化项。
import path from 'node:path';
import { exists, readJsonIfExists, streamChecksum, writeFileAtomicSync, sha256FileSync } from './fsx.mjs';
import { validateError } from './errors.mjs';
import { CHECKSUM_ALLOWED } from './consts.mjs';

export async function verifyChecksums(appDir, pj) {
  const rows = [];
  for (const [rel, expected] of Object.entries(pj.checksums || {})) {
    const file = path.join(appDir, 'out', rel);
    if (!exists(file)) {
      rows.push({ rel, expected, actual: null, ok: false, reason: 'missing' });
      continue;
    }
    const actual = await streamChecksum(file);
    rows.push({ rel, expected, actual, ok: actual === expected });
  }
  const match = rows.filter((r) => r.ok).length;
  return { rows, match, total: rows.length, ok: match === rows.length };
}

/**
 * 生成写入后的 product.json（staged）。不对目标写入。
 * @param {object} p
 * @param {string} p.productJsonFile
 * @param {string} p.appDir
 * @param {string[]} p.modifiedRels 本次实际改动过的 out 相对路径
 * @param {string[]} p.allowed 白名单
 * @returns {{staged, changed, beforeHash, afterHash, rows}}
 */
export async function stageProductJson({ productJsonFile, stagedFile, appDir, modifiedRels, allowed = CHECKSUM_ALLOWED }) {
  const pj = readJsonIfExists(productJsonFile);
  if (!pj || typeof pj !== 'object') throw validateError(`product.json 不可解析：${productJsonFile}`);
  const checksums = pj.checksums || {};

  // 1) 只保留“受校验目标集合”：既在 modified 又在 checksums 里的
  const candidates = modifiedRels.filter((rel) => Object.hasOwn(checksums, rel));
  // 2) 3) 白名单校验：在清单内且不在白名单 → throw（webapp/nls/pack 不在清单，直接跳过）
  const rows = [];
  let changed = 0;
  for (const rel of candidates) {
    if (!allowed.includes(rel)) {
      throw validateError(`拒绝改动非汉化目标的校验和：${rel}`, { rel, allowed });
    }
    const file = path.join(appDir, 'out', rel);
    if (!exists(file)) throw validateError(`受校验文件不存在：${rel}`);
    const actual = await streamChecksum(file);
    if (actual.length !== 43) throw validateError(`checksum 长度非 43：${rel}`, { actual });
    const before = checksums[rel];
    if (before !== actual) {
      checksums[rel] = actual;
      changed++;
      rows.push({ rel, before, after: actual, changed: true });
    } else {
      rows.push({ rel, before, after: actual, changed: false });
    }
  }

  const out = JSON.stringify(pj, null, '\t') + '\n';
  writeFileAtomicSync(stagedFile, out, { fsync: true });
  return {
    staged: stagedFile,
    changed,
    rows,
    beforeHash: sha256FileSync(productJsonFile),
    afterHash: sha256FileSync(stagedFile),
    bytes: Buffer.byteLength(out),
  };
}

/** 不变量：除白名单条目外，checksums 与打前逐字节相同（A5） */
export function diffChecksums(beforePj, afterPj) {
  const keys = new Set([...Object.keys(beforePj.checksums || {}), ...Object.keys(afterPj.checksums || {})]);
  const diffs = [];
  for (const k of keys) {
    const a = beforePj.checksums?.[k] ?? null;
    const b = afterPj.checksums?.[k] ?? null;
    if (a !== b) diffs.push({ key: k, before: a, after: b });
  }
  return diffs;
}
