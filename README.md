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

## 升级语义
Devin OTA 会覆盖 `resources/app`，注入随即消失。wrapper 按构建指纹（`product.json.commit` + 5 个受管文件 SHA-256）识别新版并重打；若新版改动了注入锚点，**fail-closed 中止并报错**，不产生半新半旧状态。词库与工具链在应用目录之外，升级不受影响。

## 许可
本仓库代码 MIT。第三方来源与 commit 见 `NOTICE.md`。英文原文版权归各自权利人。
