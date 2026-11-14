# tools/ —— 汉化流水线的四个独立脚本

四个脚本都是 **纯 ESM、Node ≥22、零第三方依赖**（`--parse` 用的 acorn 已 vendored 在 `tools/vendor/acorn/`，MIT/Apache 双许可，出处见同目录 `NOTICE.md`）。
四者**只读安装目录**（默认 `D:\Devin\App`，不存在时回退 `C:\Devin\App`），任何写入都落在本仓 `dict/` 与 `tools/` 下。

```
gate-check.mjs    体检：5 个受管文件现在是什么状态（原装/已打补丁/被改坏）
      │
derive-gaps.mjs   算账：还缺哪些翻译 + 丢弃键/标点/复数审计，写成 dict/gaps.json 等
      │
fill-missing.mjs  补空：分批走 llm.mjs 机翻缺口，产出 fill 层 + dict-manifest.json
      │
behavior-check.mjs 验收：载入打补丁后的 bundle，跑 i18n + DOM 行为断言
```

推荐顺序就是上面这个顺序。`derive-gaps` 与 `fill-missing` 之间可以反复跑（`fill-missing --resume` 幂等）。
每个脚本的独立用法也各有 `README.<name>.md`。

---

## 1. gate-check.mjs

校验 5 个受管文件的 SHA-256，回答一个问题：**这份安装现在能不能作为「官方基线」**。

```bash
node tools/gate-check.mjs                 # 人读表格
node tools/gate-check.mjs --json          # 机器读
node tools/gate-check.mjs --json --all-checksums
node tools/gate-check.mjs --parse         # 额外用 acorn 解析 3 个 bundle（+21s）
node tools/gate-check.mjs --record-official   # 仅 verdict=pristine 时允许
```

| 选项 | 说明 |
| --- | --- |
| `--json` | 输出 `{commit, verdict, officialRecorded, checks}`（另有 version/basis/packSource 等字段） |
| `--app <dir>` | 安装目录，默认 `D:\Devin\App\resources\app`（不存在时回退 C） |
| `--baseline <file>` | 官方基线，默认 `dict/builds.official.json`；不存在 → `officialRecorded=false` |
| `--record-official` | 把本次实测哈希写入基线；**只在 `verdict=pristine` 时允许**，否则退出码 5 |
| `--all-checksums` | 额外核验 product.json 全部 12 条 checksums（默认只核验受管文件里被覆盖的） |
| `--parse` | 用 vendored acorn 以 ESM 模式解析 3 个 JS bundle，确认没被改坏 |

### 5 个受管文件

| id | 路径 | 说明 |
| --- | --- | --- |
| `sessions` | `out/vs/sessions/sessions.desktop.main.js` | i18next 注入目标，product.json checksums 覆盖 |
| `chat` | `out/vs/workbench/windsurf-chat-client/index.js` | 同上 |
| `pack` | `<extensions>/language-pack-zh-hans*/translations/main.i18n.json` | 语言包；先查扩展根 `extensions.json`（应用自报的权威清单），再退回目录扫描 |
| `webapp` | `out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-*.js` | glob；基线键用**实际文件名**，chunk 改名即基线失效 |
| `nls` | `out/nls.messages.json` | nls 断言目标 |

### verdict 语义

| verdict | 含义 | 退出码 |
| --- | --- | --- |
| `pristine` | 5 个文件全部等于已记录的 `builds.official` 基线；**无基线时** = product.json 12/12 checksums 自洽 且 无引擎 marker | 0 |
| `patched` | 至少一个文件带引擎 marker（我们的补丁在场） | 3 |
| `divergent` | 有正面反证：checksums 覆盖但不符，或基线在册但不符且无 marker，或 acorn 解析失败 | 4 |
| （用法错误） | 参数/路径问题 | 2 |
| （环境错误） | 缺 product.json 等 | 6 |

每个 check 的 `state` 是 `official` / `patched` / `checksum-only` / `uncovered` / `divergent` / `missing`。
`uncovered` 不是坏消息：它表示「未录基线 + 无 marker + 不在 checksums 覆盖范围」，无法判定（语言包、webapp chunk 天生不在 checksums 里）。

