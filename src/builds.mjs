// builds.json：构建指纹 + 官方哈希（5 条）+ officialSource 门禁。
// P1-2：official 缺失或 officialSource==="UNVERIFIED" 时，patch / --restore 一律拒绝。
// P1-1：packUnverified=true 同样拒绝；判定统一收口到 officialVerification（唯一事实源）。
import path from 'node:path';
import { gateError, usageError } from './errors.mjs';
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
import { inspectPackVsix } from './vsix.mjs';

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
  // 3.14 起受管 chunk 改名带 chunk- 前缀（chunk-entry-host-editor-mode-menu-*.js）
  const targets = (build?.targets || []).filter((p) => /assets\/(chunk-)?entry-host-editor-mode-menu-/.test(p));
  if (targets.length === 1) return [...staticKeys, targets[0]];
  // 兜底：targets 里任一 assets/*.js（排除 app-initial / rolldown / entry-host-index 等非受管 chunk）
  const fallback = (build?.targets || []).filter((p) => /\/assets\/[^/]+\.js$/.test(p) && !/app-initial|rolldown|entry-host-index/.test(p));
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

/**
 * 统一判定“官方哈希是否可信”。**不抛异常**，供 runGate / restore / --verify 共用，
 * 避免三处各写一份内联判断（P1-1：assertOfficialVerified 曾是死代码）。
 *
 * 判据（三条同时满足才 trusted）：
 *   ① officialSource 不是 UNVERIFIED/MISSING/空；
 *   ② build.packUnverified !== true（语言包哈希不能是活体自证 —— B2）；
 *   ③ 5 条 official 键齐全。
 *
 * 注意：“可信 + 无 packSource”是放行的（见 P1-1 说明）：packUnverified 是 recordOfficial
 * 显式写下的**否定标记**；老基线没有 packSource 字段不代表语言包哈希来自活体，只是没有
 * 独立溯源元数据。gate-check 的预检基线口径更严（无 packHash 即 baseline-hash-only），
 * 因为那份基线是“实测录制”的，无法靠 officialSource 自证。
 *
 * @returns {{official:object, source:string|null, recordedAt:string|null, build:object|null,
 *   missing:string[], packUnverified:boolean, trusted:boolean, reason:string|null}}
 */
export function officialVerification(doc, commit) {
  const { official, source, recordedAt } = officialFor(doc, commit);
  const build = getBuild(doc, commit);
  const missing = officialKeysFor(build).filter((k) => !official[k]);
  const packUnverified = !!build?.packUnverified;
  const sourceTrusted = !!source && source !== 'UNVERIFIED' && source !== 'MISSING';
  let reason = null;
  if (!sourceTrusted) reason = 'official-source-unverified';
  else if (packUnverified) reason = 'pack-unverified';
  else if (missing.length) reason = 'official-missing';
  return {
    official,
    source,
    recordedAt,
    build,
    missing,
    packUnverified,
    trusted: !reason,
    reason,
  };
}

/**
 * 断言官方哈希可用；返回 map。不可用时抛 GateError（退出码 3）。
 * P1-1：patch（runGate）与 --restore 都必须走这里，packUnverified 不再能绕过。
 * @param {object} [opts]
 * @param {string} [opts.hint] 追加到错误信息末尾的处置提示（restore 用来补 --force-from-backup）
 */
export function assertOfficialVerified(doc, commit, { hint = '' } = {}) {
  const v = officialVerification(doc, commit);
  if (v.trusted) return v.official;
  const tail = hint ? `\n${hint}` : '';
  if (v.reason === 'official-source-unverified') {
    throw gateError(
      '官方哈希未核验（builds.json.officialSource=UNVERIFIED）：拒绝 patch / --restore。\n' +
        '请先重装或修复安装到官方 3.12.59，再运行：\n' +
        '  node src/cli.mjs patch --record-official --from-install-dir <干净安装目录> [--pack-vsix <官方 VSIX>]\n' +
        '然后再执行 patch。' +
        tail,
      { missing: v.missing, officialSource: v.source, packUnverified: v.packUnverified },
    );
  }
  // B2：语言包哈希若是活体自证（无独立来源），即使 officialSource 被手工改过也一律拒绝
  if (v.reason === 'pack-unverified') {
    throw gateError(
      '语言包官方哈希未核验（builds.json.packUnverified=true）：拒绝 patch / --restore。\n' +
        '请用 --pack-vsix <官方 VSIX> 或 --pack-sha <与 builds.official.json 一致的 sha256> 重新记录。' +
        tail,
      { officialSource: v.source, packUnverified: true },
    );
  }
  throw gateError(`官方哈希缺项：${v.missing.join(', ')}${tail}`, { missing: v.missing, officialSource: v.source });
}

