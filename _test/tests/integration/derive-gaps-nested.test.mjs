// E2：derive-gaps 对嵌套命名空间递归展开（端到端，合成 app 目录，不碰真实安装）。
// 断言：嵌套叶子进入 gaps、键形如 `a~>b~>c`、4 层深度保留、扁平键原样、enKeys 计数含嵌套。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deriveGaps } from '../../../tools/derive-gaps.mjs';

function makeSyntheticApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-derive-'));
  const appDir = path.join(root, 'app');
  const outDir = path.join(appDir, 'out');
  const sessDir = path.join(outDir, 'vs', 'sessions');
  const packDir = path.join(root, 'extensions', 'ms-ceintl.vscode-language-pack-zh-hans-1.0.0');
  for (const d of [sessDir, packDir, path.join(packDir, 'translations'), path.join(root, 'dict')]) fs.mkdirSync(d, { recursive: true });

  const translation = {
    zzFlat: { plainKey: 'Plain flat text', dotted: 'Dotted key text' },
    zzNested: {
      migrate: { bannerBody: 'Nested banner body', button: 'Migrate all button' },
      detail: { loadError: 'Nested load error' },
      deep: { a: { b: 'Four level leaf' } },
    },
  };
  const review = {
    zzReviewFlat: { r1: 'Review flat text' },
    zzReviewNested: { panel: { title: 'Review nested title' } },
  };
  const bundle =
    `const a=JSON.parse(\`${JSON.stringify(translation)}\`);\n` +
    `const b=JSON.parse(\`${JSON.stringify(review)}\`);\n` +
    `export{a,b};\n`;
  fs.writeFileSync(path.join(sessDir, 'sessions.desktop.main.js'), bundle);
  fs.writeFileSync(
    path.join(appDir, 'product.json'),
    JSON.stringify({ name: 'synthetic', version: '0.0.1', commit: 'deadbeef', windsurfVersion: '0.0.1' }, null, 2),
  );
  fs.writeFileSync(path.join(outDir, 'nls.keys.json'), JSON.stringify([['mod/one', ['k1']]]));
  fs.writeFileSync(path.join(outDir, 'nls.messages.json'), JSON.stringify(['Hello']));
  fs.writeFileSync(
    path.join(packDir, 'translations', 'main.i18n.json'),
    JSON.stringify({ contents: {}, version: '1.0.0', '': ['----', 'x'] }),
  );
  return { root, appDir, dictDir: path.join(root, 'dict') };
}

test('E2：嵌套 ns 的叶子进入 gaps（键用 ~>，4 层保留，扁平键原样）', async () => {
  const { appDir, dictDir } = makeSyntheticApp();
  const res = await deriveGaps({ app: appDir, dict: dictDir, quiet: true });
  const doc = res.doc;

  // enKeys：zzFlat 2 + zzNested 4 + zzReviewFlat 1 + zzReviewNested 1 = 8 个字符串叶子
  assert.equal(doc.translation.enKeys, 6, `translation enKeys 应含嵌套叶子，实际 ${doc.translation.enKeys}`);
  assert.equal(doc.review.enKeys, 2, `review enKeys 应含嵌套叶子，实际 ${doc.review.enKeys}`);

  const nestedEntries = doc.translation.entries.filter((e) => e.module === 'zzNested');
  const keys = nestedEntries.map((e) => e.key).sort();
  assert.deepEqual(keys, ['deep~>a~>b', 'detail~>loadError', 'migrate~>bannerBody', 'migrate~>button']);
  assert.ok(nestedEntries.every((e) => !e.key.includes('.')), '不得用点号做嵌套分隔符');

  const flatKeys = doc.translation.entries.filter((e) => e.module === 'zzFlat').map((e) => e.key).sort();
  assert.deepEqual(flatKeys, ['dotted', 'plainKey'], '扁平键保持原样');

  const revKeys = doc.review.entries.filter((e) => e.module === 'zzReviewNested').map((e) => e.key);
  assert.deepEqual(revKeys, ['panel~>title']);

  // gaps.json 落盘内容与返回值一致
  const onDisk = JSON.parse(fs.readFileSync(path.join(dictDir, 'gaps.json'), 'utf8'));
  assert.equal(onDisk.translation.gap, doc.translation.gap);
  assert.ok(onDisk.translation.entries.some((e) => e.key === 'deep~>a~>b'));
});
