# 资产来源：vvvvvvvvvashhh/devin-zh（现用扩展的上游源码）

| 项 | 值 |
|---|---|
| Repo | https://github.com/vvvvvvvvvashhh/devin-zh |
| Commit | `3bd7703a86aaf623b670888bec0467a812df57d2` |
| Commit 日期 | 2026-10-24 02:09:07 +0800 |
| 最后提交 | `Release Devin 汉化 (AST) v0.1.9` |
| License | MIT（`LICENSE`，Copyright (c) 2026 N1n3VASthR33H） |
| 克隆方式 | `git clone --depth 1`，官方 GitHub 直连 |

## 复制清单与理由

| 文件 | 条目数 | 理由 |
|---|---:|---|
| `lib/devin-files.js` | — | **目标清单与 checksums 回写白名单的实现**：`TARGETS` 仅两个文件（:33-36），`fixChecksums()`（:43-64）在 :51 用 `TARGETS.includes(rel)` 拒绝任何非汉化目标，:52 只更新 `product.checksums` 中已存在的键，随后按实际文件重算 `sha256b64` |
| `lib/i18n-inject.js` | — | 旧版 bundle 的 i18next 注入：正则定位 `let X={en:{translation…,review…}};…X.use(...).init({resources:X,lng:"en",`（:28），注入新的 `zh` locale 到 `.use(` 之前（:41），再把 `lng:"en"` 改成 `lng:"zh"`（:45） |
| `lib/lang-pack.js` | — | 官方 zh-hans 语言包合并：按 `contents[module][key]` 覆盖，写 `__devinZhMerged` 标记；带版本选择与备份/状态哈希校验 |
| `lib/nls.js` | — | 从 `out/nls.metadata.json` 抽取 Devin 相关模块的真实英文（供自定义/排除规则重算占位符） |
| `lib/rules.js` | — | 自定义词条/排除规则在校验、i18next 目录 overlay、DOM 词典三处的统一实现（占位符 `{{name}}`/`{0}` 归一化） |
| `lib/workflow.js` | — | 事务编排：目标快照 → 暂存目录 → i18n/DOM/语言包 → `fixChecksums` → 提交 → 清 V8 code cache（`CachedData/chrome/js`） |
| `translations/catalogs/zh.translation.json` | 10,359 / 223 命名空间 | 注入旧版 bundle 的主目录（嵌套 `{ns:{key:zh}}`） |
| `translations/catalogs/zh.review.json` | 1,082 / 40 命名空间 | `review` 命名空间目录（代码审查界面） |
| `translations/catalogs/dom-dict.json` | 9,447 | DOM 显示层词典（`英文→中文`） |
| `translations/main.i18n.json` | 5,544（仅 `contents`） | 合并进官方语言包的 Devin 专属增量 |
| `translations/api-zh.json` | 19,591 | 扁平 `原文→中文` 机翻缓存（含人工校正），`tools/apply-corrections.js` 的基线 |
| `translations/corrections.json` | 150 | 人工校正（修复 132 条占位符损坏 + 18 条截断） |

## 为什么抄

1. 这是**本机现用扩展的上游源码**：本机两个旧 bundle（`windsurf-chat-client/index.js`、`sessions.desktop.main.js`）实测含 `/*devin-zh*/` 与 `devin-zh-i18n` 标记，`product.checksums` 已同步为补丁后哈希，正是这套 `fixChecksums` 的产物。要接管/迁移现装状态，必须以其实现为基准。
2. `TARGETS` 白名单 + 只改已有 checksum 键的写法，是“最小权限”改校验和的参考实现。
3. 语言包合并与 DOM 词典的工程化（暂存、回滚、状态哈希、清 V8 code cache）可直接借鉴。

## 未复制 / 已知风险

- 未复制 `dist/*.vsix`、图标与 `tools/` 下其余脚本（打包/启动器），需要时按 commit 取。
- **`api-zh.json` 是机翻产物且混入非英文源键**：抽样发现 key 里出现西班牙语（`Incluye las solicitudes…`）与日语（`Devin CLI\u30D7\u30E9\u30B0\u30A4\u30F3…`），直接当英中词典会污染匹配；只建议作为 fallback，且需按 `^[\x00-\x7F]+$` 过滤。
- 注入正则写死 `lng:"en"`（双引号）。3.12.59 的 host/旧 bundle 已改用反引号（`` lng:`en` ``），该正则在 3.12.59 上**匹配不到**；无 `init-site-not-found` 时会退化为“仅 DOM 层可用”（`lib/workflow.js:83`）。
- 只在 `product.checksums` 存在的键上回写；`devin-webapp-host/assets/*.js` 不在 12 个受校验文件内，改 host chunk 不会触发完整性告警——这也是自建补丁优先改 host 的依据。
