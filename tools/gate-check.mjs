#!/usr/bin/env node
// gate-check.mjs —— 受管文件指纹门禁（只读 C:/Devin，不写安装目录）
//
// 校验 5 个受管文件的 SHA-256：
//   1) sessions   out/vs/sessions/sessions.desktop.main.js
//   2) chat       out/vs/workbench/windsurf-chat-client/index.js
//   3) pack       language-pack/main.i18n.json（真实路径 <extensions>/language-pack-zh-hans*/translations/main.i18n.json）
//   4) webapp     out/vs/workbench/devin-webapp-host/assets/*entry-host-editor-mode-menu-*.js（glob；3.14 起带 chunk- 前缀）
//   5) nls        out/nls.messages.json
//
// 参考基线：dict/builds.official.json（不存在 → officialRecorded=false）。
// 副证据：product.json 的 checksums（base64 无填充、43 字符）与引擎 marker。
//
// 为何两套证据都必要（2026-11-13 本机实测）：打补丁的一方会**回写** product.json 的
// checksums 使其与改后文件一致，所以「checksums 全绿」不能证明未被改过；反过来，未记录
// 基线时也只能靠 checksums + 无 marker 来推断「看起来是原装」。两者缺一都会误判。
//
// 退出码：0=pristine  2=用法/环境错误  3=patched  4=divergent  5=记录失败
// 用法：node tools/gate-check.mjs [--json] [--app <dir>] [--baseline <file>]
//                                 [--record-official] [--all-checksums] [--parse]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspectPackVsix } from '../src/vsix.mjs';
import { TARGET_BUILD, DEFAULT_APP_DIR as APP_DIR_DEFAULT } from '../src/consts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
// 安装位置单一事实源在 src/consts.mjs（先查 D:\Devin，回退 C:\Devin）
export const DEFAULT_APP_DIR = APP_DIR_DEFAULT;
export const DEFAULT_BASELINE = path.join(REPO_ROOT, 'dict', 'builds.official.json');
/** src 补丁器的门禁表（patch 用它）；用于与上面的“预检基线”交叉核对（B3 baseline-drift） */
export const DEFAULT_SRC_BUILDS = path.join(REPO_ROOT, 'dict', 'builds.json');

export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 2,
  PATCHED: 3,
  DIVERGENT: 4,
  UNVERIFIED: 5, // 语言包无独立溯源（B3；不再混入 divergent）
  ENV: 6,
  RECORD_FAILED: 7,
});

/** 引擎 marker（用于判定「这个文件被我们改过」）。刻意不含 `["zh"]={translation` 这类噪声串。 */
export const MARKERS = Object.freeze([
  'devin-zh-desktop:v1', // 新引擎 i18n
  'devin-zh-desktop:dom:v1', // 新引擎 DOM
  '/*devin-zh*/', // 旧引擎
  '/*devin-zh-dom*/', // 旧引擎 DOM
  'devin-zh-i18n', // 旧引擎标识串（本机 1.141.2 装的就是这一版）
  'lng:"zh"',
]);

/** 受管文件；rel 用 builds.json 的官方键口径（语言包用逻辑键）。 */
export const MANAGED = Object.freeze([
  { id: 'sessions', rel: 'out/vs/sessions/sessions.desktop.main.js', text: true },
  { id: 'chat', rel: 'out/vs/workbench/windsurf-chat-client/index.js', text: true },
  { id: 'pack', rel: 'language-pack/main.i18n.json', text: false, pack: true },
  {
    id: 'webapp',
    // 3.14 起受管 chunk 改名带 chunk- 前缀（chunk-entry-host-editor-mode-menu-*.js），
    // glob 展开是锚定开头的正则，开头加 * 才能继续命中
    rel: 'out/vs/workbench/devin-webapp-host/assets/*entry-host-editor-mode-menu-*.js',
    text: true,
    glob: true,
  },
  { id: 'nls', rel: 'out/nls.messages.json', text: false },
]);

/* ------------------- 补丁态归因（P1-4；JSON 目标无 marker） ------------------- */

const STATE_SUFFIX = '.zh-desktop-state.json';
const BACKUP_SUFFIX = '.en-backup';
const PATCH_ENGINE = 'devin-zh-desktop';

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * pack / nls 这类 JSON 目标被补丁改写后**不含引擎 marker**，也不在 product.checksums 内，
 * 单看哈希只能判“变了”。这里采用与 src/builds.mjs checkGate 相同的判据：
 *   当前哈希 == 官方期望  或  `<file>.en-backup` == 官方期望
 * 再用 `<file>.zh-desktop-state.json` 归因，只有三者同时成立才认 patched-backup：
 *   state.engine === 'devin-zh-desktop'
 *   state.officialHash === 基线官方哈希
 *   state.patchedHash  === 活体 sha256
 * state 缺失 / engine 不符 / 任一哈希不一致 → 不认（调用方保持 divergent）。
 * @returns {{ok:boolean, reason?:string, backupHash?:string}}
 */
