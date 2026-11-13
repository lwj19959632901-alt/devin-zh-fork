// B1：product.json 是“可变载体” —— 语义校验（版本三要素 + checksums 逐条实算）替代字节硬比对。
// 背景：旧实现 recordOfficial 把 extraFiles['product.json'] 做字节相等比对，而 checkGate 又把它
// 当可变载体跳过 → 自相矛盾，officialSource 永远 UNVERIFIED。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, rmWorkspace } from '../helpers/fixture.mjs';
import { recordOfficial, checkGate, isMutableExtra } from '../../../src/builds.mjs';
import { sha256FileSync } from '../../../src/fsx.mjs';

const COMMIT = '0122b42e158c7ca62960222fb9725f087cd9544f';

function prepExtraFiles(ws, { mutate } = {}) {
  const builds = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = builds.builds[COMMIT];
  // 故意写错 product.json 的字节哈希：B1 之后它只作参考，不参与门禁
  b.extraFiles['product.json'] = 'deadbeef'.repeat(8);
  b.extraFileSemantics = { 'product.json': { kind: 'mutable-carrier', semantic: 'version+checksums' } };
  b.checksumsCount = 2; // fixture 的 product.json 有 2 条 checksums
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');
  if (mutate) mutate(b, ws);
  const packHash = sha256FileSync(ws.packMain);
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
  return { builds, packHash };
}

function record(ws, packSha, extra = {}) {
  return recordOfficial({
    paths: { buildsPath: ws.builds, packMain: ws.packMain },
    fromDir: ws.appDir,
    packMain: ws.packMain,
    packSha,
    log: { info() {}, warn() {}, debug() {} },
    ...extra,
  });
}

test('B1：extraFiles 里的 product.json 字节哈希是错的，但语义校验通过 → officialSource 可信', async (t) => {
  const ws = makeWorkspace('b1-semantics');
  t.after(() => rmWorkspace(ws));
  const { packHash } = prepExtraFiles(ws);
  const r = await record(ws, packHash);
  assert.equal(r.officialSource, 'recorded-from-install-dir', 'product.json 字节哈希不符不得再拖垮 officialSource');
  assert.equal(r.packUnverified, false);
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = doc.builds[COMMIT];
  assert.equal(
    b.officialFilesHash['product.json'],
    sha256FileSync(path.join(ws.appDir, 'product.json')),
    '实测字节哈希应记进 officialFilesHash（仅参考）',
  );
  assert.equal(b.official['language-pack/main.i18n.json'], packHash);
  assert.equal(b.packSource.kind, 'cross-checked-sha');
  assert.equal(b.packSource.liveMatches, true);
});

test('B1：product.json 的 checksums 有一条不符 → officialSource=UNVERIFIED', async (t) => {
  const ws = makeWorkspace('b1-checksum-bad');
  t.after(() => rmWorkspace(ws));
  const { packHash } = prepExtraFiles(ws);
  const pjPath = path.join(ws.appDir, 'product.json');
  const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
  pj.checksums['vs/sessions/sessions.desktop.main.js'] = 'A'.repeat(43);
  fs.writeFileSync(pjPath, JSON.stringify(pj, null, '\t') + '\n');
  const r = await record(ws, packHash, { forceRecordUnverified: true });
  assert.equal(r.officialSource, 'UNVERIFIED');
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  assert.equal(doc.builds[COMMIT].officialSource, 'UNVERIFIED');
  const sem = r.detail.checks.find((c) => c.semantic === 'product-semantics');
  assert.equal(sem.ok, false);
});

test('B1：isMutableExtra 认 extraFileSemantics；checkGate 用 product.checksums 行替代字节门禁', async (t) => {
  const ws = makeWorkspace('b1-gate');
  t.after(() => rmWorkspace(ws));
  const { packHash } = prepExtraFiles(ws);
  await record(ws, packHash);
  const doc = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  const b = doc.builds[COMMIT];
  assert.equal(isMutableExtra(b, 'product.json'), true);
  assert.equal(isMutableExtra(b, 'out/nls.messages.json'), false);

  const paths = {
    appDir: ws.appDir,
    outDir: ws.outDir,
    product: JSON.parse(fs.readFileSync(path.join(ws.appDir, 'product.json'), 'utf8')),
    packJson: path.join(ws.packDir, 'package.json'),
  };
  const res = await checkGate({ paths, buildsDoc: doc });
  const names = res.rows.map((x) => x.name);
  assert.equal(names.some((n) => /file:product\.json/.test(n)), false, '可变载体不应有字节门禁行');
  const cs = res.rows.find((x) => x.name === 'product.checksums');
  assert.ok(cs, '应有 product.checksums 语义行');
  assert.equal(cs.ok, true);
  assert.equal(res.pass, true, `门禁应全绿：${res.rows.filter((r) => !r.ok).map((r) => r.name).join(',')}`);
});

test('P2-2：非 product.json 的 mutable-carrier 不再静默免检 —— isMutableExtra/record 直接抛错', async (t) => {
  assert.equal(
    isMutableExtra({ extraFileSemantics: { 'product.json': { kind: 'mutable-carrier' } } }, 'product.json'),
    true,
  );
  assert.equal(isMutableExtra({ extraFileSemantics: { 'x.json': { kind: 'other' } } }, 'x.json'), false);
  assert.throws(
    () =>
      isMutableExtra(
        { extraFileSemantics: { 'out/nls.messages.json': { kind: 'mutable-carrier' } } },
        'out/nls.messages.json',
      ),
    /不受支持的可变载体/,
  );

  // 走 recordOfficial 同样拒绝（不是只在谓词里抛）
  const ws = makeWorkspace('p2-2-mutable');
  t.after(() => rmWorkspace(ws));
  const builds = JSON.parse(fs.readFileSync(ws.builds, 'utf8'));
  builds.builds[COMMIT].extraFileSemantics = { 'out/nls.messages.json': { kind: 'mutable-carrier' } };
  fs.writeFileSync(ws.builds, JSON.stringify(builds, null, 2) + '\n');
  await assert.rejects(() => record(ws, undefined), /不受支持的可变载体/);
});
