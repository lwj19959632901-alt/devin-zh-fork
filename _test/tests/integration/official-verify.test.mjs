// P1-1：assertOfficialVerified 曾是死代码（只有 import、零调用），patch 走 gate.mjs 的内联
// requireOfficial 段、restore 走自己的内联判断，两处都不看 packUnverified。今天能拦住只是因为
// recordOfficial 顺手把 packUnverified=true 和 officialSource='UNVERIFIED' 绑一起写。
//
// 本测试构造“officialSource 可信（recorded-from-install-dir）但 packUnverified=true”的基线：
//   - patch 必须退出 3（GATE），且 0 写入；
//   - --restore 必须退出 3（GATE）；
//   - 同一基线只把 packUnverified 去掉（false）→ patch 必须成功（正控）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, rmWorkspace, runCli, tryCli, serialTest, wsArgs } from '../helpers/fixture.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const COMMIT = '0122b42e158c7ca62960222fb9725f087cd9544f';
const SESSIONS_REL = 'vs/sessions/sessions.desktop.main.js';

serialTest('P1-1：officialSource 可信但 packUnverified=true → patch / --restore 都退出 3（0 写入）', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('p1-1-packunverified');
  t.after(() => rmWorkspace(ws));

  const builds = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = builds.builds[COMMIT];
  assert.equal(b.officialSource, 'fixture-clean-install', '前提：fixture 基线默认可信');
  b.officialSource = 'recorded-from-install-dir';
  b.packUnverified = true;
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');

  const sessions = path.join(ws.outDir, SESSIONS_REL);
  const before = sha256FileSync(sessions);

  const p = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(p.code, 3, `patch 应退出 3（GATE），实际 ${p.code}\n${p.stderr}`);
  assert.match(p.stderr, /packUnverified=true/, '错误信息必须点名 packUnverified（不是只报 officialSource）');
  assert.equal(sha256FileSync(sessions), before, 'patch 被拒时不得写入受管文件');
  assert.equal(fs.existsSync(ws.manifest), false, 'patch 被拒时不得产出 manifest');

  const r = tryCli([...wsArgs(ws), '--restore'], { ws });
  assert.equal(r.code, 3, `--restore 应退出 3（GATE），实际 ${r.code}\n${r.stderr}`);
  assert.match(r.stderr, /packUnverified=true/, 'restore 也必须看 packUnverified（不能只判 officialSource）');

  // 正控：只去掉 packUnverified → 同样的 officialSource 必须放行（P1-1 的判据是标记，不是猜）
  delete builds.builds[COMMIT].packUnverified;
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');
  const ok = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(ok.code, 0, `去掉 packUnverified 后应成功，实际 ${ok.code}\n${ok.stderr}`);
  const j = JSON.parse(ok.stdout.trim().split('\n').pop());
  assert.equal(j.ok, true);
});

serialTest('P1-6：--record-official 条件不满足时先判后写（旧 --pack 形态不落盘，force 才写 UNVERIFIED）', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('p1-6-record');
  t.after(() => rmWorkspace(ws));
  const before = fs.readFileSync(ws.builds);

  // 老用户按旧帮助第一行跑：只用 --pack <语言包目录>（活体哈希不算独立来源）
  const r = tryCli(
    [...wsArgs(ws), 'patch', '--record-official', '--from-install-dir', ws.appDir],
    { ws },
  );
  assert.equal(r.code, 3, `应退出 3（GATE），实际 ${r.code}\n${r.stderr}`);
  assert.match(r.stderr, /拒绝写入 builds\.json/, '错误信息必须说明“先判后写、原基线不变”');
  assert.deepEqual(fs.readFileSync(ws.builds), before, '条件不满足时 builds.json 必须逐字节不变');

  // 显式确认才允许写入（写入后 CLI 仍返回 GATE，因为 UNVERIFIED 不能用于 patch）
  const r2 = tryCli(
    [...wsArgs(ws), 'patch', '--record-official', '--from-install-dir', ws.appDir, '--force-record-unverified'],
    { ws },
  );
  assert.equal(r2.code, 3, '强制录制 UNVERIFIED 后 CLI 仍返回 GATE');
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  assert.equal(doc.builds[COMMIT].officialSource, 'UNVERIFIED');
  assert.equal(doc.builds[COMMIT].packUnverified, true);
});
