const fs = require('node:fs');
const vm = require('node:vm');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const sandbox = Object.create(null);
vm.createContext(sandbox);
const wrapped = src + '\n;globalThis.__OUT__={DICT: typeof DICTIONARY!=="undefined"?DICTIONARY:null,RULES: typeof REGEX_RULES!=="undefined"?REGEX_RULES:null};';
try { vm.runInContext(wrapped, sandbox, { timeout: 5000 }); } catch (e) { console.log(JSON.stringify({file, error: String(e).slice(0,200)})); process.exit(0); }
const d = sandbox.__OUT__.DICT, r = sandbox.__OUT__.RULES;
const k = d ? Object.keys(d).length : 0;
console.log(JSON.stringify({file: require('node:path').basename(file), dict: k, rules: Array.isArray(r) ? r.length : 0, bytes: fs.statSync(file).size}));
