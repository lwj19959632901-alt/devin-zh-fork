# Devin Desktop 汉化补丁 —— 工程设计（Phase 2）

- 版本：v3（2026-11-13）
- **v2 revision: 依据 REVIEW-1.md 修订，日期 2026-11-13**
- **v3 revision: 依据 A2 复审 + 用户拍板（spark-x2.6 机翻补齐）修订，日期 2026-11-13**
- 目标：Devin Desktop 3.12.59（VS Code 1.141.2，commit `0122b42e158c7ca62960222fb9725f087cd9544f`，安装于 `C:\Devin\App`）
- 产出范围：**只读分析 + 本设计文档**。未修改 `C:\Devin` 任何文件，未运行任何 patcher。
- 阅读对象：Phase 3 实施者。文中每个“实测”结论都附了命令与输出片段；没验证的一律标 **待验证**。

---

## 0. 结论摘要（先读这一节）

### 0.1 五层方案与收益（全部为本机实测口径）

| # | 层 | 解决什么 | 目标文件 | 词条/命中 | 优先级 | 是否已在旧补丁里 |
|---|---|---|---|---|---|---|
| L1 | NLS（VS Code 原生消息） | 顶栏 File/Edit/View/Go/Help、命令面板、菜单、对话框 | `out/nls.messages.json` + 官方语言包 `translations/main.i18n.json` | Devin 模块 53 个 / 361 键；klarkxy 合并后 343/361（95.0%），顶栏 55/55；缺口再由 spark 机翻补齐（§4.7） | **P0** | ❌ 完全没覆盖（顶栏英文的根因） |
| L2 | webapp-host i18next | 主界面（会话/设置/用量/自动化等 350 命名空间） | `out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-*.js` | 15,539 个字符串键；三源合并 **10,743（69.1%）**，缺口 4,796 由 spark 机翻补齐（§4.7） | **P0** | ❌ 零中文（用户主诉） |
| L3 | 两个旧 bundle 的 i18next | 旧会话窗口、聊天客户端 | `out/vs/sessions/sessions.desktop.main.js`、`out/vs/workbench/windsurf-chat-client/index.js` | 同一份 350 ns 目录；现补丁 6,922（44.5%）→ 新补丁 10,743（69.1%）→ 机翻后趋近 100% | **P1** | ✅ 已有（44.5%），新补丁顺带提升 |
| L4 | DOM 运行时兜底 | 静态文案、i18next 未覆盖的边角 | 追加到三个 bundle 末尾的 IIFE | 词典并集 18,855 条（精确匹配 + 模板，白名单元素） | P2 | ✅ 已有，沿用并换词库 |
| L5 | 官方 zh-hans 语言包 | VS Code 核心 UI（20,195/27,543 = 73.3%） | `~/.devin/extensions/ms-ceintl.vscode-language-pack-zh-hans-1.131.0-universal/translations/main.i18n.json` | 已装 1.131.0；klarkxy 补缺后 20,629；再补 6,216 条机翻（§4.7） | **P0（作为 L1 载体）** | ✅ 已装且被旧扩展改写过 |

**净收益**：主界面从 0% → 69.1%（三源）→ 机翻后接近 100%；顶栏从 0/55 → 55/55；旧 bundle 44.5% → 69.1% → 接近 100%；VS Code 核心 73.3% → 20,629 → 再 +6,216 机翻（上限 26,845/27,543 = 97.5%，其余 686 条为官方有意保留的英文/品牌名）。

**语言支持范围（v2 明确）**：本补丁**只支持 en / zh**。启动时把 `devin-language` 里的 `ja/pt/es` 归一为 `en`（见 §2.3、§3.5），不新增 locale、不改语言选择器；这是 REVIEW-1 P1-7 的方案 (b)。

### 0.2 关键实测结论（会改变实施路线）

1. **`out/nls.messages.js` 在 3.12.59 没有运行时作用，不要按 goodway 的思路去改它。**
   证据：`mainImpl.js` 里 5 处 “nls.messages.js” 全是 `nls.messages.json` 的前缀匹配；缓存生成代码只读 `nls.keys.json` + `nls.messages.json` + 语言包 `contents`（见 §1.4）。渲染进程通过 IPC 拿 `o.nls.messages`（`workbench.js` 的 `q(o)`、`sessions.js` 的 `nls.messages`）。
   → NLS 层真正要写的是 **`nls.messages.json` + 语言包 contents + 清 `clp` 缓存**。

2. **三个 bundle 共用同一份 350 命名空间 / 16,065 键的 i18next 目录。**
   `sessions.desktop.main.js` 里 `tPo=JSON.parse(\`{...}\`)` 是完整目录（350 ns / 16,065 属性 / 15,539 字符串键 / 1,311,534 字符）；webapp 的 `$l` 是它的运行时子集（329 ns 可静态解析 + 21 ns 来自其它 chunk），chat-client 的 `p2` 开头文本与之一致。
   → **一份合并词典可同时喂 L2 与 L3**，不需要三套词库。

3. **统一注入正则在三个 pristine 文件上各命中恰好 1 次，注入后 acorn 解析通过。**
   正则与证据见 §3.2；dry-run 输出：`sessions matches=1 / chat matches=1 / webapp matches=1`，脚手架 **+308 字节**（含 marker、语言归一 try/catch、`typeof` 守卫；不含词典 JSON），`acorn parse: OK`。

4. **运行时确实有校验和完整性检查（v2 更正）**：`workbench.desktop.main.js`（char 22,597,102）与 `sessions.desktop.main.js` 内有 `_isPure()` 遍历 `productService.checksums`，失败弹 sticky 通知 “Installation has been modified on disk”（不阻止启动）。因此 12/12 自洽是必须的，但风险级别是“用户会看到警告”，不是“应用拒绝启动”。

5. **机翻补齐是本方案的既定组成部分（v3 新增）**：不等官方 1.141 语言包，语言包/i18next 的剩余缺口用讯飞 **spark-x2.6** 机翻补齐（`llm.mjs chat --cloud spark`，10 亿免费额度至 2026-11-30）。口径与批次见 §4.7；机翻只补空、绝不覆盖官方/klarkxy 已有译文，且分层可回滚。

### 0.3 迁移风险（v2 加严）

本机**已是补丁态**（两个旧 bundle 含 `/*devin-zh*/`、`product.json.checksums` 已被旧扩展回写、语言包也被改写）。新补丁必须**先完整还原官方原版并校验哈希**，再重打。

但 `.en-backup` + `sourceHash` 是**自证循环**：`sourceHash` 的定义就是 `sha256(.en-backup)`，只能证明“备份没被改过”，不能证明它是官方原件（REVIEW-1 P1-2）。因此 v2 要求：
- `dict/builds.json.official` 必须持有 **5 个受管文件**的独立官方 SHA-256：sessions、chat、webapp entry chunk、`nls.messages.json`、语言包 `main.i18n.json`（§1.7）；`--restore` 与门禁都以它为准；
- **拿不到独立哈希时，方案降级为“必须先重装/修复安装到官方 3.12.59，再 patch”**，不得承诺“备份链可安全还原”。本机当前 `.en-backup` 的哈希只作为“待独立核验”的候选值（§1.7）；语言包可直接从 Open VSX 下载同名 VSIX 作为独立来源（§1.7）。

### 0.4 任务数

**20 个编号任务**（§9）：T01–T17 为分层实现（T04/T05 含 spark 机翻补齐），T18 为总编排（P1-9），T19 为快捷方式改指 wrapper（P1-6），T20 为启动检测器（P1-6，必做）。

---

## 1. 实测基线

### 1.1 安装布局与环境

```
C:\Devin\App\resources\app        ← 程序本体（本补丁唯一写入区）
C:\Devin\UserData                 ↔ %APPDATA%\Devin（Junction）
C:\Devin\extensions               ↔ %USERPROFILE%\.devin\extensions（Junction）
C:\Devin\devin-home               ↔ %USERPROFILE%\.devin（argv.json 在这里）
C:\Devin\codeium                  ↔ %USERPROFILE%\.codeium\windsurf
```

```console
$ node -e 'const p=require("./product.json");console.log(p.version,p.commit,p.windsurfVersion)'
1.141.2 0122b42e158c7ca62960222fb9725f087cd9544f 3.12.59
```

界面语言来自 `C:\Devin\devin-home\argv.json`：

```json
{ "locale": "zh-cn", "enable-crash-reporter": false, ... }
```

**这条很关键**：locale 已是 `zh-cn`，所以 NLS 走语言包缓存，不走默认英文消息文件（§1.4）。

更新器：`C:\Devin\App\tools\inno_updater.exe`（Inno Setup），`product.json.updateUrl = https://windsurf-stable.codeium.com`。OTA 会整体替换 `resources/app`，本补丁会被清掉 → 必须版本门禁 + 自动重打（§7）。

