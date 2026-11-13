// builds.json：构建指纹 + 官方哈希（5 条）+ officialSource 门禁。
// P1-2：official 缺失或 officialSource==="UNVERIFIED" 时，patch / --restore 一律拒绝。
import path from 'node:path';
import { gateError } from './errors.mjs';
import {
  exists,
  readJsonIfExists,
  streamSha256,
  sha256FileSync,
  streamChecksum,
  readBuffer,
  writeFileAtomicSync,
} from './fsx.mjs';
import { TARGET_BUILD } from './consts.mjs';

export const OFFICIAL_KEYS = Object.freeze([
  'out/vs/sessions/sessions.desktop.main.js',
  'out/vs/workbench/windsurf-chat-client/index.js',
  'out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-DkFgenhN.js',
  'out/nls.messages.json',
  'language-pack/main.i18n.json',
]);

/**
 * 官方哈希 5 条的键集合。webapp chunk 的文件名随构建变（DESIGN §3.1：禁止硬编码
 * 带哈希的 chunk 文件名），因此第 5 条按构建表 targets 解析；无表时退化为静态 5 键。
 */
export function officialKeysFor(build) {
  const staticKeys = OFFICIAL_KEYS.filter((k) => !k.includes('/assets/entry-host-editor-mode-menu-'));
  const targets = (build?.targets || []).filter((p) => /assets\/entry-host-editor-mode-menu-/.test(p));
  if (targets.length === 1) return [...staticKeys, targets[0]];
  // 兜底：targets 里任一 assets/*.js（排除 app-initial / rolldown 等非受管 chunk）
  const fallback = (build?.targets || []).filter((p) => /\/assets\/[^/]+\.js$/.test(p) && !/app-initial|rolldown/.test(p));
  if (fallback.length === 1) return [...staticKeys, fallback[0]];
  return OFFICIAL_KEYS;
}

export function loadBuilds(file) {
  const doc = readJsonIfExists(file);
  if (!doc || !doc.builds) throw gateError(`版本门禁表缺失或损坏：${file}`, { file });
  return doc;
}

export function getBuild(doc, commit) {
  return doc.builds?.[commit] || null;
}

/** 合并 per-build 与顶层 official（兼容两种写法） */
export function officialFor(doc, commit) {
  const b = getBuild(doc, commit) || {};
  const official = { ...(doc.official || {}), ...(b.official || {}) };
  const source = b.officialSource || doc.officialSource || 'UNVERIFIED';
  const recordedAt = b.officialRecordedAt || doc.officialRecordedAt || null;
  return { official, source, recordedAt };
}

/** 断言官方哈希可用；返回 map。不可用时抛 GateError（退出码 3） */
export function assertOfficialVerified(doc, commit) {
  const { official, source } = officialFor(doc, commit);
  const keys = officialKeysFor(getBuild(doc, commit));
  const missing = keys.filter((k) => !official[k]);
  if (source === 'UNVERIFIED' || source === 'MISSING' || !source) {
    throw gateError(
      '官方哈希未核验（builds.json.officialSource=UNVERIFIED）：拒绝 patch / --restore。\n' +
        '请先重装或修复安装到官方 3.12.59，再运行：\n' +
        '  node src/cli.mjs patch --record-official --from-install-dir <干净安装目录> [--pack <语言包目录>]\n' +
        '然后再执行 patch。',
      { missing, officialSource: source },
    );
  }
  if (missing.length) {
    throw gateError(`官方哈希缺项：${missing.join(', ')}`, { missing, officialSource: source });
  }
  return official;
}

/**
 * --record-official：从干净安装目录计算 5 条官方哈希并写回 builds.json。
 * 同时校验：product 指纹、8/8 host 文件、12/12 checksums 自洽、三目标无补丁痕迹。
 */
