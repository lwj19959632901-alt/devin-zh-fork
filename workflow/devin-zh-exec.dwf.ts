// Devin Desktop 汉化补丁 · 执行工作流（v2：并入方法论对照审的 5 条硬化条款）
// 依据：DESIGN.md v3 + 对照审（harness/cordis/book）结论
// 原则：翻译全走 world.run 脚本 + llm.mjs --cloud spark（spark-x2.6 全量模型），
//       子代理只做代码与校验，不逐条翻译。
//
// ⚠ 已归档（2026-11-14）：本脚本于 Devin 迁到 D:\Devin 之前编写，阶段 2「重装取官方原件」
//   与若干提示词里的路径仍是 C:\Devin\App。若要重跑，必须先把这些路径改成 D 盘，
//   并确认阶段 2 的重装不会冲掉用户数据；否则只会得到一次无意义的 C 盘重装。
//   日常重打补丁不要跑工作流，直接 `node bin/devin-zh.mjs patch`（默认已指向 D）。

interface GateCheck {
  /** 受管文件相对路径。 */
  file: string;
  /** 是否与官方基线一致。 */
  ok: boolean;
  /** 实测哈希或缺失原因。 */
  detail: string;
}

interface GateReport {
  /** product.json 的 commit。 */
  commit: string;
  /** pristine / patched / unknown。 */
  verdict: string;
  /** 官方基线是否已记录。 */
  officialRecorded: boolean;
  checks: GateCheck[];
}

interface GapCounts {
  /** i18next translation 缺口条数。 */
  translation: number;
  /** i18next review 缺口条数。 */
  review: number;
  /** 语言包 A 桶缺口（模块在、缺键）。 */
  langpackA: number;
  /** 语言包 B 桶缺口（模块不在）。 */
  langpackB: number;
  /** 合计。 */
  total: number;
}

interface FillStats {
  /** 批次名。 */
  batch: string;
  /** 本批完成条数。 */
  done: number;
  /** 质量门拒绝条数。 */
  rejected: number;
  /** 剩余待译条数。 */
  remaining: number;
}

interface TestStats {
  /** node --test 通过数。 */
  passed: number;
  /** 失败数。 */
  failed: number;
  /** 退出码。 */
  exitCode: number;
}

interface BehaviorStats {
  /** 抽样断言通过数。 */
  checks: number;
  /** 失败数。 */
  failures: number;
  /** 退出码。 */
  exitCode: number;
}

interface PatchOutcome {
  /** 是否成功应用。 */
  applied: boolean;
  /** --verify 是否通过。 */
  verifyOk: boolean;
  /** 失败时是否已自动还原。 */
  restored: boolean;
  /** 实际改动的受管文件。 */
  modified: string[];
}

interface ReviewFinding {
  /** 文件或日志位置。 */
  where: string;
  /** 一句话问题。 */
  what: string;
  /** 证据。 */
  evidence: string;
  /** verified / unconfirmed。 */
  status: "verified" | "unconfirmed";
  /** 严重度。 */
  severity: "low" | "medium" | "high";
}

const FORK = "{{LOCAL_PATH}}";
const INSTALLER = "C:/Devin/_work/DevinUserSetup-x64-3.12.59.exe";

function parseJson<T>(text: string): T {
  return JSON.parse(text) as T;
}

