# README.derive-gaps.md

`derive-gaps.mjs` —— 流式提取 en 目录，合并三份社区词典，推导三线缺口与审计产物。

## 用法

```bash
node tools/derive-gaps.mjs                    # 写 dict/gaps.json，stdout 一行 JSON
node tools/derive-gaps.mjs --quiet            # 不打 stderr 进度
node tools/derive-gaps.mjs --en-backup <file> # 指定英文原样 bundle
```

| 选项 | 说明 |
| --- | --- |
| `--app <dir>` | 安装目录，默认 `C:\Devin\App\resources\app` |
| `--dict <dir>` | 输出目录，默认 `<repo>/dict` |
| `--en-backup <file>` | 默认 `<app>/out/vs/sessions/sessions.desktop.main.js.en-backup`；缺失时退回 live bundle 并在 `inputs.enBackup.note` 标注 |
| `--out <file>` | gaps.json 路径 |
| `--allow-translated-pack` | **补丁态守卫**：默认拒绝在「语言包疑似已被汉化」的安装上推导；加此开关才继续（stdout/`gaps.json` 会带 `packLooksPatched:true`） |
| `--quiet` | 静默 stderr |

stdout 固定为（2026-11-14 嵌套展开后的实测值）：

```json
{"translation":11230,"review":468,"langpackA":2248,"langpackB":3953,"total":17899,"packLooksPatched":false}
```

补丁态守卫命中时默认不产出上述 JSON，而是 stderr 报错 + exit 6；加 `--allow-translated-pack`
后正常输出且 `packLooksPatched:true`。

## 提取（硬约束）

- 4 MB **按字节**分块扫描 `JSON.parse(\``；54 MB bundle 绝不整读。
- 两个模板字面量：第一个 translation（350 ns / **23,551** 串，含嵌套），第二个 review（48 ns / **1,338** 串）。
- **嵌套命名空间**（`schedules`、`botOverview` 等 20 个完全嵌套 + 92 个混合 ns）递归展开到字符串叶子，
  键写成 `a~>b~>c`（最大深度 4）。分隔符是 `~>` 不是 `.`：词库里存在含点号的真实键
  （`securityRedTeaming::models.default` 等），用点会误判。扁平键保持原样。
- 字面量按字节解码 `\n \t \xNN \uXXXX \u{...}`、代理对、行继续符；跨块转义用 carry 携带。
- 合并优先级：`klarkxy > upstream > goodway-MT`；goodway 扁平 `ns.key` 需最长 ns 前缀 + 英文逐字一致
  （精确未命中时回退「点 → `~>`」以命中嵌套叶子）。
- 语言包 A/B：`A` = 模块在、缺键；`B` = 模块不在；`缺` 指没有非空字符串条目。

## 补丁态守卫（fail-closed）

补丁态下应用的语言包 `main.i18n.json` 已被本工具合并成中文（覆盖 ~100%），此时推导会让
`langpackA/B` 从 **2,248/3,953 塌成 119/49** 且不报错。所以在计算语言包缺口**之前**先探测：

- 采样：`nls.keys` 中原文为纯英文短句（≥3 词、8–120 字符）的键，排序后等步长取 50 个；
- 判定：样本 ≥20 且 **pack 覆盖率 ≥95%** 且 已覆盖样本的 **CJK 比例 >50%** → 疑似补丁态；
- 默认直接 **exit 6**，提示先 `node bin/devin-zh.mjs --restore`；
- `--allow-translated-pack` 显式放行，stdout 与 `dict/gaps.json` 都带 `packLooksPatched:true`。

只靠 CJK 比例不能判别（官方 zh-hans pack 已覆盖的键本来就 ~98% 是中文），**覆盖率**才是信号：
官方 pack ≈75%，合并后的 pack ≈99%。样本不足 20 条时跳过守卫并在 stderr 说明。

## 产物

| 文件 | 内容 |
| --- | --- |
| `dict/gaps.json` | 缺口条目（含 `srcHash`、`scope=devin/rest`）+ 审计摘要 |
| `dict/dropped-keys.json` | **H7**：unknown key 按命名空间分组，`keys[]` 保留来源 |
| `dict/report.json` | 汇总报告：缺口、丢弃 top ns + 抽样、标点归一、复数统计；保留旧 `webapp/layers` 段 |
| `dict/plural-report.json` | **A3b**：`families/halfPairs/details/suffixCounts`，兼容旧 `translation[]` + `families{}` |

**H8 标点归一**：`U+2018/2019/201C/201D/2013/2014` 仅在匹配时映射为 `' " -`（`normalizePunct`），源键/译文不改；命中写 `punctNormalization.samples`。

## 自测

```bash
node tools/derive-gaps.mjs
# {"translation":11230,"review":468,"langpackA":2248,"langpackB":3953,"total":17899,"packLooksPatched":false}
# 其中嵌套键（含 ~>）6,434 条；20 个完全嵌套 ns 贡献 547 条 gap
# dropped-keys: 8794 条 / 203 ns
# plural: translation families=467 halfPairs=9; review families=39 halfPairs=0
```

退出码：`0` 成功、`2` 用法错误、`6` 环境错误（缺文件/解析失败）。
