// B3：gate-check 治“语言包失明” ——
//   ① 同目录 zh-state.json 的 patchedHash 命中 → patched-old-extension
//   ② 基线无 packSource 且不在 checksums 内 → state=unverified / verdict=unverified（exit 5）
//   ③ 其余 want&&ok → official
// 并补上 --pack-vsix/--pack-sha 的记录路径与两份基线的 baseline-drift 交叉校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, rmWorkspace, runCli, wsArgs } from '../helpers/fixture.mjs';
import { makePackVsix } from '../helpers/zip.mjs';
import { gateCheck, recordOfficial, EXIT, formatTable } from '../../../tools/gate-check.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const COMMIT = 'a165b2eb0a68542b92a3c89cc68b4700e819a409';

/** 从 fixture 的 builds.json 抽出一份 gate-check 基线（official 5 条） */
function baselineFromFixture(ws, { packSource } = {}) {
  const src = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const entry = JSON.parse(JSON.stringify(src.builds[COMMIT]));
  const doc = {
    schema: 'devin-zh-builds-official/v1',
    builds: { [COMMIT]: { official: entry.official, ...(packSource ? { packSource } : {}) } },
  };
  const file = path.join(ws.ws, 'baseline.json');
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  return file;
}

test('B3：基线有 official 但无 packSource → pack=unverified，verdict=unverified（exit 5 而非 divergent）', async (t) => {
  const ws = makeWorkspace('b3-unverified');
  t.after(() => rmWorkspace(ws));
  const baseline = baselineFromFixture(ws);
  const r = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  assert.equal(r.verdict, 'unverified');
  const pack = r.checks.find((c) => c.id === 'pack');
  assert.equal(pack.state, 'unverified');
  assert.equal(pack.ok, false);
  assert.equal(pack.inChecksums, false);
  assert.equal(pack.baselinePackSource, null);
  assert.equal(EXIT.UNVERIFIED, 5);
  assert.match(formatTable(r), /verdict\s+UNVERIFIED/);
});

test('B3：基线带 packSource 且哈希一致 → pristine（exit 0）', async (t) => {
  const ws = makeWorkspace('b3-pristine');
  t.after(() => rmWorkspace(ws));
  const packHash = sha256FileSync(ws.packMain);
  const baseline = baselineFromFixture(ws, { packSource: { kind: 'openvsx-vsix', packHash } });
  const r = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  assert.equal(r.verdict, 'pristine');
  const pack = r.checks.find((c) => c.id === 'pack');
  assert.equal(pack.state, 'official');
  assert.equal(pack.packProvenance, 'baseline-packSource');
  assert.ok(r.baselinePackSource, 'baselinePackSource 字段应回传');
  assert.ok(r.livePackSource, 'livePackSource 字段应回传（活体发现位置）');
});

test('B3：同目录 zh-state.json 的 patchedHash 命中 → patched-old-extension（ok:false）', async (t) => {
  const ws = makeWorkspace('b3-old-ext');
  t.after(() => rmWorkspace(ws));
  const packHash = sha256FileSync(ws.packMain);
  const baseline = baselineFromFixture(ws, { packSource: { kind: 'openvsx-vsix', packHash } });
  fs.writeFileSync(
    path.join(path.dirname(ws.packMain), 'main.i18n.json.zh-state.json'),
    JSON.stringify({ patchedHash: packHash, sourceHash: 'f'.repeat(64) }),
  );
  const r = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  const pack = r.checks.find((c) => c.id === 'pack');
  assert.equal(pack.state, 'patched-old-extension');
  assert.equal(pack.ok, false);
  assert.match(String(pack.reason), /旧扩展补丁态/);
  assert.equal(r.verdict, 'patched');
});

test('B3：--pack-vsix 让首次录制成为可能，并把 packSource 写进基线（防“写了没溯源 → 自锁”）', async (t) => {
  const ws = makeWorkspace('b3-record');
  t.after(() => rmWorkspace(ws));
  const baseline = baselineFromFixture(ws);
  // VSIX 里的 main.i18n.json 必须与活体逐字节相同，才能证明“官方原件 = 活体”
  const packDoc = JSON.parse(fs.readFileSync(ws.packMain, 'utf8'));
  const { buf, packHash } = makePackVsix({ packDoc });
  assert.equal(packHash, sha256FileSync(ws.packMain), '前提：VSIX 条目哈希 == 活体哈希');
  const vsix = path.join(ws.ws, 'pack.vsix');
  fs.writeFileSync(vsix, buf);

  const r1 = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline, packVsix: vsix });
  assert.equal(r1.verdict, 'pristine', `带 --pack-vsix 应可 pristine，实际 ${r1.verdict}`);
  const rec = recordOfficial(r1, baseline);
  assert.ok(rec.official['language-pack/main.i18n.json']);
  const doc = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  assert.equal(doc.builds[COMMIT].packSource.kind, 'openvsx-vsix');
  assert.equal(doc.builds[COMMIT].packSource.packHash, packHash);

  // 第二次运行（不再给 --pack-vsix）仍应 pristine：溯源已在基线里
  const r2 = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  assert.equal(r2.verdict, 'pristine');
});

test('P1-3：基线 packSource 存在但老格式没有 packHash → 只算 baseline-hash-only（unverified/exit 5）', async (t) => {
  const ws = makeWorkspace('b3-oldshape');
  t.after(() => rmWorkspace(ws));
  const baseline = baselineFromFixture(ws, {
    packSource: { kind: 'openvsx', version: '1.131.0', vsixSha256: 'd'.repeat(64) },
  });
  const r = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  const pack = r.checks.find((c) => c.id === 'pack');
  assert.equal(pack.state, 'unverified');
  assert.equal(pack.ok, false);
  assert.equal(pack.packProvenance, 'baseline-hash-only', '没有 packHash 就不算独立溯源');
  assert.match(String(pack.reason), /packHash/);
  assert.equal(r.verdict, 'unverified');
  assert.equal(EXIT.UNVERIFIED, 5);
});