/* -------------------- product.json 语义校验（B1） -------------------- */

/**
 * `extraFiles` 里哪些键是“可变载体”：其字节哈希只作参考，**不参与门禁**。
 * 依据：product.json 是 checksums 的载体，打补丁必然改写它；对它做字节硬比对会与
 * checkGate 的“可变载体跳过”自相矛盾，导致 officialSource 永远 UNVERIFIED（B1）。
 * 结构：build.extraFileSemantics = { "<rel>": { kind: 'mutable-carrier', semantic: '...' } }
 *
 * P2-2：语义校验目前**只实现 product.json**（版本三要素 + checksums 逐条实算）。
 * 别的文件若被标成 mutable-carrier，hashGate 会跳过它却没有替代校验（等于免检），
 * 所以这里直接抛错，而不是静默返回 true 放行。
 */
export function isMutableExtra(build, rel) {
  const sem = build?.extraFileSemantics?.[rel];
  if (!sem) return false;
  const kind = typeof sem === 'object' ? sem.kind : sem;
  if (kind !== 'mutable-carrier') return false;
  if (rel !== 'product.json') {
    throw gateError(
      `extraFileSemantics 声明了不受支持的可变载体：${rel}（kind=mutable-carrier；目前只实现 product.json 的语义校验）`,
      { rel, supported: ['product.json'] },
    );
  }
  return true;
}

/**
 * product.json 的语义校验：version / windsurfVersion / commit 与 build 一致
 * + `product.json.checksums` 逐条实算一致（条数按 build.checksumsCount，缺省不强制条数）。
 *
 * @returns {{ok:boolean, rows:Array<{name,expected,actual,ok}>, checksums:{match:number,total:number,missing:string[]}}}
 */
export async function checkProductSemantics({ appDir, product, build, commit }) {
  // 必须读**磁盘上的当前** product.json：paths.product 是 CLI 启动时的快照，
  // 而 --rollback-dict 会先 restore（checksums 写回官方值）再 patch，快照里的 checksums 已过期。
  const pj = readJsonIfExists(path.join(appDir, 'product.json')) || product || {};
  const rows = [];
  const add = (name, expected, actual, ok) => rows.push({ name, expected, actual, ok });
  const wantVersion = build?.version ?? TARGET_BUILD.version;
  const wantWindsurf = build?.windsurfVersion ?? TARGET_BUILD.windsurfVersion;
  const wantCommit = commit ?? TARGET_BUILD.commit;
  add('product.version', wantVersion, pj.version, pj.version === wantVersion);
  add('product.windsurfVersion', wantWindsurf, pj.windsurfVersion, pj.windsurfVersion === wantWindsurf);
  add('product.commit', wantCommit, pj.commit, pj.commit === wantCommit);

  const checksums = pj.checksums || {};
  const rels = Object.keys(checksums);
  let match = 0;
  const missing = [];
  for (const rel of rels) {
    const f = path.join(appDir, 'out', rel);
    if (!exists(f)) {
      missing.push(rel);
      continue;
    }
    if ((await streamChecksum(f)) === checksums[rel]) match++;
  }
  const wantTotal = Number(build?.checksumsCount) || null;
  const totalOk = rels.length > 0 && (wantTotal ? rels.length === wantTotal : true);
  add(
    'product.checksums',
    wantTotal ? String(wantTotal) : '(self)',
    `${match}/${rels.length}${missing.length ? ` missing=${missing.length}` : ''}`,
    totalOk && match === rels.length,
  );
  return { ok: rows.every((r) => r.ok), rows, checksums: { match, total: rels.length, missing } };
}

