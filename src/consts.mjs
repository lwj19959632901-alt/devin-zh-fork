// 常量与共享契约。任何跨模块的固定串都只在这里定义一次。
// 依据：DESIGN v3 §3.2 / §5.2 / §8.3。
import fs from 'node:fs';

/** 退出码语义（DESIGN v3 §8.3，README 同步） */
export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 2,
  GATE: 3, // 版本未适配 / 官方哈希未核验
  ANCHOR: 4, // 锚点失配 / 旧补丁态 / 旧扩展门禁
  VALIDATE: 5, // 校验失败（词典、acorn、checksum 自洽）
  ENV: 6, // 权限、进程占用、资源不足
});

/** i18n 注入固定 marker：写入前计数 0，写入后 1（P1-4） */
export const MARKER = 'devin-zh-desktop:v1';
export const MARKER_COMMENT = `/*${MARKER}*/`;

/** DOM 层 marker（与 i18n marker 分开计数，互不干扰） */
export const DOM_MARKER = 'devin-zh-desktop:dom:v1';
export const DOM_MARKER_COMMENT = `/*${DOM_MARKER}*/`;

/** 旧扩展标记（用于识别旧补丁态，绝不用于新写入） */
export const LEGACY_MARKERS = Object.freeze([
  '/*devin-zh*/',
  '/*devin-zh-dom*/',
  'devin-zh-i18n',
  '["zh"]={translation',
  'lng:"zh"',
]);

export const ENGINE = 'devin-zh-desktop';
export const ENGINE_VERSION = 1;

/** 受管文件标识 → 相对 <app>/out 的路径（语言包用特殊 rel） */
export const MANAGED = Object.freeze({
  sessions: 'vs/sessions/sessions.desktop.main.js',
  chat: 'vs/workbench/windsurf-chat-client/index.js',
  webapp: null, // 运行时发现（targets.mjs）
  nls: 'nls.messages.json',
  pack: 'language-pack/main.i18n.json', // 逻辑键，实际路径在 <pack>/translations/main.i18n.json
});

/** checksums 白名单：只有这两个文件允许被回写（DESIGN §6.2 模式 A） */
export const CHECKSUM_ALLOWED = Object.freeze([
  'vs/sessions/sessions.desktop.main.js',
  'vs/workbench/windsurf-chat-client/index.js',
]);

/** 引擎目标构建（DESIGN §7.1） */
export const TARGET_BUILD = Object.freeze({
  version: '1.141.2',
  windsurfVersion: '3.14.30833',
  commit: 'a165b2eb0a68542b92a3c89cc68b4700e819a409',
  packVersion: '1.131.0',
  packEngines: '^1.131.0',
  nlsMessageCount: 27547,
});

/** 默认安装位置（2026-11-14 迁移：D 盘为主，C 盘仅作旧位置兜底） */
const _D_ROOT = 'D:\\Devin\\App';
const _C_ROOT = 'C:\\Devin\\App';
const _ROOT = (() => {
  try {
    return fs.existsSync(_D_ROOT + '\\Devin.exe') ? _D_ROOT : _C_ROOT;
  } catch {
    return _D_ROOT;
  }
})();
export const DEFAULT_APP_DIR = _ROOT + '\\resources\\app';
export const DEFAULT_EXE = _ROOT + '\\Devin.exe';
export const DEFAULT_UPDATER = _ROOT + '\\tools\\inno_updater.exe';

/** 受管文件名后缀 */
export const STATE_SUFFIX = '.zh-desktop-state.json';
export const BACKUP_SUFFIX = '.en-backup';
export const LEGACY_STATE_SUFFIX = '.zh-state.json';

/** 暂存目录（同卷，DESIGN §5.6） */
export const STAGE_PREFIX = '.devin-zh-stage-';
export const JOURNAL_NAME = '.devin-zh-journal.json';

/** H1 单实例锁：<app>/out/.devin-zh.lock（O_EXCL 创建，内容含 pid+时间戳） */
export const LOCK_NAME = '.devin-zh.lock';
/**
 * H1 锁龄：**只用于诊断输出**（B6 起不再作为抢锁条件）。
 * 是否回收锁只看 pid 是否存活；存活即拒绝，除非显式 --force-unlock。
 */
export const LOCK_STALE_MS = 6 * 60 * 60 * 1000;

/** H5 --force-unknown 的 ack 文件名（写入 <userdata>/Devin/devin-zh-desktop/） */
export const FORCE_ACK_NAME = 'force-unknown.ack.json';
/** H5 --restore --force-from-backup 的 ack 记录名 */
export const FORCE_RESTORE_ACK_NAME = 'force-restore.ack.json';
/** H3 旧扩展策略写入的留痕记录名（<manifestDir>/legacy-policy.json） */
export const LEGACY_POLICY_RECORD_NAME = 'legacy-policy.json';
/** H3 快捷方式改指状态文件名（install-shortcuts.ps1 写，uninstall 读） */
export const SHORTCUTS_STATE_NAME = 'shortcuts.json';

/** H10 语言偏好：运行时把非 en 归一为 en；原值持久化到独立 key（可恢复） */
export const LANG_KEY = 'devin-language';
export const LANG_BACKUP_KEY = 'devin-language.devin-zh-backup';
export const LANG_RESET_FLAG = '__devinZhLangReset';

/** H4 层状态三态 */
export const LAYER_STATE = Object.freeze({ OK: 'ok', DEGRADED: 'degraded', SKIPPED: 'skipped' });

/** H7 丢弃键清单文件（tools 管线拥有 devin-zh-dropped-keys/v1 时 src 不覆盖） */
export const DROPPED_KEYS_NAME = 'dropped-keys.json';
export const DROPPED_KEYS_SCHEMA = 'devin-zh-dropped-keys/src-v1';

/** 词典层名（可独立回滚） */
export const LAYERS = Object.freeze({
  I18N: 'i18n',
  DOM: 'dom',
  NLS: 'nls',
  PACK: 'pack',
  MT_BATCH1: 'mt-batch1',
  MT_BATCH2: 'mt-batch2',
});

/** 正式词典命名（本仓）与新译线可能采用的别名（容忍缺文件） */
export const DICT_FILES = Object.freeze({
  webappDict: 'webapp.translation.json',
  reviewDict: 'webapp.review.json',
  nlsDevin: 'nls.devin.json',
  nlsPack: 'nls.pack-fill.json',
  domDict: 'dom.json',
  langpackMerge: 'langpack.merge.json',
  overrides: 'nls.overrides.json',
  builds: 'builds.json',
  report: 'report.json',
  pluralReport: 'plural-report.json',
  termLint: 'term-lint.json',
  memBaseline: 'mem-baseline.json',
  manifest: 'dict-manifest.json',
  history: 'history',
});

/** fill 文件别名：译线产物优先，DESIGN 命名为回退 */
export const FILL_ALIASES = Object.freeze({
  translation: ['zh.fill.translation.json', 'webapp.fill.json', 'langpack.fill.batch1.json'],
  review: ['zh.fill.review.json', 'webapp.review.fill.json'],
  langpack: ['langpack.fill.json', 'langpack.fill.batch1.json'],
  langpackBatch2: ['langpack.fill.batch2.json'],
});
