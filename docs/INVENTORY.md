# Devin 汉化资产清点（Phase 1 / recon）

- 侦察时间：2026-11-13
- 目录：`{{LOCAL_PATH}}`（三个 `--depth 1` 克隆）与 `…\staging`（可用资产副本）
- 本机安装：`C:\Devin\App\resources\app`，`Devin 3.12.59 / VS Code 1.141.2`，`product.commit = 0122b42e158c7ca62960222fb9725f087cd9544f`（只读核对，未改动任何文件）
- 条目数口径：JSON 递归统计**字符串叶子**；`.js/.py/.md` 计 `—`。数字为实测，不采信 README 宣称值。

## 仓库基线

| 代号 | Repo | HEAD | 最后提交日期 | License |
|---|---|---|---|---|
| `goodway` | https://github.com/GoodWay0223/devin-zh | `1a5e9603556c3b0ded227c545e60d839e998f50e` | 2026-11-13 13:57:31 +0800 | MIT |
| `klarkxy` | https://github.com/klarkxy/devin-zh-hans | `9543b1d02a721a173e27884b591ed2fbcbf1e108` | 2026-10-31 23:32:10 +0800 | MIT |
| `upstream` | https://github.com/vvvvvvvvvashhh/devin-zh | `3bd7703a86aaf623b670888bec0467a812df57d2` | 2026-10-24 02:09:07 +0800 | MIT |

## 资产清单

### goodway（commit `1a5e960`，MIT）

| 资产文件 | 条目数 | 体积 | 来源 repo | commit | license |
|---|---:|---:|---|---|---|
| `data/host-builds.json` | 26（2 构建 × 8 文件哈希） | 3.2 KB | GoodWay0223/devin-zh | `1a5e960` | MIT |
| `data/nls/part1.json` | 221 | 21.5 KB | 同上 | `1a5e960` | MIT |
| `data/nls/part2.json` | 228 | 18.8 KB | 同上 | `1a5e960` | MIT |
| `data/nls/part3.json` | 144 | 17.2 KB | 同上 | `1a5e960` | MIT |
| `data/nls/part4.json` | 159 | 9.6 KB | 同上 | `1a5e960` | MIT |
| `data/nls/part5.json` | 270 | 15.8 KB | 同上 | `1a5e960` | MIT |
| `data/nls/part6.json` | 9 | 1.5 KB | 同上 | `1a5e960` | MIT |
| `data/nls/z-desktop-shell-menu-reviewed.json` | 55 | 2.2 KB | 同上 | `1a5e960` | MIT |
| `data/i18n.mt.json` | 9,873 | 1110.2 KB | 同上 | `1a5e960` | MIT |
| `data/web-dictionary.js` | 1,194 词条 + 91 正则 | 71.3 KB | 同上 | `1a5e960` | MIT |
| `data/web-reviewed.zh.json` | 375 | 22.5 KB | 同上 | `1a5e960` | MIT |
| `data/web-settings.zh.json` | 128 | 10.6 KB | 同上 | `1a5e960` | MIT |
| `data/web-shortcuts.zh.json` | 60 | 2.5 KB | 同上 | `1a5e960` | MIT |
| `data/display.zh.json` | 66 | 2.5 KB | 同上 | `1a5e960` | MIT |
| `data/settings-display.zh.json` | 110 | 8.7 KB | 同上 | `1a5e960` | MIT |
| `data/model-descriptions.zh.json` | 93 | 10.3 KB | 同上 | `1a5e960` | MIT |
| `data/glossary.json` | 117 | 2.9 KB | 同上 | `1a5e960` | MIT |
| `data/strings.json` | 85 | 2.4 KB | 同上 | `1a5e960` | MIT |
| `data/strings.mt.json` | 1,295 | 94.4 KB | 同上 | `1a5e960` | MIT |
| `data/a.json` / `b.json` / `c.json` / `d.json` / `e.json` / `z-reviewed.json` | 460 / 360 / 84 / 170 / 278 / 331（去重 1,680） | 98.5 KB 合计 | 同上 | `1a5e960` | MIT |
| `src/nls.js` | — | 8.2 KB | 同上 | `1a5e960` | MIT |
| `src/host-assets.js` | — | 45.1 KB | 同上 | `1a5e960` | MIT |
| `src/host-builds.js` | — | 2.3 KB | 同上 | `1a5e960` | MIT |
| `src/install.js` | — | 14.8 KB | 同上 | `1a5e960` | MIT |
| `src/patch.js` | — | 4.9 KB | 同上 | `1a5e960` | MIT |
| `src/analyze.js` | — | 27.4 KB | 同上 | `1a5e960` | MIT |
| `docs/desktop.md` | — | 18.3 KB | 同上 | `1a5e960` | MIT |
| `LICENSE` / `THIRD_PARTY_NOTICES.md` | — | 1.0 / 1.7 KB | 同上 | `1a5e960` | MIT |