export function patchedBackupProof(file, liveSha, expectedSha) {
  if (!file || !liveSha || !expectedSha) return { ok: false };
  const live = String(liveSha).toLowerCase();
  const expected = String(expectedSha).toLowerCase();
  if (live === expected) return { ok: false }; // 当前就是官方原版 → 归 official 分支
  const backup = file + BACKUP_SUFFIX;
  if (!exists(backup)) return { ok: false };
  let backupHash;
  try {
    backupHash = crypto.createHash('sha256').update(fs.readFileSync(backup)).digest('hex');
  } catch {
    return { ok: false };
  }
  if (backupHash !== expected) return { ok: false };
  const state = readJsonFile(file + STATE_SUFFIX);
  if (!state || state.engine !== PATCH_ENGINE) return { ok: false };
  if (String(state.officialHash || '').toLowerCase() !== expected) return { ok: false };
  if (String(state.patchedHash || '').toLowerCase() !== live) return { ok: false };
  return {
    ok: true,
    backupHash,
    reason:
      'JSON 目标无引擎 marker；.en-backup == 官方哈希且 .zh-desktop-state.json 归因一致' +
      '（engine/officialHash/patchedHash）→ 判为我们的补丁态',
  };
}

/* ------------------------------ CLI ------------------------------ */

function parseArgs(argv) {
  const opts = {
    json: false,
    record: false,
    allChecksums: false,
    parse: false,
    app: null,
    baseline: null,
    srcBuilds: null,
    packVsix: null,
    packSha: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--record-official') opts.record = true;
    else if (a === '--all-checksums') opts.allChecksums = true;
    else if (a === '--parse') opts.parse = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--app') opts.app = argv[++i];
    else if (a.startsWith('--app=')) opts.app = a.slice(6);
    else if (a === '--baseline') opts.baseline = argv[++i];
    else if (a.startsWith('--baseline=')) opts.baseline = a.slice(11);
    else if (a === '--src-builds') opts.srcBuilds = argv[++i];
    else if (a.startsWith('--src-builds=')) opts.srcBuilds = a.slice(13);
    else if (a === '--pack-vsix') opts.packVsix = argv[++i];
    else if (a.startsWith('--pack-vsix=')) opts.packVsix = a.slice(12);
    else if (a === '--pack-sha') opts.packSha = argv[++i];
    else if (a.startsWith('--pack-sha=')) opts.packSha = a.slice(11);
    else if (a.startsWith('--')) throw new UsageError(`未知参数：${a}`);
    else throw new UsageError(`无法识别的参数：${a}`);
  }
  return opts;
}

class UsageError extends Error {}

const USAGE = `gate-check.mjs —— 受管文件指纹门禁

用法：
  node tools/gate-check.mjs [选项]

选项：
  --json                 输出机器可读 JSON：{commit,verdict,officialRecorded,checks}
  --app <dir>            安装目录（默认 ${DEFAULT_APP_DIR}）
  --baseline <file>      官方预检基线（默认 dict/builds.official.json）
  --src-builds <file>    src 补丁器门禁表（默认 dict/builds.json；用于 baseline-drift 交叉核对）
  --record-official      把当前实测哈希写入基线；仅当 verdict=pristine 时允许
  --pack-vsix <file>     语言包哈希取自官方 VSIX 原件（唯一能独立溯源的方式，推荐）
  --pack-sha <sha256>    语言包哈希必须与基线 packSource.packHash／official 记录交叉一致才接受
  --all-checksums        额外核验 product.json 全部 12 条 checksums（默认只核验受管文件里被覆盖的）
  --parse                额外用 vendored acorn 解析 3 个 JS bundle（语法完整性，慢）
  -h, --help             本帮助

verdict：
  pristine   5 个受管文件全部等于已录基线；无基线时 = 12/12 checksums 自洽且无引擎 marker
  patched    至少一个文件带引擎 marker，或 JSON 目标（pack/nls）由 .en-backup+state 证明为
             我们的补丁态（patched-backup）
  divergent  有文件与已知良好状态不符且无 marker（上游更新 / 第三方改动 / 基线过期）
  unverified 语言包无独立溯源（基线无 packSource，或有 packSource 但缺 packHash）——以前会误判为
             divergent；现在单列，避免把“没证据”当成“有反证”（B3/P1-3）
  baseline-drift：dict/builds.json 与 dict/builds.official.json 同 commit 的 official 值不一致
             → 视作 divergent（有正面矛盾）

退出码：0 pristine  2 用法错误  3 patched  4 divergent  5 unverified  6 环境错误  7 记录失败`;

