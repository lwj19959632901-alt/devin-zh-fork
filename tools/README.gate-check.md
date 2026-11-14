# README.gate-check.md

`gate-check.mjs` —— 受管文件指纹预检门禁（只读安装目录，默认 `D:\Devin\App`，回退 `C:\Devin\App`）。

> **与补丁器的分工（B3）**：本工具默认读 `dict/builds.official.json`（**预检**基线）；
> `src/cli.mjs patch` 读 `dict/builds.json`（**patch 门禁**）。同一 commit 的 `official`
> 在两份文件里有交集时必须一致，不一致判 `baseline-drift` → `divergent`（exit 4）。
> 想只核对其中一份时用 `--src-builds` 指向同一文件即可关闭交叉核对。

## 用法

```bash
node tools/gate-check.mjs                       # 人读表格
node tools/gate-check.mjs --json                # 机器读
node tools/gate-check.mjs --json --parse        # 额外 acorn 语法解析 3 个 bundle
node tools/gate-check.mjs --record-official --pack-vsix MS-CEINTL...vsix
                                                # 仅 verdict=pristine 时写基线（语言包带溯源）
```

| 选项 | 说明 |
| --- | --- |
| `--json` | 输出 `{commit, verdict, officialRecorded, checks}`（另有 `livePackSource` / `baselinePackSource` / `resolvedPack` / `baselineDrift` / `checksumsSelf` / `parse`） |
| `--app <dir>` | 安装目录，默认 `D:\Devin\App\resources\app`（不存在时回退 C） |
| `--baseline <file>` | 预检基线，默认 `dict/builds.official.json`；不存在 → `officialRecorded=false` |
| `--src-builds <file>` | patch 门禁表，默认 `dict/builds.json`；用于 baseline-drift 交叉核对 |
| `--record-official` | 把实测 SHA-256 写入基线；仅 `verdict=pristine` 允许，否则 exit 7 |
| `--pack-vsix <file>` | 语言包哈希取自官方 VSIX 原件（解 `extension/translations/main.i18n.json`，并校验 `package.json` 的 version=`1.131.0` / engines=`^1.131.0`）。**首次录制必须用它**——这是唯一能独立溯源的方式 |
| `--pack-sha <sha256>` | 只接受与基线 `packSource.packHash`／`official['language-pack/main.i18n.json']` 交叉一致的值（防止自证） |
| `--all-checksums` | 核验 product.json 全部 12 条 checksums |
| `--parse` | 用 vendored acorn 以 ESM 解析 3 个 JS bundle（慢） |
| `-h, --help` | 用法 |

## 受管文件（5）

`sessions`、`chat`、语言包 `translations/main.i18n.json`、webapp chunk `entry-host-editor-mode-menu-*.js`、`nls.messages.json`。

`product.json.checksums` 是 **base64 无填充 43 字符**（SHA-256）；`checks[].checksumExpected` 可直接对账。打补丁方会回写 checksums，所以「checksums 全绿」不等于未改过——本工具同时看基线与引擎 marker。

## 语言包判定顺序（B3 治“失明”；P1-3 收紧“老格式”）

1. 同目录 `main.i18n.json.zh-state.json` 的 `patchedHash` == 当前 SHA-256 → `patched-old-extension`（`ok:false`，verdict=patched）。
2. 带引擎 marker → `patched`。
3. 基线 `packSource` **带 `packHash`**（或命令行给了 `--pack-vsix`/`--pack-sha`）且哈希命中 → `official`。
4. 基线只有哈希、没有 `packHash`（含老格式 `packSource`：有 kind/vsixSha256 但无 packHash）→ `unverified`（`ok:false`）——**没有独立来源不等于有反证**，所以不归入 `divergent`。record 也不会再用活体哈希回填 `packHash`（只写 `packHash:null` + `provenance:'unknown'`），否则老基线跑一次 record 就会被“洗白”。
5. 有期望值但不符 → `divergent`。

字段语义：`livePackSource` 是“活体发现位置”（file/root/from/stateFile），`baselinePackSource` 是“基线溯源”（kind/packHash/vsixSha256/…），两者不混用。

## verdict / 退出码

| verdict | 含义 | exit |
| --- | --- | --- |
| `pristine` | 5 个文件全部等于已录基线（无基线时 = 12/12 checksums 自洽且无 marker，且语言包有溯源） | 0 |
| `patched` | 至少一个文件带引擎 marker，或语言包命中旧扩展 `zh-state.patchedHash` | 3 |
| `divergent` | 有正面反证（checksums 不符 / 基线不符且无 marker / acorn 失败 / baseline-drift） | 4 |
| `unverified` | 语言包无独立溯源（基线无 `packSource`，或有 `packSource` 但无 `packHash`） | 5 |
| 用法错误 | 参数或路径问题 | 2 |
| 环境错误 | 缺 product.json 等 | 6 |
| 记录失败 | `--record-official` 被拒（非 pristine） | 7 |

## 自测

```bash
node tools/gate-check.mjs --json
# 原装态：5/5 state=official；语言包若基线有 packSource.packHash → pristine（exit 0）
# 补丁态（本仓 patch 之后）：sessions/chat/webapp = patched（带引擎 marker），
#   pack/nls = patched-backup（JSON 目标无 marker：.en-backup == 官方哈希且
#   .zh-desktop-state.json 的 engine/officialHash/patchedHash 三者一致）
#   → 期望 3×patched + 2×patched-backup，verdict=patched（exit 3）；**不是** 5/5 official。
# 若基线只有哈希没有 packSource.packHash → unverified（exit 5），需 --record-official --pack-vsix 补溯源
```

离线回归见 `_test/tests/unit/gate-check-pack.test.mjs`（在 `_test/app-fixture` 副本上跑，不碰活体安装目录）。
