// 02-extract-review.mjs（v2）—— 提取 review 目录
import fs from "node:fs";
import { readTemplateBody, decodeTemplateLiteral } from "./lib-escape.mjs";

const SRC = "C:/Devin/App/resources/app/out/vs/sessions/sessions.desktop.main.js.en-backup";
const OUT = "{{LOCAL_PATH}}";
const START = 14388812 + "JSON.parse(`".length;

const body = readTemplateBody(SRC, START);
const json = decodeTemplateLiteral(body);
const cat = JSON.parse(json);
fs.writeFileSync(OUT, JSON.stringify(cat));
const ns = Object.keys(cat);
let strings = 0, non = 0;
for (const n of ns) { const v = cat[n]; if (v && typeof v === "object") for (const k of Object.keys(v)) typeof v[k] === "string" ? strings++ : non++; else non++; }
console.log(JSON.stringify({ namespaces: ns.length, stringKeys: strings, nonStringAttrs: non, residue: /u2014|u2026/.test(json) }, null, 1));