### klarkxy（commit `9543b1d`，MIT）

| 资产文件 | 条目数 | 体积 | 来源 repo | commit | license |
|---|---:|---:|---|---|---|
| `assets/webapp-i18n.json` | 11,747（309 命名空间） | 588.0 KB | klarkxy/devin-zh-hans | `9543b1d` | MIT |
| `translations/main.i18n.json` | 21,167（1,786 模块） | 1621.8 KB | 同上 | `9543b1d` | MIT |
| `translations/extensions/windsurf.i18n.json` | 257 | 28.1 KB | 同上 | `9543b1d` | MIT |
| `assets/ext-manifest.en.json` | 254 | 28.4 KB | 同上 | `9543b1d` | MIT |
| `assets/ext-manifest.zh.json` | 254 | 28.0 KB | 同上 | `9543b1d` | MIT |
| `assets/ui-dict.json` | 9,775 | 600.2 KB | 同上 | `9543b1d` | MIT |
| `assets/ui-strings-zh.json` | 11,233 | 725.6 KB | 同上 | `9543b1d` | MIT |
| `tools/dict/webapp-zh.json` | 11,094 | 719.7 KB | 同上 | `9543b1d` | MIT |
| `tools/data/webapp-en.json` | 19,270 | 1201.0 KB | 同上 | `9543b1d` | MIT |
| `tools/data/webapp.json` | 22,618 | 908.4 KB | 同上 | `9543b1d` | MIT |
| `extension.js` | — | 25.4 KB | 同上 | `9543b1d` | MIT |
| `tools/inject_webapp.py` | — | 5.2 KB | 同上 | `9543b1d` | MIT |
| `docs/internals.md` / `coverage.md` / `architecture.md` | — | 44.0 KB 合计 | 同上 | `9543b1d` | MIT |
| `LICENSE` | — | 1.1 KB | 同上 | `9543b1d` | MIT |

### upstream（commit `3bd7703`，MIT）

| 资产文件 | 条目数 | 体积 | 来源 repo | commit | license |
|---|---:|---:|---|---|---|
| `lib/devin-files.js` | — | 4.0 KB | vvvvvvvvvashhh/devin-zh | `3bd7703` | MIT |
| `lib/i18n-inject.js` | — | 3.1 KB | 同上 | `3bd7703` | MIT |
| `lib/lang-pack.js` | — | 4.4 KB | 同上 | `3bd7703` | MIT |
| `lib/nls.js` | — | 0.7 KB | 同上 | `3bd7703` | MIT |
| `lib/rules.js` | — | 3.0 KB | 同上 | `3bd7703` | MIT |
| `lib/workflow.js` | — | 6.2 KB | 同上 | `3bd7703` | MIT |
| `translations/catalogs/zh.translation.json` | 10,359（223 命名空间） | 510.8 KB | 同上 | `3bd7703` | MIT |
| `translations/catalogs/zh.review.json` | 1,082（40 命名空间） | 47.1 KB | 同上 | `3bd7703` | MIT |
| `translations/catalogs/dom-dict.json` | 9,447 | 669.6 KB | 同上 | `3bd7703` | MIT |
| `translations/main.i18n.json` | 5,544 | 425.7 KB | 同上 | `3bd7703` | MIT |
| `translations/api-zh.json` | 19,591 | 1571.9 KB | 同上 | `3bd7703` | MIT |
| `translations/corrections.json` | 150 | 25.1 KB | 同上 | `3bd7703` | MIT |
| `LICENSE` | — | 1.0 KB | 同上 | `3bd7703` | MIT |

## 关键校验（本机只读实测）

