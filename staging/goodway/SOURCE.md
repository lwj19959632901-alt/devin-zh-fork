# 资产来源：GoodWay0223/devin-zh

| 项 | 值 |
|---|---|
| Repo | https://github.com/GoodWay0223/devin-zh |
| Commit | `1a5e9603556c3b0ded227c545e60d839e998f50e` |
| Commit 日期 | 2026-11-13 13:57:31 +0800 |
| 最后提交 | `Release 1.0.20 with Devin Review settings translations` |
| License | MIT（`LICENSE`，Copyright (c) 2026 GoodWay0223） |
| 附加声明 | `THIRD_PARTY_NOTICES.md`：油猴脚本部分源自 KawaYiLab/Devin-Web-Chinese 1.0.7（MIT） |
| 克隆方式 | `git clone --depth 1`，官方 GitHub 直连 |

## 复制清单与理由

| 文件 | 条目数 | 理由 |
|---|---:|---|
| `data/host-builds.json` | 2 个构建 × 4 targets / 8 文件哈希 | **三份资产里唯一精确锁定本机安装的版本清单**。键为 `product.commit`；其中 `0122b42e158c7ca62960222fb9725f087cd9544f` = 本机 3.12.59，`preserveChecksums: true`。已实测 8/8 文件 SHA-256 与本机 `C:\Devin\App\resources\app` 逐字节一致 |
| `data/nls/part1..6.json` + `z-desktop-shell-menu-reviewed.json` | 1,085（去重后） | 微软暂无匹配语言包时的**人工原生菜单词典**（英文原文→中文）。3.12.59 上 README 记录覆盖率 1,821/27,543，这批是该策略的手工核心 |
| `data/i18n.mt.json` | 9,835 键 / 9,873 叶子 | webapp i18n 机翻草稿，结构 `{ "ns.key": { "English": "中文" } }`，按 (路径, 英文) 二级定位，避免同键不同义 |
| `data/web-dictionary.js` | 1,194 精确词条 + 91 条正则 | 网页端/客户端 DOM 与文本兜底词典（`const DICTIONARY`，`REGEX_RULES`） |
| `data/web-reviewed.zh.json` | 375 | 人工复核的网页端词条，优先级高于机翻 |
| `data/web-settings.zh.json` / `web-shortcuts.zh.json` / `display.zh.json` / `settings-display.zh.json` / `model-descriptions.zh.json` / `glossary.json` | 128 / 60 / 66 / 110 / 93 / 117 | 设置项、快捷键、导航/菜单显示名、模型说明与术语表；模型名与能力名按产品标识保留英文 |
| `data/strings.json` + `data/strings.mt.json` + `data/{a,b,c,d,e,z-reviewed}.json` | 85 / 1,295 / 1,680（去重） | 通用人工词典与机翻补充；`loadDict()` 的合并层级见 `src/core.js:71-96` |
| `src/nls.js` | — | NLS 补丁实现：改写 `out/nls.messages.js` 的数组字面量 + `out/nls.messages.json`，键序来自 `out/nls.keys.json`；来源优先级 = 官方语言包 → `data/nls.json`（本仓无）→ `data/nls/*.json` |
| `src/host-assets.js` | — | webapp-host（3.11+ Agent UI）**AST 改写**实现：acorn 解析 ESM，只改静态资源对象与展示表达式，从不执行宿主代码 |
| `src/host-builds.js` | — | 版本识别与哈希校验：按 `product.commit` 查表，要求 `windsurfVersion` 一致且全部文件哈希匹配，否则拒绝 |
| `src/install.js` | — | 备份/事务/回滚/完整性状态；`FILES` 为 4 个目标（chat-client、sessions、nls.messages.js、nls.messages.json） |
| `src/patch.js` | — | 旧版两个 bundle 的 i18n 资源块 + React 文本 + 显示值改写（3.12.59 上因 preserveChecksums 不启用） |
| `src/analyze.js` | — | 语法/资源块/UI 节点分析器（patch 与 host 共用） |
| `docs/desktop.md` | — | 3.12.59 迁移与完整性提示处置说明（含 12/12 官方校验的判定方法） |

## 为什么抄

1. 只有这个仓库把 **3.12.59（commit `0122b42e…`）**列为已适配构建，且给出 host 资源逐文件哈希；可直接作为自建补丁的“目标白名单 + 原版证明”。
2. 它的 `preserveChecksums` 策略（3.12.59 上把两个受校验的旧 bundle 恢复成官方原版，只改 host 资源 + NLS）与“不伪造 `product.checksums`”的路线一致，适合作为合规基线。
3. 人工 NLS 词典与 webapp 机翻表可直接复用为词条来源。

## 未复制 / 已知风险

- 未复制 `dist/Devin-Web-Zh.user.js`（1.0 MB 打包产物）与 `assets/*`（图标）；需要时从上游按 commit 取。
- `src/nls.js` 默认读取 `cache/zh/extension/translations/main.i18n.json`（微软 zh-hans 语言包），仓库不附带；缺包时只有 `--reviewed-nls` 人工词典路径可用。
- `data/i18n.zh.json`（人工 curated i18n）在仓库中**不存在**，`src/core.js:92` 读取时静默回退到 `i18n.mt.json` 机翻，译文质量不可控。
- 机翻表未做占位符/标记的全量复核；`src/patch.js` 运行时用 `translationProblem` 拒绝占位符/标签不一致的条目，但这个保护只在生成补丁时生效。
