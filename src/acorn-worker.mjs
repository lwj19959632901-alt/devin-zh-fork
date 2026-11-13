// acorn 语法门禁子进程：只在独立进程里 parse（--max-old-space-size=4096），不执行被解析代码。
// 用法：node --max-old-space-size=4096 acorn-worker.mjs <file> [--module|--script]
// 输出：单行 JSON {ok, error, ms, file}
import fs from 'node:fs';
import { parse } from './vendor/acorn/acorn.mjs';

const file = process.argv[2];
const mode = process.argv.includes('--script') ? 'script' : 'module';
const t0 = Date.now();

function done(obj) {
  process.stdout.write(JSON.stringify({ file, ms: Date.now() - t0, ...obj }) + '\n');
}

try {
  if (!file || !fs.existsSync(file)) {
    done({ ok: false, error: 'file-not-found' });
    process.exit(2);
  }
  const code = fs.readFileSync(file, 'utf8');
  parse(code, {
    ecmaVersion: 'latest',
    sourceType: mode,
    allowHashBang: true,
    allowReturnOutsideFunction: false,
    allowAwaitOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowImportExportEverywhere: mode === 'module',
  });
  done({ ok: true, bytes: Buffer.byteLength(code), heapUsed: process.memoryUsage().heapUsed });
  process.exit(0);
} catch (e) {
  done({ ok: false, error: e.message, pos: e.pos ?? null, loc: e.loc ?? null });
  process.exit(5);
}
