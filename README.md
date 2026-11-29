# devin-zh-fork · Devin Desktop 汉化补丁工具链

给 **Devin Desktop（原 Windsurf，VS Code 分支）** 打简体中文补丁的自建工具链：补丁器 + 词库 + 构建指纹 + 回滚。

## 为什么自建
官方只提供 VS Code 语言包（覆盖编辑器内核），DevIn/Windsurf 自研界面（`devin-webapp-host`，约 2,100 个 chunk）没有官方中文；社区扩展只打两个 bundle，主界面仍是英文。本工具链覆盖五层：

| 层 | 目标 | 收益 |
|---|---|---|
| L1 NLS | `out/nls.messages.json` + 语言包 contents | 顶栏菜单 / 核心对话框 |
| L2 webapp i18next | `devin-webapp-host/assets/entry-host-editor-mode-menu-*.js` | **主界面**（收益最大） |
| L3 sessions/chat i18next | `out/vs/sessions/...`、`out/vs/workbench/windsurf-chat-client/index.js` | 会话面板 |
| L4 DOM 兜底 | 同上两个 bundle 的 DOM 运行时 | 硬编码文案 |
| L5 语言包补译 | 官方 `ms-ceintl` 语言包 + 机翻补缺 | 编辑器内核 |

## 目录
- `DESIGN.md` — 设计 v3（含预审 / 复审修正与 v2/v3 变更清单）
- `REVIEW-1.md` — 预审缺陷清单（2 P0 + 10 P1 + 20 P2）
- `src/` — 补丁器（gate / migrate / patch / restore / journal / checksums / inject / nls / startup-detector）
- `bin/` — CLI 与 wrapper（`devin-zh.cmd`）
- `tools/` — `gate-check` / `derive-gaps` / `fill-missing` / `behavior-check`
- `dict/` — 词库与缺口清单（含机翻补缺，provenance `mt-spark-x2.6`）
- `workflow/` — 动态工作流脚本（8 阶段执行编排）
- `staging/` — 第三方 MIT 资产（见 `NOTICE.md`）

## 用法
```powershell
# 1) 核对构建指纹（官方原件 / 是否已打补丁）
node tools\gate-check.mjs --json

# 2) 打补丁（需先完全退出 Devin）
node bin\devin-zh.mjs patch

# 3) 验收
node bin\devin-zh.mjs --verify
node tools\behavior-check.mjs --json

# 4) 还原官方英文
node bin\devin-zh.mjs --restore
```

## 两份基线与门禁口径（2026-11-14，B1–B3）

| 文件 | 角色 | 谁读写 |
|---|---|---|
| `dict/builds.json` | **patch 门禁**（bundle 真被写之前必须过） | `src/cli.mjs` / `src/gate.mjs`，`--record-official` 写 |
| `dict/builds.official.json` | **预检基线**（只读核对“这台机器是不是官方原件”） | `tools/gate-check.mjs`，`--record-official` 写 |

- 同一 commit 的 `official` 在两份文件里**有交集时必须一致**；不一致 → `baseline-drift`，gate-check 判 `divergent`。
- `builds.json.extraFileSemantics` 里标 `kind:"mutable-carrier"` 的键（目前只有 `product.json`）**不做字节比对**：改为 `version/windsurfVersion/commit` 与构建表一致 + `product.json.checksums` 逐条实算。实测字节哈希只记 `officialFilesHash`（仅参考）。
- 语言包官方哈希必须来自**独立来源**：`--pack-vsix <官方 VSIX>`（解 `extension/translations/main.i18n.json` 并校验 `package.json` 的 version/engines），或 `--pack-sha`（必须与 `builds.official.json` 的 `packSource.packHash`／`official['language-pack/main.i18n.json']` 交叉一致）。两者都缺 → `packUnverified:true`，`patch`/`--restore` 继续拒绝。
- gate-check 退出码：`0` pristine / `2` 用法 / `3` patched / `4` divergent（含 baseline-drift）/ `5` **unverified**（语言包无独立溯源）/ `6` 环境 / `7` 记录失败。
- 单实例锁：**pid 存活即拒绝**（退出 6），不再按锁龄抢锁；只有 pid 已死才回收。`--force-unlock` 会先打印 pid/命令/启动时间并写 `force-unlock.ack.json` 后才删。
- journal：出现“既非 `afterHash` 也非 `beforeHash`”的第三方内容、或 journal 损坏时**保留 journal** 并报 `manual`，`patch` 据此拒绝继续（不会静默丢掉崩溃现场）。

## 升级语义
Devin OTA 会覆盖 `resources/app`，注入随即消失；**语言包在 extensions 目录幸存**（保持补丁态，`.en-backup` 仍为官方原件，patch 的 preRestore 会自动处理）。wrapper 的自动重打只对构建指纹完全一致的场景有效；**OTA 换了 commit 属于新构建，需要一轮人工适配**（2026-11-21 实测 3.12.59 → 3.14.30833）：

1. 在活体官方态下实测指纹：三处注入锚点正则各恰命中 1 次；同步 `src/consts.mjs` TARGET_BUILD（version/windsurfVersion/commit/nlsMessageCount）；按旧条目结构给 `dict/builds.json` 新增该 commit 条目（targets/files/extraFiles 哈希全部实测，official 留给 record-official 填）。
2. `patch --record-official --from-install-dir <安装目录> --pack-vsix <官方 VSIX>`（写 builds.json 基线）。
3. `--restore`——把幸存的补丁态语言包还原成官方态（`tools/gate-check.mjs --record-official` 只允许 pristine 录制，这是唯一录制窗口）。
4. `tools/gate-check.mjs --record-official --app <安装目录> --pack-vsix <官方 VSIX>`（写 builds.official.json 预检基线）。
5. `patch --dry-run` 预演 → 实跑 `patch` → 验收四件套（`--verify` / `behavior-check` / `gate-check` verdict=patched / `node --test`）。

新版 chunk 若改命名前缀（实测 `entry-host-*` → `chunk-entry-host-*`），同步改 `tools/gate-check.mjs` 的 webapp glob 与 `src/builds.mjs` `officialKeysFor` 的 `(chunk-)?` 兼容。锚点若失配，fail-closed 中止并报错，不产生半新半旧状态。词库与工具链在应用目录之外，升级不受影响；新构建新增字符串（3.14 约 1.2 万条）走机翻分片管线补齐（`derive-gaps` → 分片子代理 → `merge-fills` → 重打）。

## 许可
**本仓库自研代码采用 [PolyForm Noncommercial License 1.0.0](LICENSE)——仅限个人自用等非商业用途，禁止任何商业用途**（商用需另行取得授权）。`staging/` 内来自三家上游项目的 MIT 资产仍按其原 MIT 条款使用（来源与 commit 见 `NOTICE.md`）；英文原文版权归 Cognition / Microsoft 等各自权利人。