### 为什么必须同时看 checksums 和 marker（2026-11-13 本机实证）

打补丁的一方会**回写 product.json 的 checksums**，让它和改后的文件一致。本机就是这种情况：

```
sessions  sha256=0468f2b0…  checksumMatch=true  ← checksums 说没问题
          但 builds.json 记的官方值是 51eb5985…，且文件里有 /*devin-zh-dom*/ ×1 / devin-zh-i18n ×1
```

所以**「checksums 全绿」不能证明没被动过**。反过来，没录基线时也只能靠「checksums 自洽 + 无 marker」推断原装。两者缺一都会误判——这是本工具要两个证据源的原因，也是 `basis` 字段存在的理由。

> 局限（写清楚，不掩盖）：无基线时的 `pristine` 是**推断**，能挡住「改了文件但没回写 checksums」，挡不住「改了文件 + 回写了 checksums + 抹掉了 marker」。真要确定性，只有两条路：从官方安装包取哈希，或在干净安装上 `--record-official` 后存档。

---

## 2. derive-gaps.mjs

从原装 bundle 提取英文目录，和三份社区词典合并后求缺口；再按 `nls.keys.json` × 语言包求 A/B 两桶缺口。

```bash
node tools/derive-gaps.mjs                # 写 dict/gaps.json，stdout 只打一行 JSON
node tools/derive-gaps.mjs --quiet        # 不打 stderr 进度
```

stdout 固定形状：

```json
{"translation":4796,"review":319,"langpackA":2286,"langpackB":3848,"total":11249}
```

| 选项 | 说明 |
| --- | --- |
| `--app <dir>` | 安装目录（取 product.json / nls / bundle） |
| `--dict <dir>` | 输出目录，默认 `<repo>/dict` |
| `--en-backup <file>` | 英文原样 bundle，默认 `…sessions.desktop.main.js.en-backup` |
| `--out <file>` | gaps.json 路径，默认 `<dict>/gaps.json` |
| `--quiet` | 静默 stderr |

### 提取方式（硬约束：54 MB bundle 绝不整读）

- 分块 4 MB **按字节**扫描 `JSON.parse(\`` 命中点（字符偏移会因 UTF-8 多字节漂移，这是踩过的坑）
- 从命中点读模板字面量到未转义的收尾反引号，跨块的反斜杠转义用 carry 携带，不会把 `\u` 劈成两半
- 字面量按**字节级**解码：`\n \r \t \xNN \uXXXX \u{...}`、代理对、行继续符（`\` + 换行）
- 第一个可解析目录 = `translation`，第二个 = `review`（与 `dict/_work/01/02-extract.mjs` 的既有口径一致）。若两者键数倒挂会在 stderr 告警并写 `inputs.enBackup.swapSuspected`

### 合并与缺口口径

- i18next：`klarkxy > upstream > goodway-MT`，先用者胜；goodway 是扁平 `"ns.key" → {English: 中文}`，需最长 ns 前缀匹配 + 英文逐字一致才收
- 词典层验收（`validatePair`）：`empty / identity / no-cjk / control-char / literal-unicode-escape / unbalanced-braces / placeholder-mismatch / tag-mismatch / percent-mismatch / percent-s-mismatch / mnemonic-missing`
- 语言包：`缺` = pack 里没有该键的**非空字符串条目**（不按「值是不是中文」判）。`A` = 模块在、缺键；`B` = 模块不在
- 助记符是**不对称**判定：中文丢掉 `&&F` 算缺陷（`mnemonic-missing`），中文额外补 `(&F)` 属正当本地化。自家 MT 输出走严格等量（见 §3）

### gaps.json 里有什么

```jsonc
{
  "schema": "devin-zh-gaps/v1",
  "build": { "commit": "...", "version": "1.141.2" },
  "inputs": { "enBackup": { "catalogs": [{ "class": "translation", "bodyStart": 13077189, "strings": 15539 }, …] }, … },
  "translation": { "enKeys": 15539, "merged": 10729, "gap": 4796, "entries": [{ "module", "key", "en", "srcHash", "scope" }] },
  "review":      { "enKeys": 1147,  "merged": 828,   "gap": 319,  "entries": [ … ] },
  "langpack":    { "gapA": [ … ], "gapB": [ … ], "identity": 685, "klarkxyCover": { "A": 194, "B": 229 } },
  "totals": { "translation": 4796, "review": 319, "langpackA": 2286, "langpackB": 3848, "total": 11249 },
  "scopeCounts": { "devin": 3982, "rest": 7267 }
}
```

`scope` 就是 §3 的 `--batch` 分类：`devin` = Devin 自有模块（`devin|sessions|klark|windsurf`）+ 高频 UI 前缀 + i18next 可见 UI 命名空间；其余为 `rest`。

### 额外审计产物（H7 / H8 / 复数）

| 文件 | 内容 |
| --- | --- |
| `dict/dropped-keys.json` | 被丢弃的 unknown key **按命名空间分组**：`namespaces[ns] = { total, unique, bySource, keys:[{source,key}] }`；`total` 是按来源计的条目数，`uniqueTotal` 是去重后的键数 |
| `dict/report.json` | 汇总报告：缺口数、丢弃键 top 命名空间 + 抽样、标点归一审计、复数统计；会保留旧报告里本工具不产出的段落（`webapp`/`layers` 等） |
| `dict/plural-report.json` | 复数成对统计（`families/halfPairs/details/suffixCounts`），兼容旧消费方的 `translation[]` + `families{}` 形状 |
| `gaps.json.droppedKeys` / `punctNormalization` / `plural` | 同样内容的摘要，方便只读 gaps.json 的调用方 |

**H8 标点归一**：`U+2018/U+2019/U+201C/U+201D/U+2013/U+2014` 只在**匹配**时映射为 `' " -`（`normalizePunct()`），不改写任何源键或译文；命中情况写进 `punctNormalization.samples`。实测本机 1.141.2 为 `total=0`，即三份社区词典与 bundle 的键名没有仅差排版标点的条目。