/* --------------------------- 路径发现 --------------------------- */

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function extensionRoots(appDir) {
  const roots = [
    path.resolve(appDir, '..', '..', 'extensions'), // C:/Devin/extensions（app 旁边的安装级扩展根）
    path.resolve(appDir, '..', 'extensions'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Devin', 'extensions') : null,
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.devin', 'extensions'),
  ];
  return [...new Set(roots.filter((r) => r && isDir(r)))];
}

/**
 * 语言包发现：逐个扩展根「先查 extensions.json（应用自报的权威清单），再退回目录扫描」。
 * 近根优先——否则远处根的注册表会盖掉近处根的实际安装（fixture 实测踩过）。
 * extensions.json 若记了绝对路径（本机记的是 /c:/Users/.../.devin/...），以它为准，
 * 因为那才是应用真正加载的那份。
 */
export function discoverPack(appDir) {
  for (const root of extensionRoots(appDir)) {
    const reg = path.join(root, 'extensions.json');
    if (exists(reg)) {
      let list = null;
      try {
        list = JSON.parse(fs.readFileSync(reg, 'utf8'));
      } catch {
        list = null;
      }
      for (const ent of Array.isArray(list) ? list : []) {
        if (!/language-pack-zh-hans/i.test(String(ent?.identifier?.id || ''))) continue;
        const abs = normalizeRecordedPath(ent?.location?.path);
        const dir = abs || (ent?.relativeLocation ? path.join(root, ent.relativeLocation) : null);
        if (!dir) continue;
        const file = path.join(dir, 'translations', 'main.i18n.json');
        if (exists(file)) return { dir, file, root, from: 'extensions.json' };
      }
    }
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
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hit.length) return { dir: hit[0], file: path.join(hit[0], 'translations', 'main.i18n.json'), root, from: 'scan' };
  }
  return null;
}

/** '/c:/Users/x' → 'C:/Users/x'；'C:\\x' 原样；其它返回 null */
function normalizeRecordedPath(p) {
  if (!p || typeof p !== 'string') return null;
  if (/^\/[A-Za-z]:\//.test(p)) return p.slice(1).replace(/\//g, path.sep);
  if (/^[A-Za-z]:[\\/]/.test(p)) return p;
  return null;
}

/** 解析受管文件的真实路径；glob 命中多个时全部返回（调用方决定） */
export function resolveManaged(appDir) {
  const pack = discoverPack(appDir);
  const out = [];
  for (const spec of MANAGED) {
    if (spec.pack) {
      out.push({ ...spec, file: pack ? pack.file : null, matches: pack ? [pack.file] : [], packFrom: pack?.from, packRoot: pack?.root });
      continue;
    }
    if (spec.glob) {
      const dir = path.join(appDir, path.dirname(spec.rel));
      const base = path.basename(spec.rel);
      const re = new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*') + '$');
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((n) => re.test(n)).sort();
      } catch {
        names = [];
      }
      const files = names.map((n) => path.join(dir, n));
      // 基线键用「实际文件名」，这样 chunk 改名 = 基线失效，必须重录
      out.push({ ...spec, file: files[0] || null, relActual: files[0] ? 'out/' + path.relative(path.join(appDir, 'out'), files[0]).split(path.sep).join('/') : null, matches: files });
      continue;
    }
    out.push({ ...spec, file: path.join(appDir, spec.rel), matches: [] , relActual: spec.rel });
  }
  return out;
}

/* ------------------------ 单趟流式哈希+标记 ------------------------ */

/**
 * 一次读取同时算 sha256（hex + base64 无填充）与 marker 计数，避免 54 MB 文件读两遍。
 * @returns {Promise<{bytes:number, sha256:string, checksum:string, markers:Record<string,number>}>}
 */
export function hashAndScan(file, needles = MARKERS, opts = {}) {
  return new Promise((resolve, reject) => {
    const CHUNK_SIZE = opts.chunkSize || 8 * 1024 * 1024;
    const hex = crypto.createHash('sha256');
    const b64 = crypto.createHash('sha256');
    const nb = needles.map((n) => ({ n, b: Buffer.from(n, 'latin1') }));
    const counts = Object.fromEntries(needles.map((n) => [n, 0]));
    const keep = Math.max(1, ...nb.map((x) => x.b.length)) - 1;
    let bytes = 0;
    let carry = Buffer.alloc(0);
    const s = fs.createReadStream(file, { highWaterMark: CHUNK_SIZE });
    s.on('error', reject);
    s.on('data', (chunk) => {
      bytes += chunk.length;
      hex.update(chunk);
      b64.update(chunk);
      const carryLen = carry.length;
      const buf = carryLen ? Buffer.concat([carry, chunk]) : chunk;
      for (const { n, b } of nb) {
        // 只统计「起点落在 carry 尾部跨度内或新数据内」的命中：
        // 完全落在 carry 里的命中上一轮已经数过，重复数会把 8 MB 边界上的短 marker 记两次。
        const minStart = Math.max(0, carryLen - (b.length - 1));
        let idx = minStart;
        for (;;) {
          const at = buf.indexOf(b, idx);
          if (at < 0) break;
          counts[n]++;
          idx = at + b.length;
        }
      }
      carry = keep > 0 ? Buffer.from(buf.subarray(Math.max(0, buf.length - keep))) : Buffer.alloc(0);
    });
    s.on('end', () =>
      resolve({
        bytes,
        sha256: hex.digest('hex'),
        checksum: b64.digest('base64').replace(/=+$/, ''),
        markers: counts,
      }),
    );
  });
}

/* ------------------------------ 基线 ------------------------------ */

