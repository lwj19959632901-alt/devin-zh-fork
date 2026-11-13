import fs from 'node:fs';
import path from 'node:path';

function countLeaves(v) {
  if (typeof v === 'string') return 1;
  if (Array.isArray(v)) return v.reduce((n, x) => n + countLeaves(x), 0);
  if (v && typeof v === 'object') return Object.values(v).reduce((n, x) => n + countLeaves(x), 0);
  return 0;
}
function collectStrings(v, out) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out);
  return out;
}
const file = process.argv[2];
const mode = process.argv[3] || 'json';
let value;
if (mode === 'json') value = JSON.parse(fs.readFileSync(file, 'utf8'));
else throw new Error('unsupported mode');
const top = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).length : 0;
const leaves = countLeaves(value);
const strings = collectStrings(value, []);
const cjk = strings.filter(s => /[\u4e00-\u9fff]/.test(s)).length;
const bytes = fs.statSync(file).size;
console.log(JSON.stringify({ file: path.basename(file), topKeys: top, leaves, cjk, bytes }));
