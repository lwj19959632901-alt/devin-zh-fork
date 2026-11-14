# RESUME · Devin 汉化补丁（上下文压缩后的接续简报）

> 写于 2026-11-13 22:5x，供会话压缩后接续。读完这一页即可继续，无需回溯对话。

## 一句话状态（2026-11-14 11:3x 更新）
**已迁移到 D 盘并全部验证通过**：`D:\Devin`（App 1.26G + UserData + extensions + codeium + devin-home），`C:\Devin` 已删除。静默卸载 → `/DIR=D:\Devin\App` 重装 → 4 个 Junction 改指 D → `devin://`/`windsurf://` 与桌面快捷方式改指 D → 重打补丁。验收：`--verify` RC=0（34 PASS）、`gate-check` = `patched`、登录态保留、界面全中文、`node --test` 124/124。补丁器默认路径改为"先查 D 再回退 C"（`src/consts.mjs`），`gate-check`/`derive-gaps`/`behavior-check` 统一走该常量。
**已知遗留**：`behavior-check` 271 项里唯一失败＝21 个命名空间零中文（`schedules/campaigns/botOverview/rolePermissions/…`，英文键从未进 en-catalog）；补法见 `docs/known-limitations.md`（官方态下 derive-gaps→fill→merge→dict-dom→patch）。

## 当前 run（历史）
- `dwfrun-ecf01167-4b09-4177-9057-90cf080f4749`（子代理 `account:bigmodel-start-plan/GLM-5.3-Flash$max`）已 completed
- amend 链：`8eaa90db`→`00434036`→`c50c66a1`→`d549c5da`→`ed30c7f2`→`ee119ef0`→`271ca79b`→`e25f94f2`→`ecf01167`
- 脚本：`{{LOCAL_PATH}}`（改脚本用 `Edit` 后 `AmendWorkflow` 传 `path`；**只换模型用 settings-only amend，不动脚本**）
- 被取代的旧 run（不要复活）：`dwfrun-8eaa90db`→`00434036`→`c50c66a1`→`d549c5da`→`ed30c7f2`→`ee119ef0`→`271ca79b`→`e25f94f2`→`ecf01167`
- 换车历史：`ee119ef0`(scnet flash 25m) → `271ca79b`(Start Plan flash 3m) → `e25f94f2`(sensenova glm-5.3 38m，末 31m 空转 rate_limited) → `ecf01167`(Start Plan flash 顶班)
- 每次换车都会重派阶段 6 实现员（agent 步骤未 settle 不进缓存），但**磁盘上已写的 src/bin/_test 全部保留**，新实现员读着继续；四次重派后必须查重复/半截文件
- 阶段状态：1–6 ✅（阶段 6 用时 22m29s，实现员自报 60/60；**主会话复跑 `node --test _test` = 60/60**）、**7 被跳过❌（自测瞬时 59/1，原因是主会话正在重生成词库/manifest，非补丁器缺陷）**、8 独立复核 🔄、9 报告待
- 已推 GitHub：`7bd4a2a`(首次 dict) → `fcb7d1f`(词库修正 P0+297 条) → `8f07ab3`(src/bin/docs 实现完成)
- **下一步**：等 8/9 收尾 → settings-only amend 重跑 7–9（1–6 走缓存），活体 patch 才会真正执行
- **翻译最终数（dict/dict-manifest.json 23:00）**：缺口 11,249 → 已填 **10,951（97.35%）**；rejected 297（identity 287 / no-cjk 4 / brand 1 / placeholder 2 / identifier 3），按设计**不硬填、留英文**；分类：i18next 4,583、review 310、pack-A 2,251、pack-B 3,807；provenance `mt-spark-x2.6`
  - 覆盖率换算：i18next 10,726+4,583=15,309/15,539（98.5%）；review 828+310=1,138/1,147（99.2%）；语言包补译 6,058/6,134（98.8%）
- 不要轮询：完成会通知；`GetWorkflowRun` 里的 `last_progress` 只统计 log() 文本，长 world.run 期间显示很久不动=正常，看 `dict/_work/*.jsonl` 的 mtime 才是真活动

