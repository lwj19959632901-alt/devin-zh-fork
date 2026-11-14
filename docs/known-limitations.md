# 已知限制（devin-zh-desktop）

## 语言偏好（H10，重要）

补丁会保证中文界面加载：启动时把 `localStorage['devin-language']` 的非 `en` 值
（如 `ja`/`pt`/`es`）归一为 `en`——中文由注入词典提供，不再依赖日语包。

- **原值可恢复**：归一发生时，原值先持久化到独立 key
  `localStorage['devin-language.devin-zh-backup']`（仅首次归一时写入，之后不会被覆盖）。
- **恢复步骤**（也在 `--restore` 的输出里打印）：
  在 Devin 中打开开发者工具（Help → Toggle Developer Tools → Console）执行：
  ```js
  const v = localStorage.getItem('devin-language.devin-zh-backup');
  if (v) localStorage.setItem('devin-language', v);
  ```
- 如果用户从未改过语言（值本来就是 `en`），补丁**不改写用户偏好**——归一逻辑只在
  非 `en` 时触发；这一点即“不改用户偏好则文档写明”的落实。

## 首次启动的归一时序（A2 保留点 / A14）

语言归一在 i18next `resources:` 求值时执行；应用读取语言与 i18n 初始化的先后顺序
未实测。可能出现：**非 en 语言用户首次启动仍加载一次原语言包，第二次启动才干净**。
这是接受的兜底（最多一次启动延迟）；若两次启动都不干净，应停用补丁并反馈。

## `nls.messages.json` 的副作用（P2-9）

`nls.messages.json`（默认消息）里 Devin 自有模块已写入中文：以 `--locale en` 启动时
Devin 自有模块也显示中文（无语言包时顶栏也有中文的代价）。本机默认 `zh-cn` 下语言包
优先，无额外影响。

## 崩溃窗口的 sticky 警告

若打补丁中途断电/崩溃在“bundle 已写、product.json checksums 未写”，下次启动会弹
“Installation has been modified on disk”（不阻止启动）。重跑 `patch`（journal 对账）
或 `--restore` 后消失。

## 语言包自动更新（P2-10）

若扩展市场自动更新 `ms-ceintl.vscode-language-pack-zh-hans`，contents 会被覆盖，
机翻层（`mt-batch1`/`mt-batch2`）视为失效。`--verify` 会报告 pack 版本/哈希不一致并
提示重跑 patch；重打前可 `--rollback-dict --layer mt-batch1` 清层。

## 机翻批次（v3）

机翻译文直接进 VS Code 核心 UI（菜单/设置/对话框），爆炸半径大于 webapp 层：
batch1（Devin 模块 + 高频 UI 白名单）默认启用；batch2（其余上游模块）必须显式
`--mt-batch2`，且可单独 `--rollback-dict --layer mt-batch2` 回滚。


## 2026-11-14 晚：21 个命名空间已补（嵌套结构已支持），状态与新的限制

**已解决**：那 21 个命名空间不是"漏翻"，而是 i18next 目录里的**嵌套对象**（`{migrate:{bannerBody:…}}`）——
抽键只取第一层字符串，680 个叶子从未进过 gaps；注入端也只有两层 `Object.assign`，嵌套会被整体覆盖。
现已补齐：

- 展平用 `~>` 连接（不用 `.`：词库里有 6 个真实含点键）
- `derive-gaps` 递归展开叶子；构建端展开回嵌套对象；注入 scaffold 改深合并（≤6 层，扁平 payload 行为不变）
- 两轮 Start Plan/GLM-5.3-Flash 工作流补译 **675/680**（剩 5 条 `ACU/PRs/UTC/API/acme` 按规则保留英文），占位符不符 0
- `behavior-check`：**350/350 命名空间**（`exempt=2`：`quotePill` 纯引号、`gateway` 标识符），272 检查 0 失败
- 覆盖率口径变化：i18next 分母 15,539 → **23,551**（新增 8,012 个此前既没翻也没算的嵌套叶子），当前 17,395 = **73.9%**；
  这不是退化，是把隐形的漏翻显性化。review 1,180/1,338 = 88.2%

**新的限制 / 注意**

1. **补丁态下不要跑 `derive-gaps`**：语言包已被合并成中文，langpackA/B 会从 2,248/3,953 塌成 119/49 且不报错；必须先 `--restore`（或带 `--allow-translated-pack`）。
2. 词库产物（`webapp.translation.json` 等）在盘上是**展平**形态（键含 `~>`），只有注入 payload 是嵌套对象；外部工具若假设严格 i18next 形状需自行展平。
3. `diffCatalogs` 目前仍只比顶层键，嵌套层级的差异不会告警（不影响注入正确性）。
4. 深合并上限 6 层（当前最大深度 4）。
5. ~~术语不一致~~ **已修（2026-11-14 晚）**：`审阅→审查`（13 处）、`消费限额→支出限额`、`Playbook→剧本`（5 处）、`token→令牌`（2 处）全部走 corrections 覆盖层（155→178 条）。根因是社区词库优先级高于 fill（fill 只补空），已在 `dict-webapp`/`dict-nls` 合并后加最高优先 corrections 覆盖（安全门：占位符/标签/助记符）。实测审查页已显示"审查任意 PR 链接"。仍保留的语境差异：`计划/套餐`（定时计划 vs 订阅套餐）、`议题/问题`（GitHub issue vs Jira issue）属有意区分，未统一。
