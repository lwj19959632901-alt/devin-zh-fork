// 目标发现（T09）：不硬编码带哈希的 chunk 文件名，命中后再用内容锚点确认。
import path from 'node:path';
import fs from 'node:fs';
import { exists, readBuffer, isDir, readText } from './fsx.mjs';
import { anchorError } from './errors.mjs';
import { LEGACY_MARKERS, MARKER, DOM_MARKER } from './consts.mjs';
import { countOccurrences } from './fsx.mjs';

const WEBAPP_DIR_REL = 'vs/workbench/devin-webapp-host';
const ASSETS_REL = `${WEBAPP_DIR_REL}/assets`;

/** 注入正则源（DESIGN §3.2 实测版）；每次使用 new RegExp(src) 重建，禁止跨文件共享 /g */
export const INJECT_RE_SRC =
  '([A-Za-z_$][\\w$]*)\\.use\\(([A-Za-z_$][\\w$]*)\\)\\.init\\(\\{resources:([A-Za-z_$][\\w$]*),(lng:(?:"en"|`en`),fallbackLng:(?:"en"|`en`),ns:\\[(?:"translation"|`translation`),(?:"review"|`review`)\\])';

export function newInjectRe() {
  return new RegExp(INJECT_RE_SRC, 'g');
}

/** 统计 init({resources: 出现次数（ASCII，buffer 搜索，避免大文件解码） */
export function countInitResources(file) {
  return countOccurrences(file, 'init({resources:');
}

function candidatesFromIndex(indexFile) {
  if (!exists(indexFile)) return [];
  const text = readText(indexFile);
  const out = new Set();
  for (const m of text.matchAll(/from\s*["']\.\/assets\/([^"']+\.js)["']/g)) out.add(m[1]);
  return [...out];
}

function candidatesFromDir(assetsDir) {
  if (!isDir(assetsDir)) return [];
  return fs
    .readdirSync(assetsDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => e.name)
    .filter((n) => /entry-host-editor-mode-menu-/.test(n));
}

/**
 * 找一个文件里注入锚点的命中次数；返回 {matches, first:{vars}}。
 * 只在需要时把整文件读成 latin1（ASCII 匹配，字节=字符），并限制在候选文件内。
 */
export function probeAnchor(file) {
  const buf = readBuffer(file);
  const latin = buf.toString('latin1');
  const re = newInjectRe();
  const hits = [];
  let m;
  while ((m = re.exec(latin))) {
    hits.push({ index: m.index, i18nVar: m[1], pluginVar: m[2], resVar: m[3] });
  }
  return { matches: hits.length, hits };
}

/** 旧补丁态/旧扩展痕迹检测（DESIGN §3.6） */
export function detectLegacyState(file) {
  const buf = readBuffer(file);
  const found = LEGACY_MARKERS.filter((mk) => buf.includes(Buffer.from(mk)));
  const hasNewMarker = buf.includes(Buffer.from(MARKER));
  const hasDomMarker = buf.includes(Buffer.from(DOM_MARKER));
  return { legacy: found, hasNewMarker, hasDomMarker };
}

/**
 * 单个 webapp 候选是否“可确认为唯一 init 站点”：
 * - 锚点恰好 1 次（原版态），或
 * - 已含我们的注入 marker 恰好 1 次（补丁态：注入后正则不再命中，marker 是证据）。
 */