1. **goodway `data/host-builds.json` 对本机逐字节有效**：`builds["0122b42e…"]` 的 8 个文件 SHA-256 与 `C:\Devin\App\resources\app` **8/8 全匹配**；`targets` 4 个（3 × `app-initial-*.js` + `entry-host-editor-mode-menu-DkFgenhN.js`）与本机 `devin-webapp-host/index.js` 的 import 图一致；该构建标记 `preserveChecksums: true`。
2. **本机已处于“上游补丁态”**：`windsurf-chat-client/index.js` 与 `sessions.desktop.main.js` 均含 `/*devin-zh*/`、`devin-zh-i18n` 标记，且 `product.json.checksums` 与补丁后文件哈希 **MATCH**（即现用扩展已回写校验和）。`entry-host-editor-mode-menu-DkFgenhN.js` **无**任何补丁标记——Agent UI 目前没有 i18next 中文层。
3. **klarkxy 锚点在 3.12.59 已失效**：本机 chunk 中 `Mt.isInitialized||Eu()` **0 次命中**；实际代码是 `_n.isInitialized||Nd()`（初始化调用）、`_n.use(Qu).init({resources:n,lng:\`en\`,…`，资源对象为 `$l`，且字符串全部使用反引号。klarkxy 的 `HOST_ANCHOR`、`tools/inject_webapp.py` 的 `CHUNK_NAME` 均需重写。
4. **upstream 注入正则同样失配**：`lib/i18n-inject.js:28` 要求 `lng:"en"`（双引号），3.12.59 为 `` lng:`en` ``；`lib/workflow.js:83` 只会退化为“仅 DOM 层可用”，不会报错。
5. **`out/nls.messages.js` 确实参与运行时**：`vs/code/electron-browser/workbench/workbench.js` 内 `q(o){globalThis._VSCODE_NLS_MESSAGES=o.nls.messages,…}` 接收 NLS 消息；`mainImpl.js` 用 `defaultMessagesFile = out/nls.messages.json` 及语言包缓存（`clp/<hash>.<lang>/nls.messages.json`）解析。因此 goodway 改写 `nls.messages.js`+`.json` 的路线在机制上成立；klarkxy 文档“bundle 内联、改 json 不通”的说法只对**直接引用**成立，对 NLS 服务不成立。

## 三个仓库的补丁打法

### GoodWay0223/devin-zh（1.0.20）

- **NLS**：读 `out/nls.messages.js` 与 `out/nls.messages.json`，先 `vm` 执行 JS 取 `_VSCODE_NLS_MESSAGES` 并与 JSON 逐项比对，再用 `arrayRange()`（`src/nls.js:30-51`）定位唯一的数组字面量，整体替换为译文数组；键序来自 `out/nls.keys.json`（`[module, keys[]]`）。来源优先级：官方 zh-hans 语言包 `contents`（要求 major.minor 一致，`src/nls.js:106-118`）→ `data/nls/*.json` 人工词典；每条都跑占位符/HTML/Markdown 完整性校验（`:53-66`）。
- **webapp-host**：不做字符串注入，走 **AST 改写**。`discover()`（`src/host-assets.js:70-88`）先按 `product.commit` 查 `data/host-builds.json`，校验 8 个文件 SHA-256，返回 4 个 targets；`prepare()`（`:153+`）用 acorn 解析 ESM，定位静态资源对象（`manageAccess`/`tabs`/`transcript` 等）、设置下拉、能力说明与工作区描述，只重写展示值表达式（`src/host-assets.js:189-360`），从不执行宿主模块。
- **版本识别**：`hostBuild()`（`src/host-builds.js:10-24`）要求 `catalog.builds[product.commit]` 存在且 `build.version === product.windsurfVersion`，否则抛“新版独立界面资源尚未适配”；安装标识由 `product.version + commit + codeiumCommit + checksums` 哈希（`src/install.js:20`）。3.12.59 上 `preserveChecksums:true`，两个受校验旧 bundle 恢复官方原版、不伪造校验和（`src/cli.js:31-45`）。

### klarkxy/devin-zh-hans（1.2.0）

- **注入点**：`out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-*.js`。`findHostChunk()`（`extension.js:308-320`）按文件名前缀 + 锚点搜索；锚点常量 `HOST_ANCHOR = 'Mt.isInitialized||Eu()'`（`:304`）。载荷注释边界 `/*devin-zh*/ … /*/devin-zh*/`。
- **怎么并进 `en` 命名空间**：`makePayload()`（`extension.js:336-351`）对每个命名空间生成 `Object.assign(mu.ns||(mu.ns={}), {…})`，整段插在锚点**之前**（`:427-434`）——必须在 `Eu()` 初始化前改 `mu`，否则 `initAsync:true` 会用旧 resources 覆盖；且只能逐命名空间浅合并，整对象替换会丢掉未翻译的 7,843 个英文 key。payload 约 11,747 条 / 309 命名空间（`assets/webapp-i18n.json`）。写入前用 Electron/Node `--check` 做语法门禁（`:352-373`），失败不落盘。
- 其余三层：官方语言包 `main.i18n.json`（21,167 条）写入 zh-hans 包；5 个内置扩展 254 个字段改 `%key%` + `package.nls.zh-cn.json`；`dist/devin-zh-dom.js` 注入 `workbench.html` / `sessions.html` 做 DOM 翻译（9,775 词条 + 60 正则）。checksums 回写在 `extension.js:478-493`。

### vvvvvvvvvashhh/devin-zh（0.1.9，现用扩展上游）

