// VSIX（ZIP）最小读取器：只为 B2 的 `--pack-vsix` 服务。
//
// 为何自己写：本仓无运行时依赖（仓库根没有 package.json，只用 Node 内置模块），
// 而 Node 自带 zlib 已足够解 deflate。
// 只支持 ZIP 的“stored / deflate”两种压缩方法（VSIX 实际只用这两种）；ZIP64 直接拒绝
// （语言包 VSIX 约 2 MB，不会触发）。
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const MAX_COMMENT = 65557;

export class ZipError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'ZipError';
    this.detail = detail;
  }
}

/** @returns {Array<{name:string, method:number, compressedSize:number, uncompressedSize:number, localOffset:number}>} */
export function readZipEntries(file) {
  const buf = fs.readFileSync(file);
  const eocd = findEocd(buf);
  if (!eocd) throw new ZipError(`不是有效的 ZIP/VSIX（找不到 EOCD）：${file}`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (p === 0xffffffff || count === 0xffff) throw new ZipError('不支持 ZIP64：请用原始 VSIX（非 zip64 重打包）', { file });
  const out = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) {
      throw new ZipError(`中央目录项损坏（index ${i}）：${file}`, { offset: p });
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.push({ name, method, compressedSize, uncompressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 解出一个条目（Buffer）。条目不存在返回 null。 */
export function readZipEntry(file, name) {
  const buf = fs.readFileSync(file);
  const ent = readZipEntries(file).find((e) => e.name === name);
  if (!ent) return null;
  const p = ent.localOffset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== LOC_SIG) {
    throw new ZipError(`本地文件头损坏：${name}`, { file, offset: p });
  }
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + ent.compressedSize);
  if (raw.length !== ent.compressedSize) throw new ZipError(`条目数据被截断：${name}`, { file });
  let data;
  if (ent.method === 0) data = Buffer.from(raw);
  else if (ent.method === 8) data = zlib.inflateRawSync(raw);
  else throw new ZipError(`不支持的 ZIP 压缩方法 ${ent.method}：${name}`, { file });
  if (ent.uncompressedSize && data.length !== ent.uncompressedSize) {
    throw new ZipError(`条目解压长度不符：${name}（期望 ${ent.uncompressedSize} 实际 ${data.length}）`, { file });
  }
  return data;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - MAX_COMMENT - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

/**
 * 从一个语言包 VSIX 里取官方 `main.i18n.json` 的独立哈希，并校验包版本/engines。
 *
 * 为什么这是“独立来源”：VSIX 是市场发布的原始产物，不经过本机安装目录，
 * 所以它的哈希能证明“官方原件长什么样”，而 `.en-backup` 只能自证（DESIGN §1.7）。
 *
 * @param {string} vsixFile
 * @param {{entry?:string, packageEntry?:string, version?:string, engines?:string}} expect
 * @returns {{packHash:string, vsixSha256:string, fileInVsix:string, version:string|null, engines:string|null, entries:number}}
 */
export function inspectPackVsix(vsixFile, expect = {}) {
  const entry = expect.entry || 'extension/translations/main.i18n.json';
  const packageEntry = expect.packageEntry || 'extension/package.json';
  if (!fs.existsSync(vsixFile)) throw new ZipError(`VSIX 不存在：${vsixFile}`, { file: vsixFile });
  const entries = readZipEntries(vsixFile);
  const packBuf = readZipEntry(vsixFile, entry);
  if (!packBuf) throw new ZipError(`VSIX 内没有 ${entry}（共 ${entries.length} 个条目）`, { file: vsixFile, entry });
  const pkgBuf = readZipEntry(vsixFile, packageEntry);
  if (!pkgBuf) throw new ZipError(`VSIX 内没有 ${packageEntry}`, { file: vsixFile, entry: packageEntry });
  let pkg;
  try {
    pkg = JSON.parse(pkgBuf.toString('utf8'));
  } catch (e) {
    throw new ZipError(`VSIX 内 package.json 不可解析：${e.message}`, { file: vsixFile });
  }
  const version = pkg.version ?? null;
  const engines = pkg.engines?.vscode ?? null;
  if (expect.version && version !== expect.version) {
    throw new ZipError(`VSIX 版本不符：期望 ${expect.version} 实际 ${version}`, { file: vsixFile, version });
  }
  if (expect.engines && engines !== expect.engines) {
    throw new ZipError(`VSIX engines.vscode 不符：期望 ${expect.engines} 实际 ${engines}`, { file: vsixFile, engines });
  }
  const packHash = crypto.createHash('sha256').update(packBuf).digest('hex');
  const vsixSha256 = crypto.createHash('sha256').update(fs.readFileSync(vsixFile)).digest('hex');
  return { packHash, vsixSha256, fileInVsix: entry, version, engines, entries: entries.length };
}
