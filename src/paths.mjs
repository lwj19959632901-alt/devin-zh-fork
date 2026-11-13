// 路径解析：所有模块只通过这里拿路径，便于 fixture 指向任意副本目录。
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_APP_DIR,
  DEFAULT_EXE,
  DEFAULT_UPDATER,
  STATE_SUFFIX,
  BACKUP_SUFFIX,
  LEGACY_STATE_SUFFIX,
  STAGE_PREFIX,
  JOURNAL_NAME,
  DICT_FILES,
} from './consts.mjs';
import { usageError } from './errors.mjs';
import { exists, isDir, readJsonIfExists } from './fsx.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');

export function defaultUserDataDir() {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Devin');
}

function discoverPack(userDataDir) {
  const roots = [
    path.join(userDataDir, 'extensions'),
    path.join(os.homedir(), '.devin', 'extensions'),
    path.join(path.dirname(userDataDir), '.devin', 'extensions'),
  ];
  const seen = new Set();
  for (const root of roots) {
    if (seen.has(root) || !isDir(root)) continue;
    seen.add(root);
    let ents = [];
    try {
      ents = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    const hit = ents
      .filter((e) => e.isDirectory() && /language-pack-zh-hans/i.test(e.name))
      .map((e) => path.join(root, e.name))
      .filter((p) => exists(path.join(p, 'translations', 'main.i18n.json')))
      .sort()
      // 版本目录名降序，取最高
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hit.length) return hit[0];
  }
  return null;
}

/**
 * @param {object} opts CLI 选项
 * @returns 全部派生路径（含每个受管文件的 backup/state/legacy-state 路径）
 */
export function resolvePaths(opts = {}) {
  const appDir = path.resolve(opts.app || DEFAULT_APP_DIR);
  const outDir = path.join(appDir, 'out');
  const productJson = path.join(appDir, 'product.json');
  const userDataDir = path.resolve(opts.userdata || defaultUserDataDir());
  const dictDir = path.resolve(opts.dict || path.join(REPO_ROOT, 'dict'));
  const packDir = opts.pack ? path.resolve(opts.pack) : discoverPack(userDataDir);
  const manifestDir = path.join(userDataDir, 'devin-zh-desktop');

  const p = {
    repoRoot: REPO_ROOT,
    appDir,
    outDir,
    productJson,
    userDataDir,
    manifestDir,
    manifestPath: path.join(manifestDir, 'manifest.json'),
    dictDir,
    packDir,
    packJson: packDir ? path.join(packDir, 'package.json') : null,
    packMain: packDir ? path.join(packDir, 'translations', 'main.i18n.json') : null,
    exePath: path.resolve(opts.exe || DEFAULT_EXE),
    updaterPath: path.resolve(opts.updater || DEFAULT_UPDATER),
    stagePrefix: STAGE_PREFIX,
    journalPath: path.join(outDir, JOURNAL_NAME),
    legacyPolicyPath: path.join(userDataDir, 'devin-zh.json'),
    legacyExtensionsJson: path.join(userDataDir, 'extensions', 'extensions.json'),
    buildsPath: opts.builds ? path.resolve(opts.builds) : path.join(dictDir, DICT_FILES.builds),
    fills: {
      translation: opts.fillTranslation ? path.resolve(opts.fillTranslation) : null,
      review: opts.fillReview ? path.resolve(opts.fillReview) : null,
      langpack: opts.fillLangpack ? path.resolve(opts.fillLangpack) : null,
      langpackBatch2: opts.fillLangpackBatch2 ? path.resolve(opts.fillLangpackBatch2) : null,
    },
  };

  p.abs = (rel) => path.join(outDir, rel);
  p.backupOf = (file) => file + BACKUP_SUFFIX;
  p.stateOf = (file) => file + STATE_SUFFIX;
  p.legacyStateOf = (file) => file + LEGACY_STATE_SUFFIX;
  p.manifestFile = p.manifestPath;

  if (!exists(productJson)) {
    throw usageError(`找不到 product.json：${productJson}（用 --app 指定安装目录）`);
  }
  p.product = readJsonIfExists(productJson);
  return p;
}

/** 语言包文件是否存在；L1 允许缺包（只写默认消息） */
export function packAvailable(paths) {
  return !!(paths.packMain && exists(paths.packMain));
}