export function loadBaseline(file, commit) {
  if (!exists(file)) return { recorded: false, file, entry: null, doc: null };
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UsageError(`基线文件不可解析：${file}（${e.message}）`);
  }
  const entry = doc?.builds?.[commit] || null;
  return { recorded: !!(entry && entry.official && Object.keys(entry.official).length), file, entry, doc };
}

/* ------------------------------ 主流程 ------------------------------ */

export async function gateCheck(opts = {}) {
  const appDir = path.resolve(opts.app || DEFAULT_APP_DIR);
  const baselinePath = path.resolve(opts.baseline || DEFAULT_BASELINE);
  const productJson = path.join(appDir, 'product.json');
  if (!exists(productJson)) throw new UsageError(`找不到 product.json：${productJson}（用 --app 指定安装目录）`);
  let product;
  try {
    product = JSON.parse(fs.readFileSync(productJson, 'utf8'));
  } catch (e) {
    throw new UsageError(`product.json 不可解析：${productJson}（${e.message}）`);
  }
  const commit = product.commit || null;
  if (!commit) throw new UsageError('product.json 缺少 commit 字段');

  const baseline = loadBaseline(baselinePath, commit);
  const official = baseline.entry?.official || {};
  const baselinePackSource = baseline.entry?.packSource || null;
  // B3：语言包的独立来源（命令行显式给出；没有就只能靠基线 packSource）
  const packExpected = resolvePackExpectation(opts, baselinePackSource, official);
  const checksums = product.checksums || {};
  const specs = resolveManaged(appDir);

  // 录制路径的 webapp 单命中防御：glob 放宽到 * 前缀后命中面变宽，
  // 若相邻 entry-host-* chunk 也命中，静默取 files[0] 会把错误的文件录进官方基线。
  // 非 record 路径保持原样（多命中时在逐文件输出里带 reason 提示）。
  if (opts.record) {
    const webappSpec = specs.find((s) => s.id === 'webapp');
    if (!webappSpec || webappSpec.matches.length !== 1) {
      const hits = (webappSpec?.matches || []).map((m) => `\n  - ${path.basename(m)}`).join('');
      throw new UsageError(
        `--record-official：webapp glob 命中 ${webappSpec?.matches.length ?? 0} 个文件（期望恰好 1 个），拒绝录制：${hits}`,
      );
    }
  }

  const checks = [];
  for (const spec of specs) {
    const rec = {
      id: spec.id,
      rel: spec.relActual || spec.rel,
      file: spec.file,
      present: false,
      bytes: null,
      sha256: null,
      expected: null,
      ok: false,
      inChecksums: false,
      checksumExpected: null,
      checksumMatch: null,
      markers: {},
      state: 'missing',
      reason: null,
    };

    if (spec.glob && spec.matches.length > 1) rec.reason = `glob 命中 ${spec.matches.length} 个文件，只校验第一个`;
    if (!spec.file || !exists(spec.file)) {
      rec.reason = rec.reason || (spec.pack ? '未找到 language-pack-zh-hans 语言包' : '文件不存在');
      checks.push(rec);
      continue;
    }

    const scan = await hashAndScan(spec.file);
    rec.present = true;
    rec.bytes = scan.bytes;
    rec.sha256 = scan.sha256;
    rec.markers = Object.fromEntries(Object.entries(scan.markers).filter(([, v]) => v > 0));
    const markerHits = Object.keys(rec.markers);

    // ---------------- 语言包：独立判定（B3 治“语言包失明”） ----------------
    if (spec.pack) {
      const want = official[rec.rel] || official[spec.rel] || null;
      const stateFile = path.join(path.dirname(spec.file), 'main.i18n.json.zh-state.json');
      let oldState = null;
      if (exists(stateFile)) {
        try {
          oldState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        } catch {
          oldState = null;
        }
      }
      // P1-3：只有 packSource.packHash 才是“独立溯源”。老格式（kind/vsixSha256 但无
      // packHash）不能靠 official 里的同值哈希自证 —— 那是同一份基线的另一个字段，
      // 不是独立来源。read 侧据此降为 baseline-hash-only（不得算 official）。
      const provHash = baselinePackSource?.packHash ? String(baselinePackSource.packHash).toLowerCase() : null;
      const expectedHash = (packExpected?.packHash || provHash || want || '').toLowerCase() || null;
      rec.expected = expectedHash;
      rec.ok = !!expectedHash && expectedHash === scan.sha256;
      rec.inChecksums = false; // 语言包永远不在 product.json.checksums 内（B3 判据之一）
      rec.baselinePackSource = baselinePackSource;
      rec.livePackSource = {
        file: spec.file,
        root: spec.packRoot || null,
        from: spec.packFrom || null,
        stateFile: exists(stateFile) ? stateFile : null,
      };
      rec.packProvenance = packExpected
        ? packExpected.kind
        : provHash
          ? 'baseline-packSource'
          : baselinePackSource || want
            ? 'baseline-hash-only'
            : null;
      rec.oldExtensionPatched = !!(oldState?.patchedHash && String(oldState.patchedHash).toLowerCase() === scan.sha256);
      // P1-4：JSON 目标无 marker 时，用 .en-backup + state 归因证明“是我们的补丁态”。
      // 官方期望值只认基线 official（state.officialHash 就是 patch 时写入的该值）。
      const proof = patchedBackupProof(spec.file, scan.sha256, want);
      // 判定顺序（任务书 B3）：① 旧扩展 state 命中 → patched-old-extension；
      // ② 基线无独立溯源（无 packHash）且不在 checksums 内 → unverified；③ 其余 want && ok → official；
      // ④ 无 marker 但 .en-backup+state 证明 → patched-backup（P1-4）。
      if (rec.oldExtensionPatched) {
        rec.state = 'patched-old-extension';
        rec.ok = false;
        rec.reason = '同目录 main.i18n.json.zh-state.json 的 patchedHash 等于当前文件（旧扩展补丁态）';
      } else if (markerHits.length) {
        rec.state = 'patched';
      } else if (rec.ok && rec.packProvenance && rec.packProvenance !== 'baseline-hash-only') {
        rec.state = 'official';
      } else if (proof.ok) {
        rec.state = 'patched-backup';
        rec.ok = true;
        rec.via = 'backup+state';
        rec.reason = proof.reason;
      } else if (rec.ok) {
        // 哈希等于基线，但基线没有独立溯源 → 不能叫 official（可能录制时就把补丁态当官方）
        rec.state = 'unverified';
        rec.ok = false;
        rec.reason = baselinePackSource
          ? '哈希等于基线，但基线 packSource 缺 packHash（无独立溯源；疑似录制时用活体哈希补写）'
          : '哈希等于基线，但基线无 packSource 独立溯源';
      } else if (expectedHash) {
        rec.state = 'divergent';
      } else {
        rec.state = 'unverified';
        rec.ok = false;
        rec.reason = '基线无 packSource，语言包不在 checksums 内（无正面反证，只是没有证据）';
      }
      checks.push(rec);
      continue;
    }

    // 基线比对
    const want = official[rec.rel] || official[spec.rel] || null;
    rec.expected = want;
    rec.ok = !!want && want === scan.sha256;

    // product.json checksums 比对（仅覆盖 out/ 下的文件，语言包不在其中）
    const csRel = rec.rel.startsWith('out/') ? rec.rel.slice(4) : null;
    if (csRel && Object.hasOwn(checksums, csRel)) {
      rec.inChecksums = true;
      rec.checksumExpected = checksums[csRel];
      rec.checksumMatch = rec.checksumExpected === scan.checksum;
    }

    // state 语义（divergent 只留给「有正面矛盾证据」的情形，避免把未覆盖文件误判成被改过）：
    //   official     = 基线在册且命中
    //   patched      = 带引擎 marker
    //   patched-backup = JSON 目标无 marker，但 .en-backup == 官方哈希且 state 归因一致（P1-4）
    //   checksum-only= 未录基线，但被 product.json checksums 覆盖且命中
    //   uncovered    = 未录基线、无 marker、又不在 checksums 覆盖范围 → 无法判定（原装包/未纳入清单）
    //   divergent    = 有反证：checksums 覆盖但不符，或基线在册但不符且无 marker/state 证明
    const proof = patchedBackupProof(spec.file, scan.sha256, want);
    if (want && rec.ok) rec.state = 'official';
    else if (markerHits.length) rec.state = 'patched';
    else if (proof.ok) {
      rec.state = 'patched-backup';
      rec.ok = true;
      rec.via = 'backup+state';
      rec.reason = proof.reason;
    } else if (rec.inChecksums && !rec.checksumMatch) rec.state = 'divergent';
    else if (rec.inChecksums) rec.state = 'checksum-only';
    else if (want) rec.state = 'divergent';
    else rec.state = 'uncovered';
    checks.push(rec);
  }

  // B3：两个基线交叉核对（src 补丁器用 dict/builds.json；本工具默认 dict/builds.official.json）
  const baselineDrift = checkBaselineDrift(opts.srcBuilds || DEFAULT_SRC_BUILDS, baseline, commit);

  // 全量 checksums 自洽（pristine 在无基线时的主要依据）
  let checksumsSelf = null;
  if (opts.allChecksums || !baseline.recorded) {
    const rows = [];
    for (const [rel, exp] of Object.entries(checksums)) {
      const f = path.join(appDir, 'out', rel);
      if (!exists(f)) {
        rows.push({ rel, ok: false, reason: 'missing' });
        continue;
      }
      const scan = await hashAndScan(f, []);
      rows.push({ rel, ok: scan.checksum === exp, expected: exp, actual: scan.checksum });
    }
    const match = rows.filter((r) => r.ok).length;
    checksumsSelf = { match, total: rows.length, rows };
  }

  // 可选：acorn 语法完整性（补丁把 bundle 改坏时，哈希只能告诉你「变了」，解析能告诉你「坏了」）
  let parse = null;
  if (opts.parse) parse = await parseBundles(checks);

  const allOfficial = checks.every((c) => c.state === 'official');
  const anyPatched = checks.some((c) => c.state === 'patched' || c.state === 'patched-backup');
  const anyOldExt = checks.some((c) => c.state === 'patched-old-extension');
  const anyUnverified = checks.some((c) => c.state === 'unverified');
  const parseBroken = parse ? parse.filter((p) => p.ok === false) : [];
  const packCheck = checks.find((c) => c.id === 'pack') || null;

  let verdict;
  let basis;
  const noMarker = checks.every((c) => !Object.keys(c.markers).length);
  const noContradiction = checks.every((c) => c.state !== 'divergent' && c.state !== 'missing');
  if (baselineDrift?.rows?.length) {
    // B3：两份基线的 official 有交集却不一致 —— 正面矛盾，优先于其它判定
    basis = 'baseline+drift';
    verdict = 'divergent';
  } else if (baseline.recorded) {
    basis = 'baseline';
    verdict = allOfficial ? 'pristine' : anyPatched || anyOldExt ? 'patched' : anyUnverified ? 'unverified' : 'divergent';
  } else {
    // 无基线：只能靠「product.json 12/12 自洽 + 无 marker」推断原装（见文件头注释的局限说明）。
    // 语言包无独立溯源 → unverified（B3；以前会静默算作 uncovered 并给 pristine）
    basis = 'checksums+markers';
    const csOk = !!checksumsSelf && checksumsSelf.total > 0 && checksumsSelf.match === checksumsSelf.total;
    if (csOk && noMarker && noContradiction && !anyUnverified) verdict = 'pristine';
    else if (anyPatched || anyOldExt) verdict = 'patched';
    else if (anyUnverified) verdict = 'unverified';
    else verdict = 'divergent';
  }
  if (parseBroken.length) verdict = 'divergent';

  return {
    commit,
    verdict,
    officialRecorded: baseline.recorded,
    checks,
    version: product.version ?? null,
    windsurfVersion: product.windsurfVersion ?? null,
    date: product.date ?? null,
    app: appDir,
    baseline: baselinePath,
    basis,
    // B3：字段改名 —— livePackSource 是“活体发现位置”，baselinePackSource 是“基线溯源”
    livePackSource: packCheck?.livePackSource || null,
    baselinePackSource,
    resolvedPack: packExpected,
    baselineDrift,
    checksumsSelf,
    parse,
    generatedAt: new Date().toISOString(),
  };
}

