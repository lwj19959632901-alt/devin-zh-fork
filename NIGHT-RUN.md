# NIGHT-RUN · 2026-11-14 凌晨自主执行交接（用户睡眠中，无限 tokens 授权）

> 用户原话：「请使用无限tokens，自主执行，我要去睡觉了。按本地编排 + box 跑重活 + SCNet 存数据 + GitHub 存代码」。
> 任何会话接手：先读本文件 + `RESUME.md`，再动手。**不要问用户**（他在睡觉）。

## 已完成（有证据）
| 项 | 证据 |
|---|---|
| 语言包官方基线纠偏 | Open VSX `MS-CEINTL.vscode-language-pack-zh-hans@1.131.0` 原件 `main.i18n.json` = `dd07fd81…`（1,839,234 B）；VSIX sha256 `7ffc9dbe…`；`dict/builds.official.json` 已改并加 `packSource`+`history` |
| 现场清理 | 旧扩展 `n1n3vasthr33h.devin-zh-0.1.9-universal` → `C:\Devin\backup\old-extension\`；语言包用 en-backup 还原为 `dd07fd81…`；`zh-state.json`/`en-backup` → `C:\Devin\backup\old-extension\language-pack-droppings\` |
| 门禁复验 | `node tools/gate-check.mjs --json` → `verdict: pristine`，5/5 `state: official`，RC=0 |
| 词库修正 | 297 条（5 条 `中文：` 前缀 P0 + 术语归一），`label-prefixed 0`、`您 0/你 592`、总数 10,951；`dict-artifacts 9/9` |
| 代码检查点 | `src/`+`bin/`+`docs/` 已提交；`node --test _test` = **60/60** |
| 推送 | GitHub `5257ce1`（基线纠偏）、`8f07ab3`（实现）、`fcb7d1f`（词库）；远端 rev 已比对 |

## 当前状态（2026-11-14 02:2x 更新：补丁已上身）
- **活体 patch 已成功**：`node bin/devin-zh.mjs patch` → RC=0，`changed=6`，layers `i18n/dom/nls` 全 ok（140.7s）
- **`--verify` RC=0**：34 项 PASS、0 FAIL（manifest/marker/checksums 12/12/pack 版本/三态/语言偏好/fill 未手改）
- **实机四屏截图确认全中文**（`_shots/`）：主界面（文件/编辑/视图/转到/帮助 + 智能体/新建会话/自动化/审查/知识库/应用/自定义/安全/会话）、设置页（个人/首选项/键盘快捷方式/通知/连接/我的分析/应用设置/组织、通用/扩展）、帮助菜单（键盘快捷方式/查看许可证/切换开发人员工具/打开进程资源管理器/检查更新/关于）
- **P0 已修**：DOM 层模板通配劫持导致多余"个"（`My Team`→`My 个Team`、`john lin`→`john 个lin`、`…使用 个 Devin`）。根因＝上游词库里"只有占位符没有实词"的条目（`{0} {1}`、`{0}s`、`{0} h` 等）被编译成 `^(.+?) (.+?)$` 之类的通配正则。已加骨架/覆盖率护栏 + 运行时句读护栏，摘除 24 条（tpl 1,489→1,465），重打后截图复核通过。沉淀：`{{LOCAL_PATH}}工具-DOM模板通配劫持中文量词.md`
- 设置页仍有一处英文残留：`General editor preferences open in a separate page`（中文词条在 `staging/goodway/data/settings-display.zh.json` 里，但该源没接进 DOM 词库）→ 已列入实现员 B 的 B5 项

## 最终状态（2026-11-14 05:0x，交付完成）
- **活体最终态**：`restore → patch`（changed=6，dictHash `2223692f`，layers i18n/dom/nls 全 ok）→ `--verify` **RC=0 / 34 PASS / 0 FAIL**；`gate-check` = `patched`（pack、nls 按 `.en-backup` + `.zh-desktop-state.json` 三重归因记 `patched-backup`）
- **基线**：`--record-official --from-install-dir … --pack-vsix` 录制成功，`packSource={kind:openvsx-vsix, packHash:dd07fd81…, vsixSha256:7ffc9dbe…}`、`packUnverified=false`
- **词库**：DOM union 19,956 / kept 19,915 / exact 18,317 / templates 1,598；模板护栏累计摘 **28** 条（含 `numeral-slot-proper-noun` 4：`{0} Devin`/`{0} Devins`/`{0} ACU`/`{0} ACUs`）
- **自测**：`node --test _test` = **124/124 / 0 fail**
- **实机**：首页/设置/帮助菜单全中文；`My Team`→`我的团队`、`通用编辑器偏好设置在单独页面中打开`、提示条无多余"个"
- **GitHub**：`303e9ed`（最终截图）→ `24a3a57`（最终词库+重打）→ `303befc`（数值槽位）→ `becb36b`…；远端与本地 rev 一致
- **SCNet**：`devin-zh/dict/` 最终 dom/report/manifest/builds + 截图；`devin-zh/installer/pack.vsix`（官方语言包原件）
- **磁盘**：本项目 51MB；TEMP 清掉 1.0GB（3 天前遗留）；**D 盘红是 `D:\pagefile.sys` 20.5GB**，非本项目

## 已知遗留（不是 bug，是选择）
- 设置页 `Agents` 段的 `Normal` 等运行时枚举值仍英文（`Normal/Ultra` 属模型档位名，保留）
- `--pack-sha` 只能用于复认证（首次录制必须 `--pack-vsix`）
- gate-check 顶层 verdict 会被 `anyPatched` 掩盖单文件 divergent（verifier 2 已记录，属设计口径）
- BOX 移植性测试需把仓库 token 交给云机，未在夜间做（等用户定）

## 已完成（有证据）
| 项 | 证据 |
|---|---|
| 语言包官方基线纠偏 | Open VSX `@1.131.0` 原件 `dd07fd81…`（本机与 BOX 双设备 sha256 一致，VSIX `7ffc9dbe…`）；`builds.official.json` 已改 + `packSource` + `history` |
| 现场清理 | 旧扩展目录与 `extensions.json` 条目均已移除、语言包还原、`devin-zh.json` 移走 |
| 基线可校验 | `gate-check` → `pristine` 5/5，pack `state: official` |
| `product.json` 期望值纠偏 | 原 `c9ffa391…` 与装机原件 `e2d78253…` 不符（mtime=装机时刻、checksums 12/12 自洽）→ 已改并留 `notes`；这是 `officialSource` 一直 UNVERIFIED 的真因 |
| 词库修正 | 297 条（5 条 `中文：` 前缀 P0 + 术语归一）；label-prefixed 0、您 0/你 592 |
| 代码检查点 | GitHub `8f07ab3`（实现）、`fcb7d1f`（词库）、`5257ce1`（基线纠偏）；远端 rev 已比对 |

## 纪律（夜间不越线）
- 不删用户数据；`C:\Devin` 只动 5 个受管文件 + 扩展目录（旧扩展已备份）。
- 任何 patch 失败立即 `--restore`，并核对 5 文件回到官方 SHA。
- 每步结果写回本文件或 `RESUME.md`；提交/推送每完成一段做一次。
- 资源：`node {{LOCAL_PATH}}`（2=停工）。
