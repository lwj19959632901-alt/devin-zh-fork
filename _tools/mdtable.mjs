import fs from 'node:fs';
import path from 'node:path';
const root=process.argv[2];
const skip=new Set(['SOURCE.md']);
function leaves(v){if(typeof v==='string')return 1;if(Array.isArray(v))return v.reduce((n,x)=>n+leaves(x),0);if(v&&typeof v==='object')return Object.values(v).reduce((n,x)=>n+leaves(x),0);return 0;}
function walk(d){const out=[];for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())out.push(...walk(p));else out.push(p);}return out;}
for(const f of walk(root).sort()){
  const rel=path.relative(root,f).split(path.sep).join('/');
  if(skip.has(rel))continue;
  const bytes=fs.statSync(f).size;
  const kb=(bytes/1024).toFixed(1);
  let entries='—';
  if(f.endsWith('.json')){try{entries=leaves(JSON.parse(fs.readFileSync(f,'utf8'))).toLocaleString('en-US');}catch{entries='解析失败';}}
  console.log(`| \`${rel}\` | ${entries} | ${kb} KB |`);
}