export async function recordOfficial({ paths, fromDir, packMain, log }) {
  const srcApp = path.resolve(fromDir);
  const productPath = path.join(srcApp, 'product.json');
  if (!exists(productPath)) throw gateError(`干净安装目录缺少 product.json：${productPath}`);
  const product = readJsonIfExists(productPath);
  const commit = product.commit;
  if (!commit) throw gateError('干净安装的 product.json 没有 commit 字段');
  const doc = loadBuilds(paths.buildsPath);
  const build = getBuild(doc, commit);
  if (!build) {
    throw gateError(
      `该构建未在 builds.json 中登记：commit=${commit} version=${product.version}/${product.windsurfVersion}。` +
        '需要先人工适配（补 files/official 表）。',
      { commit, version: product.version },
    );
  }

  const checks = [];
  const compare = async (rel, expected) => {
    const f = path.join(srcApp, rel);
    if (!exists(f)) return { rel, ok: false, reason: 'missing' };
    const actual = await streamSha256(f);
    const ok = actual === expected;
    checks.push({ rel, ok, actual, expected });
    return { rel, ok, actual, expected };
  };

  for (const [rel, h] of Object.entries(build.extraFiles || {})) await compare(rel, h);
  for (const [rel, h] of Object.entries(build.files || {})) await compare(rel, h);

  // 12/12 checksums 自洽
  const pj = readJsonIfExists(productPath);
  let csMatch = 0;
  const csTotal = Object.keys(pj.checksums || {}).length;
  for (const [rel, exp] of Object.entries(pj.checksums || {})) {
    const f = path.join(srcApp, 'out', rel);
    if (!exists(f)) continue;
    const got = await streamChecksum(f);
    if (got === exp) csMatch++;
  }

  // 三个受管 bundle 不得含补丁痕迹
  const traceRels = [
    'out/vs/sessions/sessions.desktop.main.js',
    'out/vs/workbench/windsurf-chat-client/index.js',
  ];
  const traces = [];
  for (const rel of traceRels) {
    const f = path.join(srcApp, rel);
    if (!exists(f)) {
      traces.push({ rel, ok: false, reason: 'missing' });
      continue;
    }
    const buf = readBuffer(f);
    const hasNew = buf.includes(Buffer.from('devin-zh-desktop:v1'));
    const hasOld = buf.includes(Buffer.from('/*devin-zh*/')) || buf.includes(Buffer.from('devin-zh-i18n'));
    traces.push({ rel, ok: !hasNew && !hasOld, markerNew: hasNew, markerOld: hasOld });
  }

  const bad = checks.filter((c) => !c.ok);
  const badTrace = traces.filter((t) => !t.ok);
  const packFile = packMain || paths.packMain;
  if (!packFile || !exists(packFile)) throw gateError(`语言包 main.i18n.json 不存在：${packFile}`);
  const packPkg = readJsonIfExists(path.join(path.dirname(path.dirname(packFile)), 'package.json')) || {};
  const packHash = sha256FileSync(packFile);

  const preconditionsOk = bad.length === 0 && badTrace.length === 0 && csMatch === csTotal;
  const detail = { checks, traces, checksums: { match: csMatch, total: csTotal }, packVersion: packPkg.version, packHash };
  if (!preconditionsOk) {
    log?.warn?.('干净安装自检未通过，officialSource 记为 UNVERIFIED', {
      bad: bad.map((b) => b.rel),
      badTrace: badTrace.map((t) => t.rel),
      checksums: `${csMatch}/${csTotal}`,
    });
  }

  const webappRel = pathsTargetWebappInitial(build);
  const official = {};
  official['out/vs/sessions/sessions.desktop.main.js'] = await streamSha256(
    path.join(srcApp, 'out/vs/sessions/sessions.desktop.main.js'),
  );
  official['out/vs/workbench/windsurf-chat-client/index.js'] = await streamSha256(
    path.join(srcApp, 'out/vs/workbench/windsurf-chat-client/index.js'),
  );
  official[webappRel] = await streamSha256(path.join(srcApp, webappRel));
  official['out/nls.messages.json'] = await streamSha256(path.join(srcApp, 'out/nls.messages.json'));
  official['language-pack/main.i18n.json'] = packHash;

  build.official = official;
  build.officialSource = preconditionsOk ? 'recorded-from-install-dir' : 'UNVERIFIED';
  build.officialRecordedAt = new Date().toISOString();
  build.officialRecordedFrom = srcApp;
  build.pack = { ...(build.pack || {}), version: packPkg.version || null, officialContentHash: packHash };

  writeFileAtomicSync(paths.buildsPath, JSON.stringify(doc, null, 2) + '\n');
  return { official, officialSource: build.officialSource, detail };
}

function pathsTargetWebappInitial(build) {
  const t = (build.targets || []).find((p) => /entry-host-editor-mode-menu-/.test(p));
  if (!t) throw gateError('builds.json.targets 缺少 entry-host-editor-mode-menu chunk');
  return t;
}

/* --------------------- 常规门禁（T03 / §7.1） --------------------- */

/**
 * @returns {{pass:boolean, rows:Array, build:object, official:object}}
 * 不抛异常；由调用方按 fail-closed 处理（A8）。
 */