const HARDEN =
  "【硬化条款（方法论对照审，必须全部落实）】" +
  "H1 单实例锁：patch/restore/rollback 入口用 O_EXCL 建锁（<app>/out/.devin-zh.lock，含 pid+时间戳），过期锁按 pid 存活判定回收；" +
  "H2 restore 事务化：先全量校验所有 .en-backup 与 state.hash，全部通过才单事务写回；任一缺失即中止，不允许半还原；" +
  "H3 写操作全覆盖：product.json、快捷方式改指、旧扩展配置、检测器扩展、语言偏好备份，全部进同一 journal/manifest；卸载脚本按“我们创建过什么”逐项清理；" +
  "H4 层状态三态：layers 从布尔改为 ok/degraded/skipped + 文件清单 + degraded[]，--verify 与检测器都读它；pack 缺失不得 exit 0 静默；" +
  "H5 逃生阀可逆：--force-unknown 必须先落完整备份并写 ack 文件，否则拒绝；restore 支持“从 .en-backup 还原 + 显式确认”分支；" +
  "H6 数字从产物读：验收断言一律从 dict/gaps.json、dict/report.json、dict/plural-report.json、dict/dict-manifest.json 读实际值并带容差，禁止写死 DESIGN 散文里的数字；" +
  "H7 丢弃键留痕：unknown-key 丢弃按命名空间出清单（dict/dropped-keys.json）并在报告里抽样；" +
  "H8 标点归一审计：U+2018/2019/201C/201D/2013/2014 归一化后匹配，报告里留痕；" +
  "H9 品牌 lint：英文含 Devin 而译文含 VS Code/Windsurf/Cursor 的条目拒收，进 rejected.jsonl；" +
  "H10 语言偏好可逆：原值写入独立 key 并在 state 记录，--restore 输出恢复步骤；不改用户偏好则文档写明；" +
  "H11 看门狗：acorn 子进程与每个 llm.mjs 调用都要超时/空闲看门狗，挂住即 kill 并报错，不能把 wrapper 卡死。";

phase("搭建工装并核对构建指纹");

const rig = await agent("工装搭建员").ask<string>(
  "在 " + FORK + "/tools 下写四个 Node 22 脚本（纯 ESM，无第三方依赖；acorn 可从 recon/upstream/node_modules/acorn 复制）：" +
  "1) gate-check.mjs：读 C:/Devin/App/resources/app/product.json 的 commit 与 checksums，校验 5 个受管文件（sessions、chat、语言包 main.i18n.json、webapp chunk entry-host-editor-mode-menu-*.js、nls.messages.json）的 SHA-256 是否等于 builds.official 基线（" + FORK + "/dict/builds.official.json，缺则 officialRecorded=false）；--json 输出 {commit,verdict,officialRecorded,checks}；--record-official 把实测哈希写入基线（仅当 verdict=pristine）。checksums 为 base64 无填充 43 字符。" +
  "2) derive-gaps.mjs：从 sessions.desktop.main.js.en-backup 流式提取 en 目录（translation/review 两个 JSON.parse 字面量，偏移约 13077173/14388808，禁整读），与 staging 的 klarkxy/upstream/goodway 词典合并求缺口；按 nls.keys.json × 语言包 main.i18n.json 求 A/B 两桶；输出 " + FORK + "/dict/gaps.json 与 stdout {translation,review,langpackA,langpackB,total}；额外产出 dict/dropped-keys.json（被丢弃的 unknown key 按命名空间分组）与 dict/report.json（含 plural-report 统计）。" +
  "3) fill-missing.mjs：读 gaps.json，分批调 llm.mjs（node C:/Users/<user>/.zcode/skills/local-ai/llm.mjs chat --cloud spark \"<prompt>\"，剥首行车道横幅，每批 20-40 条、JSON 进出、增量 jsonl 落盘 " + FORK + "/dict/_work/、--resume 断点续跑、id 带时间戳+pid），产 zh.fill.translation.json / zh.fill.review.json / langpack.fill.json（value 带 provenance mt-spark-x2.6）与 dict-manifest.json；占位符 {{x}}/{0}/<tag>/&&F 逐条对齐，不过关进 rejected.jsonl；" + HARDEN + "（H7/H8/H9/H11 在 fill-missing 里落地：丢弃键留痕、标点归一、品牌 lint、超时看门狗）；支持 --batch devin 与 --batch rest。" +
  "4) behavior-check.mjs：行为级验收——载入打补丁后的 bundle，抽取注入的 zh 目录，断言：350 个命名空间全覆盖、抽样 200 个 key 的译文含 CJK、抽样 50 条占位符格式不变、DOM 层白名单样例命中且聊天/代码区不命中；输出 {checks,failures}，失败非零退出。" +
  "四个脚本各写 README 用法；写完后自测 gate-check --json。只写 " + FORK + "/tools 与 dict 下文件，绝不改 C:/Devin。报告：四个脚本路径 + gate-check 实测输出摘要。"
);

