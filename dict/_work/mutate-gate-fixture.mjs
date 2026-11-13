// 合成 fixture 的状态切换器（只为验证 gate-check 的 patched/divergent 分支）
// 用法：node mutate-gate-fixture.mjs marker|clean|nls-drift
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '{{LOCAL_PATH}}';
const SESSIONS = path.join(ROOT, 'app/out/vs/sessions/sessions.desktop.main.js');
const NLS = path.join(ROOT, 'app/out/nls.messages.json');
const CLEAN = '/*fake sessions*/var a=1;\n';

const mode = process.argv[2];
if (mode === 'marker') fs.writeFileSync(SESSIONS, `/*devin-zh-desktop:v1*/var a=1;\n`);
else if (mode === 'clean') {
  fs.writeFileSync(SESSIONS, CLEAN);
  fs.writeFileSync(NLS, JSON.stringify(['Hello', 'World']));
} else if (mode === 'nls-drift') {
  fs.writeFileSync(SESSIONS, CLEAN);
  fs.writeFileSync(NLS, JSON.stringify(['Hello', 'World', 'extra']));
} else {
  console.error('mode: marker|clean|nls-drift');
  process.exit(2);
}
console.log('mutated:', mode);
