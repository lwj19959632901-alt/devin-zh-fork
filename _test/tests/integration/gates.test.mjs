// 门禁与逃生阀集成：版本门禁 fail-closed（A8）、旧扩展硬门禁（P1-1）、--force-partial（§3.6）、
// H1 锁（CLI 面）、H5 --force-unknown 可逆 / --restore --force-from-backup、--rollback-dict（A18）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeWorkspace, rmWorkspace, runCli, tryCli, serialTest, wsArgs, FIXTURE_DIR, REPO_ROOT } from '../helpers/fixture.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const COMMIT = 'a165b2eb0a68542b92a3c89cc68b4700e819a409';
const CHUNK = 'entry-host-editor-mode-menu-Fixture1.js';
const CHUNK_REL = `vs/workbench/devin-webapp-host/assets/${CHUNK}`;
const SESSIONS_REL = 'vs/sessions/sessions.desktop.main.js';

serialTest('A8 版本门禁：篡改 product.commit → 退出码 3、0 写入', { timeout: 600000 }, async (t) => {
  const ws = makeWorkspace('gate');
  t.after(() => rmWorkspace(ws));
  const pjPath = path.join(ws.appDir, 'product.json');
  const before = fs.readFileSync(pjPath, 'utf8');
  const sessionsBefore = sha256FileSync(path.join(ws.outDir, SESSIONS_REL));
  const pj = JSON.parse(before);
  pj.commit = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  fs.writeFileSync(pjPath, JSON.stringify(pj, null, '\t') + '\n');
  const r = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(r.code, 3, `应退出 3（版本未适配），实际 ${r.code}`);
  assert.match(r.stderr, /Devin 构建未适配/);
  assert.match(r.stderr, /product\.commit/);
  assert.equal(fs.readFileSync(pjPath, 'utf8'), JSON.stringify(pj, null, '\t') + '\n', 'product.json 不应被改动');
  assert.equal(sha256FileSync(path.join(ws.outDir, SESSIONS_REL)), sessionsBefore, '受管文件 0 写入');
  assert.equal(fs.existsSync(ws.manifest), false, '不应产出 manifest');
});

serialTest('P1-1 旧扩展硬门禁：存在即拒绝；--force-with-old-extension 需写策略并读回验证 + H3 留痕', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('oldext');
  t.after(() => rmWorkspace(ws));
  fs.mkdirSync(path.join(ws.userdata, 'extensions', 'n1n3vasthr33h.devin-zh-1.0.0'), { recursive: true });
  const r1 = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(r1.code, 4, `旧扩展存在应拒绝（4），实际 ${r1.code}`);
  assert.match(r1.stderr, /旧汉化扩展/);
  assert.equal(fs.existsSync(ws.manifest), false);

  const r2 = runCli([...wsArgs(ws), 'patch', '--force-with-old-extension'], { ws });
  assert.equal(r2.code, 0);
  const policy = JSON.parse(fs.readFileSync(path.join(ws.userdata, 'devin-zh.json'), 'utf8'));
  assert.equal(policy.autoApply, false);
  assert.equal(policy.paused, true);
  const recordPath = path.join(ws.userdata, 'devin-zh-desktop', 'legacy-policy.json');
  assert.equal(fs.existsSync(recordPath), true, 'H3：策略写入必须留痕');
  const manifest = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.ok(manifest.writes.legacyPolicy && manifest.writes.legacyPolicy.file.endsWith('devin-zh.json'));
});

