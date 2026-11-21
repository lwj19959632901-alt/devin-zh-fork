// _test/tests/helpers/fixture.mjs —— 合成 Devin 安装副本（fixture）生成 + 测试工作区。
//
// 设计（对应任务书）：_test/app-fixture 是“官方原版”的只读微型副本（.en-backup 的来源）；
// 每个测试把它复制进 os.tmpdir() 工作区后打补丁，绝不写 _test/app-fixture 本体。
// fixture 的 builds.json official = fixture 自身文件的实测 SHA-256（officialSource=fixture-clean-install），
// 因此 patch/--restore 的“与官方哈希一致”在这里是可断言的。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
export const FIXTURE_DIR = path.resolve(HERE, '..', '..', 'app-fixture');

const COMMIT = 'a165b2eb0a68542b92a3c89cc68b4700e819a409';
const VERSION = '1.141.2';
const WINDSURF = '3.14.30833';
export const NLS_TOTAL = 27547; // 门禁判据（TARGET_BUILD.nlsMessageCount）——fixture 必须同长
const MENUBAR_MOD = 'vs/workbench/contrib/windsurfDesktopShell/browser/desktopShellMenubar';
const DIALOGS_MOD = 'vs/workbench/contrib/devinFixtureDialogs/browser/fixtureDialogs';
const CHUNK_NAME = 'entry-host-editor-mode-menu-Fixture1.js';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* ------------------------- 词源（真实资产，确定性挑选） ------------------------- */

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function repoAsset(rel) {
  const f = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(f)) throw new Error(`fixture 依赖缺失：${f}`);
  return f;
}

