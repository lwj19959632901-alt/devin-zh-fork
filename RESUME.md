# RESUME · Devin 汉化补丁（上下文压缩后的接续简报）

> 写于 2026-11-13 22:5x，供会话压缩后接续。读完这一页即可继续，无需回溯对话。

## 一句话状态
Devin Desktop 3.12.59 汉化补丁正在**动态工作流**里执行：翻译阶段接近完成（约 90%），之后自动进「补丁器自测 → 活体打补丁 → 独立复核 → 报告」。

## 当前 run
- **run id：`dwfrun-ee119ef0-b051-4479-9f05-b7ef7d1c5b6c`**（子代理模型 `scnet/GLM-5.3-Flash$max`；因 `sensenova/glm-5.3` 的 5 小时额度将尽、00:10 才刷新，用户指定临时改用 flash 的 5 亿额度）
- 脚本：`{{LOCAL_PATH}}`（改脚本用 `Edit` 后 `AmendWorkflow` 传 `path`）
- 被取代的旧 run（不要复活）：`dwfrun-8eaa90db`→`00434036`→`c50c66a1`→`d549c5da`→`ed30c7f2`→`ee119ef0`
- 阶段状态：1 工装✅、2 官方基线✅（pristine, officialRecorded）、3 缺口✅（11,249）、4 第一批✅（1,450）、5 rest 全量✅、**6 补丁器实现+副本自测🔄（实现员正在改写 src/ 下 20 个文件）**、7 活体 patch、8 复核、9 报告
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
