// 生成 gate-check 的合成安装目录（只在 dict/_work 下写，不碰 C:/Devin）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT = '{{LOCAL_PATH}}';
fs.rmSync(ROOT, { recursive: true, force: true });
const app = path.join(ROOT, 'app');
const files = {
  'out/vs/sessions/sessions.desktop.main.js': '/*fake sessions*/var a=1;\n',
  'out/vs/workbench/windsurf-chat-client/index.js': '/*fake chat*/var b=2;\n',
  'out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-TEST.js': 'export const x=3;\n',
  'out/nls.messages.json': JSON.stringify(['Hello','World']),
};
for (const [rel, body] of Object.entries(files)) {
  const f = path.join(app, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body);
}
const b64 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('base64').replace(/=+$/, '');
const pj = {
  nameShort: 'DevinFake', version: '1.141.2', windsurfVersion: '3.12.59', commit: 'fixturecommit',
  date: '2026-11-13T00:00:00Z',
  checksums: {
    'vs/sessions/sessions.desktop.main.js': b64(path.join(app, 'out/vs/sessions/sessions.desktop.main.js')),
    'vs/workbench/windsurf-chat-client/index.js': b64(path.join(app, 'out/vs/workbench/windsurf-chat-client/index.js')),
  },
};
fs.writeFileSync(path.join(app, 'product.json'), JSON.stringify(pj, null, '\t'));
const pack = path.join(ROOT, 'extensions/language-pack-zh-hans-1.131.0-universal/translations/main.i18n.json');
fs.mkdirSync(path.dirname(pack), { recursive: true });
fs.writeFileSync(pack, JSON.stringify({ version: '1.0.0', contents: {} }));
console.log('fixture ready:', ROOT);