export async function checkGate({ paths, buildsDoc, log, opts = {} }) {
  const product = paths.product;
  const rows = [];
  const add = (name, expected, actual, ok, extra = {}) => rows.push({ name, expected, actual, ok, ...extra });

  add('product.version', TARGET_BUILD.version, product.version, product.version === TARGET_BUILD.version);
  add(
    'product.windsurfVersion',
    TARGET_BUILD.windsurfVersion,
    product.windsurfVersion,
    product.windsurfVersion === TARGET_BUILD.windsurfVersion,
  );
  add('product.commit', TARGET_BUILD.commit, product.commit, product.commit === TARGET_BUILD.commit);

  const build = getBuild(buildsDoc, product.commit);
  if (!build) {
    return { pass: false, rows: rows.concat([{ name: 'builds.json[commit]', expected: 'known', actual: 'missing', ok: false }]), build: null, official: null };
  }

  // 8/8 host 文件 + extraFiles（product/nls 指纹）。
  // 判定（DESIGN §7.1 判据 3）：当前哈希 == 期望（原版态）；
  // 或 .en-backup 哈希 == 期望（补丁态：受管文件已改，但备份能证明官方原件）。
  // product.json 例外：它是 checksum 的载体（打补丁必然改写），指纹由 version/commit/
  // windsurfVersion 三项 + §6.2 校验和自洽覆盖，不做整文件哈希门禁。
  const hashGate = async (prefix, rel, exp) => {
    const f = path.join(paths.appDir, rel);
    const name = `${prefix}:${path.basename(rel)}`;
    if (rel === 'product.json') {
      add(name, '(版本三要素+checksums)', '(可变载体)', true);
      return;
    }
    if (!exists(f)) {
      add(name, exp.slice(0, 12), 'MISSING', false);
      return;
    }
    const got = await streamSha256(f);
    if (got === exp) {
      add(name, exp.slice(0, 12), got.slice(0, 12), true);
      return;
    }
    const bak = f + '.en-backup';
    if (exists(bak)) {
      const bh = await streamSha256(bak);
      add(name, exp.slice(0, 12), `${got.slice(0, 12)}(backup ${bh.slice(0, 8)})`, bh === exp, { via: 'backup' });
      return;
    }
    add(name, exp.slice(0, 12), got.slice(0, 12), false);
  };
  for (const [rel, exp] of Object.entries(build.files || {})) await hashGate('host', rel, exp);
  for (const [rel, exp] of Object.entries(build.extraFiles || {})) await hashGate('file', rel, exp);

  // webapp index.js 必检（P2-16）：锁定 import 名；期望值取构建表（缺表时退化为存在性检查）
  const idxRel = 'out/vs/workbench/devin-webapp-host/index.js';
  const idxHash = exists(path.join(paths.appDir, idxRel))
    ? await streamSha256(path.join(paths.appDir, idxRel))
    : null;
  const idxExpected = build.files?.[idxRel] || build.extraFiles?.[idxRel] || null;
  const idxOk = idxHash ? (idxExpected ? idxHash === idxExpected : true) : false;
  add('webapp index.js', idxExpected ? idxExpected.slice(0, 8) : '(存在性)', idxHash ? idxHash.slice(0, 8) : 'MISSING', idxOk);

  // 语言包版本（P0-1：读 package.json.version，不读 main.i18n.json.version）
  let packVersion = null;
  let packEngines = null;
  if (paths.packJson && exists(paths.packJson)) {
    const pj = readJsonIfExists(paths.packJson);
    packVersion = pj.version || null;
    packEngines = pj.engines?.vscode || null;
  }
  add('language pack version', TARGET_BUILD.packVersion, packVersion, packVersion === TARGET_BUILD.packVersion);
  add('language pack engines', TARGET_BUILD.packEngines, packEngines, packEngines === TARGET_BUILD.packEngines);

  // NLS 长度一致性
  let nlsOk = false;
  let nlsCount = null;
  let keysCount = null;
  try {
    const keys = readJsonIfExists(path.join(paths.outDir, 'nls.keys.json'));
    keysCount = keys.reduce((a, [, ks]) => a + ks.length, 0);
    const msgs = readJsonIfExists(path.join(paths.outDir, 'nls.messages.json'));
    nlsCount = msgs.length;
    nlsOk = nlsCount === keysCount && nlsCount === TARGET_BUILD.nlsMessageCount;
  } catch {
    nlsOk = false;
  }
  add('nls 长度一致', `${TARGET_BUILD.nlsMessageCount}`, `${nlsCount}/${keysCount}`, nlsOk);

  // 官方哈希可用性（5 条 + officialSource；chunk 键按构建表解析）
  const { official, source } = officialFor(buildsDoc, product.commit);
  const officialKeys = officialKeysFor(build);
  const officialMissing = officialKeys.filter((k) => !official[k]);
  const officialOk = source !== 'UNVERIFIED' && officialMissing.length === 0;
  add('builds.official(5)', 'verified', officialOk ? source : `${source}/${officialMissing.length} missing`, officialOk);

  const pass = rows.every((r) => r.ok);
  return { pass, rows, build, official, officialSource: source };
}
