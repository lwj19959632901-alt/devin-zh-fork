// 边界测试：hashAndScan 的 marker 计数必须与「整文件朴素计数」逐值相等，
// 包括跨块命中、落在 carry 区里的短 marker（8 MB 边界双计的坑）、相邻 marker。
// 同时内置「旧实现」复刻，断言旧实现确实会双计——否则这测试没有意义。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashAndScan, MARKERS } from '../../tools/gate-check.mjs';

const DIR = '{{LOCAL_PATH}}';
const FILE = path.join(DIR, 'boundary-marker-test.bin');

const CHUNK = 64;
const pieces = [];
const expected = Object.fromEntries(MARKERS.map((m) => [m, 0]));
let off = 0;
const place = (marker, at) => {
  if (at < off) throw new Error(`place() 必须按偏移升序：${at} < ${off}`);
  if (at > off) {
    pieces.push(Buffer.alloc(at - off, 0x78));
    off = at;
  }
  pieces.push(Buffer.from(marker, 'latin1'));
  off += marker.length;
  expected[marker]++;
};

place('devin-zh-desktop:dom:v1', 56); // 56..78，跨 64 边界
place('lng:"zh"', 80); // 块内
place('lng:"zh"', 118); // 完全落在 carry 区（107..128）——旧实现会在这里双计
place('lng:"zh"', 128); // 新块首字节
place('/*devin-zh*/', 250); // 跨 256 边界
place('devin-zh-dom', 330); // 相邻两个 marker
place('devin-zh-desktop:dom:v1', 330 + 'devin-zh-dom'.length);
pieces.push(Buffer.from('x'.repeat(600)));
fs.writeFileSync(FILE, Buffer.concat(pieces));

const got = await hashAndScan(FILE, MARKERS, { chunkSize: CHUNK });

// 朴素基线：整读
const buf = fs.readFileSync(FILE);
const naive = {};
for (const m of MARKERS) {
  const b = Buffer.from(m, 'latin1');
  let c = 0;
  let i = 0;
  for (;;) {
    const at = buf.indexOf(b, i);
    if (at < 0) break;
    c++;
    i = at + b.length;
  }
  naive[m] = c;
}

/** 旧实现复刻（从 carry 起点开始搜，不修剪已数过的区间） */
function legacyCount(buf, chunk, needle) {
  const b = Buffer.from(needle, 'latin1');
  const keep = Math.max(1, ...MARKERS.map((m) => m.length)) - 1;
  let carry = Buffer.alloc(0);
  let n = 0;
  for (let off = 0; off < buf.length; off += chunk) {
    const piece = buf.subarray(off, Math.min(off + chunk, buf.length));
    const win = carry.length ? Buffer.concat([carry, piece]) : piece;
    let i = 0;
    for (;;) {
      const at = win.indexOf(b, i);
      if (at < 0) break;
      n++;
      i = at + b.length;
    }
    carry = Buffer.from(win.subarray(Math.max(0, win.length - keep)));
  }
  return n;
}

const hex = crypto.createHash('sha256').update(buf).digest('hex');
const b64 = crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/, '');

const problems = [];
for (const m of MARKERS) {
  if (got.markers[m] !== expected[m]) problems.push(`planted ${m}: got ${got.markers[m]} want ${expected[m]}`);
  if (got.markers[m] !== naive[m]) problems.push(`naive  ${m}: got ${got.markers[m]} naive ${naive[m]}`);
}
if (got.bytes !== buf.length) problems.push(`bytes ${got.bytes} != ${buf.length}`);
if (got.sha256 !== hex) problems.push('sha256 mismatch');
if (got.checksum !== b64) problems.push('base64 checksum mismatch');

// 旧实现必须被这个用例抓到（否则测试覆盖不到那个 bug）
const legacyShort = legacyCount(buf, CHUNK, 'lng:"zh"');
if (legacyShort <= naive['lng:"zh"']) problems.push(`旧实现对 lng:"zh" 计数 ${legacyShort} 未超过正确值 ${naive['lng:"zh"']}，用例没覆盖到双计`);

console.log(
  JSON.stringify({ bytes: got.bytes, markers: got.markers, naive, legacyShort, chunks: Math.ceil(buf.length / CHUNK), problems }, null, 1),
);
process.exit(problems.length ? 1 : 0);