---

## 3. fill-missing.mjs

按 `gaps.json` 分批机翻，产出 fill 层与词库清单。

```bash
node tools/fill-missing.mjs --dry                       # 只切批，看要发多少批
node tools/fill-missing.mjs --batch devin               # 第一批：Devin 模块 + 可见 UI
node tools/fill-missing.mjs --batch rest --resume       # 续跑其余
node tools/fill-missing.mjs --limit 20 --size 20        # 自测：一批
```

| 选项 | 说明 |
| --- | --- |
| `--batch <devin\|rest\|all>` | 默认 `all`；`devin` = Devin 模块与可见 UI 命名空间 |
| `--resume` | 跳过 `dict/_work/fill-*.jsonl` 里已成功的条目 |
| `--dry` | 只切批并打印首批预览，不调车道 |
| `--size <20..40>` | 每批条数，默认 30（另有 4200 字符预算，超长条目单独成批） |
| `--conc <1..8>` | 并发批数，默认 2 |
| `--limit <N>` | 本次最多处理 N 条 |
| `--gaps <file>` / `--dict <dir>` | 输入/输出位置，默认 `dict/gaps.json` 与 `dict/` |
| `--llm <file>` | 车道，默认 `C:/Users/<user>/.zcode/skills/local-ai/llm.mjs` |
| `--timeout <ms>` | 单批总超时，默认 240000；每批最多重试 3 次；连续 20 批空回答即停 |
| `--idle-timeout <ms>` | 单批空闲看门狗，默认 90000；子进程在此期间**无任何 stdout/stderr** 即 kill（H11） |

### 车道与输出

