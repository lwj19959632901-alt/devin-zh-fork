const prompt = process.argv[process.argv.length - 1];
const m = prompt.lastIndexOf('{"');
const input = m >= 0 ? JSON.parse(prompt.slice(m)) : {};
const obj = {};
for (const k of Object.keys(input)) obj[k] = 'VS Code 中文';
process.stdout.write('[cloud:spark-x2.6]\n' + JSON.stringify(obj) + '\n');