serialTest('--force-partial：锚点 0 命中的 bundle 可跳过并列出未汉化文件（§3.6）；缺旗即拒绝', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('partial');
  t.after(() => rmWorkspace(ws));
  // 变体：破坏 webapp chunk 的锚点 + 从门禁表移除其指纹（模拟“构建变化导致锚点漂移”）
  const chunkPath = path.join(ws.outDir, CHUNK_REL);
  const broken = fs.readFileSync(chunkPath, 'utf8').replace('.init({resources:n,', '.init({resources:n ,');
  fs.writeFileSync(chunkPath, broken);
  const builds = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  delete builds.builds[COMMIT].files[`out/${CHUNK_REL}`]; // files 的键带 out/ 前缀
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');

  const sessionsBefore = sha256FileSync(path.join(ws.outDir, SESSIONS_REL));
  const r1 = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(r1.code, 4, '缺 --force-partial：0 命中必须中止（4）');
  assert.equal(sha256FileSync(path.join(ws.outDir, SESSIONS_REL)), sessionsBefore, '0 写入');

  const r2 = runCli([...wsArgs(ws), 'patch', '--json', '--force-partial'], { ws });
  assert.equal(r2.code, 0);
  const j2 = JSON.parse(r2.stdout.trim().split('\n').pop());
  assert.equal(j2.skippedBundles.length, 1, '应记录跳过的 bundle');
  assert.match(j2.skippedBundles[0].rel, /webapp/i);
  assert.equal(j2.degraded.some((d) => d.layer === 'i18n'), true, 'i18n 层应记为 degraded');
  const manifest = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.equal(manifest.layers.i18n, 'degraded');
  assert.equal(manifest.layers.nls, 'ok');
  assert.ok(manifest.skippedBundles.length === 1, 'manifest 列出未汉化文件');
  // sessions/chat/nls/pack 已打（webapp 除外）
  const { countOccurrences } = await import('../../../src/fsx.mjs');
  assert.equal(await countOccurrences(path.join(ws.outDir, SESSIONS_REL), '/*devin-zh-desktop:v1*/'), 1);
  // verify 报 degraded 层（H4：--verify 读三态）
  const v = tryCli([...wsArgs(ws), '--verify'], { ws });
  assert.equal(v.code, 5, 'verify 应 FAIL（degraded 层）');
  assert.match(v.stdout, /layer i18n 状态 = degraded/);
});

serialTest('H1 锁：持有锁（存活 pid）→ patch 退出 6；孤儿锁（死 pid）→ 回收后成功', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('lock');
  t.after(() => rmWorkspace(ws));
  const lockPath = path.join(ws.outDir, '.devin-zh.lock');
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},8000)'], { windowsHide: true, stdio: 'ignore' });
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: child.pid, command: 'patch', startedAt: new Date().toISOString() }));
    const r1 = tryCli([...wsArgs(ws), 'patch'], { ws });
    assert.equal(r1.code, 6, '存活持锁者 → 6');
    assert.match(r1.stderr, /另一个补丁器实例/);
  } finally {
    child.kill();
  }
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 3999999, command: 'patch', startedAt: new Date().toISOString() }));
  const r2 = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(r2.code, 0);
  assert.equal(fs.existsSync(lockPath), false, '成功后锁应释放');
});

