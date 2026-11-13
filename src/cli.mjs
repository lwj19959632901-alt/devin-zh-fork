#!/usr/bin/env node
// T01：CLI 入口 —— 参数解析、帮助、退出码、--dry-run、日志。
// 退出码：0 成功 / 2 用法错误 / 3 版本未适配或官方哈希未核验 / 4 锚点失配或旧补丁态
//         / 5 校验失败 / 6 权限、进程占用或资源不足（DESIGN §8.3；README 同步）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from './log.mjs';
import { EXIT } from './consts.mjs';
import { PatchError, usageError } from './errors.mjs';
import { resolvePaths, REPO_ROOT } from './paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const HELP = `Devin Desktop 汉化补丁器（devin-zh-desktop）

用法：
  node src/cli.mjs patch [options]                 应用补丁（幂等）
  node src/cli.mjs --restore [--dry-run]           还原官方原版（要求官方哈希已核验）
  node src/cli.mjs --verify                       全量对账（manifest/marker/12 checksums/pack/机翻层）
  node src/cli.mjs patch --record-official --from-install-dir <干净安装目录> [--pack-vsix <file>]
                                                  从干净安装记录 5 条官方哈希（先判后写：条件不满足则不动基线）
      --record-official --pack-vsix <file>        语言包哈希取自官方 VSIX 原件（最独立，推荐）
      --record-official --pack-sha <sha256>       语言包哈希与 builds.official.json 交叉核对后才接受
                                                  两者都缺（含旧形态 --pack <语言包目录>）→ 拒绝落盘
      --force-record-unverified                   显式确认：条件不满足也写入 UNVERIFIED 基线
                                                  （patch/--restore 会继续拒绝）
  node src/cli.mjs dict-dom [--dry-run]           只重建 dict/dom.json + report.json 的 dom 节 + manifest 指纹
                                                  不动 webapp/nls 等其它产物（B4）
  node src/cli.mjs --rollback-dict --layer mt-batch1|mt-batch2
                                                  禁用某机翻层 → 还原 → 重打（其它层不受影响）
  node src/cli.mjs dict [--mt-batch2]             离线构建词库（L2/L3/L1/L4 + 校验报告）
  node src/cli.mjs detect                         启动检测器（OTA 后提示，不改文件）
  node src/cli.mjs --help                         本帮助

通用选项：
  --app <dir>                 安装目录（默认 C:\\Devin\\App\\resources\\app）
  --exe <path>                Devin.exe（默认 C:\\Devin\\App\\Devin.exe）
  --updater <path>            inno_updater.exe
  --userdata <dir>            用户数据目录（默认 %APPDATA%\\Devin）
  --pack <dir>                语言包扩展目录（默认自动发现；仅定位活体语言包，不构成官方来源）
  --dict <dir>                词库目录（默认 <repo>/dict）
  --builds <file>             门禁表（默认 <dict>/builds.json）
  --dry-run                   只解析/暂存/acorn 校验，不写目标
  --json                      结构化日志（stderr，单行 JSON）
  --log-file <file>           日志落盘（JSONL）
  --quiet / --verbose         日志级别
  --verify-after              打完后自动跑 --verify
  --skip-process-check        跳过 Devin/inno_updater 进程检查（仅测试用）
  --skip-mem-check            跳过 2 GB 内存门限（仅测试用；真实 54MB bundle 场景保持生效）
  --no-acorn                  跳过 acorn 语法门禁（不建议）
  --no-dom                    关闭 L4 DOM 层
  --no-nls                    关闭 L1 NLS 层（只打 i18next）
  --no-term-normalize         关闭术语归一（会话/智能体/仓库…）
  --mt-batch2                 构建/注入第二批机翻（可选）

门禁绕过（谨慎）：
  --force-unknown             允许“构建未适配/官方哈希未核验”继续。H5 可逆：实跑前必须
                              先落全部受管文件的 .en-backup 并写 ack（force-unknown.ack.json），
                              否则拒绝；建议先 --dry-run 跑通锚点
  --restore --force-from-backup
                              H5 显式确认分支：官方哈希未核验时，从 .en-backup 还原
                              （自洽校验仍全量执行，但不保证为官方原件），写 ack 并输出恢复步骤
  --force-partial             允许某 bundle 锚点 0 命中时跳过（报告与 manifest 列出未汉化文件，
                              layers.i18n 记为 degraded）
  --force-with-old-extension  保留旧扩展：强制写 autoApply=false/paused=true 并读回验证
                              （写操作留痕到 manifestDir/legacy-policy.json，H3）

单实例锁（H1）：patch / --restore / --rollback-dict 持有 <app>/out/.devin-zh.lock
（O_EXCL 创建，含 pid+时间戳）；锁属主进程**存活即拒绝**（退出码 6），只有 pid 已死才回收。
--force-unlock：显式删除“存活 pid”的锁——先打印 pid/命令/启动时间，并写 ack 留痕后才删。

语言偏好（H10）：注入层会把 localStorage['devin-language'] 的非 en 值归一为 en，
原值持久化到 localStorage['devin-language.devin-zh-backup']（仅首次）；--restore 输出恢复步骤。

