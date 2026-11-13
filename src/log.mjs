// 日志：单入口，支持 --json 结构化输出与文件落盘。不依赖第三方。
import fs from 'node:fs';

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

export function createLogger(opts = {}) {
  const level = LEVELS[opts.level] ?? LEVELS.info;
  const json = !!opts.json;
  const logFile = opts.logFile || null;
  const records = [];

  function emit(kind, msg, extra) {
    const rec = {
      t: new Date().toISOString(),
      kind,
      msg: String(msg),
      ...(extra && typeof extra === 'object' ? { data: extra } : {}),
    };
    records.push(rec);
    if (logFile) {
      try {
        fs.appendFileSync(logFile, JSON.stringify(rec) + '\n', 'utf8');
      } catch {
        /* 日志失败不得影响主流程 */
      }
    }
    const rank = LEVELS[kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : kind === 'debug' ? 'debug' : 'info'];
    if (rank > level) return;
    if (json) {
      process.stderr.write(JSON.stringify(rec) + '\n');
      return;
    }
    const prefix = kind === 'error' ? '[ERR ]' : kind === 'warn' ? '[WARN]' : kind === 'debug' ? '[DBG ]' : '[INFO]';
    const tail = extra && typeof extra === 'object' ? ' ' + JSON.stringify(extra) : '';
    (kind === 'error' ? process.stderr : process.stdout).write(`${prefix} ${msg}${tail}\n`);
  }

  return {
    level,
    json,
    error: (m, e) => emit('error', m, e),
    warn: (m, e) => emit('warn', m, e),
    info: (m, e) => emit('info', m, e),
    debug: (m, e) => emit('debug', m, e),
    /** 面向用户的表格/摘要（stdout，不进 JSON 记录） */
    out: (m) => {
      if (json) process.stderr.write(String(m) + '\n');
      else process.stdout.write(String(m) + '\n');
    },
    records: () => records.slice(),
  };
}
