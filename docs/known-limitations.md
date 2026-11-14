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


## 2026-11-14 复核新增：21 个命名空间零覆盖

`tools/behavior-check.mjs` 对活体 bundle 跑 271 项检查，唯一失败项是 `namespaces:full-coverage`：
350 个命名空间里 21 个一条中文都没有。其余 270 项（CJK 抽样 200、占位符 50、DOM 10、marker 2）全过。

缺失清单（按影响面粗分）：

- 可能直接可见：`schedules`、`campaigns`、`botOverview`、`rolePermissions`、`notes`、`messageHistory`、`wikiHeaderActions`、`quotePill`、`localSettings`、`githubSettings`、`gateway`、`enterpriseMcp`、`enterpriseApiKeys`、`contextMap`、`eventRenderer`、`startupProgram`
- 大概率内部/低可见：`ui`、`windsurf`、`metrics`、`omni`、`state`

原因：这些命名空间的英文键从未进入 `en-catalog`（上游三套词库都没有），所以 11,249 条缺口里不包含它们，机翻链路也就没碰过。补法：在**官方态**下重跑 `tools/derive-gaps.mjs`（必须先 `--restore`，否则会把中文当源文）→ `fill-missing` → `merge-fills` → `dict-dom` → `patch` → `--verify`。