- **TARGETS 只有两个**：`vs/sessions/sessions.desktop.main.js`、`vs/workbench/windsurf-chat-client/index.js`（`lib/devin-files.js:33-36`）。
- **`fixChecksums` 白名单**：`lib/devin-files.js:43-64`。核心三行——`:51` `if (!TARGETS.includes(rel)) throw new Error('拒绝改动非汉化目标的校验和：' + rel);`；`:52` `if (!Object.hasOwn(pj.checksums, rel)) continue;`；`:53-55` 读实际文件重算 `sha256b64` 并仅在变化时写回。`product.json` 本身不受校验（注释 `:41-42`）。
- **i18next**：正则 `lib/i18n-inject.js:28` 定位 `let X={en:{translation…,review…}};…X.use(…).init({resources:X,lng:"en",`，在 `.use(` 前注入新的 `zh` locale（`:41`），并把 `lng:"en"` 改为 `lng:"zh"`（`:45`）——**新增 locale**，不改 `en`。之后 `applyDom()` 把 DOM 词典写进同一 bundle（`lib/workflow.js:78-87`），官方语言包按 `contents` 合并（`lib/lang-pack.js:31-39`），提交后清 V8 code cache（`lib/workflow.js:110-113`）。

## 推荐：哪份资产最适合直接拿来用

**首选 `goodway/data/host-builds.json` + `goodway/src/host-assets.js` 的路线，词条主力用 `klarkxy/assets/webapp-i18n.json`。** 理由：

1. 版本安全：三份资产里只有 goodway 精确锁定本机 commit，且我已验证 8/8 哈希一致。自建补丁可以直接继承这套“commit → 文件哈希 → 只改白名单”的校验，避免在未知构建上盲改 1.9 MB 的 chunk。
2. 完整性风险最低：3.12.59 的 `devin-webapp-host/assets/*.js` **不在** `product.json.checksums` 的 12 个文件内，改它不触发“安装似乎损坏”；而改 `sessions.desktop.main.js` / `windsurf-chat-client/index.js` 就必须回写校验和。goodway 的 `preserveChecksums` 正是把这两个文件恢复官方原版。
3. 词条质量/规模：`klarkxy/assets/webapp-i18n.json` 是唯一按“命名空间 + 点号 key”组织的 11,747 条语料，与 host chunk 的 i18next 结构同形；goodway 的 `data/i18n.mt.json` 是 9,873 条机翻草稿、`upstream` 的 `zh.translation.json` 只有 10,359 条且面向旧 bundle。
4. 机制现成：klarkxy 的 payload 生成逻辑（逐命名空间 `Object.assign`）只需替换锚点变量名即可用于 3.12.59；goodway 的 AST 路线则完全免疫压缩变量名变化，适合作为“锚点再次变化”时的长期方案。

**若只抄一份数据**：`klarkxy/assets/webapp-i18n.json`（Agent UI 覆盖面最大）。
**若只抄一份代码/元数据**：`goodway/data/host-builds.json`（唯一可信的 3.12.59 目标清单）。

## 风险与不可用项

| 级别 | 项 | 说明 |
|---|---|---|
| 高 | klarkxy 注入锚点失效 | 3.12.59 中 `Mt.isInitialized||Eu()` 不存在；`_n.isInitialized||Nd()`、资源对象 `$l`、反引号字符串。直接运行会找不到锚点或语法错误 |
| 高 | upstream 注入正则失效 | `lng:"en"` 双引号匹配不到 3.12.59；会静默退化为仅 DOM 层 |
| 高 | 本机已是补丁态 | 两个旧 bundle 含 `/*devin-zh*/`，checksums 已回写。新补丁必须先恢复官方原版再打，不能叠加；goodway 的 `preserveChecksums` 流程正好覆盖 |
| 中 | klarkxy 版本基线旧 | 3.11.216/3.11.228（VS Code 1.126.0），`main.i18n.json` 的 1,786 模块与 3.12.59 有键差；多余键被忽略、缺失键回退英文 |
| 中 | goodway 机翻未复核 | `data/i18n.mt.json` 9,873 条无人工复核记录；`data/i18n.zh.json` 在仓库中缺失，`core.js:92` 静默回退机翻 |
| 中 | upstream `api-zh.json` 混入非英文源键 | 抽样见西班牙语/日语 key；当作英中词典会污染匹配，需 ASCII 过滤 |
| 中 | klarkxy `.backup/` 含官方专有 chunk | 2.3 MB 的 `entry-host-editor-mode-menu-DUnUGWLA.js` 不是 MIT 资产，**未复制**，也不得进入交付物 |
| 低 | klarkxy DOM 运行时无源码 | 只提供 1.3 MB 打包产物 `dist/devin-zh-dom.js`，未复制；无法审计/二次开发 |
| 低 | goodway 仅 Windows 可写 | `src/install.js:100-104` 在非 win32 直接拒绝写入；macOS 只是预览 |
| 低 | 大文件读取约束 | 所有统计走 node 流式/解析，未整文件 Read；`api-zh.json`(1.6 MB)、`main.i18n.json`(1.7 MB) 均只解析不打印 |