- 调用形态：`node <llm.mjs> chat --cloud spark "<prompt>"`
- 首行车道横幅（`[cloud:spark-x2.6（讯飞 MaaS 免费额度）]`）会被剥掉；输出再剥 ` ```json ` 围栏、去尾逗号，才 `JSON.parse`
- 每批 prompt 内编号 `1..N`，要求模型回 `{"编号":"译文"}`；顺带按 30 条/批压字符预算

产出：

| 文件 | 内容 |
| --- | --- |
| `dict/zh.fill.translation.json` | i18next translation 补空 |
| `dict/zh.fill.review.json` | i18next review 补空 |
| `dict/langpack.fill.json` | 语言包 A+B 两桶补空 |
| `dict/dict-manifest.json` | 词库清单：`files[名].sha256` + 计数 + 校验规则 + 本次运行摘要 |
| `dict/_work/fill-<runTag>-<pid>.jsonl` | 增量进度（每批落盘，`status: ok / rejected`） |
| `dict/_work/rejected.jsonl` | 未过关条目：`reason` + `candidate` + `attempt` |

fill 取值形状（`src/dict.mjs` 的 `flattenFillDoc` 可直接吃）：

```json
{ "artifactShares": { "cancel": { "zh": "取消", "provenance": "mt-spark-x2.6", "class": "i18next", "srcHash": "…", "batch": 1, "at": "2026-11-13T…" } } }
```

### 断点续跑为什么不用 id 当键

题面要求 id 带「时间戳 + pid」前缀，那它**跨进程必然不同**，不能拿它当幂等键。
所以：`id` 只用于追踪单次尝试；续跑匹配用**内容键** `(class, module, key, srcHash)`，从所有 `fill-*.jsonl` 里收集 `status:ok` 的记录。

### 校验规则（不过关 → rejected.jsonl）

| 规则 | 说明 |
| --- | --- |
| `placeholder-mismatch` | `{{x}}` 与 `{0}/{name}` 多重集逐条相等（顺序不计） |
| `tag-mismatch` | `<tag>` 名称×次数相等 |
| `mnemonic-mismatch` | `&&F` 与 `(&F)` 均计 1，**总数严格相等**（自家输出从严） |
| `percent-mismatch` / `percent-s-mismatch` | `%%` / `%s` 计数相等 |
| `identifier-changed` | URL、反引号内代码、快捷键、CLI 参数逐字保留 |
| `path-changed` | 文件路径逐字保留 |
| `identity` / `no-cjk` / `control-char` / `unbalanced-braces` | 同 derive-gaps 口径 |
| `code-fence` / `explanation-prefix` / `wrapped-quotes` / `multi-paragraph` | 模型输出污染 |
| `brand-swapped` | **H9**：英文含 `Devin` 而译文含 `VS Code` / `Windsurf` / `Cursor` |
| `too-long` | `len(zh) ≤ max(12, 2×len(en)+10)` |
| `missing-in-response` / `batch-failed` | 模型漏回 / 整批三次都没解析出 JSON；watchdog kill 也归入 `batch-failed:watchdog-*` |

术语归一是**源感知**的兜底（`agents→智能体`、`repository→仓库` 等 7 条，只在英文源里出现该词时才替换），替换次数计入 manifest 的 `termFixes`。

### 硬化条款落地（H7 / H8 / H9 / H11）

| 条款 | 落点 |
| --- | --- |
| **H7 丢弃键留痕** | `finalize` 读 `dict/dropped-keys.json`，把 `total/uniqueTotal/bySource/namespaces/10 条 samples` 写进 `dict-manifest.json.droppedKeys`；文件缺失时 `present=false`，不静默 |
| **H8 标点归一** | `normalizePunct()` 把 U+2018/2019/201C/201D/2013/2014 映射为 `' " -` 后再做 identity/占位符/标识符比较；审计计数与 20 条样例写进 `dict-manifest.json.punctNormalization`，译文本身原样落盘 |
| **H9 品牌 lint** | `brandLint()`：英文含 `Devin`、译文含 `VS Code/Windsurf/Cursor` → `brand-swapped`，进 `rejected.jsonl` |
| **H11 看门狗** | 每次 `llm.mjs` 调用同时受 `--timeout`（总超时）与 `--idle-timeout`（无输出空闲）约束；命中即 `SIGKILL` 子进程并在 2 秒内强制收尾，本批记 `batch-failed:watchdog-<reason>`，wrapper 不会挂死 |

stdout 固定形状（工作流直接 `JSON.parse`）：

```json
{"batch":"devin","done":123,"rejected":4,"remaining":3912,"runTag":"…","filled":12345,"…":"…"}
```

`done` = 本次成功条数；`remaining` = 本批选中条目中尚未在 `fill-*.jsonl` 里成功的数量（含被 `--limit` 截断的）。

