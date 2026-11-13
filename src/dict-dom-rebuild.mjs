// B4：最小 dom 重建 —— 只重算 dict/dom.json 与 report.json 的 dom 节，并同步 dict-manifest.json
// 里 files['dom.json'] / files['report.json'] / evidence['report.json'] 的 sha256+bytes。
//
// 为什么不能跑全量 buildAllDicts：那会重写 webapp.translation / nls.* / mt-queue 等一堆产物，
// 而它们的 manifest 指纹由 tools 管线持有，会一起漂移（B4 任务书明确禁止）。
import path from 'node:path';
import fs from 'node:fs';
import { buildDomDict } from './dict-dom.mjs';
import { exists, readJsonIfExists, sha256FileSync, writeFileAtomicSync, fileSize } from './fsx.mjs';
import { validateError } from './errors.mjs';

function readFileSyncText(file) {
  return fs.readFileSync(file, 'utf8');
}

/**
 * P1-5：dom 层重建的最低条数下限。低于它说明某个源缺失/解析失败（词典缩水），
 * 必须让命令失败 —— 否则 dict-manifest 会把缩水结果登记成“已对账”。
 * 2026-11-14 实测：五源齐备时 kept=19919；19000 留出约 900 条余量。
 */
export const MIN_DOM_KEPT = 19000;

/** 保持原文件的缩进风格（tools 管线用 1 空格；src 管线用紧凑），避免整文件格式化噪声 */
function detectIndent(text) {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1] : 0;
}

/**
 * @param {{repoRoot:string, dictDir:string, log?:object, dryRun?:boolean}} p
 * @returns {{dryRun:boolean, report:object, files:string[], manifestUpdated:boolean, before:object|null}}
 */
export function rebuildDomArtifacts({ repoRoot, dictDir, log, dryRun = false }) {
  const domFile = path.join(dictDir, 'dom.json');
  const reportFile = path.join(dictDir, 'report.json');
  const manifestFile = path.join(dictDir, 'dict-manifest.json');

  const before = {
    dom: exists(domFile) ? { sha256: sha256FileSync(domFile), bytes: fileSize(domFile) } : null,
    report: exists(reportFile) ? { sha256: sha256FileSync(reportFile), bytes: fileSize(reportFile) } : null,
  };

  // buildDomDict 只读 staging 资产 + 写内存结果；这里用最小 paths（不需要安装目录）
  const built = buildDomDict({ paths: { repoRoot, dictDir }, log });
  const report = built.report.dom;

  // P1-5：下限断言在 dry-run 之前 —— 只看计划也必须发现“源缺失导致缩水”。
  if (!(report.kept >= MIN_DOM_KEPT)) {
    throw validateError(
      `dom 词库重建结果过小：kept=${report.kept} < 下限 ${MIN_DOM_KEPT}（疑似源缺失或解析失败，拒绝写 dom.json / 指纹）`,
      { kept: report.kept, minKept: MIN_DOM_KEPT },
    );
  }

  if (dryRun) {
    log?.info?.('dom 重建 dry-run：未写入', {
      union: report.union,
      kept: report.kept,
      minKept: MIN_DOM_KEPT,
      templates: report.templates,
    });
    return { dryRun: true, report, files: [], manifestUpdated: false, before };
  }

  // 1) dom.json（与 buildAllDicts 同口径：紧凑 JSON + 末尾换行）
  const domBytes = JSON.stringify({ entries: built.values }, null, 0) + '\n';
  writeFileAtomicSync(domFile, domBytes, { fallback: 'copy' });

  // P2-6：只替换 report.dom 时顶层 generatedAt 仍是旧值，单看它无法判断这份 dom 是何时
  // 生成的。把 dom 自身的生成时间与产物 sha256 写进 dom 节（sha256 对应刚写下的 dom.json，
  // 可直接用 manifest.files['dom.json'].sha256 对账）。顶层 generatedAt 保持原样，避免
  // 把“只重建 dom”伪装成“全量重建”。
  report.generatedAt = new Date().toISOString();
  report.sha256 = sha256FileSync(domFile);

  // 2) report.json：只替换 dom 节，其它字段（tools 管线的 schema/inputs/translation/…）原样保留
  if (!exists(reportFile)) throw validateError(`report.json 不存在，无法只重建 dom 节：${reportFile}`);
  const reportRaw = readFileSyncText(reportFile);
  const reportDoc = readJsonIfExists(reportFile) || {};
  reportDoc.dom = report;
  // 保持原文件的缩进风格（tools 管线用 1 空格；src 管线用紧凑）
  const indent = detectIndent(reportRaw);
  const reportText = JSON.stringify(reportDoc, null, indent) + '\n';
  writeFileAtomicSync(reportFile, reportText, { fallback: 'copy' });

  // 3) dict-manifest：只补写两个文件的 sha256/bytes（dom.json 的 role 保持；report.json 的 evidence 也同步）
  let manifestUpdated = false;
  if (exists(manifestFile)) {
    const manifest = readJsonIfExists(manifestFile) || {};
    manifest.files = manifest.files || {};
    for (const [name, file] of [
      ['dom.json', domFile],
      ['report.json', reportFile],
    ]) {
      const prev = manifest.files[name] || {};
      manifest.files[name] = { ...prev, sha256: sha256FileSync(file), bytes: fileSize(file), role: prev.role || 'dict' };
    }
    manifest.evidence = manifest.evidence || {};
    const prevEv = manifest.evidence['report.json'] || {};
    manifest.evidence['report.json'] = { ...prevEv, sha256: sha256FileSync(reportFile), bytes: fileSize(reportFile) };
    const manifestRaw = readFileSyncText(manifestFile);
    writeFileAtomicSync(manifestFile, JSON.stringify(manifest, null, detectIndent(manifestRaw)) + '\n', { fallback: 'copy' });
    manifestUpdated = true;
  } else {
    log?.warn?.('dict-manifest.json 不存在：只重建 dom/report，未补写指纹', { manifestFile });
  }

  log?.info?.('dom 产物已重建', {
    union: report.union,
    kept: report.kept,
    exact: report.exact,
    templates: report.templates,
    manifestUpdated,
  });
  return { dryRun: false, report, files: [domFile, reportFile], manifestUpdated, before };
}
