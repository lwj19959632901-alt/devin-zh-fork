// 生成 behavior-check 的合成「已打补丁」bundle（只写 dict/_work，不碰 C:/Devin）
import fs from 'node:fs';
import path from 'node:path';
import { buildDomRuntime } from '../../src/inject.mjs';

const outDir = path.resolve('dict/_work/behavior-fixture');
fs.mkdirSync(outDir, { recursive: true });

const enTrans = {
  demo: {
    hello: 'Hello',
    brand: 'Devin session',
    greet: 'Hello {{name}}',
    count: '{0} items',
    bold: 'Click <b>here</b>',
    file: '&&File',
    pct: '%s done',
    settings: 'Settings',
  },
  second: { save: 'Save', open: 'Open {0}' },
};
const enReview = { reviewDemo: { approve: 'Approve', reject: 'Reject' } };
const zhTrans = {
  demo: {
    hello: '你好',
    brand: 'Devin 会话',
    greet: '你好 {{name}}',
    count: '{0} 项',
    bold: '点击 <b>这里</b>',
    file: '文件(&F)',
    pct: '%s 已完成',
    settings: '设置',
  },
  second: { save: '保存', open: '打开 {0}' },
};
const payload = { translation: zhTrans, review: { reviewDemo: { approve: '批准', reject: '拒绝' } } };
const dom = buildDomRuntime({ Hello: '你好', Settings: '设置', 'Open {0}': '打开 {0}', Save: '保存' });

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
console.log(JSON.stringify({ file: path.join(outDir, 'patched.js'), bytes: src.length, dom: dom.stats }));