test('P1-3：老格式基线跑 record 不得被洗白——packHash 不伪造，回读仍 unverified', async (t) => {
  const ws = makeWorkspace('p1-3-nowash');
  t.after(() => rmWorkspace(ws));
  const oldSource = { kind: 'openvsx', version: '1.131.0', vsixSha256: 'd'.repeat(64) };
  const baseline = baselineFromFixture(ws, { packSource: oldSource });
  const before = fs.readFileSync(baseline, 'utf8');

  const r1 = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  assert.equal(r1.verdict, 'unverified', '前提：老格式基线读侧已是 unverified');

  // 真实 record 入口：verdict 非 pristine 必须拒绝，且基线字节不变
  assert.throws(() => recordOfficial(r1, baseline), /仅 pristine 可录制/);
  assert.equal(fs.readFileSync(baseline, 'utf8'), before, '被拒时基线必须原样保留');

  // 即便走到写入分支（模拟旧代码能拿到 pristine 结果的路径），也不得回填活体哈希
  const legacy = { ...r1, verdict: 'pristine', resolvedPack: null, baselinePackSource: oldSource };
  recordOfficial(legacy, baseline);
  const doc = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  const ps = doc.builds[COMMIT].packSource;
  assert.equal(ps.packHash, null, '不得用活体哈希补写 packHash（那就是洗白）');
  assert.equal(ps.provenance, 'unknown');
  assert.match(String(ps.note), /拒绝用活体哈希/);

  // 洗白后的基线再读仍是 unverified（exit 5）
  const r2 = await gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  assert.equal(r2.verdict, 'unverified');
  assert.equal(r2.checks.find((c) => c.id === 'pack').state, 'unverified');
  assert.equal(EXIT.UNVERIFIED, 5);
});

test('B3：--pack-sha 与基线不一致 → UsageError', async (t) => {
  const ws = makeWorkspace('b3-sha-bad');
  t.after(() => rmWorkspace(ws));
  const packHash = sha256FileSync(ws.packMain);
  const baseline = baselineFromFixture(ws, { packSource: { kind: 'openvsx-vsix', packHash } });
  await assert.rejects(
    () => gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline, packSha: 'ab'.repeat(32) }),
    /不一致|拒绝接受/,
  );
});

test('B3：两份基线 official 有交集却不一致 → baseline-drift（verdict=divergent）', async (t) => {
  const ws = makeWorkspace('b3-drift');
  t.after(() => rmWorkspace(ws));
  const packHash = sha256FileSync(ws.packMain);
  const baseline = baselineFromFixture(ws, { packSource: { kind: 'openvsx-vsix', packHash } });
  const src = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  src.builds[COMMIT].official['out/nls.messages.json'] = 'c'.repeat(64);
  const srcBuilds = path.join(ws.ws, 'builds.src.json');
  fs.writeFileSync(srcBuilds, JSON.stringify(src, null, 2) + '\n');
  const r = await gateCheck({ app: ws.appDir, baseline, srcBuilds });
  assert.equal(r.verdict, 'divergent');
  assert.equal(r.baselineDrift.rows.length, 1);
  assert.equal(r.baselineDrift.rows[0].key, 'out/nls.messages.json');
});

test('P1-4：补丁态 pack/nls 归 patched-backup（3×patched + 2×patched-backup，不是 divergent）', async (t) => {
  const ws = makeWorkspace('p1-4-patched');
  t.after(() => rmWorkspace(ws));
  const p = runCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(p.code, 0, `前提：fixture patch 必须成功\n${p.stderr}`);

  const baseline = ws.builds; // 与补丁器同一份门禁表（official 5 条齐全）
  const check = () => gateCheck({ app: ws.appDir, baseline, srcBuilds: baseline });
  const r = await check();
  const byId = Object.fromEntries(r.checks.map((c) => [c.id, c]));
  assert.equal(r.verdict, 'patched');
  assert.equal(byId.sessions.state, 'patched');
  assert.equal(byId.chat.state, 'patched');
  assert.equal(byId.webapp.state, 'patched');
  assert.equal(byId.pack.state, 'patched-backup', 'pack JSON 无 marker：必须由 .en-backup+state 归因');
  assert.equal(byId.nls.state, 'patched-backup', 'nls JSON 无 marker：必须由 .en-backup+state 归因');
  assert.equal(byId.pack.ok, true);
  assert.equal(byId.nls.ok, true);
  assert.equal(byId.pack.via, 'backup+state');
  assert.match(String(byId.nls.reason), /\.en-backup/);

  // 反例 1：state 缺失 → 归因失败，回 divergent（.en-backup 单独不足以放行）
  fs.rmSync(byId.nls.file + '.zh-desktop-state.json');
  const r2 = await check();
  assert.equal(r2.checks.find((c) => c.id === 'nls').state, 'divergent');
  // 顶层 verdict 仍 patched：sessions/chat/webapp 的 marker 仍在（判定优先级：patched > divergent）
  assert.equal(r2.verdict, 'patched');

  // 反例 2：state.engine 不符（第三方伪造）→ 仍 divergent
  const packState = byId.pack.file + '.zh-desktop-state.json';
  const st = JSON.parse(fs.readFileSync(packState, 'utf8'));
  st.engine = 'someone-else';
  fs.writeFileSync(packState, JSON.stringify(st, null, 2) + '\n');
  const r3 = await check();
  assert.equal(r3.checks.find((c) => c.id === 'pack').state, 'divergent');
  assert.equal(r3.verdict, 'patched');
});
