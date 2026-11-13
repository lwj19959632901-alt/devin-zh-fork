// 文件系统封装：流式哈希/复制、原子写、fsync（含 Windows 目录 fsync 的真实降级）、JSON 读写。
// 大文件（54 MB bundle）一律走流，不整体进内存。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { checksumOf } from './util.mjs';

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function fileSize(p) {
  return fs.statSync(p).size;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 流式 sha256（hex） */
export function streamSha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** 流式 sha256（base64 去填充，product.json 口径） */
export function streamChecksum(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('base64').replace(/=+$/, '')));
  });
}

export function sha256FileSync(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/**
 * 流式复制并 **fsync 目标文件**，成功后才 resolve（B7）。
 * 备份/暂存是崩溃恢复的安全前提：只写完 page cache 就返回，断电后备份可能是半截，
 * 所以这里失败即抛（调用方不得把它降级为 warning）。
 * @returns {Promise<number>} 字节数
 */
export async function copyFileStream(src, dst) {
  ensureDir(path.dirname(dst));
  const bytes = await new Promise((resolve, reject) => {
    let n = 0;
    const rs = fs.createReadStream(src);
    const ws = fs.createWriteStream(dst);
    rs.on('error', reject);
    ws.on('error', reject);
    ws.on('finish', () => resolve(n));
    rs.on('data', (d) => {
      n += d.length;
    });
    rs.pipe(ws);
  });
  // 真正落盘：写流 close 只保证交给 OS，不保证 fsync
  const fd = fs.openSync(dst, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return bytes;
}

/** 把可读流写入目标（用于拼装 prefix+scaffold+suffix） */
export async function pipeToFile(readable, dst) {
  ensureDir(path.dirname(dst));
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dst);
    ws.on('error', reject);
    ws.on('close', resolve);
    readable.on('error', reject);
    readable.pipe(ws);
  });
}

export function fsyncFileSync(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 目录 fsync：POSIX 有效；Windows 打开目录 fd 会 EPERM/EISDIR。
 * 返回 { ok, reason } —— 不隐藏平台限制（journal 记录该字段）。
 */
export function fsyncDirSync(dir) {
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
      return { ok: true, reason: null };
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return { ok: false, reason: e.code || e.message };
  }
}

/**
 * 原子写：同目录 tmp → fsync → rename（覆盖已存在文件）。
 * fallback='copy'：Windows 上 rename 覆盖可能返回 EPERM（目标被短期占用/删除挂起），
 * 此时退化为 copyFile + unlink（非原子，但只在报告类文件上启用）。
 */
export function writeFileAtomicSync(file, data, { fsync = true, fallback = 'none' } = {}) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data);
    if (fsync) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fallback === 'copy' && ['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
      fs.copyFileSync(tmp, file);
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 残留 tmp 无害 */
      }
    } else {
      throw e;
    }
  }
  return { tmp, bytes: Buffer.byteLength(data) };
}

export async function writeFileAtomic(file, data, { fsync = true } = {}) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    if (fsync) await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
  return { tmp, bytes: Buffer.byteLength(data) };
}

export function readJsonSync(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function readJsonIfExists(file) {
  if (!exists(file)) return null;
  return readJsonSync(file);
}

export function readText(file, encoding = 'utf8') {
  return fs.readFileSync(file, encoding);
}

export function readBuffer(file) {
  return fs.readFileSync(file);
}

export function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

export function removeIfExists(p) {
  try {
    fs.rmSync(p, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 递归列出目录下的文件（绝对路径） */
export function listFilesRecursive(dir, filter = () => true) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && filter(p)) out.push(p);
    }
  }
  return out;
}

/** 流式统计子串出现次数（ASCII needle；用于 marker 计数） */
export function countOccurrences(file, needle) {
  const nb = Buffer.from(needle, 'utf8');
  return new Promise((resolve, reject) => {
    let count = 0;
    let carry = Buffer.alloc(0);
    const s = fs.createReadStream(file, { highWaterMark: 8 * 1024 * 1024 });
    s.on('error', reject);
    s.on('data', (chunk) => {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      let idx = 0;
      for (;;) {
        const hit = buf.indexOf(nb, idx);
        if (hit < 0) break;
        count++;
        idx = hit + nb.length;
      }
      // 保留尾部，处理跨块匹配
      carry = buf.subarray(Math.max(0, buf.length - (nb.length - 1)));
    });
    s.on('end', () => resolve(count));
  });
}

/** 判断目标是否可写/无独占锁（DESIGN §5.1 / P2-14） */
export function probeWritable(file) {
  if (!exists(file)) return { writable: false, reason: 'missing' };
  try {
    const fd = fs.openSync(file, 'r+');
    fs.closeSync(fd);
    return { writable: true, reason: null };
  } catch (e) {
    return { writable: false, reason: e.code || e.message };
  }
}

export function checksumOfBuffer(buf) {
  return checksumOf(buf);
}

/** 磁盘剩余空间（字节）；失败返回 null */
export function freeSpaceBytes(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/** 可用内存（字节）：os.freemem() 近似值，仅用于门禁阈值判断 */
export function freeMemBytes() {
  try {
    return os.freemem();
  } catch {
    return null;
  }
}
