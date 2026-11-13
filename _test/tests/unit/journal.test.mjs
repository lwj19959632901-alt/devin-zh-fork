// B7：journal 对账语义 + fsync 落盘 + copyFileStream fsync。
//  - 第三方哈希（既非 afterHash 也非 beforeHash）→ 保留 journal + manual（不静默删掉现场）
//  - 目标缺失但有 beforeCopy → 可回滚
//  - journal 损坏 → 保留并报 manual
//  - writeJournal 的 fsync 结论必须写进文件本身（不只在返回值里）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJournal, reconcileJournal, readJournal } from '../../../src/journal.mjs';
import { copyFileStream, sha256FileSync } from '../../../src/fsx.mjs';
import { makeWorkspace, rmWorkspace, tryCli, wsArgs, serialTest } from '../helpers/fixture.mjs';

function tmpDir(prefix = 'dvzh-journal-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

function entry({ dir, rel = 'target.bin', targetText = 'after-content', beforeText = 'before-content' }) {
  const target = path.join(dir, rel);
  const beforeCopy = path.join(dir, `${rel}.before`);
  fs.writeFileSync(beforeCopy, beforeText);
  fs.writeFileSync(target, targetText);
  return {
    order: 0,
    id: rel,
    rel,
    target,
    stagedFile: path.join(dir, `${rel}.staged`),
    beforeCopy,
    beforeHash: sha(beforeText),
    afterHash: sha('after-content'),
  };
}

test('B7：writeJournal 把 fsync 结论写进 journal 文件（不是只挂在返回值上）', () => {
  const dir = tmpDir();
  const journalPath = path.join(dir, '.devin-zh-journal.json');
  const e = entry({ dir });
  const doc = writeJournal(journalPath, [e], { stageDir: dir, dictHash: 'dict' });
  const onDisk = readJournal(journalPath);
  assert.deepEqual(onDisk.fsync, doc.fsync, '文件里的 fsync 必须与返回值一致');
  assert.equal(onDisk.fsync.file, true);
  assert.equal(typeof onDisk.fsync.dir, 'boolean');
});

test('B7：第三方哈希 → 保留 journal + action=manual + unresolved', () => {
  const dir = tmpDir();
  const journalPath = path.join(dir, '.devin-zh-journal.json');
  const e = entry({ dir, targetText: 'third-party-content' });
  writeJournal(journalPath, [e]);
  const logs = [];
  const r = reconcileJournal(journalPath, { log: { warn: (m) => logs.push(m), error: (m) => logs.push(m), info: () => {} } });
  assert.equal(r.action, 'manual');
  assert.equal(r.unresolved.length, 1);
  assert.equal(r.unresolved[0].reason, 'third-party-hash');
  assert.equal(fs.existsSync(journalPath), true, 'manual 时必须保留 journal');
  assert.equal(fs.readFileSync(e.target, 'utf8'), 'third-party-content', '不得覆盖第三方内容');
});

test('B7：目标缺失但有 beforeCopy → 可回滚（action=rolledback）', () => {
  const dir = tmpDir();
  const journalPath = path.join(dir, '.devin-zh-journal.json');
  const e = entry({ dir });
  fs.rmSync(e.target);
  writeJournal(journalPath, [e]);
  const r = reconcileJournal(journalPath, { log: { warn: () => {}, info: () => {}, error: () => {} } });
  assert.equal(r.action, 'rolledback');
  assert.deepEqual(r.rolled, [e.rel]);
  assert.equal(fs.readFileSync(e.target, 'utf8'), 'before-content');
  assert.equal(fs.existsSync(journalPath), false, '回滚完成后 journal 应删除');
});

test('B7：目标缺失且无 beforeCopy → manual（保留 journal）', () => {
  const dir = tmpDir();
  const journalPath = path.join(dir, '.devin-zh-journal.json');
  const e = entry({ dir });
  fs.rmSync(e.target);
  fs.rmSync(e.beforeCopy);
  writeJournal(journalPath, [e]);
  const r = reconcileJournal(journalPath, { log: { warn: () => {}, info: () => {}, error: () => {} } });
  assert.equal(r.action, 'manual');
  assert.equal(r.unresolved[0].reason, 'missing-target-no-before-copy');
  assert.equal(fs.existsSync(journalPath), true);
});

test('B7：journal 损坏 → manual 且保留文件', () => {
  const dir = tmpDir();
  const journalPath = path.join(dir, '.devin-zh-journal.json');
  fs.writeFileSync(journalPath, 'not-json{{');
  const r = reconcileJournal(journalPath, { log: { warn: () => {}, info: () => {}, error: () => {} } });
  assert.equal(r.action, 'manual');
  assert.equal(r.unresolved[0].reason, 'corrupt-journal');
  assert.equal(fs.existsSync(journalPath), true);
});

test('B7：copyFileStream 复制完整并返回字节数（fsync 后 resolve）', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 'src.bin');
  const dst = path.join(dir, 'sub', 'dst.bin');
  const buf = Buffer.alloc(1024 * 256, 7);
  fs.writeFileSync(src, buf);
  const n = await copyFileStream(src, dst);
  assert.equal(n, buf.length);
  assert.equal(sha256FileSync(dst), sha256FileSync(src));
});

serialTest('B7：patch 遇到 manual journal → 退出 5、0 写入、journal 保留', async (t) => {
  const ws = makeWorkspace('journal-manual');
  t.after(() => rmWorkspace(ws));
  const target = path.join(ws.outDir, 'third-party.bin');
  fs.writeFileSync(target, 'third-party-content');
  const beforeCopy = path.join(ws.outDir, 'third-party.bin.before');
  fs.writeFileSync(beforeCopy, 'before-content');
  const journalPath = path.join(ws.outDir, '.devin-zh-journal.json');
  writeJournal(journalPath, [
    {
      order: 0,
      id: 'third-party',
      rel: 'third-party.bin',
      target,
      stagedFile: path.join(ws.outDir, 'third-party.bin.staged'),
      beforeCopy,
      beforeHash: sha('before-content'),
      afterHash: sha('after-content'),
    },
  ]);
  const sessionsBefore = sha256FileSync(path.join(ws.outDir, 'vs/sessions/sessions.desktop.main.js'));
  const r = tryCli([...wsArgs(ws), 'patch'], { ws });
  assert.equal(r.code, 5, `manual journal 必须拒绝（5），实际 ${r.code}: ${r.stderr}`);
  assert.match(r.stderr, /journal 无法自动对账/);
  assert.equal(fs.existsSync(journalPath), true, 'journal 必须保留');
  assert.equal(fs.existsSync(ws.manifest), false, '不得产出 manifest');
  assert.equal(sha256FileSync(path.join(ws.outDir, 'vs/sessions/sessions.desktop.main.js')), sessionsBefore, '0 写入');
});
