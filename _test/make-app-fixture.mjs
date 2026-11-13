#!/usr/bin/env node
// 生成/重建 _test/app-fixture（合成 Devin 安装副本，官方原版态，只读）。
// 用法：node _test/make-app-fixture.mjs [--force]
// fixture 的官方哈希由生成器实测写入 <fixture>/dict/builds.json（officialSource=fixture-clean-install）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixtureMaterials, writeFixture, FIXTURE_DIR } from './tests/helpers/fixture.mjs';

const force = process.argv.includes('--force');
const marker = path.join(FIXTURE_DIR, 'app', 'product.json');
if (fs.existsSync(marker) && !force) {
  console.log(`fixture 已存在（复用）：${FIXTURE_DIR}（--force 重建）`);
  process.exit(0);
}
fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
const mats = buildFixtureMaterials();
fs.mkdirSync(FIXTURE_DIR, { recursive: true });
const info = writeFixture(FIXTURE_DIR, mats);
console.log(`fixture 已生成：${FIXTURE_DIR}`);
console.log(`commit=${info.commit} chunk=${info.chunkName}`);
for (const [k, v] of Object.entries(info.official)) console.log(`  official ${k} = ${v.slice(0, 12)}…`);