function countMarkerSync(file) {
  const buf = readBuffer(file);
  const nb = Buffer.from(`/*${MARKER}*/`);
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

function verifyCandidate(file) {
  const probe = probeAnchor(file);
  if (probe.matches === 1) return true;
  if (probe.matches === 0 && countMarkerSync(file) === 1) return true;
  return false;
}

/**
 * 发现受管文件集合。
 * @param {object} p
 * @param {boolean} p.allowZero --force-partial：0 个已验证候选时不中止，返回 webapp=null
 *                                 （DESIGN §3.6：只有显式 --force-partial 才允许跳过某 bundle）
 * @returns {{sessions, chat, webapp, nls, pack, warnings:[]}}
 * 每个条目：{ id, file, rel, isPack }
 */
export function discoverTargets(paths, { log, allowZero = false } = {}) {
  const warnings = [];
  const assetsDir = path.join(paths.outDir, ASSETS_REL);

  const indexCandidates = candidatesFromIndex(path.join(paths.outDir, WEBAPP_DIR_REL, 'index.js'));
  let pool = indexCandidates.filter((n) => /entry-host-editor-mode-menu-/.test(n));
  if (!pool.length) pool = candidatesFromDir(assetsDir);

  const verified = [];
  for (const name of pool) {
    const file = path.join(assetsDir, name);
    if (!exists(file)) continue;
    let ok = false;
    try {
      ok = verifyCandidate(file);
    } catch {
      continue;
    }
    if (ok) verified.push({ name, file, rel: `${ASSETS_REL}/${name}` });
  }

  if (verified.length === 0) {
    // 兜底：全目录扫描（只在候选池失败时），按内容唯一性判定
    for (const name of candidatesFromDir(assetsDir)) {
      const file = path.join(assetsDir, name);
      if (!exists(file)) continue;
      if (verifyCandidate(file)) verified.push({ name, file, rel: `${ASSETS_REL}/${name}` });
    }
  }

  if (verified.length === 0) {
    if (allowZero) {
      warnings.push('--force-partial：webapp chunk 的 init 站点未找到（0 命中），该 bundle 将被跳过并列出');
      log?.warn?.('--force-partial：webapp chunk 未发现，跳过', { assetsDir, candidates: pool });
      const targets0 = {
        sessions: {
          id: 'sessions',
          file: path.join(paths.outDir, 'vs/sessions/sessions.desktop.main.js'),
          rel: 'vs/sessions/sessions.desktop.main.js',
        },
        chat: {
          id: 'chat',
          file: path.join(paths.outDir, 'vs/workbench/windsurf-chat-client/index.js'),
          rel: 'vs/workbench/windsurf-chat-client/index.js',
        },
        webapp: { id: 'webapp', file: null, rel: null },
        nls: { id: 'nls', file: path.join(paths.outDir, 'nls.messages.json'), rel: 'nls.messages.json' },
        pack: {
          id: 'pack',
          file: paths.packMain,
          rel: 'language-pack/main.i18n.json',
          isPack: true,
        },
      };
      for (const t of Object.values(targets0)) {
        if (t.id === 'pack' && !paths.packMain) {
          warnings.push('语言包不存在：L1 只写 nls.messages.json，顶栏将仅靠默认消息');
          continue;
        }
        if (t.file && !exists(t.file)) warnings.push(`受管文件不存在：${t.rel}`);
      }
      return { ...targets0, warnings, all: Object.values(targets0) };
    }
    throw anchorError('未找到 webapp i18next 初始化站点（init({resources: 命中 0 次）：构建未适配或锚点漂移', {
      assetsDir,
      candidates: pool,
    });
  }
  if (verified.length > 1) {
    throw anchorError('webapp i18next 初始化站点存在多个候选（fail-closed，不猜）', {
      candidates: verified.map((v) => v.rel),
    });
  }

  const webapp = verified[0];
  const targets = {
    sessions: {
      id: 'sessions',
      file: path.join(paths.outDir, 'vs/sessions/sessions.desktop.main.js'),
      rel: 'vs/sessions/sessions.desktop.main.js',
    },
    chat: {
      id: 'chat',
      file: path.join(paths.outDir, 'vs/workbench/windsurf-chat-client/index.js'),
      rel: 'vs/workbench/windsurf-chat-client/index.js',
    },
    webapp: { id: 'webapp', file: webapp.file, rel: webapp.rel },
    nls: { id: 'nls', file: path.join(paths.outDir, 'nls.messages.json'), rel: 'nls.messages.json' },
    pack: {
      id: 'pack',
      file: paths.packMain,
      rel: 'language-pack/main.i18n.json',
      isPack: true,
    },
  };

  for (const t of Object.values(targets)) {
    if (t.id === 'pack' && !paths.packMain) {
      warnings.push('语言包不存在：L1 只写 nls.messages.json，顶栏将仅靠默认消息');
      continue;
    }
    if (!exists(t.file)) warnings.push(`受管文件不存在：${t.rel}`);
  }

  log?.debug?.('目标发现完成', {
    webapp: webapp.rel,
    candidates: pool.length,
    verified: verified.length,
  });
  return { ...targets, warnings, all: Object.values(targets) };
}