const gateRaw = await world.run("node", [FORK + "/tools/gate-check.mjs", "--json"], { timeoutMs: 600000 });
log("门禁原始输出：" + gateRaw.stdout.slice(0, 1200));
const gate = parseJson<GateReport>(gateRaw.stdout.trim());
log("构建 " + gate.commit + " 状态=" + gate.verdict + " 官方基线=" + String(gate.officialRecorded));

phase("取得官方原件并建立独立哈希基线");

let official = gate.officialRecorded && gate.verdict === "pristine";
if (!official) {
  const restore = await agent("官方原件恢复员").ask<string>(
    "目标：把 C:/Devin/App 恢复成官方 3.12.59 原件并建立独立哈希基线。步骤：" +
    "1) 关闭 Devin（含 inno_updater.exe），确认无残留进程；2) 静默卸载 C:/Devin/App/unins000.exe（/VERYSILENT /SUPPRESSMSGBOXES /NORESTART，必须用 pwsh 传参，禁止从 Git Bash 直接跑以免 MSYS 改写参数）；" +
    "3) 静默重装 " + INSTALLER + " 到 C:/Devin/App（/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR=C:\\Devin\\App）；" +
    "4) 运行 node " + FORK + "/tools/gate-check.mjs --record-official 建立基线，再 --json 核对 verdict=pristine 且 officialRecorded=true；" +
    "5) 不启动 Devin。任一步失败就停下如实报告。只改 C:/Devin/App 与应用进程，不碰 UserData。"
  );
  log("官方原件恢复：" + restore.slice(0, 600));
  const gate2Raw = await world.run("node", [FORK + "/tools/gate-check.mjs", "--json"], { timeoutMs: 600000 });
  const gate2 = parseJson<GateReport>(gate2Raw.stdout.trim());
  official = gate2.officialRecorded && gate2.verdict === "pristine";
  log("复核：状态=" + gate2.verdict + " 基线=" + String(gate2.officialRecorded));
}

phase("推导三类缺口并落盘清单");

const gapRun = await world.run("node", [FORK + "/tools/derive-gaps.mjs"], { timeoutMs: 1800000 });
const gaps = parseJson<GapCounts>(gapRun.stdout.trim());
log("缺口：translation=" + gaps.translation + " review=" + gaps.review + " A=" + gaps.langpackA + " B=" + gaps.langpackB + " 合计=" + gaps.total);

phase("用讯飞 spark-x2.6 批量补译第一批");

const fill1Run = await world.run("node", [FORK + "/tools/fill-missing.mjs", "--batch", "devin", "--resume"], { timeoutMs: 5400000 });
const fill1 = parseJson<FillStats>(fill1Run.stdout.trim());
log("第一批：" + JSON.stringify(fill1));

phase("用讯飞 spark-x2.6 批量补译第二批（全量）");

const fill2Run = await world.run("node", [FORK + "/tools/fill-missing.mjs", "--batch", "rest", "--resume"], { timeoutMs: 10800000 });
const fill2 = parseJson<FillStats>(fill2Run.stdout.trim());
log("第二批（全量）：" + JSON.stringify(fill2));

phase("实现补丁器并在副本上自测");

