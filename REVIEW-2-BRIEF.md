# REVIEW-2 简报：异模型独立复核（DeepSeek V4.1 Flash）

> 目的：在 workflow 阶段 8（GLM-5.3-Flash 自审）之外，用**不同模型**独立判断一次，避免同模型同偏置。
> 你**先自己看证据再下结论**；不要先读 REVIEW-1.md 的结论段以外的他人评审意见（避免锚定），最后再与阶段 8 报告对表。

## 复核对象（只读）
| 路径 | 内容 |
|---|---|
| `{{LOCAL_PATH}}` | 设计 v3（唯一规格源，98,598B） |
| `{{LOCAL_PATH}}` | 补丁器实现（33 文件） |
| `{{LOCAL_PATH}}` | CLI 入口与快捷方式脚本 |
| `{{LOCAL_PATH}}` | 自测（unit / integration / helpers） |
| `{{LOCAL_PATH}}` | gate-check / derive-gaps / fill-missing / shard-fill / merge-fills / behavior-check |
| `{{LOCAL_PATH}}` | 词库成品 + manifest + builds.official.json |
| `{{LOCAL_PATH}}` | 预审（2 P0 / 10 P1 / 20 P2），只核这 12 个 P0/P1 是否真被吸收 |

## 必须回答的问题（逐条给证据：文件:行 + 命令输出）
1. **版本门禁**：未知构建是否 fail-closed？`builds.official.json` 的 5 个受管文件 SHA 是否与 `C:\Devin\App` 实际一致？checksums 回写是否为最后一步、43 字符 base64 是否去填充？
2. **锚点注入**：是否每个文件新建正则（避开 `/g` lastIndex 共享）？命中 0 或 >1 是否拒绝执行？marker 是否固定且幂等（二次 patch changed=0）？
3. **事务与回滚**：暂存是否同卷？journal 是否先落盘？失败路径是否真的能 `--restore` 回到官方 SHA（不只是删 marker）？
4. **五层覆盖**：L1 NLS（`nls.messages.json` + 语言包 + clp 缓存）、L2 webapp-host、L3 两 bundle、L4 DOM、L5 语言包补译——设计里每层的落点是否都有实现与断言？
5. **词库合并**：优先级 kl>up>gw、占位符成对、`en===zh` 丢弃、品牌词拒填、术语表（会话/智能体/仓库/审查/用量与限制/新建会话/自动化）、复数成对——哪些只在文档里写了而代码没做？
6. **自测质量**：`node --test` 覆盖了哪些失败路径？有无"只测 happy path"？`behavior-check` 是否在**副本**上跑而没碰活体？
7. **旧扩展门禁**：`C:\Devin\extensions\n1n3vasthr33h.devin-zh-0.1.9-universal` 是否被硬门禁拦住并在 patch 前卸载？
8. **可复现性**：从干净树跑一遍 `node bin\devin-zh.mjs --verify` 与 `node --test`，把退出码与失败项列出来。

## 输出格式
- 结论先给一行：`VERDICT: PASS` / `PASS-WITH-FINDINGS` / `FAIL`
- 然后 `P0`（阻断，必须修）/ `P1`（严重，需修或明确接受理由）/ `P2`（改进）三档列条目，每条：位置 + 证据 + 影响 + 修法建议
- 最后一张表：`DESIGN 条款 → 实现位置 → 状态（✅/⚠/❌）`

## 红线
- 不改任何文件（只读复核）；不碰 `C:\Devin`（活体上跑只允许 `gate-check --json` 与 `--verify` 这类只读命令）。
- 不许把"文档写了"当"代码做了"；不许把"测试通过"当"覆盖了失败路径"。
- 发现设计本身有缺陷也照报，但标 `DESIGN` 前缀。