/* ------------------- 语言包独立来源（B2） ------------------- */

const SHA_RE = /^[0-9a-f]{64}$/i;

function normSha(v, what) {
  const s = String(v || '').trim().toLowerCase();
  if (!SHA_RE.test(s)) throw usageError(`${what} 不是合法的 sha256（需要 64 位十六进制）：${v}`);
  return s;
}

/**
 * 解析“官方语言包哈希”的独立来源。**绝不**默认相信活体文件：
 * - `--pack-vsix <file>`：从 VSIX 原件取（最独立），并校验 version/engines；
 * - `--pack-sha <sha256>`：只接受与 builds.official.json 已记录值交叉一致者；
 * - 二者都缺：退回活体哈希，但标记 unverified（调用方不得置可信 officialSource）。
 *
 * @returns {{packHash:string, kind:string, verified:boolean, detail:object}}
 */
export function resolvePackOfficialHash({ paths, commit, packVsix, packSha, livePackHash, log }) {
  if (packVsix) {
    const info = inspectPackVsix(packVsix, {
      version: TARGET_BUILD.packVersion,
      engines: TARGET_BUILD.packEngines,
    });
    log?.info?.('语言包官方哈希来源：VSIX 原件', {
      vsix: packVsix,
      packHash: info.packHash.slice(0, 12),
      version: info.version,
      engines: info.engines,
    });
    return {
      packHash: info.packHash,
      kind: 'openvsx-vsix',
      verified: true,
      detail: {
        vsixSha256: info.vsixSha256,
        fileInVsix: info.fileInVsix,
        version: info.version,
        engines: info.engines,
        sourceFile: path.resolve(packVsix),
      },
    };
  }
  if (packSha) {
    const sha = normSha(packSha, '--pack-sha');
    const sibling = path.join(path.dirname(paths.buildsPath), 'builds.official.json');
    const offDoc = readJsonIfExists(sibling);
    const entry = offDoc?.builds?.[commit] || null;
    const candidates = [
      entry?.packSource?.packHash,
      entry?.official?.['language-pack/main.i18n.json'],
      entry?.official?.['language-pack\\main.i18n.json'],
    ]
      .filter(Boolean)
      .map((v) => String(v).toLowerCase());
    if (!candidates.length) {
      throw gateError(
        `--pack-sha 需要与 ${sibling} 的 packSource.packHash 或 official['language-pack/main.i18n.json'] 交叉一致，` +
          '但该基线没有语言包记录。请改用 --pack-vsix <官方 VSIX> 作为独立来源。',
        { file: sibling, commit },
      );
    }
    if (!candidates.includes(sha)) {
      throw gateError(
        `--pack-sha 与基线记录不一致：拒绝接受（不能自证）。\n  提供 ${sha.slice(0, 16)}…\n  基线 ${candidates.map((c) => c.slice(0, 16)).join(' / ')}…`,
        { file: sibling, commit, provided: sha, candidates },
      );
    }
    if (livePackHash && livePackHash.toLowerCase() !== sha) {
      log?.warn?.('--pack-sha 与活体语言包不一致（允许：活体可能是补丁态/旧扩展态）', {
        provided: sha.slice(0, 12),
        live: livePackHash.slice(0, 12),
      });
    }
    return { packHash: sha, kind: 'cross-checked-sha', verified: true, detail: { sourceFile: sibling } };
  }
  log?.warn?.('未提供 --pack-vsix/--pack-sha：语言包官方哈希退回活体实测，packUnverified=true（patch 仍会被拒）', {
    livePackHash: livePackHash ? livePackHash.slice(0, 12) : null,
  });
  return { packHash: livePackHash, kind: 'live-unverified', verified: false, detail: {} };
}

