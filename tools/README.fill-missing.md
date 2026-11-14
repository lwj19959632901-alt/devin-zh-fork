# README.fill-missing.md

`fill-missing.mjs` —— 按 `gaps.json` 分批调 llm 适配器机翻缺口。

## 用法

```bash
node tools/fill-missing.mjs --dry                     # 只切批，不调车道
node tools/fill-missing.mjs --batch devin --resume    # 第一批
node tools/fill-missing.mjs --batch rest --resume     # 第二批
node tools/fill-missing.mjs --limit 20 --size 20      # 自测一批
```

| 选项 | 说明 |
| --- | --- |
| `--batch <devin\|rest\|all>` | `devin` = Devin 模块 + 可见 UI；`rest` = 其余；默认 `all` |
| `--resume` | 跳过 `dict/_work/fill-*.jsonl` 中已成功的条目（内容键匹配） |
| `--dry` | 只切批并打印首批预览 |
| `--size <20..40>` | 每批条数，默认 30（另有 4200 字符预算） |
| `--conc <1..8>` | 并发批数，默认 2 |
| `--limit <N>` | 本次最多处理 N 条 |
| `--gaps <file>` / `--dict <dir>` | 默认 `dict/gaps.json` / `dict/` |
| `--llm <file>` | 默认 `C:/Users/<user>/.zcode/skills/local-ai/llm.mjs` |
| `--lane <label>` | 写进 manifest 的车道描述；默认按 `--llm` / `MT_MODEL` / `MT_PROVIDER` 推导 |
| `--provenance <label>` | 写入 fill 的 provenance；默认 `mt-<model>`（spark 即 `mt-spark-x2.6`） |
| `--model <name>` | 车道模型名；默认 `$MT_MODEL` 或 `spark-x2.6` |
| `--timeout <ms>` | 单批总超时，默认 240000 |
| `--idle-timeout <ms>` | **H11** 空闲看门狗，默认 90000；无任何输出即 kill |
| `-h, --help` | 用法 |

## 车道

`node <llm 适配器> chat --cloud <model> "<prompt>"`（默认 `llm.mjs` + `spark-x2.6`）。剥首行 `[cloud:…]` 横幅与 ```json 围栏；每批 20–40 条、JSON 进出。

- **车道元数据如实落盘**：manifest 的 `tools.lane` / `model` / `provenance` 由 `--lane`/`--model`/`--provenance` 或 `--llm` + `MT_MODEL`/`MT_PROVIDER` 推导，shim 不会被误记成 spark。
- **重试纪律**：空回答 / JSON 解析失败最多重试 3 次（每次失败原样打印）；适配器**非零退出**（凭据/端点错误）→ 打印完整 stderr、整批拒绝并停止后续批次，不静默重试。连续 20 批空回答即停。

## 产物

| 文件 | 内容 |
| --- | --- |
| `dict/zh.fill.translation.json` | i18next translation 补空，value 带 `provenance:"mt-<model>"`（spark 即 `mt-spark-x2.6`） |
| `dict/zh.fill.review.json` | i18next review 补空 |
| `dict/langpack.fill.json` | 语言包 A+B 补空 |
| `dict/dict-manifest.json` | 文件 sha256 + 计数 + 规则 + 本次摘要 + H7/H8 审计 |
| `dict/_work/fill-<runTag>-<pid>.jsonl` | 增量进度（`status: ok/rejected`） |
| `dict/_work/rejected.jsonl` | 未过关：`reason` + `candidate` + `attempt` |

stdout 固定：`{"batch":"…","done":N,"rejected":N,"remaining":N,…}`；`done` = 本次成功数，`remaining` = 本批选中但尚未成功的条数。

## 质量门（不过关 → rejected.jsonl）

- 占位符 `{{x}}` / `{0}` / `{name}` 多重集逐条相等；`<tag>` 名称×次数相等。
- `&&F` ↔ `(&F)` 严格等量；`%s` / `%%` 计数相等。
- URL / 反引号代码 / 快捷键 / CLI 参数 / 路径逐字保留。
- `identity`、`no-cjk`、`control-char`、`code-fence`、`explanation-prefix`、`wrapped-quotes`、`multi-paragraph`、`too-long`。
- **H9** `brand-swapped`：英文含 `Devin` 而译文含 `VS Code`/`Windsurf`/`Cursor`。
- `missing-in-response` / `batch-failed`；watchdog kill → `batch-failed:watchdog-timeout|idle`。

**H8** 标点归一仅用于比较（U+2018/2019/201C/201D/2013/2014 → `' " -`），审计写 `dict-manifest.json.punctNormalization`；译文原样落盘。

## 自测

```bash
node tools/fill-missing.mjs --dry --batch devin --limit 40
# todo=40 batches=2

# 正常桩（隔离 dict）
node tools/fill-missing.mjs --gaps dict/_work/test-dict/gaps.json --dict dict/_work/test-dict \
  --llm dict/_work/stub-llm.mjs --batch all --size 20 --conc 1
# {"batch":"all","done":3,"rejected":0,"remaining":0,…}

# 挂死桩（H11）
node tools/fill-missing.mjs --gaps dict/_work/test-hang/gaps.json --dict dict/_work/test-hang \
  --llm dict/_work/stub-hang.mjs --idle-timeout 1500 --timeout 10000
# ~17s 收尾，rejected=1 reason=batch-failed:watchdog-idle
```

退出码：`0` 成功、`2` 用法错误、`3` 车道不可用、`6` 环境错误。