---

## 4. behavior-check.mjs

载入**打补丁后**的 bundle，抽取注入的 zh 目录，做行为级断言（不是只看文件哈希）。

```bash
node tools/behavior-check.mjs --json                 # 活体默认路径
node tools/behavior-check.mjs --json --bundle <file> # 指定 bundle（fixture / 副本）
node tools/behavior-check.mjs --bundle <file>        # 人读表格
```

| 选项 | 说明 |
| --- | --- |
| `--json` | stdout 只输出 `{checks, failures, …}` |
| `--bundle <file>` | 默认 `<app>\out\vs\sessions\sessions.desktop.main.js`（app 默认 D:\Devin\App\resources\app） |
| `--app <dir>` | 只用于推导默认 bundle 路径 |
| `--min-namespaces N` | 命名空间下限，默认 350（fixture 可调小） |
| `--cjk-sample N` | CJK 抽样条数，默认 200 |
| `--placeholder-sample N` | 格式抽样条数，默认 50 |
| `--dom-sample N` | DOM 白名单抽样条数，默认 10 |

### 断言

1. **命名空间全覆盖**：从 bundle 里两个 `JSON.parse(\`…\`)` 字面量取 en 目录（translation 应 350 ns），与注入载荷 `const P={translation:{…}}` 的 ns 集合对账；缺失即失败。
2. **CJK 抽样**：对 200 条 `(en, zh)` 断言译文含 CJK；纯品牌/符号（如 `Devin`、`100%`）按白名单放过。
3. **格式抽样**：对 50 条含 `{{x}}` / `{0}` / `<tag>` / `&&F` / `%s` / `%%` 的条目断言多重集/计数不变。
4. **DOM 行为**：抽取 bundle 末尾的 `/*devin-zh-desktop:dom:v1*/` IIFE，在 `node:vm` + 极简假 DOM 里真实执行：
   - 白名单样例 `<button>` 的文本被替换成中文（`window.__devinZhDom` 必须初始化）；
   - 同一个键放进 `pre/code/textarea/.monaco-editor/[contenteditable]` 不被替换；
   - 聊天/转录容器里的任意消息文本（包括“恰好包含白名单键但不是完整匹配”的句子）不被替换。

抽样使用**固定种子洗牌**，复跑可复现；避免等距取样与 key 排序周期同相（本机踩过：每 ns 恰好 2 个占位符键时，step=14 会永远只取到同一类键）。

输出形状：

```json
{"checks":272,"failures":0,"ok":true,"marker":{"i18n":true,"dom":true},
 "namespaces":{"expected":350,"covered":350,"missing":0},
 "samples":{"cjk":{"requested":200,"sampled":200,"failed":0},
            "placeholder":{"requested":50,"sampled":50,"failed":0},
            "dom":{"requested":10,"sampled":10,"hit":10}}}
```

退出码：`0` 全通过、`1` 有失败、`2` 用法错误、`6` bundle 缺失。**pristine bundle 会以 `bundle-patched:i18n-marker` 失败（exit 1）**，这是预期：它只验打补丁后的状态。

---

## 自测记录（2026-11-13，本机 Devin 1.141.2 / commit 0122b42e）

```bash
node tools/gate-check.mjs --json
# verdict=pristine, officialRecorded=true, 5/5 state=official, exit 0
node tools/derive-gaps.mjs
# {"translation":4796,"review":319,"langpackA":2286,"langpackB":3848,"total":11249}
node tools/fill-missing.mjs --dry --batch devin --limit 40
# todo=40, batches=2（30/批）
node tools/behavior-check.mjs --json --bundle dict/_work/behavior-fixture-full/patched.js
# checks=272 failures=0（350 ns / 200 CJK / 50 格式 / 10 DOM 白名单）
```