serialTest('H5 逃生阀可逆：--force-unknown 先落完整备份 + ack；--restore 拒绝 / --force-from-backup 显式确认', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('h5');
  t.after(() => rmWorkspace(ws));
  // 变体：officialSource=UNVERIFIED（official 值仍在）
  const builds = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  builds.builds[COMMIT].officialSource = 'UNVERIFIED';
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');

  const r1 = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(r1.code, 3, '官方哈希未核验：默认拒绝（3）');
  const dry = runCli([...wsArgs(ws), 'patch', '--dry-run', '--force-unknown'], { ws });
  assert.equal(dry.code, 0, 'dry-run + force-unknown 可跑通锚点');

  const r2 = runCli([...wsArgs(ws), 'patch', '--json', '--force-unknown'], { ws });
  assert.equal(r2.code, 0, 'force-unknown 实跑：先备份+ack 再注入');
  const j2 = JSON.parse(r2.stdout.trim().split('\n').pop());
  assert.equal(j2.ok, true);
  // H5 证据：5 份备份 + ack 文件（含门禁失败行）
  const official = JSON.parse(fs.readFileSync(ws.builds, 'utf8')).builds[COMMIT].official;
  for (const key of Object.keys(official)) {
    const f = key === 'language-pack/main.i18n.json' ? ws.packMain + '.en-backup' : path.join(ws.appDir, 'out', key.replace(/^out\//, '')) + '.en-backup';
    assert.equal(fs.existsSync(f), true, `H5：${key} 备份应存在`);
    assert.equal(sha256FileSync(f), official[key]);
  }
  const ackPath = path.join(ws.userdata, 'devin-zh-desktop', 'force-unknown.ack.json');
  assert.equal(fs.existsSync(ackPath), true, 'H5：ack 文件必须先写');
  const ack = JSON.parse(fs.readFileSync(ackPath, 'utf8'));
  assert.equal(ack.officialSource, 'UNVERIFIED');
  assert.ok(ack.failingGateRows.some((row) => row.name.startsWith('builds.official')));
  assert.equal(ack.backups.length, 5);
  const manifest = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.equal(manifest.gateForced, true);

  // --restore 默认拒绝（官方哈希未核验）
  const r3 = tryCli([...wsArgs(ws), '--restore'], { ws });
  assert.equal(r3.code, 3);
  assert.match(r3.stderr, /--force-from-backup/);
  // 显式确认分支：从 .en-backup 还原
  const r4 = runCli([...wsArgs(ws), '--restore', '--force-from-backup'], { ws });
  assert.equal(r4.code, 0);
  for (const [key, hash] of Object.entries(official)) {
    const f = key === 'language-pack/main.i18n.json' ? ws.packMain : path.join(ws.appDir, 'out', key.replace(/^out\//, ''));
    assert.equal(sha256FileSync(f), hash, `还原后 ${key} == 官方哈希`);
  }
  assert.equal(fs.existsSync(path.join(ws.userdata, 'devin-zh-desktop', 'force-restore.ack.json')), true);
  const manifest2 = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.equal(manifest2.restoredFrom, 'en-backup-unverified');
});

serialTest('--rollback-dict --layer mt-batch1：机翻层单独移除，其它层不受影响（A18）', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('rollback');
  t.after(() => rmWorkspace(ws));
  const p1 = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(p1.code, 0);
  const j1 = JSON.parse(p1.stdout.trim().split('\n').pop());
  const manifest1 = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.equal(manifest1.mt.layers['mt-batch1'].provenance, 'mt-spark-x2.6');
  assert.ok(manifest1.mt.layers['mt-batch1'].entries > 0, 'batch1 有机翻条目（fixture 自带 fill）');

  const sessions = path.join(ws.outDir, SESSIONS_REL);
  const before = fs.readFileSync(sessions, 'utf8');
  assert.ok(before.includes('中文·'), 'fixture fill 译文应已注入（marker of the fill layer）');

  const rb = runCli([...wsArgs(ws), '--rollback-dict', '--layer', 'mt-batch1'], { ws });
  assert.equal(rb.code, 0, `rollback 应成功：${rb.stderr}`);
  const after = fs.readFileSync(sessions, 'utf8');
  assert.equal(after.includes('中文·'), false, 'batch1 机翻条目应被移除');
  const manifest2 = JSON.parse(fs.readFileSync(ws.manifest, 'utf8'));
  assert.ok((manifest2.mt.disabled || []).includes('mt-batch1'));
  // 快照留痕
  const histDir = path.join(ws.dictDir, 'history');
  assert.ok(fs.readdirSync(histDir).some((f) => f.startsWith('mt-batch1-')), '回滚快照应写入 dict/history');
  // 回滚后的重打仍幂等
  const p3 = runCli([...wsArgs(ws), 'patch', '--json'], { ws });
  assert.equal(p3.code, 0);
  const j3 = JSON.parse(p3.stdout.trim().split('\n').pop());
  assert.equal(j3.changed, 0, '回滚后的补丁态应当自洽（changed=0）');
});

serialTest('H2 restore 全量预校验：任一备份缺失 → 整体拒绝，不半还原', { timeout: 900000 }, async (t) => {
  const ws = makeWorkspace('h2');
  t.after(() => rmWorkspace(ws));
  runCli([...wsArgs(ws), 'patch'], { ws });
  const sessionsHash = sha256FileSync(path.join(ws.outDir, SESSIONS_REL));
  const nlsHash = sha256FileSync(path.join(ws.outDir, 'nls.messages.json'));
  // 删掉一个备份 → 全量预校验必须中止
  fs.rmSync(path.join(ws.outDir, 'nls.messages.json.en-backup'));
  const r = tryCli([...wsArgs(ws), '--restore'], { ws });
  assert.equal(r.code, 3, `应拒绝（3），实际 ${r.code}`);
  assert.match(r.stderr, /backup-missing/);
  assert.equal(sha256FileSync(path.join(ws.outDir, SESSIONS_REL)), sessionsHash, 'sessions 未被半还原');
  assert.equal(sha256FileSync(path.join(ws.outDir, 'nls.messages.json')), nlsHash, 'nls 未被半还原');
  assert.equal(fs.existsSync(path.join(ws.outDir, SESSIONS_REL + '.zh-desktop-state.json')), true, 'state 不应被清（拒绝即中止）');
});
