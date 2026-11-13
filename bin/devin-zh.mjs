#!/usr/bin/env node
// bin/devin-zh.mjs —— 统一入口（转发到 src/cli.mjs）。
// 用法与 src/cli.mjs 完全一致：node bin/devin-zh.mjs patch|patch --launch|--restore|--verify|...
// 说明：workflow/文档以本入口为准（DESIGN T16/T19）。
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, '..', 'src', 'cli.mjs');

const { main } = await import(pathToFileURL(cliPath).href);
main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`devin-zh: ${err.message || String(err)}\n`);
    process.exit(err.code || 5);
  });
