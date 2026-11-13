// T10：L1 写入 —— nls.messages.json（按 nls.keys.json 展平下标替换）+ 语言包 contents 合并（全模块只补缺）。
// 约束：保留数组长度与顺序；保留语言包未知顶层键（"" 版权数组、version:"1.0.0"、__devinZhMerged）。
import path from 'node:path';
import { exists, readJsonIfExists, writeFileAtomicSync, sha256FileSync, readText } from './fsx.mjs';
import { validateError } from './errors.mjs';

/**
 * 生成写入后的 nls.messages.json（staged）。
 * @returns {{staged, changed, beforeHash, afterHash}}
 */
export function stageNlsMessages({ srcFile, stagedFile, dictDevin, keysIndex }) {
  if (!exists(srcFile)) throw validateError(`nls.messages.json 不存在：${srcFile}`);
  const messages = JSON.parse(requireRead(srcFile));
  if (messages.length !== keysIndex.count) {
    throw validateError(`nls.messages.json 长度 ${messages.length} 与 nls.keys.json 展平 ${keysIndex.count} 不一致`, {
      messages: messages.length,
      keys: keysIndex.count,
    });
  }
  const idx = new Map();
  for (const { module, key, index } of keysIndex.flat) idx.set(`${module}\u0000${key}`, index);

  let changed = 0;
  const missing = [];
  for (const [mod, node] of Object.entries(dictDevin || {})) {
    for (const [key, zh] of Object.entries(node || {})) {
      const i = idx.get(`${mod}\u0000${key}`);
      if (i === undefined) {
        missing.push({ mod, key });
        continue;
      }
      if (typeof messages[i] !== 'string') continue;
      if (messages[i] !== zh) {
        messages[i] = zh;
        changed++;
      }
    }
  }

  const out = JSON.stringify(messages);
  const tmp = stagedFile;
  writeFileAtomicSync(tmp, out, { fsync: true });
  return {
    staged: tmp,
    changed,
    missingKeys: missing.length,
    beforeHash: sha256FileSync(srcFile),
    afterHash: sha256FileSync(tmp),
  };
}

/**
 * 语言包合并（staged）。
 * @param {object} p.packMerge {module:{key:zh}}（klarkxy 层，只补缺）
 * @param {object} p.fill {module:{key:zh}}（spark 机翻层，只补空）
 * @returns {{staged, stats:{modulesBefore,modulesAfter,addedKeys,addedModules,skippedNonempty,mtAdded}, beforeHash, afterHash}}
 */
export function stageLanguagePack({ srcFile, stagedFile, packMerge, fill }) {
  if (!exists(srcFile)) throw validateError(`语言包不存在：${srcFile}`);
  const doc = readJsonIfExists(srcFile);
  if (!doc || typeof doc !== 'object') throw validateError('语言包不是 JSON 对象');
  if (!doc.contents || typeof doc.contents !== 'object') throw validateError('语言包缺少 contents');
  const topKeys = Object.keys(doc);
  const modulesBefore = Object.keys(doc.contents).length;

  const apply = (layer, { onlyEmpty }) => {
    let added = 0;
    let skipped = 0;
    const newModules = new Set();
    for (const [mod, node] of Object.entries(layer || {})) {
      for (const [key, zh] of Object.entries(node || {})) {
        const cur = doc.contents[mod]?.[key];
        const occupied = typeof cur === 'string' && cur.trim() !== '';
        if (occupied) {
          if (onlyEmpty) {
            skipped++;
            continue;
          }
        }
        if (!doc.contents[mod]) {
          doc.contents[mod] = {};
          newModules.add(mod);
        }
        doc.contents[mod][key] = zh;
        added++;
      }
    }
    return { added, skipped, modules: newModules.size };
  };

  const mergeStats = apply(packMerge, { onlyEmpty: false });
  const fillStats = apply(fill, { onlyEmpty: true });

  const out = JSON.stringify(doc);
  writeFileAtomicSync(stagedFile, out, { fsync: true });

  // 不变量：顶层键集合不变
  const after = Object.keys(doc);
  if (after.length !== topKeys.length || topKeys.some((k, i) => k !== after[i])) {
    throw validateError('语言包顶层键顺序/集合被改动（应原样保留）', { before: topKeys, after });
  }

  return {
    staged: stagedFile,
    stats: {
      modulesBefore,
      modulesAfter: Object.keys(doc.contents).length,
      addedKeys: mergeStats.added + fillStats.added,
      addedModules: mergeStats.modules + fillStats.modules,
      klarkxyAdded: mergeStats.added,
      mtAdded: fillStats.added,
      mtSkippedNonempty: fillStats.skipped,
      topKeysPreserved: true,
    },
    beforeHash: sha256FileSync(srcFile),
    afterHash: sha256FileSync(stagedFile),
  };
}

function requireRead(file) {
  return readText(file, 'utf8');
}
