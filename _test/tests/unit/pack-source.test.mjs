// B2：语言包官方哈希必须来自独立来源（VSIX 原件 / 与 builds.official.json 交叉核对），
// 不能依赖活体状态；两参数都缺时 packUnverified=true 且 officialSource 不置可信值。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { makeWorkspace, rmWorkspace } from '../helpers/fixture.mjs';
import { makePackVsix } from '../helpers/zip.mjs';
import { inspectPackVsix } from '../../../src/vsix.mjs';
import { recordOfficial } from '../../../src/builds.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const COMMIT = 'a165b2eb0a68542b92a3c89cc68b4700e819a409';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function writeVsix(dir, opts) {
  const { buf, packHash } = makePackVsix(opts);
  const f = path.join(dir, 'pack.vsix');
  fs.writeFileSync(f, buf);
  return { file: f, packHash };
}

function withBaseline(ws, packHash) {
  fs.writeFileSync(
    path.join(ws.dictDir, 'builds.official.json'),
    JSON.stringify(
      {
        schema: 'devin-zh-builds-official/v1',
        builds: {
          [COMMIT]: {
            official: { 'language-pack/main.i18n.json': packHash },
            packSource: { kind: 'openvsx-vsix', packHash },
          },
        },
      },
      null,
      2,
    ) + '\n',
  );
}

function record(ws, extra) {
  return recordOfficial({
    paths: { buildsPath: ws.builds, packMain: ws.packMain },
    fromDir: ws.appDir,
    packMain: ws.packMain,
    log: { info() {}, warn() {}, debug() {} },
    ...extra,
  });
}

test('B2：inspectPackVsix 从 ZIP 里取 main.i18n.json 的哈希并校验 version/engines', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-vsix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { file, packHash } = writeVsix(dir, {});
  const info = inspectPackVsix(file, { version: '1.131.0', engines: '^1.131.0' });
  assert.equal(info.packHash, packHash);
  assert.equal(info.fileInVsix, 'extension/translations/main.i18n.json');
  assert.equal(info.version, '1.131.0');
  assert.equal(info.engines, '^1.131.0');
  assert.match(info.vsixSha256, /^[0-9a-f]{64}$/);
});

test('B2：VSIX 版本/engines 不符 → 拒绝', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-vsix-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const badVer = writeVsix(dir, { version: '1.120.0' });
  assert.throws(() => inspectPackVsix(badVer.file, { version: '1.131.0', engines: '^1.131.0' }), /版本不符/);
  const badEng = writeVsix(dir, { version: '1.131.0', engines: '^1.140.0' });
  assert.throws(() => inspectPackVsix(badEng.file, { version: '1.131.0', engines: '^1.131.0' }), /engines\.vscode 不符/);
});

test('B2：--pack-vsix 写 official 不依赖活体；livePackHash/liveMatches 单独记录', async (t) => {
  const ws = makeWorkspace('b2-vsix');
  t.after(() => rmWorkspace(ws));
  const { buf, packHash } = makePackVsix({
    packDoc: { '': ['----'], version: '1.0.0', contents: { 'vs/base/common/officialOnly': { k: '官方' } } },
  });
  const vsix = path.join(ws.ws, 'official.vsix');
  fs.writeFileSync(vsix, buf);
  assert.notEqual(packHash, sha256FileSync(ws.packMain), '前提：VSIX 内容与活体不同');

  const r = await record(ws, { packVsix: vsix });
  assert.equal(r.officialSource, 'recorded-from-install-dir');
  assert.equal(r.packUnverified, false);
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = doc.builds[COMMIT];
  assert.equal(b.official['language-pack/main.i18n.json'], packHash, 'official 必须取 VSIX 的哈希');
  assert.equal(b.packSource.kind, 'openvsx-vsix');
  assert.equal(b.packSource.packHash, packHash);
  assert.equal(b.packSource.fileInVsix, 'extension/translations/main.i18n.json');
  assert.equal(b.packSource.version, '1.131.0');
  assert.equal(b.packSource.engines, '^1.131.0');
  assert.match(b.packSource.vsixSha256, /^[0-9a-f]{64}$/);
  assert.equal(b.packSource.livePackHash, sha256FileSync(ws.packMain));
  assert.equal(b.packSource.liveMatches, false, '活体是补丁态/旧扩展态时必须如实记录不匹配');
});

test('B2：--pack-sha 与 builds.official.json 不一致 → 拒绝', async (t) => {
  const ws = makeWorkspace('b2-sha-mismatch');
  t.after(() => rmWorkspace(ws));
  withBaseline(ws, sha256FileSync(ws.packMain));
  await assert.rejects(() => record(ws, { packSha: 'ab'.repeat(32) }), /不一致|拒绝接受/);
});

test('B2：--pack-sha 但基线没有语言包记录 → 拒绝并提示改用 --pack-vsix', async (t) => {
  const ws = makeWorkspace('b2-sha-nobase');
  t.after(() => rmWorkspace(ws));
  fs.rmSync(path.join(ws.dictDir, 'builds.official.json'), { force: true });
  await assert.rejects(() => record(ws, { packSha: sha256FileSync(ws.packMain) }), /没有语言包记录/);
});

test('B2/P1-6：两个参数都缺 → 拒绝落盘，原 builds.json 字节不变', async (t) => {
  const ws = makeWorkspace('b2-unverified');
  t.after(() => rmWorkspace(ws));
  const before = fs.readFileSync(ws.builds);
  await assert.rejects(() => record(ws, {}), /拒绝写入 builds\.json|前置条件未满足/);
  assert.deepEqual(fs.readFileSync(ws.builds), before, 'P1-6：条件不满足时不得覆盖原基线');
});

test('B2/P1-6：--force-record-unverified 显式确认才写 UNVERIFIED（packUnverified=true）', async (t) => {
  const ws = makeWorkspace('b2-unverified-force');
  t.after(() => rmWorkspace(ws));
  const r = await record(ws, { forceRecordUnverified: true });
  assert.equal(r.packUnverified, true);
  assert.equal(r.officialSource, 'UNVERIFIED');
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = doc.builds[COMMIT];
  assert.equal(b.packUnverified, true);
  assert.equal(b.packSource.kind, 'live-unverified');
  assert.equal(b.packSource.liveMatches, true);
  assert.equal(b.officialSource, 'UNVERIFIED');
});