/** 从真实 en 目录挑键：纯 ASCII、无反引号/$/'/\ 反斜杠（保证能安全内联进 JS 字面量） */
function pickEnPairs(catalog, ns, n) {
  const node = catalog[ns] || {};
  const keys = Object.keys(node).sort().filter((k) => {
    const v = node[k];
    return typeof v === 'string' && /^[\x20-\x7e]+$/.test(v) && !/[`$'\\]/.test(v) && v.length > 0 && v.length < 120;
  });
  const out = [];
  for (const k of keys) {
    out.push({ ns, key: k, en: node[k] });
    if (out.length >= n) break;
  }
  return out;
}

/** i18next 词典的 5 个真实 ns（fixture translation 目录） */
function webappFixtureCatalog() {
  const en = loadJson(repoAsset('dict/_work/en-catalog.json'));
  const nss = Object.keys(en).sort();
  const chosen = [];
  for (const ns of nss) {
    const strings = Object.values(en[ns] || {}).filter((v) => typeof v === 'string');
    if (strings.length >= 3) chosen.push(ns);
    if (chosen.length === 5) break;
  }
  if (chosen.length < 5) throw new Error('en-catalog.json 可用 ns 不足 5 个');
  const catalog = {};
  const pairs = [];
  // 每个 ns：2 条真实键 + 1 条确定性构造键（占位符/命名插值/标签，喂 behavior-check 的格式抽样）
  const crafted = [
    { key: 'fixtureFmtZero', en: 'Delete {0} sessions?', zh: '删除 {0} 个会话？' },
    { key: 'fixtureFmtNamed', en: 'Welcome back, {{name}}!', zh: '欢迎回来，{{name}}！' },
    { key: 'fixtureFmtTag', en: 'Open <b>Devin</b> docs', zh: '打开 <b>Devin</b> 文档' },
  ];
  chosen.forEach((ns, i) => {
    catalog[ns] = {};
    for (const p of pickEnPairs(en, ns, 2)) {
      catalog[ns][p.key] = p.en;
      pairs.push(p);
    }
    const c = crafted[i % crafted.length];
    catalog[ns][c.key] = c.en;
    pairs.push({ ns, key: c.key, en: c.en, zh: c.zh });
  });
  return { catalog, pairs, chosen };
}

/** review 词典的 2 个真实 ns */
function reviewFixtureCatalog() {
  const en = loadJson(repoAsset('dict/_work/en-review-catalog.json'));
  const nss = Object.keys(en).sort().filter((ns) => Object.values(en[ns] || {}).some((v) => typeof v === 'string'));
  const chosen = nss.slice(0, 2);
  if (chosen.length < 2) throw new Error('en-review-catalog.json 可用 ns 不足 2 个');
  const catalog = {};
  for (const ns of chosen) {
    catalog[ns] = {};
    for (const p of pickEnPairs(en, ns, 3)) catalog[ns][p.key] = p.en;
  }
  return { catalog, chosen };
}

/* ------------------------------ fixture 内容 ------------------------------ */

export function buildFixtureMaterials() {
  const web = webappFixtureCatalog();
  const rev = reviewFixtureCatalog();

  // ---- NLS：2 个可译模块 + 1 个填充模块（凑足门禁要求的 27,543 条） ----
  const menubarKeys = ['mnFile', 'mnEdit', 'mnNewAgentWindow', 'mnToggleTerminal'];
  const menubarEn = ['&&File', '&&Edit', 'New &&Agent Window', 'Toggle &&Terminal'];
  const menubarZh = ['文件(&&F)', '编辑(&&E)', '新建智能体窗口(&&A)', '切换终端(&&T)'];
  const dialogKeys = ['dlgOpen', 'dlgDelete', 'dlgNamed', 'dlgTags', 'dlgSync', 'dlgUsage'];
  const dialogEn = [
    'Open the settings panel',
    'Delete {0} items?',
    'Enter {{name}} to continue',
    'Save <b>all</b> changes?',
    'Sync completed',
    'Usage & limits',
  ];
  const dialogZh = [
    '打开设置面板',
    '删除 {0} 项？',
    '输入 {{name}} 继续',
    '保存<b>全部</b>更改？',
    '同步完成',
    '用量与限制',
  ];
  const fillerCount = NLS_TOTAL - menubarKeys.length - dialogKeys.length;
  const fillerMod = 'vs/base/common/fixtureFiller';
  const fillerKeys = Array.from({ length: fillerCount }, (_, i) => `k${i}`);

  const modules = [
    [MENUBAR_MOD, menubarKeys],
    [DIALOGS_MOD, dialogKeys],
    [fillerMod, fillerKeys],
  ];
  const messages = [
    ...menubarEn,
    ...dialogEn,
    ...Array.from({ length: fillerCount }, (_, i) => `msg ${i}`),
  ];

  const metadata = {
    keys: { [MENUBAR_MOD]: menubarKeys, [DIALOGS_MOD]: dialogKeys },
    messages: { [MENUBAR_MOD]: menubarEn, [DIALOGS_MOD]: dialogEn },
  };

  // ---- i18next 目录文本（sessions 反引号 / chat 单引号 / webapp 反引号） ----
  const transJson = JSON.stringify(web.catalog);
  const revJson = JSON.stringify(rev.catalog);
  if (/[`$'\\]/.test(transJson) || /[\\]/.test(transJson)) {
    // 单引号变体里不允许裸 \ 或 '；数据已过滤，这里兜底断言
    throw new Error('fixture 目录文本含需转义字符（挑选过滤器失效）');
  }

  const sessionsJs = `// fixture sessions bundle（结构对齐 3.12.59：反引号目录 + init 锚点）
const tPo=JSON.parse(\`${transJson}\`);
const oPo=JSON.parse(\`${revJson}\`);
function XPo({pseudoLocale:l=!1,englishOverrides:c}={}){
  let m={en:{translation:c?JSON.parse(JSON.stringify(tPo)):tPo,review:oPo}};
  return GT.use(_Po).init({resources:m,lng:"en",fallbackLng:"en",ns:["translation","review"],defaultNS:"translation"}),m;
}
export{XPo};
`;

  const chatJs = `// fixture chat bundle（单引号目录变体）
const p9=JSON.parse('${transJson}');
const p8=JSON.parse('${revJson}');
function AB({pseudoLocale:e=!1,englishOverrides:t}={}){
  let i={en:{translation:t?JSON.parse(JSON.stringify(p9)):p9,review:p8}};
  return g0.use(Ap).init({resources:i,lng:"en",fallbackLng:"en",ns:["translation","review"],defaultNS:"translation"}),i;
}
export{AB};
`;

  const webappChunkJs = `// fixture webapp entry chunk（反引号 lng 变体）
const qc=${transJson};
const Ul=${revJson};
const $l=qc,eu=Ul;
function Nd({pseudoLocale:e=!1,englishOverrides:t}={}){
  let n={en:{translation:t?JSON.parse(JSON.stringify($l)):$l,review:eu}};
  return Fd=e,_n.use(Qu).init({resources:n,lng:\`en\`,fallbackLng:\`en\`,ns:[\`translation\`,\`review\`],defaultNS:\`translation\`}),_n;
}
export{Nd};
`;

  const webappIndexJs = `import{Nd} from "./assets/${CHUNK_NAME}";
export{Nd};
`;

  // ---- 语言包 ----
  const packMain = {
    '': ['----', 'Copyright (c) Fixture. All rights reserved.'],
    version: '1.0.0',
    contents: { 'vs/base/common/fixturePack': { existing: '已存在的键' } },
    __devinZhMerged: 1,
  };
  const packPkg = { name: 'ms-ceintl.vscode-language-pack-zh-hans', version: '1.131.0', engines: { vscode: '^1.131.0' } };

  // ---- 词库（fixture dict）----
  const overrides = { modules: { [MENUBAR_MOD]: Object.fromEntries(menubarKeys.map((k, i) => [k, menubarZh[i]])) } };
  // webapp fill：klarkxy 未覆盖的键由 fill 补（确定性 zh）；真实键给 “中文·en” 风格，构造键给人工译文
  const fillTranslation = {};
  for (const p of web.pairs) {
    const zh = p.zh ?? `中文·${p.en}`;
    (fillTranslation[p.ns] ||= {})[p.key] = { zh, provenance: 'mt-spark-x2.6', batch: 1, class: 'i18next', srcHash: sha256(`${p.ns}\u0000${p.key}\u0000${p.en}`) };
  }
  const langpackFill = {
    [DIALOGS_MOD]: Object.fromEntries(
      dialogKeys.map((k, i) => [
        k,
        { zh: dialogZh[i], provenance: 'mt-spark-x2.6', batch: 1, class: 'pack-A', srcHash: sha256(`${DIALOGS_MOD}\u0000${k}\u0000${dialogEn[i]}`) },
      ]),
    ),
  };

  return { web, rev, modules, messages, metadata, sessionsJs, chatJs, webappChunkJs, webappIndexJs, packMain, packPkg, overrides, fillTranslation, langpackFill, fillerMod, fillerCount };
}

const b64noPad = (buf) => crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/, '');

/** 把 fixture 写入 dir（官方原版）；返回 manifest（各文件哈希）供 builds.json 生成 */
export function writeFixture(dir, mats) {
  const appDir = path.join(dir, 'app');
  const outDir = path.join(appDir, 'out');
  const webappAssets = path.join(outDir, 'vs/workbench/devin-webapp-host/assets');
  const chatDir = path.join(outDir, 'vs/workbench/windsurf-chat-client');
  const sessionsDir = path.join(outDir, 'vs/sessions');
  const packDir = path.join(dir, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.131.0-fixture');
  const dictDir = path.join(dir, 'dict');

  for (const d of [outDir, webappAssets, chatDir, sessionsDir, path.join(packDir, 'translations'), dictDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const wf = (file, data) => {
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
  };

  const sessionsBuf = wf(path.join(sessionsDir, 'sessions.desktop.main.js'), mats.sessionsJs);
  const chatBuf = wf(path.join(chatDir, 'index.js'), mats.chatJs);
  const chunkBuf = wf(path.join(webappAssets, CHUNK_NAME), mats.webappChunkJs);
  const idxBuf = wf(path.join(outDir, 'vs/workbench/devin-webapp-host/index.js'), mats.webappIndexJs);
  const nlsKeysBuf = wf(path.join(outDir, 'nls.keys.json'), mats.modules);
  const nlsMsgsBuf = wf(path.join(outDir, 'nls.messages.json'), mats.messages);
  const nlsMetaBuf = wf(path.join(outDir, 'nls.metadata.json'), mats.metadata);
  const packMainBuf = wf(path.join(packDir, 'translations/main.i18n.json'), mats.packMain);
  fs.writeFileSync(path.join(packDir, 'package.json'), JSON.stringify(mats.packPkg, null, 2) + '\n');

  // product.json（checksums 与官方指纹）
  const product = {
    name: 'fixture-devin',
    version: VERSION,
    windsurfVersion: WINDSURF,
    commit: COMMIT,
    quality: 'stable',
    checksums: {
      'vs/sessions/sessions.desktop.main.js': b64noPad(sessionsBuf),
      'vs/workbench/windsurf-chat-client/index.js': b64noPad(chatBuf),
    },
  };
  const productBuf = wf(path.join(appDir, 'product.json'), JSON.stringify(product, null, '\t') + '\n');

  // fixture dict：builds.json（official = fixture 自身哈希）+ overrides + fill
  const official = {
    'out/vs/sessions/sessions.desktop.main.js': sha256(sessionsBuf),
    'out/vs/workbench/windsurf-chat-client/index.js': sha256(chatBuf),
    [`out/vs/workbench/devin-webapp-host/assets/${CHUNK_NAME}`]: sha256(chunkBuf),
    'out/nls.messages.json': sha256(nlsMsgsBuf),
    'language-pack/main.i18n.json': sha256(packMainBuf),
  };
  const builds = {
    schema: 1,
    note: 'fixture 构建表：official 为 fixture 自身文件的实测哈希（officialSource=fixture-clean-install）',
    builds: {
      [COMMIT]: {
        version: VERSION,
        windsurfVersion: WINDSURF,
        codeiumVersion: WINDSURF,
        targets: [`out/vs/workbench/devin-webapp-host/assets/${CHUNK_NAME}`],
        files: {
          'out/vs/workbench/devin-webapp-host/index.js': sha256(idxBuf),
          [`out/vs/workbench/devin-webapp-host/assets/${CHUNK_NAME}`]: sha256(chunkBuf),
        },
        extraFiles: {
          'out/nls.messages.json': sha256(nlsMsgsBuf),
          'out/nls.keys.json': sha256(nlsKeysBuf),
          'out/nls.metadata.json': sha256(nlsMetaBuf),
        },
        official,
        officialSource: 'fixture-clean-install',
        officialRecordedAt: new Date().toISOString(),
        pack: { version: '1.131.0', engines: '^1.131.0', officialContentHash: sha256(packMainBuf) },
        nls: { messageCount: NLS_TOTAL },
      },
    },
  };
  fs.writeFileSync(path.join(dictDir, 'builds.json'), JSON.stringify(builds, null, 2) + '\n');
  fs.writeFileSync(path.join(dictDir, 'nls.overrides.json'), JSON.stringify(mats.overrides, null, 2) + '\n');
  fs.writeFileSync(path.join(dictDir, 'zh.fill.translation.json'), JSON.stringify(mats.fillTranslation, null, 1) + '\n');
  fs.writeFileSync(path.join(dictDir, 'langpack.fill.json'), JSON.stringify(mats.langpackFill, null, 1) + '\n');
  fs.writeFileSync(
    path.join(dir, 'README.md'),
    '# app-fixture（只读）\n\n合成 Devin 安装副本（官方原版态）。测试把它复制进 tmp 工作区后打补丁；本目录自身绝不被写入。\n.en-backup 由 patch 在副本里从这里的官方原件创建。\n',
  );

  return { product, official, commit: COMMIT, chunkName: CHUNK_NAME, packDir, dictDir, appDir, productHash: sha256(productBuf) };
}

/** 生成（或复用）_test/app-fixture。幂等：已存在且完整则复用。 */
export function ensureFixture() {
  const marker = path.join(FIXTURE_DIR, 'app', 'product.json');
  if (fs.existsSync(marker)) return FIXTURE_DIR;
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
  const mats = buildFixtureMaterials();
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFixture(FIXTURE_DIR, mats);
  return FIXTURE_DIR;
}

/* ------------------------------ 测试工作区 ------------------------------ */

let seq = 0;
export function makeWorkspace(testName) {
  ensureFixture();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `dvzh-${String(++seq).padStart(3, '0')}-`));
  const copy = (src, dst) => fs.cpSync(src, dst, { recursive: true });
  copy(path.join(FIXTURE_DIR, 'app'), path.join(ws, 'app'));
  copy(path.join(FIXTURE_DIR, 'extensions'), path.join(ws, 'extensions'));
  copy(path.join(FIXTURE_DIR, 'dict'), path.join(ws, 'dict'));
  fs.mkdirSync(path.join(ws, 'userdata', 'devin-zh-desktop'), { recursive: true });
  return {
    ws,
    appDir: path.join(ws, 'app'),
    outDir: path.join(ws, 'app', 'out'),
    dictDir: path.join(ws, 'dict'),
    packDir: path.join(ws, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.131.0-fixture'),
    packMain: path.join(ws, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.131.0-fixture', 'translations', 'main.i18n.json'),
    userdata: path.join(ws, 'userdata'),
    manifest: path.join(ws, 'userdata', 'devin-zh-desktop', 'manifest.json'),
    builds: path.join(ws, 'dict', 'builds.json'),
    testName,
  };
}

export function rmWorkspace(ws) {
  try {
    fs.rmSync(ws.ws, { recursive: true, force: true });
  } catch {
    /* tmp 清理失败不致命 */
  }
}

const CLI = path.join(REPO_ROOT, 'bin', 'devin-zh.mjs');

/** 运行 CLI（子进程，端到端含退出码）。返回 {code, stdout, stderr}
 *  传 ws 时把 USERPROFILE 指向工作区内的假 home——隔离真实 %USERPROFILE%\.devin 里的旧扩展状态。 */
export function runCli(args, { ws = null, timeoutMs = 300000 } = {}) {
  const exe = process.execPath;
  const env = { ...process.env, DEVIN_ZH_TEST: '1' };
  if (ws) {
    const fakeHome = path.join(ws.ws, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    env.USERPROFILE = fakeHome;
    env.HOME = fakeHome;
  }
  const out = execFileSync(exe, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  return { code: 0, stdout: String(out), stderr: '' };
}

/** 允许失败版本（捕获非零退出） */
export function tryCli(args, opts = {}) {
  try {
    return runCli(args, opts);
  } catch (e) {
    return { code: e.status ?? -1, stdout: String(e.stdout || ''), stderr: String(e.stderr || e.message) };
  }
}

/** 常用 CLI 参数（指向工作区副本，绝不指向 C:\Devin）。
 *  --skip-mem-check：fixture bundle 只有几 MB，跳过 2 GB 内存门限（真实运行不带此参，门限保持生效） */
export function wsArgs(ws, extra = []) {
  return [
    '--app', ws.appDir,
    '--exe', path.join(ws.appDir, 'DevinFixture.exe'),
    '--updater', path.join(ws.appDir, 'inno_updater_fixture.exe'),
    '--userdata', ws.userdata,
    '--pack', ws.packDir,
    '--dict', ws.dictDir,
    '--builds', ws.builds,
    '--skip-process-check',
    '--skip-mem-check',
    ...extra,
  ];
}

/** 串行执行器：node:test 顶层测试默认并发，集成测试（每个都 spawn 多个子进程、吃内存）
 *  必须串行 —— 同一进程内所有 serialTest 共享一条 promise 链。
 *  兼容 test() 参数形状：serialTest(name, fn) 或 serialTest(name, opts, fn)。 */
const serialChain = { p: Promise.resolve() };
export function serialTest(name, ...rest) {
  const fn = rest.find((x) => typeof x === 'function');
  const opts = rest.find((x) => x && typeof x === 'object') || {};
  return test(name, { timeout: 900000, ...opts }, async (t) => {
    const run = serialChain.p.then(() => fn(t));
    serialChain.p = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  });
}
