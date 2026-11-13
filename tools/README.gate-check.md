# README.gate-check.md

`gate-check.mjs` —— 受管文件指纹门禁（只读 `C:/Devin`）。

## 用法

```bash
node tools/gate-check.mjs                     # 人读表格
node tools/gate-check.mjs --json              # 机器读
node tools/gate-check.mjs --json --parse      # 额外 acorn 语法解析 3 个 bundle
node tools/gate-check.mjs --record-official   # 仅 verdict=pristine 时写基线
```

| 选项 | 说明 |
| --- | --- |
| `--json` | 输出 `{commit, verdict, officialRecorded, checks}`（另有 version/basis/packSource/checksumsSelf/parse 等字段） |
| `--app <dir>` | 安装目录，默认 `C:\Devin\App\resources\app` |
| `--baseline <file>` | 官方基线，默认 `dict/builds.official.json`；不存在 → `officialRecorded=false` |
| `--record-official` | 把实测 SHA-256 写入基线；仅 `verdict=pristine` 允许，否则 exit 5 |
| `--all-checksums` | 核验 product.json 全部 12 条 checksums |
| `--parse` | 用 vendored acorn 以 ESM 解析 3 个 JS bundle（慢） |
| `-h, --help` | 用法 |

## 受管文件（5）

`sessions`、`chat`、语言包 `translations/main.i18n.json`、webapp chunk `entry-host-editor-mode-menu-*.js`、`nls.messages.json`。

`product.json.checksums` 是 **base64 无填充 43 字符**（SHA-256）；`checks[].checksumExpected` 可直接对账。打补丁方会回写 checksums，所以「checksums 全绿」不等于未改过——本工具同时看 `builds.official` 基线与引擎 marker。

## verdict / 退出码

| verdict | 含义 | exit |
| --- | --- | --- |
| `pristine` | 5 个文件全部等于已录基线（无基线时 = 12/12 checksums 自洽且无 marker） | 0 |
| `patched` | 至少一个文件带引擎 marker | 3 |
| `divergent` | 有正面反证（checksums 不符 / 基线不符且无 marker / acorn 失败） | 4 |
| 用法错误 | 参数或路径问题 | 2 |
| 环境错误 | 缺 product.json 等 | 6 |
| 记录失败 | `--record-official` 被拒 | 5 |

## 自测

```bash
node tools/gate-check.mjs --json
# 本机 2026-11-13：commit=0122b42e…, verdict=pristine, officialRecorded=true,
# 5/5 state=official, exit 0
```
