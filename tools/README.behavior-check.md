# README.behavior-check.md

`behavior-check.mjs` —— 载入打补丁后的 bundle，做 i18n + DOM 行为级验收。

## 用法

```bash
node tools/behavior-check.mjs --json
node tools/behavior-check.mjs --json --bundle <patched.js>
node tools/behavior-check.mjs --bundle <patched.js>          # 人读表格

# fixture / 小规模
node tools/behavior-check.mjs --json --bundle dict/_work/behavior-fixture/patched.js \
  --min-namespaces 2 --cjk-sample 10 --placeholder-sample 5 --dom-sample 3
```

| 选项 | 说明 |
| --- | --- |
| `--json` | stdout 只输出 JSON |
| `--bundle <file>` | 默认 `C:\Devin\App\resources\app\out\vs\sessions\sessions.desktop.main.js` |
| `--app <dir>` | 只用于推导默认 bundle 路径 |
| `--min-namespaces N` | 命名空间下限，默认 350 |
| `--cjk-sample N` | CJK 抽样条数，默认 200 |
| `--placeholder-sample N` | 格式抽样条数，默认 50 |
| `--dom-sample N` | DOM 白名单抽样条数，默认 10 |
| `-h, --help` | 用法 |

## 断言

1. **命名空间全覆盖**：bundle 内两个 `JSON.parse(\`…\`)` en 目录（translation 350 ns）vs 注入载荷 `const P={translation:{…}}`；缺失 ns 即失败。
   **整组不可译豁免**：缺失 ns 的每个叶子若都不可译（空串/纯标点无 ASCII 字母，或整体匹配
   `/^[A-Za-z0-9_.@:/#-]+$/` 的纯标识符/占位值/品牌缩写，如 `acme`、`ACU`、`PRs`、`UTC`、`API`），
   该 ns 计入 covered 并列入 `namespaces.exempt`（附 `reason`/`leaves`）；分母 `expected` 不减。
2. **CJK 抽样 200**：`(en, zh)` 的 zh 含 CJK；纯品牌/符号白名单放过。
   **两侧目录先按 `~>` 展平再配对**（复用 `src/dict.mjs` 的 `flattenCatalog` 口径），
   嵌套命名空间（schedules/botOverview/…）的叶子也会被抽到，不再只覆盖 payload 顶层。
3. **格式抽样 50**：`{{x}}`、`{0}`、`<tag>`、`&&F`、`%s`、`%%` 多重集/计数不变（同样含嵌套叶子）。
4. **DOM 行为**：抽取 `/*devin-zh-desktop:dom:v1*/` IIFE，在 `node:vm` + 极简假 DOM 中真实执行：
   - 白名单 `<button>` 文本被替换为中文，`window.__devinZhDom` 必须初始化；
   - 同一键在 `pre/code/textarea/.monaco-editor/[contenteditable]` 中不替换；
   - 聊天/转录容器中的任意消息（含“包含白名单键但不是完整匹配”的句子）不替换。

抽样使用**固定种子洗牌**（复跑可复现，避免等距取样与 key 排序周期同相）。

## 输出

```json
{"checks":272,"failures":0,"ok":true,
 "marker":{"i18n":true,"dom":true},
 "namespaces":{"expected":350,"covered":350,"missing":0,
               "exempt":[{"ns":"quotePill","leaves":2,"reason":"no-letters"},
                         {"ns":"gateway","leaves":1,"reason":"identifier"}]},
 "nested":{"leaves":1574,"payloadLeaves":16864,"namespaces":47},
 "samples":{"cjk":{"requested":200,"sampled":200,"failed":0},
            "placeholder":{"requested":50,"sampled":50,"failed":0},
            "dom":{"requested":10,"sampled":10,"hit":10}},
 "failureList":[]}
```

`nested.leaves` = 注入载荷里键含 `~>` 的字符串叶子数（嵌套译文规模）；
`nested.payloadLeaves` = 载荷全部字符串叶子数；`nested.namespaces` = 含嵌套叶子的命名空间数。
示例数字是 2026-11-14 构建态，随词库补全变化；payloadLeaves 小于 en 目录 23,551 是正常的（只计已注入译文）。

退出码：`0` 全通过、`1` 有失败、`2` 用法错误、`6` bundle 缺失。

## 注意

- **必须打补丁后**：pristine bundle 会以 `bundle-patched:i18n-marker` 失败（exit 1）。
- DOM 断言是假 DOM（`querySelectorAll/closest/getAttribute/setAttribute/firstChild/nextSibling` + MutationObserver 回调），覆盖运行时白名单/SKIP 逻辑，不等于浏览器渲染；四屏人眼仍需另做。
