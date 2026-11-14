// 补译上一轮缺失的 40 条（批次缩小到 10，避免推理模型把输出预算吃掉）。
interface Entry {
  /** i18next 命名空间。 */
  ns: string;
  /** 嵌套路径（~> 连接）。 */
  key: string;
  /** 英文原文。 */
  en: string;
}

interface BatchResult {
  /** 译文条目。 */
  items: { ns: string; key: string; zh: string }[];
}

const raw = await files.read("devin-nested-missing.json");
const entries = JSON.parse(raw) as Entry[];
const BATCH = 10;

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function slots(s: string): string {
  const m = s.match(/\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}|%[sd\d]/g) || [];
  return m.sort().join("\u0001");
}

const batches = chunks(entries, BATCH);
const WRITER =
  "const fs=require('fs');const p=process.argv[1];const d=process.argv[2];" +
  "fs.mkdirSync(require('path').dirname(p),{recursive:true});fs.writeFileSync(p,d,'utf8');" +
  "console.log('WROTE '+p+' '+d.split('\\n').length);";

const RULES =
  "只做简体中文 UI 文案翻译。硬规则：\n" +
  "1) 原样保留占位符 {{name}}、{0}、%s、%1$s，数量和名字都不能变；\n" +
  "2) 品牌与产品名保留英文：Devin、Windsurf、Codeium、GitHub、Git、PR、CLI、MCP、API、SDK、IDE；\n" +
  "3) 统一术语：session=会话、agent=智能体、repository=仓库、review=审查、automation=自动化、schedule(s)=定时任务、workspace=工作区、role/permission=角色/权限、secret=密钥、playbook=剧本；\n" +
  "4) 不要解释、不要输出 Markdown；\n" +
  "5) 只输出一个 JSON 对象，形如 {\"<ns>::<key>\":\"<译文>\"}，键与输入逐字一致；\n" +
  "6) 本就该保留英文的（纯品牌/纯标识符），值留空字符串。";

const written: string[] = [];
let ok = 0;

phase("补译上一轮缺失的 40 条");

await Promise.all(
  batches.map(async (batch, bi) => {
    const payload = batch.map((e) => ({ id: `${e.ns}::${e.key}`, en: e.en }));
    const ask =
      `把下面 ${batch.length} 条英文 UI 文案翻译成简体中文。\n${RULES}\n\n输入：\n` +
      JSON.stringify(payload, null, 0) +
      `\n\n输出要求：一个 JSON 对象，键是输入的 id 字段，值是译文。`;

    const worker = agent(`补译员-${bi + 1}`);
    let got: Record<string, string> = {};
    try {
      const res = await worker.ask<BatchResult>(ask);
      for (const it of res.items || []) {
        if (it && it.ns && it.key && typeof it.zh === "string") got[`${it.ns}::${it.key}`] = it.zh;
      }
    } catch (err) {
      log(`第 ${bi + 1} 批解析失败：${String(err).slice(0, 120)}`);
    }

    const lines: string[] = [];
    for (const e of batch) {
      const zh = (got[`${e.ns}::${e.key}`] || "").trim();
      if (!zh || slots(zh) !== slots(e.en)) continue;
      lines.push(
        JSON.stringify({
          class: "i18next",
          module: e.ns,
          key: e.key,
          zh,
          en: e.en,
          status: "ok",
          provenance: "mt-glm-5.3-flash",
          machine: "main",
        }),
      );
    }
    const file = `devin-fill-glm53f2-${bi + 1}.jsonl`;
    const write = await world.run("node", ["-e", WRITER, file, lines.length ? lines.join("\n") + "\n" : ""], {
      output: "discard",
    });
    if (write.exitCode !== 0) return;
    written.push(file);
    ok += lines.length;
    report({ batch: bi + 1, entries: batch.length, ok: lines.length });
    log(`补译第 ${bi + 1}/${batches.length} 批：${lines.length}/${batch.length} 条`);
  }),
);

phase("核对补译覆盖");
const check = await world.run(
  "node",
  [
    "-e",
    "const fs=require('fs');" +
      "const want=JSON.parse(fs.readFileSync('devin-nested-missing.json','utf8'));" +
      "const seen=new Set();" +
      "for(const f of fs.readdirSync('.').filter(x=>/^devin-fill-glm53f2-.*\\.jsonl$/.test(x))){" +
      "for(const line of fs.readFileSync(f,'utf8').split('\\n')){if(!line.trim())continue;const r=JSON.parse(line);seen.add(r.module+'::'+r.key);}}" +
      "const missing=want.filter(e=>!seen.has(e.ns+'::'+e.key)).map(e=>e.ns+'::'+e.key);" +
      "console.log(JSON.stringify({want:want.length,got:seen.size,missing:missing.length,sample:missing.slice(0,10)}));",
  ],
  { timeoutMs: 60000 },
);
log(`核对：${check.stdout.trim()}`);

return {
  conclusion: `补译产出 ${ok} 条（目标 40 条），写成 ${written.length} 个分片；核对输出见 verified。`,
  findings: [],
  verified: [check.stdout.trim()],
  notCovered: ["未合并、未重打补丁"],
};
