# 资产来源：klarkxy/devin-zh-hans

| 项 | 值 |
|---|---|
| Repo | https://github.com/klarkxy/devin-zh-hans |
| Commit | `9543b1d02a721a173e27884b591ed2fbcbf1e108` |
| Commit 日期 | 2026-10-31 23:32:10 +0800 |
| 最后提交 | `release: v1.2.0`（扩展版本 1.2.0） |
| License | MIT（`LICENSE`，Copyright (c) 2026 klarkxy and contributors） |
| 克隆方式 | `git clone --depth 1`，官方 GitHub 直连 |

## 复制清单与理由

| 文件 | 条目数 | 理由 |
|---|---:|---|
| `assets/webapp-i18n.json` | 11,747 字符串 / 309 命名空间 | **三份资产中最大的 webapp i18next 中文语料**，结构 `{ns: {"点号key": "中文"}}`，正好匹配 `Object.assign(mu.ns, {...})` 的注入形态 |
| `translations/main.i18n.json` | 21,167（1,786 模块） | 官方 zh-hans 语言包 + 本仓补充的**完整 VS Code NLS bundle**，`contributes.localizations` 直接可用（`version: 1.0.0`，engines ^1.126.0） |
| `translations/extensions/windsurf.i18n.json` | 257 | 内置 `windsurf` 扩展的 NLS 语言包层 |
| `assets/ext-manifest.en.json` / `ext-manifest.zh.json` | 254 / 254 | 内置扩展 `package.json` 254 个硬编码字段的英文原文与中文对照（`%key%` 占位符方案的数据） |
| `assets/ui-dict.json` | 9,775 | DOM 翻译器精确词典（`英文→中文`） |
| `assets/ui-strings-zh.json` | 11,233 | DOM 层的补充 UI 词条（含属性/提示类） |
| `tools/dict/webapp-zh.json` | 11,094 | webapp 的扁平 `英文→中文` 词典，可作 i18next key 缺失时的兜底 |
| `tools/data/webapp-en.json` / `webapp.json` | 19,270 / 22,618 | 从 3.11.216 抽出的 webapp 英文字符串全量（含命名空间/来源信息），用于漏翻比对 |
| `extension.js` | — | 四层落地实现：语言包、内置扩展 nls、webapp i18next 注入、DOM 注入；含 checksums 回写与语法自检 |
| `tools/inject_webapp.py` | — | 第 3 层的独立注入脚本（幂等、`--check`/`--restore`、`node --check` 语法门禁） |
| `docs/internals.md` / `docs/coverage.md` / `docs/architecture.md` | — | 3.11.216 逆向实证：完整性校验只覆盖 `product.json.checksums` 的 12 个文件、失败仅弹通知；NLS 覆盖率 20,999/21,161；各层机制与坑 |

## 为什么抄

1. webapp i18next 语料最全（309 个命名空间），且已按“英文 key 覆盖”组织，自建补丁可以直接生成 payload。
2. 第 3 层注入点描述得最清楚：锚点 `Mt.isInitialized||Eu()`（3.11.x），载荷插在锚点**之前**，往 `mu`（en 资源对象）逐命名空间 `Object.assign`；并记录了“init 之后再 addResourceBundle 会被 initAsync 覆盖”“浅合集会丢 7,843 个英文 key”两个实证坑。
3. `internals.md` 提供了完整性校验范围与 `nls.messages.json` 加载路径的实测结论，可作为自建方案的风险基线。

## 未复制 / 已知风险

- **未复制 `.backup/entry-host-editor-mode-menu-DUnUGWLA.js`（2.3 MB）**：这是 Devin 官方专有代码的完整 chunk，不属于 MIT 授权范围，不得进入交付物或公开仓库。
- **未复制 `dist/devin-zh-dom.js`（1.3 MB 打包产物）**：需从 `ui-dict.json` + 运行时源码重建；上游未附 DOM 运行时源码（`extension.js` 只是引用 `dist/`）。
- 版本基线为 **3.11.216 / 3.11.228**（VS Code 1.126.0），未声明适配 3.12.59。实测本机 3.12.59 的 `entry-host-editor-mode-menu-DkFgenhN.js` 中 **`Mt.isInitialized||Eu()` 已不存在**：当前代码为 `_n.isInitialized||Nd()`、资源对象 `$l`、i18n 实例 `_n`（压缩变量名变了），且字符串统一改用反引号。**注入代码必须重新定位锚点后才能用。**
- `tools/inject_webapp.py` 的 `CHUNK_NAME` 硬编码为 `entry-host-editor-mode-menu-DUnUGWLA.js`（3.11.216），在 3.12.59 上找不到文件；`extension.js` 的动态查找（`entry-host-editor-mode-menu*`）更稳，但仍依赖旧锚点。
- `translations/main.i18n.json` 是从 3.11.216 的官方语言包合并而来，键集合与 3.12.59 有差异：VS Code 会忽略多余键，缺失键回退英文，不会报错；但不能当作“3.12.59 完整覆盖”。