/* -------------------- B3：语言包独立来源与基线交叉核对 -------------------- */

/** 解析 --pack-vsix / --pack-sha 为“期望的语言包哈希 + 来源类型”。只接受能独立证明的值。 */
function resolvePackExpectation(opts, baselinePackSource, official) {
  if (opts.packVsix) {
    let info;
    try {
      info = inspectPackVsix(opts.packVsix, { version: TARGET_BUILD.packVersion, engines: TARGET_BUILD.packEngines });
    } catch (e) {
      throw new UsageError(`--pack-vsix 不可用：${e.message}`);
    }
    return { kind: 'openvsx-vsix', packHash: info.packHash.toLowerCase(), ...info, sourceFile: path.resolve(opts.packVsix) };
  }
  if (opts.packSha) {
    const sha = String(opts.packSha).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new UsageError(`--pack-sha 不是合法的 sha256（64 位十六进制）：${opts.packSha}`);
    const cands = [
      baselinePackSource?.packHash,
      official['language-pack/main.i18n.json'],
      official['language-pack\\main.i18n.json'],
    ]
      .filter(Boolean)
      .map((v) => String(v).toLowerCase());
    if (!cands.length) {
      throw new UsageError(
        '--pack-sha 需要与基线的 packSource.packHash 或 official["language-pack/main.i18n.json"] 交叉一致，' +
          '但基线没有语言包记录。首次录制请用 --pack-vsix <官方 VSIX>。',
      );
    }
    if (!cands.includes(sha)) {
      throw new UsageError(
        `--pack-sha 与基线记录不一致：拒绝接受（不能自证）。提供 ${sha.slice(0, 16)}…，基线 ${cands.map((c) => c.slice(0, 16)).join(' / ')}…`,
      );
    }
    return { kind: 'cross-checked-sha', packHash: sha };
  }
  return null;
}

