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
| 推送 | GitHub 三个提交（基线纠偏 / 实现 / 词库；SHA 已随 2026-11-29 开源历史重写失效）；远端 rev 已比对 |

## 当前状态（2026-11-14 02:2x 更新：补丁已上身）
- **活体 patch 已成功**：`node bin/devin-zh.mjs patch` → RC=0，`changed=6`，layers `i18n/dom/nls` 全 ok（140.7s）
- **`--verify` RC=0**：34 项 PASS、0 FAIL（manifest/marker/checksums 12/12/pack 版本/三态/语言偏好/fill 未手改）
- **实机四屏截图确认全中文**（42 张截图已于 2026-11-29 开源脱敏时整体删除）：主界面（文件/编辑/视图/转到/帮助 + 智能体/新建会话/自动化/审查/知识库/应用/自定义/安全/会话）、设置页（个人/首选项/键盘快捷方式/通知/连接/我的分析/应用设置/组织、通用/扩展）、帮助菜单（键盘快捷方式/查看许可证/切换开发人员工具/打开进程资源管理器/检查更新/关于）
- **P0 已修**：DOM 层模板通配劫持导致多余"个"（`My Team`→`My 个Team`、`john lin`→`john 个lin`、`…使用 个 Devin`）。根因＝上游词库里"只有占位符没有实词"的条目（`{0} {1}`、`{0}s`、`{0} h` 等）被编译成 `^(.+?) (.+?)$` 之类的通配正则。已加骨架/覆盖率护栏 + 运行时句读护栏，摘除 24 条（tpl 1,489→1,465），重打后截图复核通过。沉淀：`{{LOCAL_PATH}}工具-DOM模板通配劫持中文量词.md`
- 设置页仍有一处英文残留：`General editor preferences open in a separate page`（中文词条在 `staging/goodway/data/settings-display.zh.json` 里，但该源没接进 DOM 词库）→ 已列入实现员 B 的 B5 项

## 最终状态（2026-11-14 13:0x，含嵌套命名空间补译）
- **活体最终态**：`patch` changed=6，dictHash `09104d2a`，layers i18n/dom/nls 全 ok；`--verify` **RC=0 / 34 PASS / 0 FAIL**
- **行为验收**：`behavior-check` **ok=true，272 检查 0 失败，命名空间 350/350**（`exempt`：`quotePill` 纯引号 2 条、`gateway` 标识符 1 条）
- **覆盖率**：i18next 17,395/23,551 = **73.9%**（分母含 8,012 个新纳入的嵌套叶子）；review 1,180/1,338 = 88.2%；DOM 19,915；NLS gapA/B 2,248/3,953
- **嵌套结构**：`~>` 展平 + 构建端回嵌套 + 注入深合并（≤6 层）；`derive-gaps` 递归；两轮工作流补译 675/680（剩 5 条按规则留英文）
- **自测**：`node --test _test` = **145/145**；`dict-artifacts` 9/9
- **BOX 移植性**：Ubuntu 干净克隆 **150/150**（当时 HEAD，SHA 已随 2026-11-29 历史重写失效）；此前 0 通过是因为 `en-catalog.json` 被忽略，随后 1 条失败是 CRLF 哈希，已用 `.gitattributes`（`text=auto eol=lf`）+ LF 字节重算 manifest 闭环
- **GitHub**：三连推（嵌套词库+产物等；SHA 已随 2026-11-29 历史重写失效）；远端与本地 rev 一致
- **SCNet**：最终 fills/products/manifest/dom/mt-queue + 截图 14 已同步
- **磁盘**：C 51.7G / D 83.9G 可用；`hk-check` GREEN；**D 盘 pagefile 仍 16–32GB（未动，需重启才生效）**

## 已知遗留（不是 bug，是选择）
- 设置页/审查页仍有零星英文与术语不一致（`Review` 页名、`审阅`vs`审查`、模型档位名 `Normal/Ultra`）
- `--pack-sha` 只能复认证（首次录制必须 `--pack-vsix`）
- gate-check 顶层 verdict 会被 `anyPatched` 掩盖单文件 divergent（设计口径）
- Devin OTA 升级后的重打未实测（等新版本，BOX 预演 runbook 已备）
- ja/pt/es 回退时序未实测

## 已完成（有证据）
| 项 | 证据 |
|---|---|
| 语言包官方基线纠偏 | Open VSX `@1.131.0` 原件 `dd07fd81…`（本机与 BOX 双设备 sha256 一致，VSIX `7ffc9dbe…`）；`builds.official.json` 已改 + `packSource` + `history` |
| 现场清理 | 旧扩展目录与 `extensions.json` 条目均已移除、语言包还原、`devin-zh.json` 移走 |
| 基线可校验 | `gate-check` → `pristine` 5/5，pack `state: official` |
| `product.json` 期望值纠偏 | 原 `c9ffa391…` 与装机原件 `e2d78253…` 不符（mtime=装机时刻、checksums 12/12 自洽）→ 已改并留 `notes`；这是 `officialSource` 一直 UNVERIFIED 的真因 |
| 词库修正 | 297 条（5 条 `中文：` 前缀 P0 + 术语归一）；label-prefixed 0、您 0/你 592 |
| 代码检查点 | GitHub 三提交（实现 / 词库 / 基线纠偏；SHA 已随 2026-11-29 历史重写失效）；远端 rev 已比对 |

## 纪律（夜间不越线）
- 不删用户数据；`C:\Devin` 只动 5 个受管文件 + 扩展目录（旧扩展已备份）。
- 任何 patch 失败立即 `--restore`，并核对 5 文件回到官方 SHA。
- 每步结果写回本文件或 `RESUME.md`；提交/推送每完成一段做一次。
- 资源：`node {{LOCAL_PATH}}`（2=停工）。
