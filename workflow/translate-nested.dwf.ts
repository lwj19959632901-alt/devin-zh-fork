// 把 21 个嵌套命名空间的 680 条英文文案翻译成简体中文，产 fill jsonl。
// 模型：Start Plan / GLM-5.3-Flash（由 CreateWorkflow 的 subagent_model 指定）。
// 输入：dict/_work/nested-gaps.json（{ns, key, en}[]，key 用 ~> 表示嵌套路径）
// 输出：dict/_work/fill-glm53f-<i>.jsonl（merge-fills 可直接消费）

interface Entry {
  /** i18next 命名空间。 */
  ns: string;
  /** 嵌套路径，用 ~> 连接。 */
  key: string;
  /** 英文原文。 */
  en: string;
}

interface BatchResult {
  /** 译文条目；缺失的由脚本判为 rejected。 */
  items: { ns: string; key: string; zh: string }[];
}

const raw = await files.read("devin-nested-gaps.json");
const entries = JSON.parse(raw) as Entry[];
const BATCH = 40;

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** 占位符签名（{{x}} 与 {0}/%s），用于校验译文没吞变量。 */
function slots(s: string): string {
  const m = s.match(/\{\{[^{}]*\}\}|\{[A-Za-z0-9_.]+\}|%[sd\d]/g) || [];
  return m.sort().join("\u0001");
}

const batches = chunks(entries, BATCH);
const keep = new Set<string>();
const reused = new Set<string>();
for (const e of entries) keep.add(`${e.ns}::${e.key}`);

const WRITER =
  "const fs=require('fs');const p=process.argv[1];const d=process.argv[2];" +
  "fs.mkdirSync(require('path').dirname(p),{recursive:true});fs.writeFileSync(p,d,'utf8');" +
  "console.log('WROTE '+p+' '+d.split('\\n').length);";

const RULES =
  "只做简体中文 UI 文案翻译。硬规则：\n" +
  "1) 原样保留占位符 {{name}}、{0}、%s、%1$s，数量和名字都不能变；\n" +
  "2) 品牌与产品名保留英文：Devin、Windsurf、Codeium、GitHub、Git、PR、CLI、MCP、API、SDK、IDE；\n" +
  "3) 统一术语：session=会话、agent=智能体、repository=仓库、review=审查、automation=自动化、schedule(s)=定时任务、workspace=工作区、role/permission=角色/权限、secret=密钥、playbook=剧本；\n" +
  "4) 不要解释、不要加标点以外的内容，不要输出 Markdown；\n" +
  "5) 只输出一个 JSON 对象，形如 {\"<ns>::<key>\":\"<译文>\"}，键必须与输入逐字一致；\n" +
  "6) 翻译不通或本就该保留英文的（纯品牌/纯标识符），值留空字符串。";

const written: string[] = [];
let totalOk = 0;
let totalEmpty = 0;
let totalBad = 0;

phase("翻译 21 个命名空间的 680 条文案");

await Promise.all(
  batches.map(async (batch, bi) => {
    const payload = batch.map((e) => ({ id: `${e.ns}::${e.key}`, en: e.en }));
    const ask =
      `把下面 ${batch.length} 条英文 UI 文案翻译成简体中文。\n${RULES}\n\n输入：\n` +
      JSON.stringify(payload, null, 0) +
      `\n\n输出要求：一个 JSON 对象，键是输入的 id 字段，值是译文。`;

    const worker = agent(`翻译员-${bi + 1}`);
    let got: Record<string, string> = {};
    try {
      const res = await worker.ask<BatchResult>(ask);
      for (const it of res.items || []) {
        if (it && it.ns && it.key && typeof it.zh === "string") got[`${it.ns}::${it.key}`] = it.zh;
      }
    } catch (err) {
      log(`第 ${bi + 1} 批返回无法解析，按 0 条记录：${String(err).slice(0, 120)}`);
    }

    const lines: string[] = [];
    for (const e of batch) {
      const id = `${e.ns}::${e.key}`;
      const zh = (got[id] || "").trim();
      if (!zh) {
        totalEmpty += 1;
        continue;
      }
      if (slots(zh) !== slots(e.en)) {
        totalBad += 1;
        continue;
      }
      lines.push(
        JSON.stringify({
          class: "i18next",
          module: e.ns,
          key: e.key,
          zh,
          status: "ok",
          provenance: "mt-glm-5.3-flash",
          machine: "main",
        }),
      );
    }

    const file = `devin-fill-glm53f-${bi + 1}.jsonl`;
    const body = lines.length ? lines.join("\n") + "\n" : "";
    const write = await world.run("node", ["-e", WRITER, file, body], { output: "discard" });
    if (write.exitCode !== 0) {
      log(`第 ${bi + 1} 批写盘失败，退出码 ${write.exitCode}`);
      return;
    }
    written.push(file);
    totalOk += lines.length;
    report({ batch: bi + 1, entries: batch.length, ok: lines.length, empty: batch.length - lines.length });
    log(`第 ${bi + 1}/${batches.length} 批：${lines.length}/${batch.length} 条`);
  }),
);

phase("核对产出与原表是否一一对应");
const check = await world.run(
  "node",
  [
    "-e",
    "const fs=require('fs');" +
      "const want=JSON.parse(fs.readFileSync('devin-nested-gaps.json','utf8'));" +
      "const seen=new Set();let dup=0;" +
      "for(const f of fs.readdirSync('.').filter(x=>/^devin-fill-glm53f-.*\\.jsonl$/.test(x))){" +
      "for(const line of fs.readFileSync(f,'utf8').split('\\n')){" +
      "if(!line.trim())continue;const r=JSON.parse(line);const k=r.module+'::'+r.key;if(seen.has(k))dup++;seen.add(k);}}" +
      "const missing=want.filter(e=>!seen.has(e.ns+'::'+e.key)).map(e=>e.ns+'::'+e.key);" +
      "console.log(JSON.stringify({want:want.length,got:seen.size,dup,missing:missing.length,sample:missing.slice(0,8)}));",
  ],
  { timeoutMs: 120000 },
);

log(`核对结果：${check.stdout.trim()}`);

return {
  conclusion:
    `已产出 ${totalOk} 条译文（空/保留英文 ${totalEmpty} 条，占位符不符拒收 ${totalBad} 条），` +
    `写入 ${written.length} 个 fill 分片；核对输出见 verified。`,
  findings: [],
  verified: [check.stdout.trim()],
  notCovered: ["未合并进词库、未重打补丁（由后续 merge-fills / dict-dom / patch 完成）"],
};
