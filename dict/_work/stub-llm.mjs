// 车道桩：模拟 llm.mjs 的若干输出形态，用来验证 fill-missing 的剥离/兜底/拒绝路径
// 模式取自环境变量 STUB_MODE：good | drop-placeholder | nonsense | fenced
// 调用形态与真车道一致：node stub-llm.mjs chat --cloud spark "<prompt>"
const mode = process.env.STUB_MODE || 'good';
const prompt = process.argv[process.argv.length - 1];
const m = prompt.lastIndexOf('{"');
const input = m >= 0 ? JSON.parse(prompt.slice(m)) : {};

let out;
if (mode === 'nonsense') {
  out = '我无法完成这个请求。';
} else {
  const obj = {};
  for (const k of Object.keys(input)) {
    const en = input[k];
    if (mode === 'drop-placeholder') obj[k] = en.replace(/\{\{[^}]*\}\}/g, '').replace(/\{[0-9]+\}/g, '') + '的中文';
    else if (mode === 'inject-placeholder') obj[k] = `中文{{bogus}}`;
    else obj[k] = `中文：${en}`;
  }
  out = JSON.stringify(obj);
  if (mode === 'fenced') out = '```json\n' + out + '\n```';
}
// 模拟 llm.mjs 首行车道横幅
process.stdout.write('[cloud:spark-x2.6（讯飞 MaaS 免费额度）]\n' + out + '\n');