/**
 * 交叉核对两份基线：src 补丁器用 dict/builds.json（patch 门禁），本工具默认
 * dict/builds.official.json（预检）。同一 commit 的 official 键有交集时必须一致。
 * @returns {null|{srcBuilds:string, baseline:string, rows?:Array, error?:string}}
 */
function checkBaselineDrift(srcBuildsFile, baseline, commit) {
  const file = path.resolve(srcBuildsFile);
  if (file === path.resolve(baseline.file)) return null;
  if (!exists(file)) return null;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { srcBuilds: file, baseline: baseline.file, error: e.message };
  }
  const a = doc?.builds?.[commit]?.official || null;
  const b = baseline.entry?.official || null;
  if (!a || !b) return null;
  const rows = [];
  for (const k of Object.keys(a)) {
    if (!Object.hasOwn(b, k)) continue;
    if (String(a[k]).toLowerCase() !== String(b[k]).toLowerCase()) rows.push({ key: k, srcBuilds: a[k], baseline: b[k] });
  }
  return rows.length ? { srcBuilds: file, baseline: baseline.file, rows } : null;
}

/* --------------------------- acorn（可选） --------------------------- */

async function parseBundles(checks) {
  const candidates = [
    path.join(HERE, 'vendor', 'acorn', 'acorn.mjs'),
    path.join(HERE, 'vendor', 'acorn', 'dist', 'acorn.mjs'),
    path.join(HERE, 'vendor', 'acorn', 'acorn.js'),
  ];
  const mod = candidates.find((p) => exists(p));
  if (!mod) {
    return [{ ok: null, reason: `未找到 vendored acorn（期望 tools/vendor/acorn/acorn.mjs）：${candidates[0]}` }];
  }
  const acorn = await import(pathToFileUrl(mod));
  const out = [];
  for (const c of checks) {
    if (!c.present || !/\.js$/.test(c.file)) continue;
    const t0 = Date.now();
    let src;
    try {
      src = fs.readFileSync(c.file, 'utf8');
    } catch (e) {
      out.push({ id: c.id, ok: false, reason: `read: ${e.message}` });
      continue;
    }
    try {
      // 这些 bundle 是 ESM（含 import.meta / import / export）；用 script 解析必然误报
      acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
      out.push({ id: c.id, ok: true, ms: Date.now() - t0 });
    } catch (e) {
      out.push({ id: c.id, ok: false, reason: String(e.message).slice(0, 200), ms: Date.now() - t0 });
    }
  }
  return out;
}