/**
 * --record-official：从干净安装目录计算 5 条官方哈希并写回 builds.json。
 * 同时校验：product 指纹（语义，B1）、8/8 host 文件、12/12 checksums 自洽、受管文件无补丁痕迹。
 *
 * B2：语言包官方哈希**不得**依赖活体状态 —— 用 `--pack-vsix`（最独立）或 `--pack-sha`
 * （与 builds.official.json 交叉核对）得到；活体哈希只记 `livePackHash/liveMatches` 供 gate 判断。
 * 两参数都缺时 `resolved.verified=false`；P1-6 起默认**不落盘**（throw，保留原基线），只有显式
 * `forceRecordUnverified`（CLI `--force-record-unverified`）才写 `packUnverified:true` + UNVERIFIED。
 * `--pack <dir>` 只提供活体哈希，永远不算独立来源。
 */
export async function recordOfficial({ paths, fromDir, packMain, packVsix, packSha, forceRecordUnverified = false, log }) {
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

  // B1：product.json 等可变载体走语义校验，字节哈希只记参考（officialFilesHash）
  const semantic = {};
  for (const [rel] of Object.entries(build.extraFiles || {})) {
    if (!isMutableExtra(build, rel)) continue;
    if (rel === 'product.json') {
      const r = await checkProductSemantics({ appDir: srcApp, product, build, commit });
      semantic[rel] = r;
      checks.push({ rel, ok: r.ok, semantic: 'product-semantics', rows: r.rows });
    }
  }
  for (const [rel, h] of Object.entries(build.extraFiles || {})) {
    if (isMutableExtra(build, rel)) continue;
    await compare(rel, h);
  }
  for (const [rel, h] of Object.entries(build.files || {})) await compare(rel, h);

  // 12/12 checksums 自洽（与 product.json 是否被标为可变载体无关：这是独立的安全判据）
  const csTotal = Object.keys(product.checksums || {}).length;
  let csMatch = 0;
  for (const [rel, exp] of Object.entries(product.checksums || {})) {
    const f = path.join(srcApp, 'out', rel);
    if (!exists(f)) continue;
    if ((await streamChecksum(f)) === exp) csMatch++;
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
  const livePackFile = packMain || paths.packMain;
  const livePackHash = livePackFile && exists(livePackFile) ? sha256FileSync(livePackFile) : null;
  const livePackPkg =
    livePackFile && exists(livePackFile)
      ? readJsonIfExists(path.join(path.dirname(path.dirname(livePackFile)), 'package.json')) || {}
      : null;

  const resolved = resolvePackOfficialHash({ paths, commit, packVsix, packSha, livePackHash, log });
  if (!resolved.packHash) {
    throw gateError('语言包官方哈希无法确定：既没有 --pack-vsix/--pack-sha，活体语言包也不存在', { livePackFile });
  }

  const preconditionsOk = bad.length === 0 && badTrace.length === 0 && csMatch === csTotal && csTotal > 0;
  const detail = {
    checks,
    traces,
    checksums: { match: csMatch, total: csTotal },
    packVersion: livePackPkg?.version ?? null,
    packHash: resolved.packHash,
    packKind: resolved.kind,
    livePackHash,
  };
  if (!preconditionsOk) {
    log?.warn?.('干净安装自检未通过', {
      bad: bad.map((b) => b.rel),
      badTrace: badTrace.map((t) => t.rel),
      checksums: `${csMatch}/${csTotal}`,
    });
  }

  // P1-6：先判后写。旧实现无论自检是否通过都 writeFileAtomicSync，把原本可用的 5 条
  // 官方哈希覆盖成 UNVERIFIED；CLI 事后才 warn + exit 3（老用户按旧帮助跑就自锁）。
  // 现在：preconditionsOk && resolved.verified 任一不满足 → 不落盘（字节不变），除非显式
  // --force-record-unverified。`--pack <dir>` 只提供活体哈希，永远不算独立来源（resolved.verified=false）。
  const trusted = preconditionsOk && resolved.verified;
  if (!trusted && !forceRecordUnverified) {
    const why = [];
    if (!preconditionsOk) {
      why.push(
        `干净安装自检未通过：checksums ${csMatch}/${csTotal}，指纹不符 ${bad.length}，补丁痕迹 ${badTrace.length}`,
      );
    }
    if (!resolved.verified) {
      why.push(`语言包哈希来源 ${resolved.kind} 不是独立来源（--pack 只定位活体语言包；需 --pack-vsix 或 --pack-sha）`);
    }
    throw gateError(
      '拒绝写入 builds.json：record 的前置条件未满足，原基线保持不变（P1-6 先判后写）。\n' +
        why.map((s) => `  - ${s}`).join('\n') +
        '\n处置 A（推荐）：--record-official --from-install-dir <干净安装目录> --pack-vsix <官方 VSIX>\n' +
        '处置 B（显式确认）：--force-record-unverified —— 写入 officialSource=UNVERIFIED 的基线，patch/--restore 继续拒绝。',
      {
        preconditionsOk,
        packKind: resolved.kind,
        checksums: `${csMatch}/${csTotal}`,
        bad: bad.map((b) => b.rel),
        badTrace: badTrace.map((t) => t.rel),
      },
    );
  }
  if (!trusted) {
    log?.warn?.(
      '--force-record-unverified：前置条件未满足仍录制，officialSource=UNVERIFIED（patch/--restore 会继续拒绝）',
      { packKind: resolved.kind, checksums: `${csMatch}/${csTotal}` },
    );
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
  official['language-pack/main.i18n.json'] = resolved.packHash;

  const now = new Date().toISOString();
  const liveMatches = !!(livePackHash && resolved.packHash && livePackHash === resolved.packHash);
  build.official = official;
  build.officialSource = trusted ? 'recorded-from-install-dir' : 'UNVERIFIED';
  build.officialRecordedAt = now;
  build.officialRecordedFrom = srcApp;
  build.officialFilesHash = {
    ...(build.officialFilesHash || {}),
    // 仅作参考：不参与门禁（可变载体）
    'product.json': sha256FileSync(productPath),
  };
  build.packSource = {
    kind: resolved.kind,
    packHash: resolved.packHash,
    version: resolved.detail.version ?? livePackPkg?.version ?? build.pack?.version ?? null,
    engines: resolved.detail.engines ?? livePackPkg?.engines?.vscode ?? build.pack?.engines ?? null,
    vsixSha256: resolved.detail.vsixSha256 ?? null,
    fileInVsix: resolved.detail.fileInVsix ?? null,
    sourceFile: resolved.detail.sourceFile ?? null,
    verifiedAt: now,
    livePackHash,
    liveMatches,
    note:
      resolved.kind === 'live-unverified'
        ? '语言包哈希来自活体实测（无独立来源）；packUnverified=true，patch 会继续拒绝'
        : '语言包哈希来自独立来源（VSIX 原件或与 builds.official.json 交叉核对）',
  };
  build.packUnverified = !resolved.verified;
  build.pack = { ...(build.pack || {}), version: livePackPkg?.version ?? build.pack?.version ?? null, officialContentHash: resolved.packHash };

  writeFileAtomicSync(paths.buildsPath, JSON.stringify(doc, null, 2) + '\n');
  return {
    official,
    officialSource: build.officialSource,
    packSource: build.packSource,
    packUnverified: build.packUnverified,
    detail,
  };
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
  // B1：product.json 等 `extraFileSemantics=kind:mutable-carrier` 的键**不做字节门禁**——
  // 它的语义校验（版本三要素 + checksums 逐条实算）单独成行，见下方 `product.checksums`。
  const hashGate = async (prefix, rel, exp) => {
    const f = path.join(paths.appDir, rel);
    const name = `${prefix}:${path.basename(rel)}`;
    if (isMutableExtra(build, rel)) return;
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

  // B1：product.json 语义校验（可变载体的门禁口径，与 recordOfficial 完全一致）。
  // 版本三要素在上方已有同名行，这里只补 checksums 逐条实算这一行，避免重复。
  {
    const sem = await checkProductSemantics({ appDir: paths.appDir, product, build, commit: product.commit });
    for (const r of sem.rows.filter((x) => x.name === 'product.checksums')) add(r.name, r.expected, r.actual, r.ok);
  }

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