- `gate-check` 的 `checksums` 是 base64 无填充 43 字符；`--json` 的 `checks[].checksumExpected` 可直接与 `checksumsSelf` 对账。`--record-official` 在 `verdict≠pristine` 时退出 5。
- `derive-gaps` 的四项缺口与既有 `dict/_work/03-queue.mjs` 独立算出的 `queue-stats.json` **逐项一致**（4796 / 319 / 2286 / 3848）——两套实现互证。新增审计：`dropped-keys.json` 9914 条 / 7764 个唯一键 / 203 ns；`plural-report.json` translation 467 族、review 39 族。
- `gate-check` 四个分支都用合成安装目录（`dict/_work/gate-fixture`）验过：无基线 → `pristine`(0) → `--record-official` 写入 → 注入 marker → `patched`(3) → 只改 nls → `divergent`(4) → patched 态下 `--record-official` 被拒(5)
- `fill-missing` 用车道桩（`dict/_work/stub-llm.mjs` / `stub-brand.mjs` / `stub-hang.mjs`）验过：正常成功并写 fill；`--resume` 按内容键跳过；`brand-swapped` 进 rejected；挂死桩在 `--idle-timeout 1500` 下约 1.5s 被 kill（3 次尝试共 17s 收尾），不卡 wrapper；stdout 的 `{batch,done,rejected,remaining}` 与工作流 `FillStats` 对齐。
- `behavior-check` 用 350 ns 合成 bundle 验过正例（272 断言全过）与反例（删 1 个 ns → `namespaces:full-coverage` 失败；全部 greet 去掉 `{{name}}` → 29/50 格式抽样失败）。
- **全量 11249 条机翻未在本任务内跑完**：1084 批要跑很久，且走的是 spark 免费额度（10 亿 token/日，非按量计费）。要跑就 `node tools/fill-missing.mjs --batch devin`，再 `--batch rest --resume`。

## 已知局限

1. **acorn 来源**：题面说的 `recon/upstream/node_modules/acorn` 本机不存在（recon 下没有 node_modules）。实际从本仓已有的 `src/vendor/acorn/` 复制，许可证与 `NOTICE.md` 一并带过来。
2. `--parse` 会读 3 个 bundle 全文（54+30+2 MB），约 +21 秒；默认不开。
3. 语言包若被多个安装目录各存一份（本机 `C:/Devin/extensions` 与 `~/.devin/extensions` 各有一份，当前逐字节相同），以 `extensions.json` 记录的**绝对路径**为准——那才是应用真正加载的那份。
4. `dict-manifest.json` 会被 `fill-missing` 重写；它同时把 `webapp.translation.json` 等既有词库文件重新指纹一遍，所以 `src/cli.mjs --verify` 的核对链路不会因此断掉。
5. **同仓还有一条旧管线**（`dict/_work/04-mt.mjs` → `05-finalize.mjs`），它也会写 `dict/zh.fill.translation.json`、`dict/zh.fill.review.json`、`dict/langpack.fill.json` 与 `dict/dict-manifest.json`。两套管线的产物**同名同格**、互不感知，谁后跑谁覆盖。要避免混用，跑之前先确认没有 `04-mt.mjs` 在后台；本仓 `dict/_work/mt-progress.jsonl` 与 `dict/rejected.jsonl`（id 前缀 `1794562483383-41740-`）就是那条旧管线的记录。
6. **behavior-check 的 DOM 断言**用的是极简假 DOM（只实现 `querySelectorAll/closest/getAttribute/setAttribute/firstChild/nextSibling` + MutationObserver 回调），覆盖运行时白名单/SKIP 逻辑，不等于浏览器渲染；真实四屏仍需人眼。
7. **behavior-check 要求 bundle 已带 marker**；pristine 安装会 exit 1，这是设计行为。fixture 可用 `--min-namespaces/--cjk-sample/--placeholder-sample/--dom-sample` 缩小规模。

> 硬化条款边界：H6（数字从产物读）落在 derive/fill 的产物与 manifest `evidence`；H7/H8 落在 derive 的 `dropped-keys.json`/report 与 fill 的 manifest；H9/H11 落在 fill。H1（单实例锁）、H2（restore 事务化）、H3（写操作 journal 全覆盖）、H4（layers 三态）、H5（escape valve 可逆）、H10（语言偏好可逆）属于 `patch/restore/rollback` 入口（`src/` + `bin/`），不在本目录四个只读/词库工具的职责内——本任务写盘范围也明确限定为 `tools/` 与 `dict/`。