function pathToFileUrl(p) {
  let s = path.resolve(p).split(path.sep).join('/');
  if (/^[A-Za-z]:/.test(s)) s = '/' + s;
  return 'file://' + encodeURI(s);
}

/* ---------------------------- 记录基线 ---------------------------- */

export function recordOfficial(result, baselinePath) {
  if (result.verdict !== 'pristine') {
    throw new UsageError(
      `拒绝写入基线：verdict=${result.verdict}（仅 pristine 可录制）。` +
        '当前受管文件与已知良好状态不符——若这是干净安装，先还原/重装再录制。',
    );
  }
  const path1 = path.resolve(baselinePath);
  let doc = { schema: 'devin-zh-builds-official/v1', builds: {} };
  if (exists(path1)) {
    try {
      doc = JSON.parse(fs.readFileSync(path1, 'utf8'));
    } catch (e) {
      throw new UsageError(`已有基线不可解析，拒绝覆盖：${path1}（${e.message}）`);
    }
    doc.builds = doc.builds || {};
    doc.schema = doc.schema || 'devin-zh-builds-official/v1';
  }
  const official = {};
  for (const c of result.checks) {
    if (!c.present || !c.sha256) throw new UsageError(`受管文件缺失，无法录制：${c.rel}`);
    official[c.rel] = c.sha256;
  }
  const prev = doc.builds[result.commit] || {};
  const now = new Date().toISOString();
  // B3：语言包必须带可追溯来源（否则下次运行会被判 unverified → record 又只允许 pristine → 自锁）
  let packSource = null;
  if (result.resolvedPack) {
    packSource = {
      kind: result.resolvedPack.kind,
      packHash: result.resolvedPack.packHash,
      version: result.resolvedPack.version ?? null,
      engines: result.resolvedPack.engines ?? null,
      vsixSha256: result.resolvedPack.vsixSha256 ?? null,
      fileInVsix: result.resolvedPack.fileInVsix ?? null,
      sourceFile: result.resolvedPack.sourceFile ?? null,
      verifiedAt: now,
    };
  } else if (result.baselinePackSource) {
    // P1-3：老基线可能只有 kind/vsixSha256 而没有 packHash。**绝不能**拿本次实测的活体哈希
    // 回填 —— 那会把“没有独立来源”洗成“看起来独立溯源”，下次读侧就再也发现不了。
    const inherited = result.baselinePackSource;
    const independent = !!inherited.packHash;
    packSource = {
      ...inherited,
      packHash: independent ? String(inherited.packHash).toLowerCase() : null,
      ...(independent ? {} : { provenance: 'unknown' }),
      verifiedAt: now,
      note: independent
        ? '沿用既有基线 packSource（本次未提供 --pack-vsix/--pack-sha）'
        : '既有基线 packSource 缺 packHash；本次无独立来源，拒绝用活体哈希补写（packHash=null，provenance=unknown）',
    };
  }
  doc.builds[result.commit] = {
    version: result.version,
    windsurfVersion: result.windsurfVersion,
    date: result.date,
    official,
    ...(packSource ? { packSource } : {}),
    basis: result.basis,
    recordedAt: now,
    recordedFrom: result.app,
    previousOfficial: prev.official || undefined,
  };
  doc.recordedAt = doc.builds[result.commit].recordedAt;
  doc.recordedFrom = result.app;
  fs.mkdirSync(path.dirname(path1), { recursive: true });
  const tmp = `${path1}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, path1);
  return { file: path1, commit: result.commit, official };
}

/* ------------------------------ 输出 ------------------------------ */

function short(h) {
  return h ? `${h.slice(0, 12)}…` : '—';
}

export function formatTable(r) {
  const lines = [];
  const packCheck = (r.checks || []).find((c) => c.id === 'pack') || null;
  lines.push(`app        ${r.app}`);
  lines.push(`commit     ${r.commit}  version ${r.version ?? '?'}  windsurf ${r.windsurfVersion ?? '?'}`);
  lines.push(`baseline   ${r.baseline}${r.officialRecorded ? '' : '  (未记录)'}`);
  const packLine = packCheck
    ? `pack       ${packCheck.state}  provenance=${packCheck.packProvenance || '—'}  live=${short(packCheck.sha256)}  base=${short(packCheck.expected)}\n`
    : '';
  lines.push(`verdict    ${r.verdict.toUpperCase()}   basis=${r.basis}`);
  if (r.baselineDrift) {
    lines.push(
      `drift      ${r.baselineDrift.error ? `解析失败 ${r.baselineDrift.error}` : `${r.baselineDrift.rows.length} 条与 src 基线不一致`}`,
    );
    for (const row of r.baselineDrift.rows || []) {
      lines.push(`           ! ${row.key}  src=${short(row.srcBuilds)}  baseline=${short(row.baseline)}`);
    }
  }
  lines.push('');
  lines.push('id         state          bytes      sha256(actual)  sha256(expected)  cs  markers');
  for (const c of r.checks) {
    const cs = c.inChecksums ? (c.checksumMatch ? 'ok' : 'DIFF') : '-';
    const mk = Object.keys(c.markers).length ? Object.entries(c.markers).map(([k, v]) => `${k}×${v}`).join(',') : '-';
    lines.push(
      `${c.id.padEnd(10)} ${c.state.padEnd(14)} ${String(c.bytes ?? '—').padStart(10)}  ${short(c.sha256).padEnd(15)} ${short(c.expected).padEnd(17)} ${cs.padEnd(3)} ${mk}`,
    );
    if (c.reason) lines.push(`           ! ${c.reason}`);
  }
  if (packLine) lines.push(`\n${packLine.trimEnd()}`);
  if (r.checksumsSelf) lines.push(`\nchecksums  ${r.checksumsSelf.match}/${r.checksumsSelf.total} 自洽（product.json）`);
  if (r.parse) {
    lines.push('');
    for (const p of r.parse) lines.push(`parse      ${p.id ?? '-'} ${p.ok === true ? 'ok' : p.ok === null ? 'n/a' : 'FAIL'} ${p.reason || ''}`);
  }
  return lines.join('\n');
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    process.exit(EXIT.USAGE);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  let result;
  try {
    result = await gateCheck(opts);
  } catch (e) {
    console.error(e instanceof UsageError ? e.message : `环境错误：${e.stack || e.message}`);
    process.exit(e instanceof UsageError ? EXIT.USAGE : EXIT.ENV);
  }

  if (opts.record) {
    try {
      const rec = recordOfficial(result, opts.baseline || DEFAULT_BASELINE);
      result.recorded = rec;
      if (!opts.json) console.error(`已写入官方基线：${rec.file}（commit ${rec.commit}，${Object.keys(rec.official).length} 条）`);
    } catch (e) {
      console.error(e instanceof UsageError ? e.message : `记录失败：${e.stack || e.message}`);
      if (opts.json) console.log(JSON.stringify({ ...pickResult(result), recorded: null, error: e.message }, null, 2));
      process.exit(e instanceof UsageError ? EXIT.RECORD_FAILED : EXIT.ENV);
    }
  }

  if (opts.json) console.log(JSON.stringify(pickResult(result), null, 2));
  else console.log(formatTable(result));

  process.exit(
    result.verdict === 'pristine'
      ? EXIT.OK
      : result.verdict === 'patched'
        ? EXIT.PATCHED
        : result.verdict === 'unverified'
          ? EXIT.UNVERIFIED
          : EXIT.DIVERGENT,
  );
}

/** --json 输出面（保持题面要求的 4 个键在最前） */
function pickResult(r) {
  const out = { commit: r.commit, verdict: r.verdict, officialRecorded: r.officialRecorded, checks: r.checks };
  out.version = r.version;
  out.windsurfVersion = r.windsurfVersion;
  out.date = r.date;
  out.app = r.app;
  out.baseline = r.baseline;
  out.basis = r.basis;
  if (r.livePackSource) out.livePackSource = r.livePackSource;
  if (r.baselinePackSource) out.baselinePackSource = r.baselinePackSource;
  if (r.resolvedPack) out.resolvedPack = r.resolvedPack;
  if (r.baselineDrift) out.baselineDrift = r.baselineDrift;
  if (r.checksumsSelf) out.checksumsSelf = r.checksumsSelf;
  if (r.parse) out.parse = r.parse;
  if (r.recorded) out.recorded = r.recorded;
  out.generatedAt = r.generatedAt;
  return out;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`未捕获错误：${e.stack || e.message}`);
    process.exit(EXIT.ENV);
  });
}