const impl = await agent("补丁器实现员").ask<string>(
  "按 " + FORK + "/DESIGN.md v3 实现补丁器：代码 " + FORK + "/src，CLI " + FORK + "/bin，自测 " + FORK + "/_test。" +
  "必须落实 DESIGN 的：版本门禁与 builds.official 5 条；marker /*devin-zh-desktop:v1*/（写前 0 写后 1）；每文件新建正则；语言包版本门禁读 package.json.version；CJK 过滤只用于源键；同卷暂存 + journal 先落盘 + checksums 最后写；checksum 顺序（先判在不在 checksums）；旧扩展硬门禁；新增 zh locale 不改 en；退出检查含 inno_updater；acorn 走子进程 --max-old-space-size=4096；CLI：patch/--restore/--verify/--record-official/--rollback-dict/--force-unknown/--force-partial/--force-with-old-extension；bin/devin-zh.cmd wrapper + install-shortcuts.ps1。" +
  HARDEN + "（H1 锁、H2 restore 全量预校验、H3 写操作全覆盖、H4 三态、H5 逃生阀可逆、H6 数字从产物读、H7-H10 见 fill 与验收、H11 看门狗）。" +
  "词库从 " + FORK + "/dict 读三份 fill（缺文件降级不补全）。自测：node --test 全绿，且在 _test/app-fixture（.en-backup 只读副本）跑通 patch→verify→二次 patch(changed=0)→restore→与官方哈希一致；并跑 tools/behavior-check.mjs 证明注入层行为正确。绝不改 C:/Devin，绝不跑活体。报告：文件清单 + 测试数字 + DESIGN 任务对照表 + 硬化条款逐条完成情况。"
);
log("实现员报告摘要：" + impl.slice(0, 1200));

