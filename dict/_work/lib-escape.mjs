// lib-escape.mjs —— JS 模板字面量转义解码（字节级，避免 latin1/UTF-8 混淆）
// 输入：latin1 字符串（1 char == 1 byte，即原始字节）。输出：UTF-8 字符串。
import fs from "node:fs";

function pushCp(bytes, cp) {
  if (cp < 0x80) bytes.push(cp);
  else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
  else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
}

export function decodeTemplateLiteral(latin1Body) {
  const bytes = [];
  const n = latin1Body.length;
  let i = 0;
  while (i < n) {
    const c = latin1Body.charCodeAt(i);
    if (c !== 0x5c) { bytes.push(c & 0xff); i++; continue; }
    const nx = latin1Body[i + 1];
    switch (nx) {
      case "n": bytes.push(0x0a); i += 2; break;
      case "r": bytes.push(0x0d); i += 2; break;
      case "t": bytes.push(0x09); i += 2; break;
      case "b": bytes.push(0x08); i += 2; break;
      case "f": bytes.push(0x0c); i += 2; break;
      case "v": bytes.push(0x0b); i += 2; break;
      case "0": bytes.push(0x00); i += 2; break;
      case "\\": bytes.push(0x5c); i += 2; break;
      case "\"": bytes.push(0x22); i += 2; break;
      case "'": bytes.push(0x27); i += 2; break;
      case "`": bytes.push(0x60); i += 2; break;
      case "$": bytes.push(0x24); i += 2; break;
      case "x": {
        const hex = latin1Body.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) { pushCp(bytes, parseInt(hex, 16)); i += 4; break; }
        bytes.push(0x78); i += 2; break;
      }
      case "u": {
        if (latin1Body[i + 2] === "{") {
          const end = latin1Body.indexOf("}", i + 3);
          const hex = end > 0 ? latin1Body.slice(i + 3, end) : "";
          if (/^[0-9a-fA-F]{1,6}$/.test(hex)) { pushCp(bytes, parseInt(hex, 16)); i = end + 1; break; }
        }
        const hex = latin1Body.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          const cu = parseInt(hex, 16);
          if (cu >= 0xd800 && cu <= 0xdbff) {
            const lo = latin1Body.slice(i + 6, i + 12);
            const m = /^\\u([0-9a-fA-F]{4})$/.exec(lo);
            if (m) {
              const cl = parseInt(m[1], 16);
              if (cl >= 0xdc00 && cl <= 0xdfff) { pushCp(bytes, 0x10000 + ((cu - 0xd800) << 10) + (cl - 0xdc00)); i += 12; break; }
            }
          }
          pushCp(bytes, cu); i += 6; break;
        }
        bytes.push(0x75); i += 2; break;
      }
      case "\n": i += 2; break;
      case "\r": i += latin1Body[i + 2] === "\n" ? 3 : 2; break;
      default: if (nx != null) bytes.push(nx.charCodeAt(0) & 0xff); i += 2; break;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

export function readTemplateBody(file, startByte) {
  const CH = 4 * 1024 * 1024;
  const { size } = fs.statSync(file);
  const fd = fs.openSync(file, "r");
  let off = startByte, parts = [], done = false;
  try {
    while (!done) {
      const n = Math.min(CH, size - off);
      if (n <= 0) throw new Error("EOF before closing backtick");
      const b = Buffer.alloc(n);
      const got = fs.readSync(fd, b, 0, n, off);
      const s = b.toString("latin1", 0, got);
      let i = 0;
      while (i < s.length) {
        if (s[i] === "\\") { parts.push(s.slice(i, i + 2)); i += 2; continue; }
        if (s[i] === "`") { done = true; break; }
        let j = i;
        while (j < s.length && s[j] !== "\\" && s[j] !== "`") j++;
        parts.push(s.slice(i, j));
        i = j;
      }
      off += got;
    }
  } finally { fs.closeSync(fd); }
  return parts.join("");
}
