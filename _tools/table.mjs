import fs from 'node:fs';
import path from 'node:path';
const root = process.argv[2];
function leaves(v){ if(typeof v==='string')return 1; if(Array.isArray(v))return v.reduce((n,x)=>n+leaves(x),0); if(v&&typeof v==='object')return Object.values(v).reduce((n,x)=>n+leaves(x),0); return 0; }
function walk(d){ const out=[]; for(const e of fs.readdirSync(d,{withFileTypes:true})){ const p=path.join(d,e.name); if(e.isDirectory()) out.push(...walk(p)); else out.push(p);} return out; }
const files=walk(root).sort();
for(const f of files){
  const rel=path.relative(root,f).split(path.sep).join('/');
  const bytes=fs.statSync(f).size;
  let entries='—';
  if(f.endsWith('.json')){ try{ entries=String(leaves(JSON.parse(fs.readFileSync(f,'utf8')))); }catch{ entries='ERR'; } }
  console.log(`${rel}\t${entries}\t${bytes}`);
}
