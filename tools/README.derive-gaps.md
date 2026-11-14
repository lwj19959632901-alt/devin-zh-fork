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
| `--quiet` | 静默 stderr |

stdout 固定为（2026-11-14 嵌套展开后的实测值）：

```json
{"translation":11230,"review":468,"langpackA":2248,"langpackB":3953,"total":17899}
```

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
# {"translation":11230,"review":468,"langpackA":2248,"langpackB":3953,"total":17899}
# 其中嵌套键（含 ~>）6,434 条；20 个完全嵌套 ns 贡献 547 条 gap
# dropped-keys: 8794 条 / 203 ns
# plural: translation families=467 halfPairs=9; review families=39 halfPairs=0
```

退出码：`0` 成功、`2` 用法错误、`6` 环境错误（缺文件/解析失败）。
