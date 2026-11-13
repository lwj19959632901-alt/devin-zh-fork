// 生成 350 命名空间规模的 behavior-check 合成 bundle（只写 dict/_work）
import fs from 'node:fs';
import path from 'node:path';
import { buildDomRuntime } from '../../src/inject.mjs';

const outDir = path.resolve('dict/_work/behavior-fixture-full');
fs.mkdirSync(outDir, { recursive: true });

const enTrans = {};
const zhTrans = {};
for (let i = 0; i < 350; i++) {
  const ns = `ns${String(i).padStart(3, '0')}`;
  enTrans[ns] = { hello: 'Hello', greet: 'Hello {{name}}', count: '{0} items' };
  zhTrans[ns] = { hello: '你好', greet: '你好 {{name}}', count: '{0} 项' };
}
if (process.env.DROP_NS) delete zhTrans[process.env.DROP_NS];
if (process.env.BREAK_PLACEHOLDER) for (const ns of Object.keys(zhTrans)) zhTrans[ns].greet = '你好';
const enReview = { reviewDemo: { approve: 'Approve' } };
const payload = { translation: zhTrans, review: { reviewDemo: { approve: '批准' } } };
const domEntries = {};
for (let i = 0; i < 20; i++) domEntries[`Action ${i}`] = `操作 ${i}`;
const dom = buildDomRuntime(domEntries);
const src =
  'const tPo=JSON.parse(`' +
  JSON.stringify(enTrans) +
  '`);\nconst iPo=JSON.parse(`' +
  JSON.stringify(enReview) +
  '`);\n' +
  'resources:/*devin-zh-desktop:v1*/(r=>{try{}catch(e){}const P=' +
  JSON.stringify(payload) +
  ';for(const L in P){}return r;})(res),' +
  dom.code +
  '\n';
fs.writeFileSync(path.join(outDir, 'patched.js'), src);
console.log(JSON.stringify({ file: path.join(outDir, 'patched.js'), bytes: src.length, namespaces: 350, dom: dom.stats }));