const testRun = await world.run("node", ["--test", FORK + "/_test"], { timeoutMs: 1800000 });
const passMatch = testRun.stdout.match(/^# pass (\d+)/m);
const failMatch = testRun.stdout.match(/^# fail (\d+)/m);
const testStats: TestStats = {
  passed: passMatch && passMatch[1] ? Number(passMatch[1]) : -1,
  failed: failMatch && failMatch[1] ? Number(failMatch[1]) : -1,
  exitCode: testRun.exitCode,
};
log("自测：" + JSON.stringify(testStats));

phase("在活体上应用补丁并跑脚本化验收");

// 阶段 6 的测试结果可能是缓存值（本轮曾被并发改词库干扰成 59/1），
// 活体前置门禁必须在阶段 7 现场重跑一次，不能复用缓存。
const preLive = await world.run("node", ["--test", FORK + "/_test"], { timeoutMs: 1800000 });
const prePass = preLive.stdout.match(/^# pass (\d+)/m);
const preFail = preLive.stdout.match(/^# fail (\d+)/m);
const liveStats: TestStats = {
  passed: prePass && prePass[1] ? Number(prePass[1]) : -1,
  failed: preFail && preFail[1] ? Number(preFail[1]) : -1,
  exitCode: preLive.exitCode,
};
log("活体前置复测：" + JSON.stringify(liveStats));

let patchOutcome: PatchOutcome = { applied: false, verifyOk: false, restored: false, modified: [] };
let behavior: BehaviorStats = { checks: 0, failures: 0, exitCode: 1 };
if (liveStats.exitCode === 0 && official) {
  const apply = await agent("补丁应用员").ask<string>(
    "前提已满足（官方基线就绪、自测全绿）。请：" +
    "1) 确认无第二实例：检查 <app>/out/.devin-zh.lock，存在且 pid 存活则立即中止报告；" +
    "2) 关闭 Devin 与 inno_updater；3) 若旧扩展目录 C:/Devin/extensions/n1n3vasthr33h.devin-zh-* 仍存在，卸载它（备份到 " + FORK + "/backup/old-extension/）；不存在则跳过并在报告里写明；" +
    "4) 运行 node " + FORK + "/bin/devin-zh.mjs patch（入口名以 README 为准）；5) node " + FORK + "/bin/devin-zh.mjs --verify；" +
    "6) verify 失败立即 --restore 并如实报告；7) 成功输出 JSON {applied,verifyOk,restored,modified}。绝不吞错误。" +
    "最后单独一行输出哨兵：PATCH_RESULT=<一行 JSON>（不要用代码块包裹，JSON 内不要换行）。" +
    HARDEN + "（应用时按 H1 持锁、H2 若回滚走全量预校验）。"
  );
  log("应用报告：" + apply.slice(0, 1200));
  const sentinel = apply.split(/\r?\n/).reverse().find((line) => line.trim().startsWith("PATCH_RESULT="));
  if (sentinel) {
    try {
      patchOutcome = parseJson<PatchOutcome>(sentinel.slice(sentinel.indexOf("PATCH_RESULT=") + 13).trim());
      log("解析补丁结果（哨兵行）：" + JSON.stringify(patchOutcome));
    } catch (e) {
      log("哨兵行 JSON 解析失败：" + String(e) + "；原文=" + sentinel.slice(0, 300));
    }
  } else {
    log("未找到 PATCH_RESULT 哨兵行，按未应用处理（restored 保持 false，不伪造已回滚）");
  }
  if (patchOutcome.applied) {
    const behRun = await world.run("node", [FORK + "/tools/behavior-check.mjs", "--json"], { timeoutMs: 900000 });
    try {
      behavior = parseJson<BehaviorStats>(behRun.stdout.trim());
    } catch {
      behavior = { checks: 0, failures: 1, exitCode: behRun.exitCode };
    }
    log("行为验收：" + JSON.stringify(behavior));
  }
} else {
  log("跳过活体应用：自测未全绿或官方基线未就绪");
}

phase("独立复核补丁与验收输出");

const review = await agent("独立复核员").ask<ReviewFinding[]>(
  "只读复核。对象：" + FORK + "/src 与 bin 实现、活体结果（patch=" + JSON.stringify(patchOutcome) + "，behavior=" + JSON.stringify(behavior) + "）、" + FORK + "/dict/dict-manifest.json。重点核对硬化条款 H1–H11 是否真的落地（锁、restore 全量预校验、写操作 journal 覆盖、三态、逃生阀可逆、数字从产物读、丢弃键留痕、标点归一、品牌 lint、语言偏好可逆、看门狗），以及门禁绕过、事务半截、checksum 漏算、marker 缺失、旧扩展残留、provenance 缺失、回滚不干净。审查方式：读代码/日志 + 跑只读检查（不改文件）。每条给 where/what/evidence/status/severity，最多 12 条，按严重度排序。"
);

phase("汇总结果并交付报告");

const findingsLine = review.map((f) => "- [" + f.severity + "/" + f.status + "] " + f.where + " — " + f.what).join("\n");
await artifact.markdown(
  "report",
  [
    "# Devin Desktop 汉化补丁 · 执行报告",
    "",
    "## 构建与门禁",
    "- commit: " + gate.commit,
    "- 门禁状态: " + gate.verdict + "，官方基线: " + String(gate.officialRecorded),
    "",
    "## 缺口与补译（spark-x2.6）",
    "- translation " + gaps.translation + " / review " + gaps.review + " / 语言包 A " + gaps.langpackA + " / B " + gaps.langpackB,
    "- 第一批: " + JSON.stringify(fill1),
    "- 第二批: " + JSON.stringify(fill2),
    "",
    "## 补丁与验收",
    "- 活体应用: " + JSON.stringify(patchOutcome),
    "- 自测: " + JSON.stringify(testStats),
    "- 行为验收: " + JSON.stringify(behavior),
    "",
    "## 独立复核",
    findingsLine || "- 无发现",
  ].join("\n"),
  { title: "Devin 汉化补丁执行报告", description: "门禁、spark 补译、补丁应用、行为验收与独立复核", primary: true }
);

return {
  conclusion:
    "汉化补丁按 DESIGN v3 + 硬化条款执行：门禁 " + gate.verdict + "，补译 " + fill1.done + "+" + fill2.done + " 条，活体应用 " + String(patchOutcome.applied) + "、verify " + String(patchOutcome.verifyOk) + "、行为断言 " + behavior.checks + " 通过 / " + behavior.failures + " 失败。",
  findings: review,
  verified: [
    "gate-check 独立哈希基线（commit " + gate.commit + "）",
    "node --test：" + testStats.passed + " 通过 / " + testStats.failed + " 失败",
    "补丁 --verify：" + String(patchOutcome.verifyOk),
    "行为验收：checks=" + behavior.checks + " failures=" + behavior.failures,
  ],
  notCovered: [
    "界面四屏截图人眼复核（须主会话 computer-use）",
    "Devin OTA 升级后的自动重打实测",
    "ja/pt/es locale 回退时序（H10 已记偏好，仍待实测）",
  ],
};