退出码：0 成功 / 2 用法 / 3 版本或官方哈希 / 4 锚点或旧补丁态 / 5 校验 / 6 环境
`;

function parseArgs(argv) {
  const out = { _: [], opts: {} };
  const takesValue = new Set([
    '--app',
    '--exe',
    '--updater',
    '--userdata',
    '--pack',
    '--dict',
    '--builds',
    '--log-file',
    '--from-install-dir',
    '--layer',
    '--fill-translation',
    '--fill-review',
    '--fill-langpack',
    '--fill-langpack-batch2',
    '--pack-vsix',
    '--pack-sha',
  ]);
  const booleans = new Set([
    '--dry-run',
    '--json',
    '--quiet',
    '--verbose',
    '--verify-after',
    '--skip-process-check',
    '--skip-mem-check',
    '--no-acorn',
    '--no-dom',
    '--no-nls',
    '--no-term-normalize',
    '--mt-batch2',
    '--force-unknown',
    '--force-partial',
    '--force-with-old-extension',
    '--force-from-backup',
    '--force-unlock',
    '--record-official',
    '--force-record-unverified',
    '--restore',
    '--verify',
    '--rollback-dict',
    '--launch',
    '--no-launch',
    '--help',
    '-h',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('-')) {
      out._.push(a);
      continue;
    }
    if (a === '-h') {
      out.opts.help = true;
      continue;
    }
    if (takesValue.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw usageError(`参数 ${a} 需要值`);
      out.opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      continue;
    }
    if (booleans.has(a)) {
      out.opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true;
      continue;
    }
    throw usageError(`未知参数：${a}（--help 查看用法）`);
  }
  return out;
}

function normalizeOpts(raw) {
  return {
    app: raw.app,
    exe: raw.exe,
    updater: raw.updater,
    userdata: raw.userdata,
    pack: raw.pack,
    dict: raw.dict,
    builds: raw.builds,
    dryRun: !!raw.dryRun,
    json: !!raw.json,
    logFile: raw.logFile,
    level: raw.verbose ? 'debug' : raw.quiet ? 'warn' : 'info',
    verifyAfter: !!raw.verifyAfter,
    skipProcessCheck: !!raw.skipProcessCheck,
    skipMemCheck: !!raw.skipMemCheck,
    acorn: !raw.noAcorn,
    domLayer: !raw.noDom,
    nlsLayer: !raw.noNls,
    termNormalize: !raw.noTermNormalize,
    mtBatch2: !!raw.mtBatch2,
    forceUnknown: !!raw.forceUnknown,
    forcePartial: !!raw.forcePartial,
    forceWithOldExtension: !!raw.forceWithOldExtension,
    forceFromBackup: !!raw.forceFromBackup,
    forceUnlock: !!raw.forceUnlock,
    recordOfficial: !!raw.recordOfficial,
    forceRecordUnverified: !!raw.forceRecordUnverified,
    fromInstallDir: raw.fromInstallDir,
    packVsix: raw.packVsix,
    packSha: raw.packSha,
    launch: !!raw.launch,
    noLaunch: !!raw.noLaunch,
    layer: raw.layer,
    fillTranslation: raw.fillTranslation,
    fillReview: raw.fillReview,
    fillLangpack: raw.fillLangpack,
    fillLangpackBatch2: raw.fillLangpackBatch2,
  };
}

async function main(argv) {
  const { _, opts: rawOpts } = parseArgs(argv);
  if (rawOpts.help || rawOpts.h || argv.length === 0) {
    process.stdout.write(HELP);
    return EXIT.OK;
  }
  const opts = normalizeOpts(rawOpts);
  const log = createLogger({ level: opts.level, json: opts.json, logFile: opts.logFile });

  // B4：B4 的 dom 重建只碰 dict 产物，不需要安装目录（也不读 C:\Devin），因此在 resolvePaths 之前路由
  if (_.includes('dict-dom') || _.includes('build-dom')) {
    const { rebuildDomArtifacts, MIN_DOM_KEPT } = await import('./dict-dom-rebuild.mjs');
    const r = await rebuildDomArtifacts({ repoRoot: REPO_ROOT, dictDir: opts.dict || path.join(REPO_ROOT, 'dict'), log, dryRun: opts.dryRun });
    log?.out?.(
      r.dryRun
        ? `dom 重建计划（dry-run，未写入）：union=${r.report.union} kept=${r.report.kept}（下限 ${MIN_DOM_KEPT}） templates=${r.report.templates}`
        : `dom 重建完成：union=${r.report.union} kept=${r.report.kept}（下限 ${MIN_DOM_KEPT}） templates=${r.report.templates}（${r.files.join(', ')}）`,
    );
    return EXIT.OK;
  }

  const paths = resolvePaths(opts);

  /** H1：patch / --restore / --rollback-dict 三个写入口统一持单实例锁（O_EXCL，pid+时间戳） */
  const withLock = async (command, fn) => {
    const { acquireLock, lockPathOf } = await import('./lock.mjs');
    const lock = acquireLock({
      lockPath: lockPathOf(paths),
      command,
      log,
      forceUnlock: !!opts.forceUnlock,
      manifestDir: paths.manifestDir,
    });
    try {
      return await fn();
    } finally {
      try {
        lock.release();
      } catch {
        /* 释放失败不掩盖主结果 */
      }
    }
  };

  // ---- 模式路由 ----
  if (rawOpts.verify || _.includes('verify')) {
    const { verifyAll } = await import('./verify.mjs');
    const r = await verifyAll({ paths, log });
    return r.exitCode;
  }

  if (rawOpts.restore || _.includes('restore')) {
    const { restore, languagePrefRecoverySteps } = await import('./restore.mjs');
    const r = await withLock('restore', () => restore({ paths, log, opts }));
    log?.out?.(`还原${r.dryRun ? '计划' : '完成'}：${r.restored.length} 个文件${r.from === 'en-backup-unverified' ? '（来源：.en-backup，官方哈希未核验——H5 显式确认分支）' : ''}`);
    return EXIT.OK;
  }

  if (rawOpts.rollbackDict || _.includes('rollback-dict')) {
    const { rollbackDictLayer } = await import('./patch.mjs');
    const r = await withLock('rollback-dict', () => rollbackDictLayer({ paths, log, opts }));
    log?.out?.(`已回滚机翻层 ${r.layer} 并重打：changed=${r.changed}`);
    return EXIT.OK;
  }

  if (_.includes('detect')) {
    const { detect } = await import('./startup-detector.mjs');
    const r = detect({ paths, log });
    return r.code;
  }

  if (_.includes('dict') || _.includes('build-dict')) {
    const { buildAllDicts } = await import('./dict-build.mjs');
    const r = await buildAllDicts({ paths, log, opts });
    log?.out?.(`词库构建完成：${r.files.join(', ')}`);
    return EXIT.OK;
  }

  const isPatch = _.includes('patch') || _.length === 0 || (rawOpts.recordOfficial && !_.length);
  if (isPatch) {
    if (opts.recordOfficial) {
      if (!opts.fromInstallDir) throw usageError('--record-official 需要 --from-install-dir <干净安装目录>');
      const { recordOfficial } = await import('./builds.mjs');
      const r = await recordOfficial({
        paths,
        fromDir: opts.fromInstallDir,
        packMain: paths.packMain,
        packVsix: opts.packVsix,
        packSha: opts.packSha,
        forceRecordUnverified: opts.forceRecordUnverified,
        log,
      });
      log?.out?.(`已记录官方哈希（officialSource=${r.officialSource}，packSource=${r.packSource?.kind || '?'}${r.packUnverified ? '，packUnverified=true' : ''}）`);
      if (r.officialSource === 'UNVERIFIED') {
        log?.warn?.('干净安装自检未全绿，officialSource 仍为 UNVERIFIED；patch/--restore 会继续拒绝');
        return EXIT.GATE;
      }
      return EXIT.OK;
    }

    const { runPatch } = await import('./patch.mjs');
    if (opts.launch && !opts.noLaunch) {
      const { launchFlow } = await import('./launch.mjs');
      const r = await withLock('patch', () => launchFlow({ paths, log, opts, runPatchFn: runPatch }));
      if (r.patchError) {
        if (r.patchError.code === EXIT.ENV) log?.out?.('补丁被拒绝（环境/占用）：已按原样启动 Devin，不阻塞用户');
        return EXIT.OK;
      }
      return EXIT.OK;
    }
    const r = await withLock('patch', () => runPatch({ paths, log, opts }));
    if (opts.json) {
      process.stdout.write(
        JSON.stringify({ ok: true, changed: r.changed, dictHash: r.dictHash || null, dryRun: !!r.dryRun, degraded: r.degraded || [], skippedBundles: r.skippedBundles || [] }) + '\n',
      );
    } else {
      log?.out?.(r.dryRun ? 'dry-run 完成（未写入目标）' : r.idempotent ? '无变化（changed=0）' : `补丁完成：changed=${r.changed}`);
      if (r.degraded?.length) log?.out?.(`⚠ 层状态：${Object.entries(r.layerStates || {}).map(([k, v]) => `${k}=${v}`).join(' ')}；degraded=${JSON.stringify(r.degraded)}（详见 manifest）`);
      if (r.skippedBundles?.length) log?.out?.(`⚠ 未汉化文件（--force-partial 跳过）：${r.skippedBundles.map((b) => b.rel).join(', ')}`);
    }
    return EXIT.OK;
  }

  throw usageError(`未知命令：${_.join(' ')}（--help 查看用法）`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      const code = err instanceof PatchError ? err.code : EXIT.VALIDATE;
      const logger = createLogger({ level: 'info' });
      logger.error(err.message || String(err), err.detail ? { detail: err.detail } : undefined);
      if (!(err instanceof PatchError)) {
        logger.error('未预期错误', { stack: (err.stack || '').split('\n').slice(0, 6).join(' | ') });
      }
      process.exit(code);
    });
}

export { main, parseArgs, normalizeOpts, HELP };
