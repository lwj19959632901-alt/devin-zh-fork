// 01-extract.mjs（v2）—— 流式提取 i18next translation en 目录
import fs from "node:fs";
import { readTemplateBody, decodeTemplateLiteral } from "./lib-escape.mjs";

const SRC = "C:/Devin/App/resources/app/out/vs/sessions/sessions.desktop.main.js.en-backup";
const OUT = "{{LOCAL_PATH}}";

// 定位 JSON.parse(` 之后的字节偏移（按字节扫描，避免 utf8 偏移漂移）
const MARK = Buffer.from("JSON.parse(`", "utf8");
function findMarker(file) {
  const CH = 4 * 1024 * 1024;
  const { size } = fs.statSync(file);
  const fd = fs.openSync(file, "r");
  try {
    let off = 0;
    while (off < size) {
      const n = Math.min(CH, size - off);
      const b = Buffer.alloc(n);
      const got = fs.readSync(fd, b, 0, n, off);
      const idx = b.subarray(0, got).indexOf(MARK);
      if (idx >= 0) return off + idx + MARK.length;
      off += got - (MARK.length - 1);
    }
  } finally { fs.closeSync(fd); }
  throw new Error("JSON.parse(` 未找到");
}

const start = findMarker(SRC);
const body = readTemplateBody(SRC, start);
const json = decodeTemplateLiteral(body);
const cat = JSON.parse(json);

const namespaces = Object.keys(cat);
let strings = 0, nonStrings = 0;
for (const ns of namespaces) {
  const v = cat[ns];
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const k of Object.keys(v)) typeof v[k] === "string" ? strings++ : nonStrings++;
  } else nonStrings++;
}
fs.writeFileSync(OUT, JSON.stringify(cat));
console.log(JSON.stringify({ startByte: start, bodyBytes: body.length, namespaces: namespaces.length, stringKeys: strings, nonStringAttrs: nonStrings, outBytes: fs.statSync(OUT).size, hasU2014Residue: /u2014|u2026/.test(json) }, null, 1));