桌面快捷方式实测存在：`C:\Users\<user>\Desktop\Devin.lnk` 与开始菜单 `...\Start Menu\Programs\Devin\`。**当前 TargetPath 直指 `C:\Devin\App\Devin.exe`**（REVIEW-1 实测），会绕过 wrapper → P1-6 必须改指（§7.3、T19）。

### 1.2 关键文件规模（实测）

| 文件 | 字节 | 说明 |
|---|---:|---|
| `out/nls.messages.js` | 1,389,928 | 27,543 条消息；`globalThis._VSCODE_NLS_MESSAGES=[` 在字节 193；全文件仅 1 次出现 |
| `out/nls.messages.json` | 1,388,861 | 与 `.js` 的数组**逐项完全相等**（27,543/27,543） |
| `out/nls.keys.json` | 919,531 | **2,190 个模块 / 27,543 个键**，与 messages 数组按下标一一对应 |
| `out/nls.metadata.json` | 2,785,973 | `{keys, messages}`，模块数 2,190；Devin 相关模块 53 个 / 361 键 |
| `devin-webapp-host/` | 约 115 MB（`du -sh` 报 117M） | `assets/` 下 **2,108 个 `.js`**（目录内文件共 2,402） |
| `assets/entry-host-editor-mode-menu-DkFgenhN.js` | 1,962,235 | i18next 目录 + 唯一 init 站点 |
| `out/sessions/sessions.desktop.main.js` | 54,377,891（补丁态）/ 52,877,076（原版备份） | |
| `out/vs/workbench/windsurf-chat-client/index.js` | 30,321,915（补丁态）/ 28,821,100（原版备份） | |

`nls.metadata.json` 中 Devin 模块 Top（共 53 个 / 361 键）：

```
55  vs/workbench/contrib/windsurfDesktopShell/browser/desktopShellMenubar
24  vs/workbench/contrib/devinCloudSaveNotices/electron-browser/devinCloudSaveNotices.contribution
24  vs/workbench/contrib/windsurfDesktopShell/browser/devinWebappCommands
21  vs/workbench/contrib/windsurfAcpService/browser/acpRemoteHostActions
16  vs/workbench/contrib/windsurfCodeMapViewer/browser/codeMapViewer.contribution
...
```

顶栏 55 键（`desktopShellMenubar`）的英文原文形如 `&&Edit` / `New &&Agent Window` / `Toggle &&Terminal`；该模块在 `nls.keys.json` 展平偏移 **25,829**，语言包**原版和补丁版都不含该模块**（§1.3），这就是顶栏英文的直接原因。

### 1.3 当前补丁态取证（迁移的前提）

```console
$ ls out/vs/sessions
sessions.desktop.main.js            54,377,891
sessions.desktop.main.js.en-backup  52,877,076
sessions.desktop.main.js.zh-state.json        489
$ ls out/vs/workbench/windsurf-chat-client
index.js                30,321,915
index.js.en-backup      28,821,100
index.js.zh-state.json         489
```

`.zh-state.json`：

```json
{ "engine": "devin-zh-i18n", "engineVersion": 2, "i18nApplied": true,
  "sourceHash": "51eb5985…", "patchedHash": "0468f2b0…", "zhHash": "76aeaada…",
  "injectedBytes": 395229,
  "dom": { "hash": "f398eebe…", "exact": 7876, "templates": 1571 } }
```

逐项校验：

```console
-- out/vs/sessions/sessions.desktop.main.js
 backup sha256 = 51eb5985…eafa  state.sourceHash= 51eb5985…eafa   BACKUP==SOURCE
 current sha256= 0468f2b0…5087  state.patchedHash= 0468f2b0…5087  CUR==PATCHED
-- out/vs/workbench/windsurf-chat-client/index.js
 backup sha256 = 71155dcb…9832  state.sourceHash= 71155dcb…9832   BACKUP==SOURCE
 current sha256= f81f5ee8…0c57  state.patchedHash= f81f5ee8…0c57  CUR==PATCHED
```

语言包同样被改写且备份完整：

```console
state={ sourceHash: 'dd07fd81…4517', patchedHash: 'aad85b58…7067' }
bak sha= MATCH   cur sha= MATCH
original contents modules= 1877   patched contents modules= 1954   (旧扩展加了 77 个模块)
```

旧扩展资产与本仓 `staging/upstream` **逐字节相同**（4 个文件 sha256 前缀一致）：`zh.translation.json`、`zh.review.json`、`dom-dict.json`、`main.i18n.json`。

旧扩展还改写了 `product.json.checksums`（两个旧 bundle 的条目）——见 §1.6。

**v2 警告（P1-2）**：上面 `BACKUP==SOURCE` 只能证明备份与它自己的记录一致，**不能证明它是官方原版**。本机两个 `.en-backup` 未与独立来源比对；在拿到官方哈希或重装之前，不得把它们当作“官方”写入任何门禁/还原逻辑（§5.3）。

### 1.4 NLS 运行时机制（决定性证据）

`mainImpl.js`（节选，`Sz` 读 `languagepacks.json`，`wC` 生成缓存）：

```js
let d = `${l.hash}.${a}`                       // a = resolvedLanguage
let p = N(e,"clp",d)                           // %APPDATA%\Devin\clp\<packHash>.<lang>
let f = N(p, o ?? t)                           // o = product.nlsMetadataHash
let y = N(f,"nls.messages.json")               // 最终消息文件
T = { defaultMessagesFile: N(i,"nls.messages.json"),
      languagePack: { messagesFile: y, translationsConfigFile: I, corruptMarkerFile: w }, ... }
if (await se.exists(y)) return T;              // 有缓存直接用
// 否则：
[b,P,L] = [nls.keys.json, nls.messages.json, 语言包 translations 文件]
D=[]; for ([de,U] of b) { z=L.contents[de]; for (Q of U) D.push(z?.[Q] || P[G]); G++ }
// 写 D 到 y
```

本机实测缓存：

```console
$ cat %APPDATA%/Devin/languagepacks.json
{"zh-cn":{"hash":"e7d4d303e9ed4ab773e32c40ea55151e","extensions":[{"...language-pack-zh-hans","version":"1.131.0"}],
 "translations":{"vscode":"c:\\Users\\...\\translations\\main.i18n.json", ...}}}

$ node -e '...product.json.nlsMetadataHash'
dbdeaa941daaa03413838d651acb391912f476e44609b28d35d6f31f1121cb29

缓存路径：%APPDATA%\Devin\clp\e7d4d303….zh-cn\dbdeaa94…\nls.messages.json
缓存内容：27,543 条；中文 20,195 条（73.3%）
```

**机制验证**：用“默认消息 + 语言包 contents”重算期望中文字符串数 = **20,195**，与缓存实测**完全相等**；逐位置对比只有 96 处差异，全部是语言包把 `{0}, {1}` 本地化成 `{0}，{1}` 这类标点（例：`findInputAriaLabelWithHint`）。

结论：
- 缓存 = `nls.messages.json`（默认） ⊕ 语言包 `contents[module][key]`（覆盖）。
- **`nls.messages.js` 从未被读**；`grep -b 'nls.messages.js'` 的 5 次命中全是 `nls.messages.json` 的前缀。
- 语言包 `hash` 未变时缓存目录不变 → 改完语言包必须删 `clp/<hash>.<lang>/`，否则读到旧缓存（现有扩展的 `clearClp` 正是这么做的；缓存目录 mtime 14:41 晚于补丁 14:37，证明删后重建有效）。

### 1.5 官方语言包版本调查（含 P0-1 的字段陷阱）

| 来源 | 最新版本 | 发布时间 | engines.vscode | 是否覆盖 1.141.2 |
|---|---|---|---|---|
| Open VSX（Devin 的 gallery 实际代理它） | **1.131.0** | 2026-07-28T04:17:22Z | `^1.131.0` | ✅ `^1.131.0` = `>=1.131.0 <2.0.0` |
| VS Code Marketplace | **1.131.2026090407** | 2026-09-04T07:58:37Z | `^1.131.0` | ✅ |
| Devin gallery（`marketplace.windsurf.com/vscode/gallery`） | 1.131.0 | 2026-07-28 | `^1.131.0` | ✅ |

```console
$ curl -s https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-zh-hans | node -e '...'
latest: 1.131.0 timestamp: 2026-07-28T04:17:22.319013Z
engines: {"vscode":"^1.131.0"}
```

**结论**：没有比 1.131 更新的语言包版本线（1.141 系不存在）；已装的 1.131.0 就是能拿到的最新版，且 `engines` 覆盖 1.141.2。Marketplace 的 `1.131.2026090407` 是同一 1.131 线的重新打包，Devin 的 gallery 不提供，装不上也没有实际收益。→ **语言包不升级，只改 contents。**

**P0-1 修正（v2 必读）**：语言包版本**不在** `main.i18n.json` 里。实测：

```console
$ node -e '...JSON.parse(translations/main.i18n.json)...'
main.i18n top keys= [ '', 'version', 'contents', '__devinZhMerged' ]
version= "1.0.0"                       ← i18n 格式版本，不是包版本
type of empty key= array               ← "" 是 5 行版权数组，不是空串
package.json version= 1.131.0 engines= {"vscode":"^1.131.0"}
backup version= "1.0.0" modules= 1877
```

因此：门禁/记录**只能**取 `package.json.version`、扩展目录名或 `languagepacks.json` 里的 `version`；`main.i18n.json.version` 永远是 `1.0.0`，用它做 `=== "1.131.0"` 判断会让本机 100% fail-closed。merge 时保留 `""` 数组、`version`、`__devinZhMerged` 等未知顶层键**原样**，不要按模板重建 JSON。

### 1.6 校验和实测（逐条）与运行时校验

`product.json.checksums` 共 **12 条**，路径相对于 `<app>/out`，值是 **base64（必须去掉 `=` 填充）**：

| # | 路径（相对 out/） | 当前状态 |
|---|---|---|
| 1 | `vs/base/parts/sandbox/electron-browser/preload.js` | MATCH |
| 2 | `vs/workbench/workbench.desktop.main.js` | MATCH |
| 3 | `vs/workbench/windsurf-chat-client/index.js` | MATCH（**已被旧扩展回写为补丁后哈希**） |
| 4 | `vs/workbench/devin-webapp-host/index.js` | MATCH |
| 5 | `vs/workbench/workbench.desktop.main.css` | MATCH |
| 6 | `vs/workbench/api/node/extensionHostProcess.js` | MATCH |
| 7 | `vs/code/electron-browser/workbench/workbench.html` | MATCH |
| 8 | `vs/code/electron-browser/workbench/workbench.js` | MATCH |
| 9 | `vs/sessions/sessions.desktop.main.js` | MATCH（**已被旧扩展回写**） |
| 10 | `vs/sessions/sessions.desktop.main.css` | MATCH |
| 11 | `vs/sessions/electron-browser/sessions.html` | MATCH |
| 12 | `vs/sessions/electron-browser/sessions.js` | MATCH |

```console
$ node -e '... b64=f=>sha256(file).digest("base64").replace(/=+$/,"") ...'
MATCH vs/base/parts/sandbox/electron-browser/preload.js  size=2474
...
summary match=12 diff=0
```

**踩坑记录（实施者必读）**：第一次用 `digest('base64')`（带 `=`）比对，12/12 全部“DIFF”，因为 sha256 的 base64 是 44 字符含 1 个 `=`，而 product.json 存的是 **43 字符无填充**。`sha256b64` 必须 `.replace(/=+$/,'')`。

**运行时校验（v2 已确认，P2-20）**：`workbench.desktop.main.js`（char 22,597,102）与 `sessions.desktop.main.js`（REVIEW-1 实测 char 51,459,291）内：

```js
this.isPurePromise=this._isPure()
async _compute(){ let {isPure:o}=await this.isPure(); if(o) return;
  this.logService.warn(`*** Installation has been modified on disk ***`);
  ... this._showNotification() }
async _isPure(){ let o=this.productService.checksums||{}; ... }
```

行为：**只弹 sticky 警告，不阻止启动**。所以 12/12 自洽是“必须做”，但崩溃窗口的后果是“用户看到警告”，不是“打不开”。

**不在校验和清单内的**（实测）：`out/nls.messages.js`、`out/nls.messages.json`、`out/nls.keys.json`、`out/nls.metadata.json`、`out/vs/workbench/devin-webapp-host/assets/*`（只校验 `devin-webapp-host/index.js`，540 字节，我们不动它）、语言包文件。

`preserveChecksums` 是 goodway 自家 `data/host-builds.json` 的元数据（本构建 `true`），不是 `product.json` 字段（`product.json` 无任何 `preserve*` 键）。它的含义是：**该构建只改不受校验的 webapp assets，两个受校验旧 bundle 保持官方原版**。

### 1.7 版本门禁表（实测 SHA-256）与“官方哈希”要求

```
c9ffa3912442b99a03f6a643f3f217721b55bc9724499ccb072fa121dccd86e6  52730     product.json
81b7d6c7ea17fa6b01d2f4d6064a12b921b00c90f5fb7bd756c1ed6471d1fc66  1389928   out/nls.messages.js
3d56eff9424d777f4a6c3c0a71f7ef791e4ffa6f5ec3cde44a3c4b5524955507  1388861   out/nls.messages.json
b8fb621295ed67e3a6ce89ba07225dfa1d8fe092b2eb83e01965a56a30290626  919531    out/nls.keys.json
547fa36cf11aa9d3301b72046e73b2665e3d6bd473ef2bec576c0d3062b94788  2785973   out/nls.metadata.json
fc8c101fc5296b055b574f1c067318ed531c4eecd6d905b0c5effce4cf2a9308  540       out/vs/workbench/devin-webapp-host/index.js   ← 门禁必检（P2-16）
8be0496b300957ca1f6a2f507f326a4bfc81123a180d9f4519ad7816bc3490e8  1962235   assets/entry-host-editor-mode-menu-DkFgenhN.js
b8ab9a76d7e34b0886938b6bc8b315f7e4ae2f19df89a736ccf8fc2e87cfa23e  185742    assets/app-initial-BrcQkoLb.js
1c4cc456a089ad723721ee3faa98ba7ede4442627f3e75e91abbe1195cf2ceee  138966    assets/app-initial-DY7u3YFK.js
73d5995d57a805c5ed2f93cdf558630694caab529ff76951e44709dbffd02225  218596    assets/app-initial-ZdCSgxRT.js
e0a79ad36c6ca1ffbc796c80aa5661803a9d1bc684e29d1587f48b4ba9a82714  1291      assets/rolldown-runtime-C0FnF6B9.js
51eb5985eafa7c4c56171d2fdfd8c109f5327d28249344d0fe9369d32a1f57e0  52877076  sessions.desktop.main.js.en-backup（**本机备份，待独立核验**）
71155dcb6054fc69f80e142e9fbe5d585c59605a4af3d091293d00ae00c69832  28821100  windsurf-chat-client/index.js.en-backup（**本机备份，待独立核验**）
dd07fd811a728567b1360c4d48f55f5717bf4145df1e7245412bd846c6e14517  1839234   语言包 main.i18n.json.en-backup（**本机备份，待独立核验**）
```

goodway `data/host-builds.json` 对本机 **8/8 哈希全匹配**，`targets` 4 个（3 个 `app-initial-*` + entry-host），`version=3.12.59`、`preserveChecksums=true`（实测命令见附录 A-3）。

**P1-2 硬性要求**：上面标“待独立核验”的哈希**不能**作为 `--restore` 的期望值。`dict/builds.json` 必须新增 **5 个受管文件**的 `official` 条目（与 §5.3 步骤 2c 的“每个受管文件”一一对应）：

```json
{
  "builds": { "0122b42e…": { "...": "..." } },
  "official": {
    "out/vs/sessions/sessions.desktop.main.js": "51eb5985…（独立来源核验后写入）",
    "out/vs/workbench/windsurf-chat-client/index.js": "71155dcb…（独立来源核验后写入）",
    "out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-DkFgenhN.js": "8be0496b…（独立来源核验后写入）",
    "out/nls.messages.json": "3d56eff9…（独立来源核验后写入）",
    "language-pack/main.i18n.json": "dd07fd81…（独立来源核验后写入）"
  },
  "officialSource": "clean-installer-3.12.59 | second-machine | installer-extract | openvsx-vsix | UNVERIFIED"
}
```

> 这 5 条的值来自 §1.7 的实测表（`51eb5985…` / `71155dcb…` / `8be0496b…` / `3d56eff9…` / `dd07fd81…`）；在独立来源核验前，`officialSource` 记 `UNVERIFIED`，`patch`/`--restore` 仍然拒绝。核验方式见下。

获取途径（优先级）：
1. 用官方 3.12.59 安装包在干净目录/第二台机器安装后计算（覆盖全部 5 条）；
2. 从 `inno_updater` 的安装包（Inno Setup）解出 `resources/app/out/...` 原始文件（覆盖 4 条 app 内文件）；
3. **语言包**：从 Open VSX 下载 `MS-CEINTL.vscode-language-pack-zh-hans` 1.131.0 的 VSIX，解出 `extension/translations/main.i18n.json` 计算 SHA-256（这是语言包最容易、最独立的来源；`https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-zh-hans/1.131.0` 给出版本与下载地址）；
4. 历史留档（本机 `Backups/`、旧安装缓存）。

**若 `officialSource === "UNVERIFIED"` 或字段缺失**：`patch` 与 `--restore` 都拒绝执行，只允许 `--record-official --from-install-dir <干净安装>`，或提示“请先重装/修复安装到官方 3.12.59，再运行 patch --record-official，然后 patch”。这是 P1-2 的降级分支，必须写进帮助文本。

**P2-16 说明**：`host-builds.json` 的 8 个文件不含 `app-initial-Ccb6pcej.js`、`app-initial-D78eNrlP.js`、`entry-host-index-Cc0X6sKl.js`，而 `devin-webapp-host/index.js` 实际 import 这三个。`index.js` 只有 540 字节、哈希 `fc8c101f…` 已锁定 import 名，故门禁把 **`index.js` 列为必检项**即可间接锁定；将来要更强指纹再把 import 图纳入。

---

## 2. 分层方案

### 2.1 优先级与依赖

```
L0 版本门禁（必须先过） ──► L1 NLS ──► 需要 L5 语言包作载体
                        ├─► L2 webapp i18next
                        ├─► L3 两个旧 bundle i18next
                        └─► L4 DOM 兜底（最后，失败可整层关闭）
L5 语言包：既是 L1 的载体，也独立提供 VS Code 核心 73.3%
```

### 2.2 L1 —— NLS 层（P0）

- **解决**：顶栏菜单（55 键）、Devin 自有命令/对话框/通知（361 键全量）、命令面板里 Devin 专属条目。
- **写入点**：
  1. `out/nls.messages.json`：把 343 条 Devin 译文按下标替换（默认消息，作为无语言包时的兜底 + 让缓存重建时带上译文）。
  2. 语言包 `translations/main.i18n.json` 的 `contents`：`contents[module][key]=zh`，这是 locale=zh-cn 下的权威覆盖。
- **L5 merge 范围（P1-8 统一）**：**全部 1,786 个模块**，策略“语言包优先、只补缺”。只并 53 个 Devin 模块时中文数是 20,398；并全部模块才是 20,629（差 231 条来自非 Devin 模块）。A10/A11 的“不含机翻”基线按 20,629 验收，并在 A10 断言“非 Devin 模块的已有键值不被覆盖”。
- **机翻补齐（v3 新增，§4.7）**：klarkxy 补缺后语言包仍缺 6,216 条（A 桶 2,314 + B 桶 3,902），全部交给 spark-x2.6 机翻；写入顺序在 pack 官方译文与 klarkxy 之后，**只补空、绝不覆盖**。机翻分两批（先 Devin 模块 + 高频 UI，再可选的其余上游模块），每批独立回滚。
- **已知副作用（P2-9，明确接受）**：`nls.messages.json` 写中文后，若用户用 `--locale en` 启动，Devin 自有模块也会显示中文（因为默认消息就是中文）。这是为了“没有语言包时顶栏也有中文”而付出的代价；`--locale zh-cn`（本机默认）下语言包优先，无额外影响。文档必须写明。
- **不做**：不改 `nls.messages.js`（无运行时作用，§1.4）；不改 `nls.keys.json`/`nls.metadata.json`。

### 2.3 L2 —— webapp-host i18next（P0）

- **解决**：主界面所有 `t('ns.key')` 文案；这是用户可见的最大空白。
- **机制**：在唯一 init 站点，对 resources 的 `en.translation` / `en.review` 做**按命名空间的浅合并**（保留 5,000+ 条未翻译英文键，绝不整对象替换），并在同一处把 `devin-language` 归一为 `en`。
- **语言范围（P1-7，v2 定案：方案 b）**：
  - 只支持 en / zh。注入代码在 merge 之前执行：
    ```js
    try { const k='devin-language', v=localStorage.getItem(k);
      if (v && v!=='en') { localStorage.setItem(k,'en'); window.__devinZhLangReset=v; } } catch(e){}
    ```
  - 这样 `ja/pt/es` 在启动时被重置为 `en`（随后显示中文），不会出现“日语界面 + 中文兜底”的混合态；同时在 `console.warn` 里记录被重置的值。
  - 不新增 `zh` locale、不改 `tu`、不改语言下拉（理由见 §3.5：加 locale 需要同时改 `Bd()`/`tu`/`Dd()`，会新增 2 个锚点，风险大于收益）。
  - **测试要求（v3 加严）**：预置 `localStorage['devin-language']='ja'` 启动，断言启动后该键为 `'en'`、`_n.language==='en'`、界面无日语残留（A14）；**并且连续两次启动都断言无 ja/pt/es 残留**。
  - **时序待验证（A2 保留点）**：归一代码在 `Nd()` 的 `resources:` 求值时执行，而应用启动时 `Bd()`/`Ad()` 读语言与 i18n init 的先后顺序**未实测**。若语言应用先于 init，首次启动仍会加载日语包，第二次启动才归一。
    - 兜底：接受“最多一次启动延迟”，但必须在 A14 中验证“第二次启动干净”，并把该限制写入用户文档（`docs/known-limitations.md`：非 en 语言用户首次启动可能残留一次，重启即恢复中文）。
    - 若两次启动都不干净 → 停止发布，改用方案 (a)（新增 zh locale + 改 `Bd()`），需重做锚点评估。
- **机翻补齐（v3 新增，§4.7）**：三源合并后仍缺 translation 4,796 条、review 319 条，由 spark-x2.6 机翻补齐；机翻排在 `klarkxy > upstream > goodway` 之后，只补空、绝不覆盖已有译文。
- **收益**：15,539 个字符串键中 10,743（69.1%）有中文；review 1,147 键中 828（72.2%）。
- **风险控制**：不改 `lng`/`fallbackLng`；merge 后 `en` 就是“中文（含未译英文）”，这是设计选择，不是缺陷。

### 2.4 L3 —— 两个旧 bundle（P1）

- **解决**：旧会话窗口（`sessions.desktop.main.js`）、聊天客户端（`windsurf-chat-client/index.js`）。
- **机制**：与 L2 同一个注入器、同一份词典（§0.2 结论 2），锚点用双引号变体；同样做 `devin-language` 归一。
- **收益**：现有补丁 6,922（44.5%）→ 10,743（69.1%）→ 机翻后接近 100%。
- **代价**：必须回写这 2 个文件的 `product.json.checksums`（§6）。

### 2.5 L4 —— DOM 兜底（P2）

- **解决**：i18next 覆盖不到的静态文案（首次加载前的 splash、第三方组件、硬编码字符串）。
- **机制**：沿用 upstream `lib/dom-runtime.js` 的白名单 MutationObserver：只改文本节点的 `data`，绝不增删/移动节点；跳过 `pre/code/textarea/input/.monaco-editor/[contenteditable]` 与聊天/转录容器；任何异常整层自禁用。
- **匹配方式（P2-8 更正）**：**精确匹配 + 模板匹配都启用**。模板按 `{n}` 拆 slot，沿用上游防护（slot 必须含数字、不得是整句）；旧 state 的 `templates:1571` 就是模板命中数。只禁用 goodway 的 **91 条正则替换**，不是禁用模板。
- **词典**：`corrections.json`（150）> `dom-dict.json`（9,447）> `ui-dict.json`（9,775），并集 18,855；三者 value 含 CJK 分别是 150/9,432/9,774（中文在 value 里是**期望**，见 §4.4）。
- **收益**：先验估计只能兜 7.8%（上游实测口径），但对“设置页/弹窗标题”这类静态文本有效。
- **约束**：长度 ≤3 的键（70 条）默认禁用，除非元素在 UI 白名单内。

### 2.6 L5 —— 官方语言包（P0 载体）

- **解决**：VS Code 核心 UI；同时作为 L1 的 `contents` 载体。
- **现状**：包版本 1.131.0（`package.json.version`），`^1.131.0` 覆盖 1.141.2；Open VSX/Marketplace 均无更新版本线（§1.5）。
- **动作**：不动版本，merge **全部 1,786 模块**（pack 优先、只补缺）；保留未知顶层键（`""` 版权数组、`version:"1.0.0"`、`__devinZhMerged`）。
- **机翻补齐（v3 新增，§4.7）**：klarkxy 补缺后仍缺 6,216 条（A 桶 2,314 + B 桶 3,902），由 spark-x2.6 机翻；写入优先级在 pack > klarkxy 之后，**只补空**。机翻直接进核心 VS Code UI，爆炸半径大，默认只跑第一批（Devin 模块 + 高频 UI），第二批为可选项且独立回滚。
- **自动更新风险（P2-10）**：若扩展市场自动更新语言包，contents 会被覆盖。patch 时把 pack 的 `package.json.version` + `contentHash` 记入 manifest；`--verify` 发现不一致就提示“语言包被替换，请重跑 patch”，并建议在扩展设置里关闭该扩展自动更新。**语言包被替换后，机翻层（`mt-batch1/2`）视为失效**，必须按新 pack 重算缺口后重跑（`--rollback-dict --layer mt-batch1` 先清层）。

---

## 3. 锚点与定位法

### 3.1 设计原则

1. **只用内容特征**：禁止硬编码带哈希的 chunk 文件名（`entry-host-editor-mode-menu-DkFgenhN.js` 会随构建变）。文件名只允许作为“候选枚举”的加速，命中后必须再用内容锚点确认。
2. **唯一性断言**：每个锚点在目标文件中必须命中**恰好 1 次**；0 次或 >1 次**都在任何写入前中止**（§3.6，v2 统一）。
3. **先解析后落盘**：任何改写先过 acorn (`ecmaVersion:'latest', sourceType:'module'`)，失败不写。
4. **最小 diff + 固定 marker**：只替换锚点表达式本身；脚手架带 `/*devin-zh-desktop:v1*/`（§3.2）。
5. **每文件新建正则**：禁止跨文件复用同一个 `/g` 正则对象（`lastIndex` 会残留，sessions 命中后 chat 会从 14.5M 往后找、直接漏掉 8.2M 的站点）。实现上 `new RegExp(src)` 每文件一次，或每次 `re.lastIndex=0`。

### 3.2 统一注入正则（L2 + L3，已实测命中）

```regex
/([A-Za-z_$][\w$]*)\.use\(([A-Za-z_$][\w$]*)\)\.init\(\{resources:([A-Za-z_$][\w$]*),(lng:(?:"en"|`en`),fallbackLng:(?:"en"|`en`),ns:\[(?:"translation"|`translation`),(?:"review"|`review`)\])/g
```

捕获组：1=i18n 实例变量，2=插件变量，3=resources 变量，4=尾部（`lng:…,fallbackLng:…,ns:[…]`）。

**为什么这样写**：三个文件的压缩变量名不同（`GT/_Po/m`、`g0/Ap/i`、`_n/Qu/n`），但**函数形状完全一致**：

```js
// sessions（原版，字节 14,509,166）
function XPo({pseudoLocale:l=!1,englishOverrides:c}={}){let m={en:{translation:c?...:_ln,review:oPo}};
return GT.use(_Po).init({resources:m,lng:"en",fallbackLng:"en",ns:["translation","review"],...

// chat（原版，字节 8,218,165）
function AB({pseudoLocale:e=!1,englishOverrides:t}={}){let i={en:{translation:t?...:p9,review:p8}};
return g0.use(Ap).init({resources:i,lng:"en",fallbackLng:"en",ns:["translation","review"],...

// webapp（字节 1,445,632 / code-unit 1,443,450）
function Nd({pseudoLocale:e=!1,englishOverrides:t}={}){let n={en:{translation:t?JSON.parse(JSON.stringify($l)):$l,review:eu}};
return Fd=e,_n.use(Qu).init({resources:n,lng:`en`,fallbackLng:`en`,ns:[`translation`,`review`],...
```

**注入方式（最小 diff，实测脚手架 +308 字节后 acorn 通过）**：

把匹配段里的 `resources:<res>,` 替换为：

```js
resources:/*devin-zh-desktop:v1*/(r=>{try{const k='devin-language',v=localStorage.getItem(k);
  if(v&&v!=='en'){localStorage.setItem(k,'en');window.__devinZhLangReset=v;}}catch(e){}
  const P=<词典 JSON>;for(const n in P){const d=P[n];if(!d||typeof d!=='object')continue;
  r.en=r.en||{};r.en[n]=Object.assign({},r.en[n],d);}return r;})(<res>),
```

- `P = {translation:{ns:{key:中文}}, review:{ns:{key:中文}}}`，直接内联 JSON（JSON 是合法 JS 表达式；防御性替换 U+2028/U+2029）。
- **运行时 `typeof` 守卫（P2-12）**：`if(!d||typeof d!=='object')continue;`，防止未来词典把数组/对象覆盖成字符串；构建期已过滤 526 个非字符串属性，运行时再兜一层。
- 按命名空间 `Object.assign({}, 英文对象, 中文对象)`：保留未翻译英文键（klarkxy 明确警告整对象替换会丢 7,843 个英文键）。
- **marker（P1-4）**：固定串 `/*devin-zh-desktop:v1*/` 紧跟 `resources:`。写入前断言全文件 marker 计数 = 0；写入后 = 1；`--verify`/`--restore` 用“marker + state + 哈希”三重判定。
- **不存 `matchIndex`（P2-6）**：state 里不记录任何偏移。若排障需要，记录 **code-unit 下标**并标注 `unit:"utf16"`（webapp 为 1,443,450，不是 grep 的 1,445,632）。
- 幂等：二次运行时 `resources:` 后是 marker，正则不再匹配 → 由 state/marker 判定“已打”。

**dry-run 证据**（只读，不落盘）：

```console
## sessions matches=1   i18nVar=GT pluginVar=_Po resourcesVar=m   OK scaffold=+308 bytes
## chat     matches=1   i18nVar=g0 pluginVar=Ap resourcesVar=i    OK scaffold=+308 bytes
## webapp   matches=1   i18nVar=_n pluginVar=Qu resourcesVar=n    OK scaffold=+308 bytes
```

**反例（务必避免）**：

- 硬编码 `Mt.isInitialized||Eu()`（klarkxy 在 3.12.59 命中 0 次；本机是 `_n.isInitialized||Nd()`）。
- 要求 `lng:"en"` 双引号（webapp 是反引号；upstream 的 `lib/i18n-inject.js:28` 因此在 webapp 上静默失败）。
- 用 `let ([\w$]+)=\{en:\{translation:[^}]+,review:...`（旧扩展的正则）：webapp 的 `translation:t?JSON.parse(JSON.stringify($l)):$l` 含 `}`，`[^}]+` 会截断。
- 复用同一个 `/g` 正则跨文件 `exec`（`lastIndex` 残留 → 漏文件）。
- 把 grep 字节偏移当 JS 字符串下标。

### 3.3 webapp 锚点细节（已实测）

| 锚点 | 字节偏移（grep -b） | code-unit 下标 | 次数 |
|---|---:|---:|---:|
| `use(Qu).init({resources:n` | 1,445,632 | 1,443,450 | 1 |
| ``lng:`en` `` | 1,445,658 | — | 1 |
| `isInitialized||Nd()` | 1,954,515 | — | 1 |
| `function Nd({pseudoLocale` | — | — | 1 |
| `qc={artifactShares:`（目录对象，350 ns） | 1,360,817 | — | 1 |
| `$l=qc,eu=Ul` | 1,428,162 | — | 1 |

```console
$ cd C:/Devin/App/resources/app/out && grep -b -o 'lng:`en`' vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-DkFgenhN.js
1445658:lng:`en`
$ grep -b -o 'isInitialized||Nd()' vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-DkFgenhN.js
1954515:isInitialized||Nd()
$ grep -b -o 'use(Qu).init({resources:n' vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-DkFgenhN.js
1445632:use(Qu).init({resources:n
```

**定位法**（不依赖文件名）：

1. 在 `out/vs/workbench/devin-webapp-host/index.js` 里找 `from"./assets/entry-host-editor-mode-menu-` 的 import，得到当前 chunk 文件名（本机 `DkFgenhN`）。
2. 或全目录扫描 `assets/*.js`，取满足 `init({resources:` 且 `lng:\`en\`` 且 `isInitialized||` 的文件（唯一）。
3. 断言：`init({resources:` 在该文件恰好 1 次（实测 1）。若将来出现多个候选 → fail-closed，不猜。

**关键结构**（注入点上下文）：

```js
function Nd({pseudoLocale:e=!1,englishOverrides:t}={}){
  let n={en:{translation:t?JSON.parse(JSON.stringify($l)):$l,review:eu}};
  return Fd=e,
    _n.use(Qu).init({resources:n,lng:`en`,fallbackLng:`en`,ns:[`translation`,`review`],
      defaultNS:`translation`,interpolation:{escapeValue:!1,defaultVariables:{botName:Gl,botNamePlural:Kl}},
      showSupportNotice:!1}),
    t&&_n.addResourceBundle(`en`,`translation`,t,!0,!0),
    _n
}
```

`$l` 是 `qc`（350 ns 的命名空间表），`eu` 是 `Ul`（48 ns / 1,186 键的 review 表）。`$l` 未被 `Object.freeze`（该 chunk 仅 4 处 freeze，均与目录无关），可安全按 ns 合并。

### 3.4 NLS 锚点（已实测）

**A. `out/nls.messages.json` —— 权威默认消息（要写）**

```
文件头（字节 0）：["{0} ({1})","More Actions...","Close Dialog",...
结构：单个 JSON 数组，长度 27,543，下标 = nls.keys.json 展平顺序
```

定位法：`JSON.parse` 整个文件，断言 `数组长度 === nls.keys.json.reduce((a,[m,ks])=>a+ks.length,0)`（实测 27,543 === 27,543）。改写时逐下标替换，不排序、不增删。

**B. `out/nls.messages.js` —— 已确认无运行时作用（本设计不写）**

```
$ grep -b -o '_VSCODE_NLS_MESSAGES=\[' out/nls.messages.js
193:_VSCODE_NLS_MESSAGES=[
```

上下文：`globalThis._VSCODE_NLS_MESSAGES=["{0} ({1})","More Actions...",...];` 单行、全文件仅 1 次；数组与 JSON 逐项相等。若未来某构建改为直接加载 `.js`（版本门禁会因哈希变化拦住），再启用 `--nls-js` 分支：用 `vm`/acorn 定位数组字面量边界整体替换（goodway `src/nls.js:30-51` 的 `arrayRange()` 是现成参考）。

**C. 语言包 `translations/main.i18n.json`（P0-1 已修正）**

```json
{ "": ["----...", "Copyright (c) Microsoft ..."],
  "version": "1.0.0",
  "contents": { "vs/workbench/contrib/...": { "key": "中文" }, ... },
  "__devinZhMerged": 1 }
```

定位法：`JSON.parse` → 断言 `contents` 是对象（原版 1,877 个模块；旧扩展补丁后 1,954）。写入 `contents[module][key]`；**保留 `""` 数组、`version:"1.0.0"`、`__devinZhMerged` 及任何未知顶层键原样**。版本判断见 §1.5 / §7.1，**不要**读 `version` 字段做包版本比较。

### 3.5 语言选择器：为什么不做 zh locale（v2 定案）

```js
$l=qc,eu=Ul,tu=[{code:`en`,label:`English`},
  {code:`ja`,label:`日本語`,translation:()=>Zl(()=>import(`./ja-DayiJ0Bd.js`)...),review:()=>...},
  {code:`pt`,...},{code:`es`,...}]
```

- 现状只有 en/ja/pt/es，**没有 zh**；语言持久化键是 `localStorage['devin-language']`（`Xd()` 里 `qd=\`devin-language\``）。
- 若加 `zh` 条目，需要同时让 `Dd('zh')===true`（改 `Ed()` 或 `tu`）、让 `Ad('zh')` 能找到 bundle、让 `Bd()` 在空/en 时返回 `zh`，并处理 `Fd && e===Pd.code` 的伪 locale 分支——**至少新增 2 个锚点**（`tu` 数组、`Bd` 函数），且 `tu` 是 `Ed()`/设置页下拉的数据源，改错会污染设置页。
- 风险评估：新增锚点的失配/歧义成本 > 收益；且本补丁的目标是“中文用户”，不是“多语言切换器增强”。
- **结论**：采用 REVIEW-1 P1-7 的方案 (b)——只支持 en/zh，启动时把 `devin-language` 的 `ja/pt/es` 归一为 `en`（§2.3）；不新增 locale、不改 `tu`、不改下拉。二期若确需原生 zh 选项，再单独立项（需为 `tu`/`Bd` 各写锚点与测试）。

### 3.6 锚点失配处理（v2 统一为 fail-closed）

| 情况 | 行为 |
|---|---|
| 注入正则 0 次 | **在任何写入前中止**（退出码 4）。只有显式 `--force-partial` 才允许跳过某 bundle，且必须在报告中列出“未汉化文件” |
| 正则 >1 次 | 立即中止（歧义危险），退出码 4 |
| 目标已是旧补丁态（含 `/*devin-zh*/`、`["zh"]={translation`、`/*devin-zh-dom*/`、`lng:"zh"`） | 中止，要求先 `--restore`/`--migrate`；不得在补丁态上直接进注入阶段 |
| acorn 解析失败 | 不落盘，回滚到暂存前状态，退出码 5 |
| 语言包不存在 | L1 只写 `nls.messages.json`，警告“NLS 仅默认消息生效”，退出码 0（带 warning） |

这与 §3.1 原则 2 完全一致：**0 命中不是“跳过继续”，而是“拒绝产出半截补丁”**。

---

## 4. 数据管线

### 4.1 资产 → 层映射

| 层 | 主词库 | 补充 | 明确不用 |
|---|---|---|---|
| L1 NLS | `klarkxy/translations/main.i18n.json`（1,786 模块；Devin 357/361） | `goodway/data/nls/z-desktop-shell-menu-reviewed.json`（55 键，人工）；`upstream/translations/corrections.json`（150） | `goodway/data/nls/part*.json`（覆盖 239/361，且含 `Control→Control` 这类未翻译） |
| L2 webapp | `klarkxy/assets/webapp-i18n.json`（309 ns / 11,747 → 命中 7,892） | `upstream/translations/catalogs/zh.translation.json`（+2,749 → 10,641）；`goodway/data/i18n.mt.json`（+102 → 10,743）；**`dict/webapp.fill.json`（spark 机翻，补空 4,796，§4.7）** | `upstream/api-zh.json`（**仅审计，不进管线**，§4.4）、`tools/data/webapp-en.json` |
| L2 review | `upstream/translations/catalogs/zh.review.json`（828/1,147） | **`dict/webapp.review.fill.json`（spark 机翻，补空 319，§4.7）** | — |
| L3 旧 bundle | 同 L2（同一 350 ns 目录） | 同 L2 的 spark fill | `upstream/translations/main.i18n.json`（只 141/361，是旧版） |
| L4 DOM | `upstream/corrections.json`(150) > `upstream/dom-dict.json`(9,447) > `klarkxy/ui-dict.json`(9,775) | `goodway/web-reviewed.zh.json`(375)、`web-settings.zh.json`(128)、`web-shortcuts.zh.json`(60) | goodway `web-dictionary.js` 的 91 条正则 |
| L5 语言包 | 现有 pack `contents` | klarkxy `main.i18n.json` 全部 1,786 模块（只补缺）；**`dict/langpack.fill.json`（spark 机翻，补空 6,216，§4.7）** | — |

### 4.2 合并优先级（实测依据）

**L2/L3 词典**：`klarkxy > upstream > goodway-MT > spark-MT（只补空）`

| 组合 | 命中/15,539 | 覆盖率 | identity | 占位符坏 | payload |
|---|---:|---:|---:|---:|---:|
| klarkxy | 7,892 | 50.8% | 0 | 3 | 374,938 B |
| klarkxy + upstream | 10,641 | 68.5% | 0 | 27 | 533,686 B |
| klarkxy + upstream + goodway | **10,743** | **69.1%** | 7 | 27 | 543,218 B |
| klarkxy + goodway + upstream | 10,740 | 69.1% | 10 | 27 | 542,925 B |

理由：
- klarkxy 结构化最好（ns + 点号 key，与本机 `$l` 同形），0 identity、3 处占位符问题；先它。
- upstream 只补 2,749 条，但它是 review 目录的唯一来源，且含 150 条人工 corrections；排第二。
- goodway 是机翻：实测 9,804 个单 pair 条目中 5,416 与目标英文源对齐、**263 条错位**，另有 **31 条多 pair**（无法判定）；只 +102 条，排最后；错位/多 pair 直接丢（T04 必须记录这三个计数）。
- `kl>gw>up` 的 identity 从 7 涨到 10、覆盖率反降 3 条 → 不采用。
- **spark-MT 永远排最后**：只对“前四层都没有中文”的键调用，写入前逐键断言目标为空；因此不会覆盖任何已有译文（官方/klarkxy/upstream/goodway 的优先级不变）。

**冲突规模（P2-2 统一）**：按“任一键在三份资产里出现 ≥2 种译法”统计为 **4,497**；DESIGN v1 里的 1,522 是“三方互不相同”的另一口径。人工复核/术语归一化按 **4,497** 估工作量。

**L4 DOM**：`corrections > dom-dict > ui-dict`。dom∩ui 仅 391 条、冲突 103 条（如 `(default)`：`（默认）` vs `(默认值)`）；并集 18,855。

**L1 NLS**：
1. 人工/审校层：`corrections.json`（按英文原文）+ 本仓 `nls.overrides.json`（修 3 处助记符写法）。
2. `klarkxy/main.i18n.json`（module+key 命中 357/361）。
3. `goodway z-desktop-shell-menu-reviewed.json`（按英文原文兜底，55 条）。
4. 语言包现有 `contents`（同 key 时**保留语言包**，因为 1.131 比 klarkxy 的 1.126 基座新；冲突仅限我们主动覆盖的 Devin 模块）。
5. **`dict/langpack.fill.json`（spark-MT，只补空 6,216 条）**，同样排在最后，逐键断言“pack 与 klarkxy 都没有该键的中文”才写入。

### 4.3 校验规则（构建期强制）

**通用**
- `zh` 必须是字符串、非空，且“含 CJK”或命中纯标点/品牌白名单（`（{0}%）`、`Devin`、`Slack`、`MCP`、`ACU`、`URL`）；否则丢弃。
- `zh === en` → 丢弃（实测 kl 0、up 0、gw 7；NLS 17 条多为 `Devin`/`Slack`）。
- 键必须存在于目标 en 目录（L2/L3 以 350 ns 目录为准；多余键不写入，避免无意义 payload）。

**占位符**
- i18next：`{{name}}` 与 `{0}` 的**多重集必须完全相等**（排序后比对）。合并去重后共丢弃 **27** 条（klarkxy 3；upstream 24——upstream 原始坏 28 条，其中 4 条已被 klarkxy 的合法译文先命中）。
- `<tag>` / `</tag>`：标签名与数量必须一致；upstream `dom-dict` 有 1 条把 `<policyLink>…</policyLink>` 整个吞掉 → 必须拦。
- Markdown 链接 `[text]({0})` 允许新增（klarkxy 1 条），但 `{0}` 必须保留。
- NLS：`{0}`/`{1}` 必须一致；**助记符**：`&&X` 与 `(&X)` 都表示 1 个助记符，比较“助记符个数”而不是字面 `&&` 次数。实测 klarkxy 有 3 条写成单 `&`（`代码地图(&C)`、`还原文件(&&V)` 与 `重置并重启(&R)`），归一化为 `(&&C)/(&&V)/(&&R)`。
- 禁止译文里出现 `\u` 转义文本、控制字符、未闭合的 `{{`/`}}`。

**复数/后缀（P2-3 更正）**
- 实测目录里 **925 个后缀键**（`_one`/`_other`/`_zero`/`_two`/`_few`/`_many`），归为 **467 个基族**；其中 15 个基族同时存在无后缀 base 键，9 个基族只有 `_other`（另一口径算到 10，差异来自是否把 `_other` 基键计为 base）。
- **A3b 规则**：每个复数基族要么 `_one` + `_other` 都译，要么都不译；中文可把 `_other` 复制到 `_one`，但必须成对出现，禁止“单数英文、复数中文”。
- 构建期生成 `plural-report.json`：列出 467 个基族里缺 `_one`/缺 `_other` 的清单。

**类型**
- 目录有 526 个非字符串属性（数组/对象，如富文本段）。构建期跳过不覆盖；运行时注入代码再加 `typeof d!=='object'` 守卫（P2-12）。

**机翻输出**
- spark 机翻与人工/三方词典**过同一套校验**（本节全部规则 + §4.5 术语），另加 §4.7 的“不翻代码标识符/URL/快捷键、长度上限、srcHash”四条；任何一条不过 → 进 `rejected.jsonl`，不硬填。

### 4.4 源键审计（只针对源键，绝不针对 value；P0-2 已修正）

**v1 的错误**：把“键或值含 CJK”当作污染，会把 L4 的 en→zh 词典清空（dom 9,432/9,447 的 value 含 CJK、ui 9,774/9,775、corrections 150/150）。**中文在 value 里是期望，不是污染。**

v2/v3 规则：
1. 语言检测**只用于源键**（flat 词典的 key；即“英文原文”一侧）。
2. **绝不**用 CJK 检测过滤 value；value 非空且不是 en 即通过（纯标点允许）。
3. 源键过滤（仅当某词典的 key 被当作“英文源”时启用）：
   - 丢弃 key 匹配字面 `\uXXXX` 转义文本（实测 `api-zh.json` 有 **1,615** 条，多为日语源）；
   - 丢弃 key 含 CJK/假名/谚文/西里尔/阿拉伯/天城文；
   - 丢弃 key 不含任何 ASCII 字母（纯符号/数字）。
4. **`api-zh.json` 不进入任何层**（§4.1 已声明不用）。上面只是数据来源审计与历史说明，**不影响 L4 词典**（P2-17）。
5. 构建报告记录 `sourceKeyDropped`，并按词典分开统计。

**`api-zh.json` 实测（审计口径）**：19,591 条；字面 `\uXXXX` 键 **1,615** 条；按 CJK/假名/谚文/西里尔检测的非英文键 0 条（因为转义键是 ASCII 文本）。v1 的“未复现非英文键”结论作废，以 1,615 为准（P2-4）。

### 4.5 术语基线与归一化

**基线**（来自 `goodway/data/glossary.json` + 三份资产的主流译法）：

| 英文 | 采用 | 说明 |
|---|---|---|
| Session / sessions | 会话 | |
| Agent / subagent | 智能体 / 子智能体 | 不用“代理”（proxy 才用代理） |
| Repository / repo | 仓库 | 不用“代码库” |
| Review | 审查 | 不用“评审” |
| Usage & limits | 用量与限制 | 不用“使用量” |
| New session | 新建会话 | |
| Automation | 自动化 | |
| Workspace | 工作区 | |
| Budget | 预算 | |
| Account | 账户 | 不用“帐户” |
| Chat | 对话 | 不用“聊天”（仅 UI 文案；聊天记录正文不动） |

**全量变体统计**（5 份词典递归扫描值）：聊天 426、代理 177、代码库 71、帐户 49、评审 39、对话 84、使用量 4。

**归一化只做“源感知”替换**（避免把 proxy 的“代理”、聊天记录的“聊天”误改）：仅当英文源包含对应词（`/agent/i`、`/repositor|repo\b/i`、`/chat/i`、`/review/i`、`/account/i`、`/usage/i`）且译文含黑名单变体时替换。实测在合并后的 10,668 条里只有 **56 条**需要改（agent 16、review 16、repo 6、chat 18），人工可复核。

**产物**：`dict/term-lint.json` 记录每条改写（before/after/理由），默认 `--no-term-normalize` 可关闭。

### 4.6 覆盖率验收口径

**不含机翻的三源基线（已实测）**
- L2/L3：`catalogKeys`（15,539 字符串键）为分母；`translatedKeys` 为分子；三源基线 ≥ 10,700（69%）。
- L2 review：分母 1,147；三源基线 ≥ 828（72%）。
- L1：Devin 模块 361 键；三源基线 ≥ 340（94%）；顶栏 55/55。
- L1/L5 全量：分母 27,543；现状 20,195（73.3%）；pack + 全部 1,786 模块 = **20,629**（+434）；只并 Devin 模块 = 20,398（+203）。三源基线验收用 **20,629**。
- L4：并集 ≥ 18,800 条；`corrections/dom/ui` 三份均非空；value 含 CJK 比例 ≥ 99%（dom 99.8%、ui 100%、corrections 100%）。

**含 spark 机翻的目标（v3 新增）**
- 语言包缺口（按“pack 无该键条目”口径）：**6,662** = A 桶 2,523（模块在、缺键）+ B 桶 4,139（模块不在）；klarkxy 覆盖 A 209 / B 237，**剩 2,314 + 3,902 = 6,216**。A+B 都纳入机翻（两者都是英文源）。另 686 条“pack 有条目但值为英文/品牌名”不纳入，单独记 `packIdentity.json`。
- i18next：translation 缺 **4,796**（15,539 − 10,743）；review 缺 **319**（1,147 − 828）。
- 机翻总量上限 = 6,216 + 4,796 + 319 = **11,331**（约 11.3k）；实施时以 `dict/mt-queue.json` 实测为准，三类分开计数，不以这个估算值代替实测。
- 目标：语言包 = 20,629 + 机翻成功数（上限 26,845/27,543 = 97.5%）；i18next = 10,743 + 成功数（上限 15,539）；review = 828 + 成功数（上限 1,147）。A11 用“20,629 + 机翻新增（脚本实测）”而不是固定 20,629。
- 注意：早期口头数字“缺 15,086 条”与本机实测对不上（16,065 总键 − 979 = 15,086，疑为另一口径）。**以本表为准**，并在验收报告里注明差异。

### 4.7 机翻补齐管线（spark-x2.6，v3 新增，用户拍板）

**4.7.1 决策与额度**
- 不等官方 1.141 语言包；语言包/i18next 的剩余缺口用讯飞 **spark-x2.6** 机翻补齐。调用入口是本机既有 `llm.mjs`：
  `node ~/.zcode/skills/local-ai/llm.mjs chat --cloud spark`（不新造轮子、不复制密钥）。
- 额度：10 亿 tokens 免费至 **2026-11-30**，属**套餐内免费额度**，不逐次请示；若返回额度耗尽/限流错误，立即停下并提醒用户，不得静默改用计量 API。
- 11.3k 条按每请求 40–60 条估算约 200–280 请求；批大小、并发 2、指数退避、断点续跑写入 `dict/mt-progress.jsonl`。

**4.7.2 口径（三类分开，脚本实测为准）**

| 类别 | 缺口 | 说明 |
|---|---:|---|
| 语言包 A 桶 | 2,314 | pack 有模块但缺键；klarkxy 已覆盖 209/2,523 |
| 语言包 B 桶 | 3,902 | pack 连模块都没有；klarkxy 已覆盖 237/4,139 |
| i18next translation | 4,796 | 15,539 − 10,743（三源合并后） |
| i18next review | 319 | 1,147 − 828 |
| **合计上限** | **11,331** | 语言包 6,216 + i18next 4,796 + review 319 |

- 口径钉死：语言包“缺”= **pack 没有该键的字符串条目**（`!Object.hasOwn(contents[mod], key) || typeof !== 'string' || === ''`），不按“值是否中文”判断；否则会把 686 条官方有意保留的英文/品牌名也算进去。
- A+B 都纳入（共 6,216）：两者都是英文源、都没有中文。
- 实施时 `dict/mt-queue.json` 必须逐条带 `class`（`pack-A|pack-B|i18next|review`）、`module`、`key`、`en`、`srcHash`；报告按 class 分列成功/拒绝/失败。

**4.7.3 产物与 manifest**
- `dict/langpack.fill.json`：`{ "module": { "key": { "zh": "...", "provenance": "mt-spark-x2.6", "batch": 1, "class": "pack-A", "srcHash": "..." } } }`
- `dict/webapp.fill.json`、`dict/webapp.review.fill.json`：同结构（`ns → key → {zh, provenance, batch, srcHash}`）。
- `dict/mt-queue.json`（待翻清单）、`dict/mt-report.json`（分类统计）、`dict/rejected.jsonl`（每条原因）、`dict/spot-check.md`（抽样复核）。
- `dict-manifest.json` 记录每个 fill 文件的 sha256、条目数、batch、provenance、生成时间、spark 模型名；`--verify` 用它核对“文件未被手改”。
- **注入前扁平化**：fill 文件带元数据（`zh/provenance/batch/srcHash`），T18 在写入 bundle/pack 前只取 `zh` 扁平化成 `{ns:{key:zh}}` / `{module:{key:zh}}`；元数据只留在 fill 与 manifest，**不得进入 bundle/pack**。

**4.7.4 优先级（只补空，绝不覆盖）**
- 语言包：**pack 官方译文 > klarkxy 全 1,786 模块 > spark-MT**。
- i18next：**klarkxy > upstream > goodway > spark-MT**。
- 写入前逐键断言：目标位置当前没有非空中文；有则跳过并记 `skipped-nonempty`。机翻层永远不能覆盖官方/人工/klarkxy 的键。

**4.7.5 质量门（不过不硬填）**
1. 术语表 §4.5 强制（会话/智能体/仓库/审查/用量与限制/新建会话/自动化/工作区/预算/账户/对话）。
2. `{{x}}`、`{0}` 多重集完全一致；`<tag>...</tag>` 标签名与数量一致；`%%`/`%s` 若出现同样保留。
3. `&&F` 助记符保留：`&&X` 与 `(&X)` 视为 1 个助记符，个数必须一致。
4. 不翻代码标识符（`foo.bar`、`snake_case`、`camelCase`、`/regex/`）、URL、文件路径、快捷键（`Ctrl+Shift+P`）、环境变量、CLI 参数。
5. 长度上限：中文长度 ≤ `max(12, 英文长度 × 2 + 10)`；超长拒绝（防模型解释性输出）。
6. 禁输出解释、引号包裹、Markdown 代码块、`译文：` 前缀；出现即拒绝。
7. 每条带 `srcHash = sha256(module + '\0' + key + '\0' + en)`；源英文变化 → 该条自动失效，重翻。
8. 失败/超时/格式错误重试 2 次；仍失败 → `rejected.jsonl` 并保留英文，不写空串。
9. 抽样复核：每批 ≥ 30 条人工复核，记录抽样方法、通过率、问题清单到 `dict/spot-check.md`；通过率 < 90% 则该批不发布。

**4.7.6 风险分级与两批执行（机翻进核心 UI 的爆炸半径控制）**
- **第一批（默认，`mt-batch1`）**：只补 Devin 自有模块（53 个）+ 高频 UI 模块白名单（顶栏/命令面板/设置首页/常用对话框/通知），清单固化在 `dict/mt-batch1-modules.json`。
- **第二批（可选，`--mt-batch2`）**：其余上游 VS Code 模块（核心菜单/设置项/对话框）。默认不执行，必须显式开关。
- 两批产物分开（`langpack.fill.batch1.json` / `.batch2.json`），manifest 分层记录；`--rollback-dict --layer mt-batch1|mt-batch2` 可单独移除某一层，不影响 pack/klarkxy 层。
- 回滚实现：每层写入前把“目标键原值（通常为空）”快照到 `dict/history/<layer>-<hash>.json`；回滚按快照恢复，并重算 pack/nls 与 `clp`。
- 风险提示（写进用户文档）：机翻直接进 VS Code 核心 UI（菜单/设置/对话框），质量事故影响面大于 webapp 层；第一批先跑、观察一周再决定是否开第二批。

---

## 5. 迁移与回滚

### 5.1 迁移前置条件（硬性门禁）

1. **Devin 必须完全退出**：`tasklist /FI "IMAGENAME eq Devin.exe" /NH` 与 `tasklist /FI "IMAGENAME eq inno_updater.exe" /NH` 均不含目标进程（P2-14）；再检查每个目标文件可写、无独占锁（尝试 `fs.open(r+)` 后立即关闭）。
2. **旧扩展必须卸载（P1-1，硬门禁）**：检测 `%USERPROFILE%\.devin\extensions\extensions.json` 与目录 `n1n3vasthr33h.devin-zh-*`；存在即拒绝 `patch`，除非显式 `--force-with-old-extension`。原因：`paused:true` 只挡 4 秒自动重打（`workflow.js:34` 的 `!options.manual` 判据），**挡不住** `devin-zh.apply` / `devin-zh.restore` 手动命令与状态栏按钮；旧 `apply` 对新注入的文件 0 命中、会退化为“只加 DOM”并**覆盖** state；旧 `restore` 会把语言包还原成官方版（丢掉我们新增的模块，menubar 不在它的 519 模块词典里）。
   - 若用户坚持保留（`--force-with-old-extension`）：必须同时写 `%APPDATA%\Devin\devin-zh.json` → `{"autoApply":false,"paused":true}`，并在 patch 前读回验证；同时验收要求“执行旧扩展手动命令后，manifest 的 `dictHash`/`layers` 不得改变”（A15）。
3. **旧补丁状态自洽**：`.en-backup` 存在、`sha256(.en-backup) === state.sourceHash`、`sha256(current) === state.patchedHash`（本机满足，§1.3）；且 `.en-backup` 的哈希必须等于 `dict/builds.json.official`（§1.7）。任一不满足 → 中止，提示“先重装/修复安装到官方 3.12.59”。
4. **磁盘与内存**：目标卷剩余 ≥ 3 GB（54 MB bundle × 2 + 30 MB + 语言包 + 暂存）；内存检查见 §5.6（子进程 `--max-old-space-size=4096`，父进程阈值按实测峰值设，不再用 800 MB）。

### 5.2 备份与状态布局

**状态文件名独立（P2-13）**：新工具使用 `<target>.zh-desktop-state.json`，**不复用**旧扩展的 `.zh-state.json`（旧扩展的 `patch-state.source` 会读同名文件并在 `applyDom` 时覆盖）。旧 `.zh-state.json` 只在 `--migrate` 时**只读**解析。

```
<target>                          ← 当前（可能是补丁态）
<target>.en-backup                ← 备份（来源必须等于官方哈希，见 §5.3）
<target>.zh-desktop-state.json    ← 本补丁状态
```

状态 schema（v1）：

```json
{
  "engine": "devin-zh-desktop",
  "engineVersion": 1,
  "sourceHash": "<sha256 of .en-backup>",
  "officialHash": "<sha256 from dict/builds.json.official>",
  "patchedHash": "<sha256 of current patched file>",
  "dictHash": "<sha256 of the canonical dict bundle>",
  "marker": "devin-zh-desktop:v1",
  "markerCount": 1,
  "layers": { "i18n": true, "dom": true, "nls": true },
  "injectedBytes": 543218,
  "dom": { "hash": "...", "exact": 7876, "templates": 1571 },
  "pack": { "version": "1.131.0", "contentHash": "<sha256>" },
  "mt": { "provenance": "mt-spark-x2.6", "batch1Hash": "<sha256>", "batch2Hash": "<sha256|null>", "entries": { "pack-A": 0, "pack-B": 0, "i18next": 0, "review": 0 } },
  "build": { "version": "3.12.59", "commit": "0122b42e…" }
}
```

**不存 `matchIndex`（P2-6）**；若排障需要偏移，用 `{ "index": 1443450, "unit": "utf16" }` 并注明来源。

**全局清单** `%APPDATA%\Devin\devin-zh-desktop\manifest.json`：记录所有受管文件、原始哈希、当前哈希、官方哈希、时间、build 指纹、pack 版本、**机翻层（batch1/batch2 的 fill 文件 sha256 + provenance + 条目数）**、journal，供 `--verify` / `--restore` / `--rollback-dict` / 对账使用。

### 5.3 还原算法（`--restore`，官方哈希优先）

按顺序、每步校验后执行：

1. 读 manifest；若缺失，回退到逐文件扫描 `<target>.zh-desktop-state.json` + marker。
2. 对**每个受管文件（共 5 个：sessions、chat、webapp entry chunk、`nls.messages.json`、语言包）**：
   a. 读 `current`、`.en-backup`、state；
   b. 断言 `sha256(.en-backup) === state.sourceHash`（备份未被改）；
   c. **断言 `state.sourceHash === builds.official[rel]`**（备份是官方原件）；不相等或 official 缺失 → **中止，提示重装/修复安装到官方 3.12.59**，绝不把备份当官方写回（P1-2）。`builds.official` 的 5 条见 §1.7，与本节文件一一对应；
   d. 断言 `sha256(current) ∈ {state.patchedHash, state.sourceHash}`（否则“文件被外部修改”，中止，不覆盖）；
   e. 写回 `.en-backup` 内容；删除 `.zh-desktop-state.json`。
3. `product.json`：对两个旧 bundle 的 checksum，用 `.en-backup` 重算 base64（无填充）写回；其余 10 条不动。
4. 语言包：写回 `.en-backup`，删 state（同样要求 pack 官方哈希匹配）。
5. `nls.messages.json`：写回 `.en-backup`（首次打补丁时创建）。
6. 删 `clp` 缓存（§5.5）与 V8 code cache。
7. 输出 `{restored:[...], skipped:[...]}`；退出码 0；`--dry-run` 只打印计划。
8. **机翻层**：`--restore` 不单独保留机翻；pack/nls 写回官方即等于移除机翻内容。若只想移除某一批机翻而保留其余补丁，用 `--rollback-dict --layer mt-batch1|mt-batch2`（§4.7.6）。

**拿不到官方哈希时的唯一路径**：`--restore` 拒绝执行 → 用户重装/修复安装 Devin 3.12.59 → 运行 `patch --record-official --from-install-dir <干净安装目录>` 记录官方哈希（同时校验 `product.commit`/`version`、12/12 checksums 自洽、三个目标无 `devin-zh`/marker 痕迹）→ 再 `patch`。文档、帮助文本、错误提示必须一致（§1.7、T03）。

### 5.4 幂等判据（P2-19 扩展）

重跑 `patch`，只有**全部**满足才 `changed=0`：
- 三个 bundle 的 `sha256(current) === state.patchedHash`；
- `dictHash` 相同；
- `build.commit` 相同；
- `nls.messages.json` 的当前哈希 === state 记录值；
- 语言包 `contentHash` + `package.json.version` === state.pack；
- **机翻层**：`dict/langpack.fill.json`、`dict/webapp.fill.json`、`dict/webapp.review.fill.json` 的 sha256 与 `mt.batch1Hash/batch2Hash` 一致（机翻词库变了就必须重打，不能报 changed=0）；
- 所有 marker 计数 = 1、state 完整。

任一项不符 → 先 `--restore` 到官方（用官方哈希校验），再重新注入；**永远不在补丁态上叠加**。

### 5.5 缓存清理（必须）

| 目标 | 路径 | 原因 |
|---|---|---|
| NLS 语言包缓存 | `%APPDATA%\Devin\clp\<packHash>.<lang>\`（本机 `e7d4d303….zh-cn/`） | 缓存 = 默认消息 ⊕ 语言包；pack 改了但 hash 没变，不删会读旧缓存 |
| V8 code cache | `%APPDATA%\Devin\CachedData\<commit>\chrome\js`、`...\chrome\wasm`（本机 387 文件 / 59 MB） | 缓存按模块路径键控，不看内容；重打后仍执行旧编译结果 |
| （可选）渲染缓存 | `%APPDATA%\Devin\Code Cache\js` | 同上，保守起见清理 |

只删上述子目录，不删 `CachedData` 根（可能含其它 profile）。

### 5.6 事务与回滚语义（P1-5 加严）

- **同卷暂存**：暂存目录放 `<app>/out/.devin-zh-stage-<token>/`（与目标同卷，`rename` 不会 `EXDEV`）；不要用 `%TEMP%`。
- **journal 先落盘**：提交前先写 `<app>/out/.devin-zh-journal.json`（含每个文件的 `before` 哈希、临时文件路径、期望 `after` 哈希、顺序号），并 `fsync` 文件与目录；然后逐个 `rename`；**`product.json` checksums 永远最后写**（P1-5/P1-10）。
- **崩溃恢复**：下次运行先读 journal 对账：未完成 → 从 `.en-backup` 还原或继续提交；已完成的 journal 删除。
- **崩溃窗口**：若崩在“bundle 已写、checksums 未写”，下次启动 `_isPure()` 会弹 sticky “Installation has been modified on disk”（§1.6）；重跑 `--restore`/`patch` 后消失。文档写清，不让用户以为补丁坏了。
- **内存与子进程（P2-15）**：acorn 解析 54 MB bundle 必须放**独立子进程**（`node --max-old-space-size=4096`），主进程只传路径与结果；父进程开始前检查可用内存 ≥ 2 GB，子进程峰值按实测记录（T01 先跑一次基准并写入 `dict/mem-baseline.json`）。
- **资源不足**：磁盘 < 3 GB、可用内存 < 2 GB、或子进程 OOM → 中止，0 写入。
- 语言包写入失败 → 整个 patch 回滚（不能出现“bundle 中文、NLS 半截”）。

---

## 6. 校验和与完整性

### 6.1 事实

- 清单 12 条，路径相对 `out/`，值 = **sha256 的 base64 去填充**（43 字符）。
- **不包含** `nls.messages.js/json/keys/metadata`，**不包含** `devin-webapp-host/assets/*`。
- 包含两个旧 bundle → L3 必须回写 2 条。
- 本机现状：12/12 MATCH，其中 2 条是旧扩展按补丁后文件回写的。
- 运行时 `_isPure()` 会校验并弹 sticky 警告（§1.6），所以“12/12 自洽”是硬要求。

### 6.2 策略（两种模式，默认 A，顺序已修正）

**模式 A（默认，完整汉化）**
- 写入：3 个 bundle（2 旧 + 1 webapp chunk）、`nls.messages.json`、语言包。
- 回写 checksums：只对 `windsurf-chat-client/index.js` 与 `sessions.desktop.main.js`。
- **检查顺序（P1-10）**：
  1. 先把 `modified` 过滤成“受校验目标集合”`{sessions, chat}`；
  2. 对每个 rel：`if (!(rel in pj.checksums)) continue;`（webapp chunk/nls/pack 不在清单，直接跳过）；
  3. `if (!ALLOWED.has(rel)) throw;`（只有在清单内且不在白名单才抛）；
  4. 只写变化项；`product.json` 用 `JSON.stringify(pj,null,'\t')+'\n'` 保持风格（实测与原文逐字节一致，52,730 字节）。
- 不伪造其它 10 条。

**模式 B（`--no-bundle-patch`，零校验和改动）**
- 只改不受校验的文件（webapp chunk + nls + pack）；两个旧 bundle 保持原版。
- **“零”是相对官方值（P2-7）**：如果旧扩展曾把两个 checksum 回写成补丁后哈希，模式 B 必须先把它们恢复为**官方值**（用 `dict/builds.json.official` 重算），否则 `_isPure()` 会弹警告。
- 适合“绝不动 checksums”的保守用户；代价是两个旧界面回英文。
- 与 goodway 的 `preserveChecksums:true` 等价。

### 6.3 不变量（脚本断言）

1. 打完后 `12/12` checksum 自洽（模式 A）；模式 B 下 `12/12` 且两个 bundle 哈希 == `.en-backup` == `official`。
2. 除白名单 2 条外，`product.json.checksums` 与打前逐字节相同。
3. `product.json` 其余字段不变（用 JSON 深比较，忽略 checksums 两项）。
4. 语言包 `version`（`1.0.0`）与 `""` 版权数组不变、`contents` 只增不改（除我们主动覆盖的 Devin key）。
5. checksums 是 journal 的最后一个提交项；journal 未完成时不得留下“bundle 已改、checksums 旧”的永久态。
6. **机翻层可追溯、可移除**：每个机翻条目带 `provenance:"mt-spark-x2.6"`，manifest 记录 batch1/batch2 的 fill 文件哈希与条目数；`--rollback-dict --layer mt-batch1|mt-batch2` 后，目标键回到写入前值，语言包/i18next 其余层不受影响。
7. **机翻不覆盖**：任一被机翻写入的键，在写入前必须为空；若已有官方/klarkxy/upstream/goodway 中文，`skipped-nonempty` 计数 +1，且最终值等于原层译文。

---

## 7. 版本门禁与 OTA

### 7.1 判据（全部满足才打）

1. `product.version === "1.141.2"` 且 `product.windsurfVersion === "3.12.59"` 且 `product.commit === "0122b42e…"`。
2. `host-builds.json` 的 8 个文件哈希 8/8 匹配（实测已满足），且 **`devin-webapp-host/index.js` 哈希 = `fc8c101f…`**（P2-16，锁定 import 名）。
3. 三个注入目标的 SHA-256 与 §1.7 表一致（原版态）；若目标已是补丁态，则用 `.en-backup` + **official** 哈希比对。
4. **语言包版本**取 `package.json.version === "1.131.0"`（或目录名/`languagepacks.json` 的 `version`）；`engines` 满足 `^1.131.0`；**不得**读 `main.i18n.json.version`（它是 `1.0.0`，P0-1）。
5. `nls.messages.json` 长度 27,543 且 `nls.keys.json` 展平长度相同。
6. `builds.official` 的 **5 个哈希**（sessions/chat/webapp chunk/`nls.messages.json`/语言包）都存在且 `officialSource !== "UNVERIFIED"`（P1-2）；否则只允许 `--record-official` 分支。

任一不满足 → **fail-closed**：不写任何文件，输出差异表（期望/实际），退出码 3，提示“未知构建/未核验官方哈希，等待适配或先重装”。

### 7.2 未知构建的提示内容

```
Devin 构建未适配：
  product.version   期望 1.141.2   实际 1.142.0
  product.commit    期望 0122b42e  实际 xxxx
  webapp index.js   期望 fc8c101f  实际 yyyy
  webapp chunk      期望 8be0496b  实际 zzzz
  sessions 官方哈希 期望 51eb5985  实际 wwww（备份来自 UNVERIFIED）
未做任何修改。请提 issue 附上以上五行。
```

### 7.3 OTA 后的自动重打（P1-6，提为必做）

- 更新器是 `App/tools/inno_updater.exe`，OTA 会整体替换 `resources/app`；补丁文件与 `.en-backup` 都会消失（用户数据与扩展目录保留）。
- **重打时机**：必须在 Devin 启动**之前**（webapp chunk 在渲染进程启动时加载，启动后再打需重启）。
- 入口：`bin\devin-zh.cmd` → `patch --launch`：
  1. 若 `Devin.exe` 或 `inno_updater.exe` 在跑 → 直接启动（不 patch），提示“补丁需在退出后应用”；
  2. 否则跑 `patch`（幂等；门禁失败则打印并**仍然启动原版**，不阻塞用户）；
  3. `spawn Devin.exe`，`detached`。
- **快捷方式改指（P1-6，T19）**：桌面 `Devin.lnk`、开始菜单 `Programs\Devin\*.lnk`、任务栏固定项全部改为指向 `bin\devin-zh.cmd`（保留原图标的副本），并写 `install-shortcuts.ps1`（PS7 全路径）与卸载还原脚本。验收：双击桌面图标启动后，`manifest.json` 的 build 指纹 = 当前 `product.commit`。
- **启动检测器（P1-6，T20，必做而非可选）**：一个轻量 `onStartupFinished` 扩展/脚本，启动后比对 `product.commit` 与 manifest：
  - 不一致 → 只提示“检测到 Devin 已更新，汉化补丁未应用；请退出后双击桌面图标（wrapper）重新应用”，**不静默改运行中的文件**；
  - 一致但 marker/哈希缺失 → 提示“补丁可能被覆盖，请重跑 patch”。
- 不建议写计划任务在登录时 patch：OTA 可能在其后发生；wrapper 方案时序最稳。

### 7.4 降级/回退

- 新版本未适配 → fail-closed，保持英文原版；`--force-unknown` 仅允许在“锚点 dry-run 全部命中 + acorn 通过 + official 哈希可选”时使用，且强制先 `--dry-run`。
- 已适配版本被 OTA 降级（罕见）→ 门禁按 commit 判定，旧适配表仍可用，正常重打。
- 词库回退：manifest 记录 `dictHash`；`--rollback-dict <hash>` 从 `dict/history/` 取旧词库重打（T13 产物）。
- **机翻分层回退（v3）**：`--rollback-dict --layer mt-batch1|mt-batch2` 只移除指定机翻层（按 `dict/history/<layer>-<hash>.json` 快照恢复空值），保留 pack/klarkxy/upstream/goodway 层；回滚后重算 pack/nls 并清 `clp`。这是机翻进核心 UI 的主要风险控制手段（§4.7.6）。
- `--verify`（T12 产物）：校验 manifest、marker、12 条 checksums、pack 版本/哈希、**机翻层 fill 文件哈希与 provenance**、`clp` 是否存在旧缓存；输出 PASS/FAIL 与建议动作（含 pack 被自动更新、OTA 覆盖、旧扩展干扰三种场景）。

---

## 8. 验证计划

### 8.1 脚本化断言（PASS/FAIL，不用人眼）

| ID | 断言 | 判据 |
|---|---|---|
| A1 | 锚点唯一 | 三个目标各命中 1 次；`init({resources:` 计数 = 1；acorn 通过；**不绑定脚手架字节数**（v3 实测 308） |
| A2 | 改写可解析 | acorn `sourceType:'module'` 通过（3 个 bundle，子进程）+ `node --check`（临时 `.mjs`） |
| A3 | 词典合法 | 占位符不匹配 = 0、identity = 0、非字符串覆盖 = 0、CJK 比例 ≥ 99% |
| A3b | 复数成对 | 467 个基族中，每个要么 `_one`+`_other` 都有、要么都没有；`plural-report.json` 无“半对” |
| A4 | 覆盖率达标 | L2 ≥ 10,700 键；review ≥ 828；L1 Devin ≥ 340/361；顶栏 55/55 |
| A4b | L4 非空 | 并集 ≥ 18,800；`corrections/dom/ui` 三份均非空；value 含 CJK ≥ 99%（dom 9,432/9,447、ui 9,774/9,775、corr 150/150） |
| A5 | 校验和自洽 | 12/12 匹配；非白名单条目未变；JSON 深比较仅 2 处差异；`_isPure` 无 “modified” 警告 |
| A6 | 幂等 | 二次运行 `changed=0`，且全部受管文件（3 bundle + nls + pack）哈希 == state 记录；mtime 不变；缓存未清 |
| A7 | 还原完整 | 官方哈希匹配时：3 个 bundle == `.en-backup`；语言包 == `.en-backup`；`nls.messages.json` == `.en-backup`；checksums 恢复官方值；`clp` 已清。官方哈希缺失时：`--restore` 必须拒绝并给出重装指引 |
| A8 | 版本门禁 | 篡改 `product.commit`（测试副本）→ 退出码 3、0 写入；`index.js` 哈希不符同样拒绝 |
| A9 | 产物确定性 | 同一词库连续构建两次，payload sha256 相同 |
| A10 | 语言包合并保序 | 还原后 1,877 → 1,877 + 本次新增模块数；新增模块数 = **B 桶机翻涉及的去重模块数**（A 桶只补键、不加模块），实施时由 `dict/mt-report.json` 给出；非 Devin 模块已有键值不被覆盖；“迁移前 1,954”仅作旧扩展态记录 |
| A11 | NLS 缓存可重建 | 删除 `clp` 后模拟重建，中文条数 = **20,629 + 机翻成功数**（以 `dict/mt-report.json` 实测为准；上限 26,845）。只跑 klarkxy、不跑机翻时断言 20,629；跑 batch1 后断言 20,629 + batch1 新增 |
| A12 | DOM 层自禁用 | 注入非法词典时 IIFE 捕获异常、`window.__devinZhDom` 不置位、应用不崩 |
| A13 | marker 计数 | 写入前全文件 marker = 0；写入后 = 1；`--verify` 能凭 marker 识别“已注入” |
| A14 | 语言归一（两次启动） | 预置 `devin-language='ja'` → 第一次启动后该键为 `'en'`、`_n.language==='en'`、`window.__devinZhLangReset==='ja'`；**第二次启动再次断言无 ja/pt/es 残留**；若首启未归一（时序待验证）则必须第二次干净，并把“最多一次启动延迟”写入 `docs/known-limitations.md` |
| A15 | journal 顺序 | 模拟在“bundle 已写、checksums 未写”崩溃 → 下次运行能对账并完成/回滚；旧扩展手动命令执行后 manifest 的 `dictHash/layers` 不变 |
| A16 | pack 被替换 | 改 pack `package.json.version`（副本）→ `--verify` FAIL 并提示重跑 patch |
| A17 | 非 en 存储不放行 | `localStorage='pt'` 启动 → 同上归一；`localStorage='zh'` 也归一为 `en`（zh 走 en 通道） |
| A18 | 机翻可追溯/可回滚 | 每条机翻在 fill 文件与 manifest 里带 `provenance:"mt-spark-x2.6"` + `batch` + `srcHash`；`--rollback-dict --layer mt-batch1` 后 batch1 写入的键全部回到空值、batch2 与 pack/klarkxy 层不受影响；`skipped-nonempty` 计数 > 0 时被跳过的键值等于原层译文 |
| A19 | 机翻质量门 | `dict/mt-report.json` 里 `rejected` 每条都有原因（占位符/标签/助记符/术语/长度/标识符）；`spot-check.md` 抽样 ≥ 30 条且通过率 ≥ 90%；语言包 batch1 只含白名单模块，batch2 未开启时 `langpack.fill.batch2.json` 不存在 |

建议实现为 `test/patch.test.mjs`，对 `%TEMP%` 下的**副本**跑（绝不直接跑 `C:\Devin`）。

### 8.2 人眼四屏（截图清单）

1. **主界面**：会话列表 + 左侧栏 + 顶部工具栏；检查“新建会话/搜索会话/设置/用量”等。
2. **会话详情**：消息流、工具卡片、diff 面板标题（正文保持英文/原文，不译）。
3. **设置**：语言选择器（确认只有 en 有效，选 ja 后下次启动回到 en）、账户/用量与限制、自动化页。
4. **顶栏菜单**：File/Edit/View/Go/Help 五个菜单全展开，确认 55 项中文 + 助记符括号。

每屏另附“英文原版”对照（`--restore` 后截一次），放 `docs/shots/`。

### 8.3 验收门槛

- A1–A15、A18 全 PASS（A14 是 P1-7 的必测项，A18 是机翻层必测项，均不得跳过）；A16/A17/A19 为场景性断言，至少各跑一次并留日志。
- 四屏截图无“乱码/截断/半中半英的同一句”。
- 退出码语义：0 成功 / 2 用法错误 / 3 版本未适配或官方哈希未核验 / 4 锚点失配或旧补丁态 / 5 校验失败 / 6 权限、进程占用或资源不足。

---

## 9. 任务拆分（给实施者）

> 约定：所有路径以仓库根 `{{LOCAL_PATH}}` 为基准；实现代码放 `src/`，词库产物放 `dict/`，测试放 `test/`。禁止在 `C:\Devin` 上跑测试。

| # | 任务 | 产出文件 | 依赖 | 验收断言 |
|---|---|---|---|---|
| T01 | 骨架：CLI 参数、日志、退出码、`--dry-run`、内存基准 | `src/cli.mjs`、`src/log.mjs`、`dict/mem-baseline.json` | — | `--help` 退出 0；未知参数退出 2；基准记录 acorn 峰值 |
| T02 | 原子提交、同卷暂存、journal（fsync 先落盘）、备份/状态层 | `src/state.mjs`、`src/commit.mjs`、`src/journal.mjs` | T01 | A15；写失败原文件不变；journal 可对账 |
| T03 | 版本门禁 + 官方哈希记录 | `src/gate.mjs`、`dict/builds.json`（含 `official`/`officialSource`）、`--record-official` | T01 | A8；8/8 哈希；`index.js` 必检；UNVERIFIED 拒绝 patch |
| T04 | 词库构建：L2/L3（kl>up>gw）+ **spark 机翻补齐（4,796 + 319）** | `src/dict-webapp.mjs`、`src/mt-spark.mjs`、`dict/webapp.translation.json`、`dict/webapp.review.json`、`dict/webapp.fill.json`、`dict/webapp.review.fill.json`、`dict/mt-queue.json`、`dict/mt-report.json`、`dict/rejected.jsonl`、`dict/spot-check.md` | T01 | A3/A3b/A9；10,743 / 828；gw 三计数（9804/31/263）入报告；chat 逐键 diff；机翻按 class 分列，batch1 默认、batch2 需开关；A18/A19 由 T07 验证 |
| T05 | 词库构建：L1 NLS（Devin 361 + 全 1,786 模块补缺）+ **语言包 spark 机翻（A 2,314 + B 3,902）** | `src/dict-nls.mjs`、`src/mt-spark.mjs`、`dict/nls.devin.json`、`dict/nls.pack-fill.json`、`dict/langpack.fill.json`、`dict/mt-batch1-modules.json`、`nls.overrides.json` | T01 | 343/361；顶栏 55；助记符 0 失败；补缺 231 条单独列；A/B 两桶计数 2,314/3,902 入报告；A18/A19 由 T07 验证 |
| T06 | 词库构建：L4 DOM | `src/dict-dom.mjs`、`dict/dom.json` | T01 | A4b；并集 18,855；三份非空 |
| T07 | 校验器：占位符/标签/助记符/术语/源键审计 + **机翻质量门** | `src/validate.mjs`、`dict/report.json`、`dict/rejected.jsonl`、`dict/spot-check.md` | T04–T06 | 27 条占位符坏全拦；56 条术语改写有记录；`ui`/`dom` 的 value 不被 CJK 过滤；机翻 rejected 全带原因（A19）；抽样 ≥30、通过率 ≥90%；A18 provenance/回滚校验 |
| T08 | 注入器：统一正则（每文件新建）+ marker + acorn 子进程 | `src/inject.mjs`、`src/acorn-worker.mjs` | T02,T04 | A1/A2/A13；三文件各 1 次；marker 0→1 |
| T09 | 目标发现：webapp chunk（不硬编码文件名；多候选 fail-closed） | `src/targets.mjs` | T01 | 改名（副本）后仍能找到；`init({resources:` 唯一 |
| T10 | L1 写入：`nls.messages.json` + 语言包 merge（全 1,786） | `src/nls.mjs` | T02,T05 | A10/A11；长度 27,543；`version:"1.0.0"`/`""` 原样保留 |
| T11 | L4 写入：DOM IIFE（模板启用，正则禁用） | `src/dom.mjs` | T02,T06,T08（同一 state/commit） | A12；`window.__devinZhDom` 幂等 |
| T12 | 校验和管理器（顺序修正 + `--verify`） | `src/checksums.mjs`、`src/verify.mjs` | T02 | A5/A16；非清单 continue；白名单外 throw；`--verify` 全量对账 |
| T13 | 还原器 `--restore` + `--rollback-dict --layer mt-batch1\|mt-batch2`（官方哈希优先） | `src/restore.mjs`、`dict/history/` | T02,T12 | A7；官方哈希缺失即拒绝并给重装指引；A18；回滚某层不影响其它层 |
| T14 | 缓存清理（clp + CachedData） | `src/cache.mjs` | T01 | 只删目标子目录；失败降级为 warning |
| T15 | 迁移器（识别旧扩展补丁态；硬门禁） | `src/migrate.mjs` | T13 | 旧扩展存在即拒绝（除 `--force-with-old-extension`）；旧 state 只读解析 |
| T16 | 入口包装 `bin\devin-zh.cmd` + `patch --launch` | `bin/devin-zh.cmd`、`src/launch.mjs` | T01–T15 | Devin/inno_updater 运行中不 patch；门禁失败仍启动 |
| T17 | 测试套件与验收脚本 | `test/*.mjs`、`docs/shots/`、`docs/known-limitations.md` | 全部 | A1–A19（按 §8.3 取舍） |
| **T18** | **总编排（P1-9）**：门禁 → migrate/restore → 词库（含 spark 机翻 fill）→ 注入 → NLS → DOM → checksums 最后 → 缓存；单事务 | `src/patch.mjs`、`dict-manifest.json` | T01–T16 | 一次 stage 全部输出；T15 是 T08/T10/T11 的硬前置；T12 在所有 bundle 写完后统一执行；机翻层按 batch1/2 分别记录并可单独回滚；中途失败 0 残留 |
| **T19** | **快捷方式改指 wrapper（P1-6）**：桌面/开始菜单/任务栏 + 还原脚本 | `install-shortcuts.ps1`、`uninstall-shortcuts.ps1` | T16 | 双击桌面图标启动后 manifest build 指纹 = 当前 commit |
| **T20** | **启动检测器（P1-6，必做）**：OTA 后提示重打，不改运行中文件 | `src/startup-detector.mjs`（或轻量扩展） | T03,T16 | 模拟 OTA（改 product.commit 副本）→ 启动后提示，manifest 记录告警 |

**推荐实施顺序**：T01→T02→T03（先把门禁/官方哈希钉死）→T04–T07（词库离线构建，可并行）→T08–T11（注入，T11 与 T08 共用 state）→T12–T14（完整性）→T15–T16（迁移/OTA）→T18（总编排）→T19–T20（入口闭环）→T17（验收）。

**明确不做**（防止范围膨胀）：
- 不改 `nls.messages.js`（无作用）。
- 不改 `devin-webapp-host/index.js`（在 checksums 里且无需改）。
- 不新增 zh locale 到语言选择器（P1-7 方案 b，§3.5）。
- 不翻译聊天正文/代码/diff 内容（DOM 层白名单已排除）。
- 不用 goodway 的 91 条正则替换（模板保留）。
- 不升级/重装语言包（只 merge contents）。

---

## 10. 风险与待验证

| 级别 | 项 | 说明 / 处置 |
|---|---|---|
| 高 | 旧扩展仍在跑 | 手动 `apply`/`restore` 会覆盖 state、还原语言包。硬门禁卸载（§5.1），保留需 `--force-with-old-extension` + 策略校验 |
| 高 | 在补丁态上叠加 | 二次注入会破坏锚点/状态。`dictHash` 变化或旧补丁态 → 先 restore 再打（§5.4、§3.6） |
| 高 | 官方哈希未核验 | `.en-backup` 自证不能当官方。`officialSource=UNVERIFIED` 时拒绝 patch/restore，要求重装到官方 3.12.59 后 `--record-official`（§1.7、§5.3） |
| 高 | 未知构建盲改 | 1.9 MB chunk + 54 MB bundle，锚点漂移会静默半失效。fail-closed + `index.js` 必检（§7） |
| 中 | 三源后仍有 4,796 + 319 键英文 | 由 spark 机翻补齐（§4.7）；机翻失败/被拒的条目保留英文，不硬填 |
| 中 | 中文长度导致布局溢出 | 中文通常更短，但按钮/标签可能换行；四屏截图检查（§8.2） |
| 中 | 语言包 1.131 与 1.141 键差 | 不再“等官方 1.141”：缺口 6,216 条由 spark 机翻补齐（§4.7）；机翻只补空、不覆盖官方译文 |
| 中 | **机翻进核心 VS Code UI 的爆炸半径** | 菜单/设置/对话框质量事故影响面大；分两批（batch1 仅 Devin + 高频 UI，batch2 上游模块可选），每批独立回滚（§4.7.6、A18） |
| 中 | 机翻额度/限流 | spark-x2.6 免费额度 10 亿至 2026-11-30；额度耗尽或限流时停下提醒，不改用计量 API；断点续跑 `mt-progress.jsonl` |
| 中 | 语言包被自动更新 | contents 被覆盖；`--verify` 检测 pack 版本/哈希并提示重打（§2.6、A16）；机翻层按新 pack 重算 |
| 中 | `product.json` 回写格式 | 必须 `\t` 缩进 + 末尾换行；JSON 深比较兜底 |
| 中 | nls.messages.json 的中文副作用 | `--locale en` 下 Devin 模块也显示中文；已在 §2.2 声明并接受 |
| 低 | V8 缓存未清 | 表现为“改了没生效”；T14 强制清理 |
| 低 | DOM 层误伤 | 白名单 + 跳过列表 + 异常自禁用；模板 slot 防护 |
| 低 | 崩溃窗口的 sticky 警告 | 12/12 短暂不匹配会弹 “Installation has been modified on disk”；journal 对账后重跑消除（§5.6） |
| **待验证** | **P1-7 语言归一时序** | 归一在 `Nd()` 的 `resources:` 求值时执行，`Bd()`/`Ad()` 与 init 的先后未实测；可能首次启动残留一次 ja/pt/es，第二次才干净。A14 要求连续两次启动验证；兜底为“最多一次启动延迟”并写入 `docs/known-limitations.md`；两次都不干净则停发并改方案 (a) |
| **待验证** | chat-client 的 `p2`/`p4` 目录与 sessions `tPo`/`iPo` 逐键相等 | 结构一致（同以 `{"artifactShares"...` 开头、350 ns 形状），但转义风格不同（sessions 反引号 + `\``，chat 单引号 + `\'`），朴素长度比较不可靠。T04 加逐键断言；不同则按目标过滤（P2-18） |
| **待验证** | 官方哈希本机尚未取得 | 目前只有 `.en-backup` 自证值；实施前必须先走重装/第二台机器/安装器解包/Open VSX VSIX 之一（§1.7） |
| **待验证** | 8 文件指纹不含实际 entry chunks | `index.js` 哈希已锁定 import 名（P2-16）；未来可把 import 图纳入 gate |
| **待验证** | 语言包自动更新开关的实际行为 | 需在 `extensions.json`/设置里确认能否禁用该扩展自动更新；若不能，只靠 `--verify` 检测 |

**已确认、不再列为待验证**：`nls.messages.js` 无运行时加载点（§1.4）；运行时 `_isPure()` 会校验 12 条并弹 sticky 警告（§1.6）；`paused:true` 只挡自动、不挡手动（§5.1）。

---

## 附录 A：关键命令与输出（可复现）

**A-1 校验和（含 padding 坑）**

```console
$ cd C:/Devin/App/resources/app && node -e '
const fs=require("fs"),crypto=require("crypto"),path=require("path");const p=require("./product.json");
const b64=f=>crypto.createHash("sha256").update(fs.readFileSync(f)).digest("base64").replace(/=+$/,"");
let m=0;for(const [rel,exp] of Object.entries(p.checksums)){const a=b64(path.join("out",rel));a===exp?m++:console.log("DIFF",rel);}
console.log("match="+m+"/"+Object.keys(p.checksums).length)'
match=12/12
```

**A-2 NLS 数组规模**

```console
$ node -e 'const k=require("./out/nls.keys.json");console.log(k.length,k.reduce((a,e)=>a+e[1].length,0))'
2190 27543
$ grep -b -o '_VSCODE_NLS_MESSAGES=\[' out/nls.messages.js
193:_VSCODE_NLS_MESSAGES=[
```

**A-3 goodway 构建表**

```console
$ node -e '...host-builds.json["0122b42e…"].files 逐文件 sha256...'
files=8 match=8 bad=0
target exists= true out/.../app-initial-BrcQkoLb.js
target exists= true out/.../app-initial-DY7u3YFK.js
target exists= true out/.../app-initial-ZdCSgxRT.js
target exists= true out/.../entry-host-editor-mode-menu-DkFgenhN.js
```

**A-4 目录规模（sessions 原版）**

```console
$ node --max-old-space-size=4096 -e '... 提取 tPo=JSON.parse(`...`) 并 JSON.parse ...'
sessions.translation ns=350 keys=16065 bytes=1311534
sessions.review      ns=48  keys=1186  bytes=62512
```

**A-5 覆盖率**

```console
canonical string keys= 15539
（下表 hit 为“原始命中”；括号内为校验后实际可用数，已扣 identity 与占位符坏）
klarkxy    hit=7895 (valid 7892) cjk=7880 ident=0 phBad=3  cov=50.8%
upstream   hit=6922 (valid 6894) cjk=6906 ident=0 phBad=28 cov=44.5%
goodway    hit=5679 (valid 5644) cjk=5664 ident=10 phBad=25 cov=36.5%
union      hit=10777 cov=69.4%  conflicting keys= 4497  missing= 4762
（按 kl>up>gw 应用校验后：10,743 / 69.1%；review 828/1147 = 72.2%）
```

**A-6 NLS 覆盖率（P1-8 口径）**

```console
pack only                  { z: 20195 }
pack + devin modules       { z: 20398 }
pack + all 1786 modules    { z: 20629 }
devin keys zh: pack=140 klarkxy=340 union=343
menubar entries= 55（klarkxy 全量）；flatten offset=25829
```

**A-7 注入 dry-run**

```console
## sessions matches=1 i18nVar=GT pluginVar=_Po resourcesVar=m scaffold=+308 acorn: OK
## chat     matches=1 i18nVar=g0 pluginVar=Ap resourcesVar=i scaffold=+308 acorn: OK
## webapp   matches=1 i18nVar=_n pluginVar=Qu resourcesVar=n scaffold=+308 acorn: OK
（webapp: byte 1445632 / utf16 1443450）
```

---

## 附录 B：资产实测清单（与 INVENTORY 的差异以本表为准）

| 资产 | 结构 | 实测规模 |
|---|---|---|
| `klarkxy/assets/webapp-i18n.json` | ns→key→zh | 309 ns / 11,747 键 |
| `klarkxy/translations/main.i18n.json` | VS Code i18n `contents` | 1,786 模块 / 21,161 条（递归叶） |
| `klarkxy/assets/ui-dict.json` | flat en→zh | 9,775 条（9,774 value 含 CJK） |
| `upstream/translations/catalogs/zh.translation.json` | ns→key→zh | 223 ns / 8,645 键（递归叶 10,359） |
| `upstream/translations/catalogs/zh.review.json` | ns→key→zh | 40 ns / 1,082 条 |
| `upstream/translations/catalogs/dom-dict.json` | flat | 9,447 条（9,432 value 含 CJK；1 条标签吞并） |
| `upstream/translations/corrections.json` | flat | 150 条（150 value 含 CJK；0 占位符错误） |
| `upstream/translations/api-zh.json` | flat | 19,591 条（**1,615 条字面 `\uXXXX` 键**；不进管线） |
| `goodway/data/i18n.mt.json` | `"ns.key" → {en: zh}` | 9,835 条（9,804 单 pair，31 多 pair；5,416 对齐 / 263 错位） |
| `goodway/data/nls/part*.json` | flat en→zh | 1,031 条（Devin 命中 239/361） |
| `goodway/data/nls/z-desktop-shell-menu-reviewed.json` | flat en→zh | 55 条（人工，助记符规范） |
| `goodway/data/glossary.json` | flat term→zh | 117 条（术语基线） |
| `goodway/data/host-builds.json` | build 元数据 | 2 构建 × 8 文件哈希；本机 8/8 |
| 旧扩展 `translations/{zh.translation,zh.review,dom-dict,main.i18n}.json` | — | 与 `staging/upstream` **逐字节相同** |

---

## v2 变更清单

| 缺陷编号 | 级别 | 改了哪节 | 改了什么 |
|---|---|---|---|
| P0-1 | P0 | §1.5、§3.4 C、§7.1、§2.6 | 语言包版本改用 `package.json.version`/目录名/`languagepacks.json`；`main.i18n.json.version` 是 `1.0.0`、`""` 是版权数组；merge 保留未知顶层键 |
| P0-2 | P0 | §2.5、§4.4、§8.1(A4b)、§4.1 | CJK 检测只用于源键，绝不用于 value；`api-zh` 降为审计、不进管线；新增 A4b 断言 L4 非空 |
| P1-1 | P1 | §5.1、§8.1(A15)、T15 | 旧扩展改为硬门禁（存在即拒绝，除非 `--force-with-old-extension`）；说明 `paused` 只挡自动不挡手动；加验收 |
| P1-2 | P1 | §1.3、§1.7、§5.3、§7.1、T03/T13 | 新增 `builds.official` 独立官方哈希；缺失/UNVERIFIED 时拒绝 patch/restore，改走“重装到官方 3.12.59 + `--record-official`” |
| P1-3 | P1 | §3.1、§3.6、§5.1 | 统一“0 命中 = 任何写入前中止”；>1 永远中止；补丁态必须先 restore/migrate |
| P1-4 | P1 | §3.1、§3.2、§3.3、§5.2、§8.1(A13)、T08 | 加固定 marker `/*devin-zh-desktop:v1*/`（0→1 断言）；每文件新建正则；不存 matchIndex，偏移用 utf16 并标注 |
| P1-5 | P1 | §5.6、§6.2、§6.3、§1.6、T02/T18 | 同卷暂存、journal 先 fsync、checksums 最后写、崩溃对账；确认 `_isPure()` 运行时警告 |
| P1-6 | P1 | §7.3、§9(T19/T20)、§1.1、§8.3 | 快捷方式改指 wrapper；启动检测器由“可选”提为必做；加验收“双击图标后 build 指纹更新” |
| P1-7 | P1 | §0.1、§2.3、§3.5、§8.1(A14/A17)、§9 | 明确只支持 en/zh；启动时 `devin-language` 的 ja/pt/es 归一为 en；不新增 locale；加测试 |
| P1-8 | P1 | §2.2、§2.6、§4.1、§4.6、§8.1(A10/A11) | L5 merge 范围统一为全部 1,786 模块（20,629）；A10 断言非 Devin 键不被覆盖 |
| P1-9 | P1 | §9(T18)、§5.6、§6.3 | 新增总编排任务；T15 是 T08/T10/T11 硬前置；T12 后置；单事务 |
| P1-10 | P1 | §6.2、T12 | 先过滤受校验目标 → 先判 `rel in checksums`（不在则 continue）→ 再判白名单；webapp/nls/pack 不会被误抛 |
| P2-1 | P2 | §8.1(A10) | 改为“还原后 1,877 → 1,877 + 本次新增模块数”；1,954 仅作迁移前记录 |
| P2-2 | P2 | §4.2、附录 A-5 | 冲突统一为 4,497；注明 1,522 是“三方互不相同”口径 |
| P2-3 | P2 | §4.3、§8.1(A3b) | 复数改为 925 后缀键 / 467 基族 / 15 有 base / 9 只有 `_other`；新增 A3b 成对规则 |
| P2-4 | P2 | §4.4、附录 B | `api-zh` 字面 `\uXXXX` 键改为 1,615；删除“未复现非英文键”结论 |
| P2-5 | P2 | §0.2、§3.2、附录 A-7、A1 | 脚手架改为 +99 字节（v3 更正为 +308，见 A2-3）；A1 不绑定字节数 |
| P2-6 | P2 | §3.2、§5.2 | 删除 `matchIndex`；如需要记录 utf16 下标并标注来源（webapp 1,443,450） |
| P2-7 | P2 | §6.2 模式 B | 明确“零”是相对官方值；旧扩展回写过则必须先恢复两个 checksum |
| P2-8 | P2 | §2.5 | 明确模板启用（state.templates=1571），只禁 91 条正则 |
| P2-9 | P2 | §2.2、§10 | 写明 `nls.messages.json` 中文的副作用（`--locale en` 下 Devin 模块也显示中文）并接受 |
| P2-10 | P2 | §2.6、§7.4、A16 | 记录 pack 版本/哈希；`--verify` 检测 pack 被替换；建议禁用自动更新 |
| P2-11 | P2 | §7.4、§9(T03/T12/T13/T05) | `--verify`/`--rollback-dict`/`--force-unknown`/`nls.overrides.json` 全部落到任务与产物 |
| P2-12 | P2 | §3.2、§4.3 | 注入代码加 `typeof d!=='object'` 守卫；构建期仍过滤 526 条 |
| P2-13 | P2 | §5.2、T15 | 状态文件名独立为 `.zh-desktop-state.json`；旧 `.zh-state.json` 只读 |
| P2-14 | P2 | §5.1 | 退出检查加 `inno_updater.exe` 与目标可写/无锁 |
| P2-15 | P2 | §5.6、T01/T08 | acorn 放独立子进程（`--max-old-space-size=4096`）；父进程阈值按实测，不再用 800 MB |
| P2-16 | P2 | §1.7、§7.1、A8 | `devin-webapp-host/index.js` 列为门禁必检（`fc8c101f…`），说明其锁定 import 名 |
| P2-17 | P2 | §4.1、§4.4 | `api-zh` 明确不进任何层，只做数据来源审计 |
| P2-18 | P2 | §10、T04 | chat/sessions 目录逐键 diff 落到 T04 断言，仍标待验证 |
| P2-19 | P2 | §5.4、A6 | `changed=0` 扩展为全部受管文件（3 bundle + nls + pack）与 state 哈希一致 |
| P2-20 | P2 | §1.6、§10、§8.1(A5) | 运行时 `_isPure()` 已确认（sticky 警告、不阻止启动）；从“待验证”移入“已确认” |

---

## v3 变更清单

| 编号 | 来源 | 改了哪节 | 改了什么 |
|---|---|---|---|
| A2-1 | A2 复审（P1-2 覆盖面） | §0.3、§1.7、§5.3、§7.1 | `builds.official` 从 3 条扩到 **5 条**（sessions/chat/webapp chunk `8be0496b…`/`nls.messages.json` `3d56eff9…`/语言包 `dd07fd81…`），与 `--restore` 的“每个受管文件”一一对应；新增 Open VSX VSIX 作为语言包独立来源 |
| A2-2 | A2 复审（P1-7 时序） | §2.3、§8.1(A14)、§10 | 语言归一时序标“待验证”；A14 增加“连续两次启动无 ja/pt/es 残留”；兜底为“最多一次启动延迟”并写 `docs/known-limitations.md`；两次都不干净则停发改方案 (a) |
| A2-3 | A2 复审（脚手架字节） | §0.2、§3.2、附录 A-7、A1 | `+99` 全部改为 **+308**（含 marker/归一/typeof 守卫）；A1 仍不绑定字节数 |
| MT-1 | 用户拍板（口径） | §0.1、§4.6、§4.7.2 | 钉死三类缺口：语言包 A 桶 2,314 + B 桶 3,902（共 6,216）、i18next 4,796、review 319；合计上限 11,331；A+B 都纳入；686 条 pack identity 不纳入 |
| MT-2 | 用户拍板（产物） | §4.7.3、§5.2、T04/T05/T18 | 新增 `dict/langpack.fill.json`、`dict/webapp.fill.json`、`dict/webapp.review.fill.json`、`dict/mt-queue.json`、`dict/mt-report.json`、`dict/rejected.jsonl`、`dict/spot-check.md`、`dict-manifest.json`；每条带 `provenance:"mt-spark-x2.6"` + `batch` + `srcHash` |
| MT-3 | 用户拍板（优先级） | §2.2、§2.6、§4.1、§4.2 | 语言包：pack 官方 > klarkxy 全 1,786 > spark；i18next：kl > up > gw > spark；机翻只补空、写入前逐键断言，绝不覆盖 |
| MT-4 | 用户拍板（质量门） | §4.3、§4.7.5、§8.1(A19)、T07 | 术语表、`{{x}}`/`{0}`/`<tag>` 对齐、`&&F` 助记符、代码标识符/URL/快捷键不翻、长度上限、禁解释性输出、srcHash、重试 2 次、抽样 ≥30 且通过率 ≥90%；不过进 `rejected.jsonl` 不硬填 |
| MT-5 | 用户拍板（验收） | §4.6、§8.1(A10/A11/A18)、§8.3、T13 | A11 = 20,629 + 机翻实测新增（上限 26,845）；A10 新增模块数按 B 桶实际模块计；新增 A18 provenance/分层回滚；A1–A15、A18 必过 |
| MT-6 | 用户拍板（风险/批次） | §2.6、§4.7.6、§7.4、§10 | 两批执行：batch1 仅 Devin + 高频 UI 白名单（默认），batch2 上游模块可选；每批独立文件/manifest/回滚（`--rollback-dict --layer`）；写明机翻进核心 UI 的爆炸半径与回滚路径 |
| MT-7 | 用户拍板（§10 清理） | §10 | 删除“等 1.141 语言包出现再升级”；改为“缺口 6,216 由 spark 机翻补齐”；新增机翻额度/限流、批次风险两行 |
| MT-8 | 用户拍板（调用约束） | §4.7.1 | 调用 `node ~/.zcode/skills/local-ai/llm.mjs chat --cloud spark`；套餐内免费额度 10 亿至 2026-11-30，不逐次请示；额度耗尽/限流即停并提醒，不改用计量 API；断点续跑 |