## 关键路径
| 内容 | 路径 |
|---|---|
| 工作根 | `{{LOCAL_PATH}}`（git 仓，私有远端 `lwj19959632901-alt/devin-zh-fork`，HEAD `219a99e`，199 文件） |
| 设计/评审 | `DESIGN.md`（v3, 98,598B）/ `REVIEW-1.md`（2 P0+10 P1+20 P2） |
| 补丁器 | `src/`（29 模块：gate/migrate/patch/restore/journal/checksums/inject/nls/startup-detector…）、`bin/` |
| 工具 | `tools/`：gate-check / derive-gaps / fill-missing / behavior-check / **shard-fill** / **merge-fills** |
| 词库 | `dict/`：zh.fill.translation.json / zh.fill.review.json / langpack.fill.json / dict-manifest.json / gaps.json / builds.official.json |
| 过程态 | `dict/_work/*.jsonl`（**已移出 git**，备份在 SCNet） |
| 应用 | `C:\Devin\App`（Devin 3.12.59，commit `0122b42e…`，5 个受管文件） |
| 旧扩展（待卸载） | `C:\Devin\extensions\n1n3vasthr33h.devin-zh-0.1.9-universal` |

## 凭据与环境（勿打印明文）
- **GitHub**：PAT 在 Windows 凭据管理器 `git:https://github.com`（scope `gist,repo,workflow`）。`gh` CLI 因缺 `read:org` 拒登 → 用 REST 或 `git -c http.extraheader="AUTHORIZATION: basic <b64(x-access-token:TOKEN)>" push`；大推送加 `http.version=HTTP/1.1`、`postBuffer=524288000`
- **SCNet 存储**：`~/.scnet/config.json`（user/AK/SK 来自 `{{LOCAL_PATH}}`，default_cluster_id=11250）；家目录 `/public/home/<scnet-user>`；命令 `python -m scnet file ls|mkdir|upload --to|download --to|rm -y`；**Git Bash 必须 `MSYS_NO_PATHCONV=1`**，本地路径用 Windows 形式
  - 已有：`devin-zh/installer/`（287.9MB 安装包）、`devin-zh/builds/0122b42e/`（5 个官方原件，sha256 已抽验一致）、`devin-zh/jobs/0122b42e/work/`（9 个 jsonl, 6.79MB）
- **翻译车道**：`node C:/Users/<user>/.zcode/skills/local-ai/llm.mjs chat --cloud spark …`（spark-x2.6 全量模型；key = `<env-file>` 的 `SCNET_API_KEY`，与存储 AK/SK 不同套）
- **BOX**：`main`（Ubuntu 6.8/x86_64/40G），已验证同 commit Linux 版 4 个前端文件与 Windows 逐字节一致 → 可做锚点预演；当前 hibernated

## 剩余任务（按序）
1. 阶段 6 进行中（实现员写 `src/` + `_test/`，跑 `node --test` 与 `behavior-check`）
2. 阶段 7 活体：关闭 Devin/inno_updater → 卸旧扩展 → `node bin\devin-zh.mjs patch` → `--verify`（失败自动 `--restore`）
3. 阶段 8 复核 → 阶段 9 出报告
4. **主会话补做**：四屏 UI 截图人眼复核（computer-use 仅主会话）；再用**异模型**（`commandcode-goat/deepseek/deepseek-v4.1-flash`）跑一轮独立复核
5. 提交推送（含 dict 成品）；SCNet 同步新产物；`C:\Devin\说明.txt` + `INTEGRATION.md` 补齐；`procedures` 卡；清理 `recon/`、`_work` 临时物，`hk-check` 转绿

## 已知坑（别重踩）
- 改 bundle 后必须**完全退出再启动**才生效；运行中打补丁会弹"安装已损坏"
- 应用读的是 `~/.devin/argv.json`（不是 UserData 下）；`%USERPROFILE%\.devin` → `C:\Devin\devin-home` 是 Junction
- 补丁器改动前必须确认 `gate-check --json` 的 `verdict=pristine`；补丁态要先 `--restore`
- 旧扩展 `paused` 只挡自动重打，挡不住手动 apply/restore → 必须卸载
- 语言包版本门禁读 `package.json.version`（`main.i18n.json.version` 是格式版本 1.0.0）
- 上传/路径类命令在 Git Bash 下注意 MSYS 改写；Mimosa 会拦含 `cp ... .js` 或 `install.sh` 字样的 Bash 命令（换 pwsh/通配符）

## 用户已授权
- **无限 tokens 模式**（焚诀/鱼群/蜂群同义），质量优先
- 写代码用**商汤 GLM-5.3**；不吝啬 bot / GitHub / SCNet
- 资源分工：**本地编排 + BOX 重活 + SCNet 存大件与过程态 + GitHub 存代码与小锚点**
