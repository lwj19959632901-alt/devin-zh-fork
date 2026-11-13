# Devin Desktop 汉化补丁 —— 预审报告（REVIEW-1）

- 审查对象：`{{LOCAL_PATH}}`（v1，2026-11-13）
- 审查性质：只读对抗性预审；未修改 `C:\Devin`，未运行 patcher，未修改 DESIGN.md
- 环境基线：Devin 3.12.59（VS Code 1.141.2），`C:\Devin\App`，commit `0122b42e158c7ca62960222fb9725f087cd9544f`

总体判断：**修完 P0 再实施**。核心机制（锚点注入、校验和回写、NLS 缓存重建）成立，关键数字大多能复现；但 P0-1 会让工具在本机直接 fail-closed，P0-2 按字面实现会把 L4 词典清空。另有一组迁移/OTA/幂等缺口，会让“已补丁态 → 还原 → 重打”的路径在无人值守时变成半截状态。

---

## 一、复验通过的事实（先给基线，避免把正确项误判成缺陷）

- **锚点唯一性成立**：统一正则在三个 pristine 文件各 `strict=1`；`init({resources:` 各 1 次；`use().init(` 各 1 次。`sessions` 另有 3 个 `.init({`（interpolator、Sentry、tree-sitter）、`chat` 2 个、`webapp` 1 个，均不是 i18next init。2,108 个 webapp chunk 中只有 `entry-host-editor-mode-menu-DkFgenhN.js` 含 `init({resources:`；`isInitialized` 也只在该文件。webapp 注入后 acorn 通过。
- **校验和逻辑成立**：`product.json.checksums` 12 条，值均为 43 字符无填充；`match=12/12`，带 `=` 的 base64 `padded match=0`。`nls.messages.json`、`nls.messages.js/keys/metadata`、`devin-webapp-host/assets/*` 均不在清单内；`product.json` 本身也不在校验清单。`JSON.stringify(pj,null,'\t')+'\n'` 与原文逐字节一致（52,730 字节）。
- **NLS 路线成立**：`nls.messages.js` 与 `.json` 数组逐项相等（27,543）；`nls.keys.json` 2,190 模块 / 27,543 键；`desktopShellMenubar` 展平偏移 25,829、55 键与 `nls.metadata.json` 对齐 0 错位。`_VSCODE_NLS_MESSAGES` 的 5 处 `nls.messages.js` 命中全部是 `.json` 前缀，`bootstrap-fork` 只读 `VSCODE_NLS_CONFIG` 的 `defaultMessagesFile`/`languagePack.messagesFile`；`nls.messages.js` 确无运行时加载点。
- **数据数字基本可复现**：合并后 10,743 / 15,539（69.1%）、review 828/1,147、identity 7、占位符坏 27、payload 约 543 KB；L4 并集 18,855、dom∩ui 391/冲突 103；NLS pack 20,195、pack+kl 20,629；goodway `host-builds.json` 8/8；`.en-backup` 的 `sourceHash`/`patchedHash` 与 state 全匹配。
- **旧扩展 `paused` 的真实行为**：`lib/workflow.js:34` 是 `else if (!options.manual && (config.paused || config.autoApply === false)) return`；`extension.js:59-62` 在设置 4 秒定时器前先看 `cfg.paused`。所以 `paused:true` **确实能阻止 onStartupFinished 的自动重打**，但阻止不了 `devin-zh.apply` / `devin-zh.restore` 手动命令（`extension.js:50-51`），也阻止不了状态栏按钮。

---

## 二、P0（必须先修，否则白干或直接失败）

### P0-1 语言包版本门禁取错了字段，本机会 100% fail-closed（审查点 6/7）

- **结论**：`main.i18n.json` 的 `version` 不是 `1.131.0`，而是 `1.0.0`（这是 i18n 格式版本；`1.131.0` 在语言包 `package.json.version` 和目录名里）。DESIGN §3.4 C（`DESIGN.md:432-434`）把它写成 `"version": "1.131.0"`，§7.1 门禁 4（`DESIGN.md:688`）又要求 `version === "1.131.0"`，因此门禁永远不通过，退出码 3、0 写入。
- **证据**：`main.i18n.json` 顶层键为 `["", "version", "contents", "__devinZhMerged"]`，`version: "1.0.0"`、`""` 是 5 行版权数组（不是空字符串）；同包 `package.json.version = "1.131.0"`，`engines.vscode = "^1.131.0"`。
- **严重度**：P0。
- **必须怎么改**：门禁改用语言包的 `package.json.version`、目录名或 `languagepacks.json` 里的版本；**不要**读 `main.i18n.json.version`。同时修正 §3.4 C 的示例：`""` 是数组，`version` 是 `1.0.0`；merge 时保留未知顶层键原样，不要按示例重建 JSON。

### P0-2 §4.4 的“CJK 过滤”按字面实现会把 L4 词典清空（审查点 5）

- **结论**：规则 2 写的是“丢弃**键或值**含 CJK/假名/谚文/西里尔/阿拉伯/天城文”，规则 3 又丢弃“键不含任何 ASCII 字母”。这被声明为“针对 `api-zh.json` 与**所有 flat 词典**”。而 L4 的 dom-dict / ui-dict / corrections 全是 en→zh 扁平词典，**中文本来就在 value 里**：dom-dict 9,447 条中 9,432 条 value 含 CJK；ui-dict 9,775 条中 9,774 条；corrections 150/150。按规则 2 会只剩 15/1/0 条，再按规则 3 只剩个位数，L4 实际归零。A3/A4 没有 L4 覆盖率断言，因此会“静默成功”。
- **证据**：`DESIGN.md:523`（“所有 flat 词典”）、`:532-533`（规则 2/3）；实测 `dom valHasCJK=9432/9447`、`ui=9774/9775`、`corrections=150/150`；`dom keyNoAsciiLetter=3`。
- **严重度**：P0（对 L4 是白干，且验收抓不到）。
- **必须怎么改**：CJK/假名/谚文检测只用于**源键**（拒绝非英文源键），**绝不能**用于中文 value；对 en→zh 词典，value 含 CJK 是期望而不是污染。把 §4.4 明确限定为 `api-zh.json` 的源键筛查（而 §4.1 已声明不用 `api-zh`，这部分应删或降级为“历史数据说明”）。另加 A4b：L4 词典条目数 ≥ 18,000（或至少 ≥ 18,800）且 `corrections/dom/ui` 均非空。

---

## 三、P1（实施前必须改，否则会半截、回滚不干净或升级后失效）

### P1-1 旧扩展：`paused` 只挡自动，不挡手动；“至少 paused”不是安全替代（审查点 4）

- **结论**：`paused:true` 能让 4 秒自动重打停止，但 `devin-zh.apply` / `devin-zh.restore` 仍是可点命令（状态栏 `$(globe) Devin汉化` 就在主窗口）。新补丁把 `resources:m` 改成 `resources:(r=>...)(m)` 后，旧扩展的 i18n 正则（`lib/i18n-inject.js:28`，要求 `resources:\1,lng:"en",`）**不再匹配**，所以旧 `apply` 会退化成“只加 DOM”，同时用 engineVersion 2 的 state **覆盖** `.zh-state.json`（丢掉我们的 `dictHash`/`layers`）；旧 `restore` 会 `restoreOfficial` 把语言包还原成官方版（删掉我们的 pack 内容），如果它自己追加过 DOM 标记，还会把我们的 bundle 还原掉。它的 `lang-pack.js:31-39` 以“官方 original + 自己的 519 模块词典”重算，**会丢弃我们新增但不在它词典里的模块**（menubar 模块不在它的 519 模块里，实测 `menubar? []`）。
- **证据**：`C:/Devin/UserData/devin-zh.json` 当前 `{"autoApply":true,...,"paused":false}`；`lib/workflow.js:34`；`extension.js:50-51`；旧正则在“已按新方案注入”的 sessions 文件上 `false`、在 pristine 上 `true`；旧扩展 `translations/main.i18n.json` 仅 519 模块 / 5,544 条，无 `desktopShellMenubar`。
- **严重度**：P1（可恢复，但会让用户看到“有时中文有时英文”，并破坏 state/backup 链）。
- **必须怎么改**：把“卸载旧扩展”改为**硬性门禁**，不是“推荐”：检测 `extensions.json`/扩展目录存在就不允许 `patch`（除非显式 `--force-with-old-extension`），并在迁移文档里写清“先卸载，再 patch”。如果一定要保留，至少同时写 `paused:true` + `autoApply:false`，并在 patch 前验证 policy；同时在验收里加一条“旧扩展手动命令执行后不得改变 manifest 的 `dictHash`/`layers`”。

### P1-2 `.en-backup` + `sourceHash` 是自证循环，不是官方原件校验（审查点 3）

- **结论**：`state.sourceHash` 的定义就是 `sha256(.en-backup)`，两者永远一致；它只能证明“备份没被改过”，不能证明“备份是官方原版”。DESIGN §1.7 的 `51eb5985…` / `71155dcb…` 只出现在 `DESIGN.md` 里（grep 全仓仅此一处），goodway `host-builds.json` 只覆盖 8 个 webapp 文件，不覆盖这两个旧 bundle。若用户之前用过别的 patcher（或旧扩展在无 state 时把已补丁文件当 original），`.en-backup` 本身就是补丁态，`--restore` 会把“补丁态”当官方写回，再叠加新注入。
- **证据**：`DESIGN.md:246-248` 的备份哈希；`grep -rl '51eb5985'` 仅命中 DESIGN.md；`host-builds.json` 的 `files` 只有 8 个 webapp 文件；`.en-backup` 内 `devin-zh` 计数为 0（只能说明当前备份干净，不是独立来源）。
- **严重度**：P1。
- **必须怎么改**：为 sessions/chat 两个 bundle 取得**独立**官方 SHA-256（干净安装包/VSIX/第二台机器；或从 Devin 安装器解出），写进 `dict/builds.json` 并作为门禁/还原的期望值；`.en-backup` 只作“当前备份”，不再作为“官方”的唯一证据。若拿不到独立哈希，方案必须改成“先重装/修复安装到官方 3.12.59，再 patch”，不能承诺“备份链可安全还原”。

### P1-3 §3.1 与 §3.6 自相矛盾：0 命中到底 fail-closed 还是“跳过继续”？（审查点 1/8）

- **结论**：§3.1 原则 2 说“0 次或 >1 次都 fail-closed”（`DESIGN.md:311`）；§3.6 却说“0 次 → 该 bundle 跳过，记 anchor-miss，其余层继续，退出码 4”（`DESIGN.md:455`）。在本机“已补丁态”或 state 丢失时，0 命中是必然的：sessions/chat 的当前文件是 `lng:"zh"`，新正则 0 命中；如果实现按 §3.6 继续，会写出 webapp + nls + pack，却把 sessions/chat 留在旧补丁态，形成“半新半旧”。
- **证据**：`out/vs/sessions/sessions.desktop.main.js` / `chat/index.js` 当前 `newRe=0`、`lngZh=1`；pristine `.en-backup` `newRe=1`；`DESIGN.md:311` vs `:455`。
- **严重度**：P1。
- **必须怎么改**：统一为“0 命中 = 在任何写入前中止（fail-closed），除非显式 `--force-partial`”；>1 命中永远中止。并且 `patch` 开始前先检查“目标是否处于旧补丁态/非原版态”，要求先 `--restore`/`--migrate`，不允许在补丁态上直接进注入阶段。

### P1-4 没有注入标记，state 丢失后无法识别“已注入”；且共享 `/g` 正则的 `lastIndex` 会静默跳过文件（审查点 1/7）

- **结论**：注入后的代码是 `resources:(r=>...)`，没有任何固定 marker；二次运行的正则不匹配，设计完全依赖 `.zh-state.json` 判定“已打”。一旦 state 被旧扩展覆盖/删除/用户重置 profile，工具只能看到 `anchor-miss`，按 §3.6 会半截继续；`--restore` 也无法证明文件是“我们打的”。另外，若实现用一个带 `g` 的正则对象对三个文件依次 `exec`，`lastIndex` 会保留：我在复验时就复现了“sessions 匹配后，chat 直接 NO MATCH”（同一个 `RE.exec` 复用），这是很容易踩的实现陷阱。
- **证据**：`DESIGN.md:339-351`（无 marker，`DESIGN.md:351` 明说靠 state）；实测同一 `/g` 正则第二次 `exec` 跳过 chat；`RE.exec` 在 sessions 命中后 `lastIndex` 约为 14.5M，chat 的匹配点在 8.2M，直接从 14.5M 往后找就找不到。
- **严重度**：P1。
- **必须怎么改**：在脚手架里加固定 marker（例如 `/*devin-zh-desktop:v1*/`），并在写入前断言 marker 计数为 0、写入后为 1；`--restore`/`--verify` 用 marker + state + 哈希三重判定。注入器每个文件新建正则，或每次 `lastIndex=0`；并且不要把 grep 的**字节偏移**（如 `1,445,632`）当 JS 字符串下标存进 state（`DESIGN.md:599` 的 `matchIndex` 就是字节偏移，JS 下标约 `1,443,447`）。

### P1-5 多文件写入的事务性、顺序与运行时完整性校验窗口（审查点 2/3）

- **结论**：§5.6 先写 `%TEMP%\devin-zh-stage-*` 再 `rename` 到目标；但 `%TEMP%` 与 `C:\Devin` 不在同一卷时 `rename` 会 `EXDEV`（本机当前同在 C:，方案只在“这台机器”成立）。journal 只写在 manifest 里，没有说明“先 fsync journal 再 rename”；崩溃在“bundle 已写、`product.json` checksums 未写”之间会留下 12/12 不匹配。**运行时确实有校验**：`out/vs/workbench/workbench.desktop.main.js` 和 `out/vs/sessions/sessions.desktop.main.js` 都有 `_isPure()` 遍历 `productService.checksums`，失败时 `_showNotification` 弹 sticky “Installation has been modified on disk”（消息键 26909）。它只警告、不阻止启动，但用户会看到。
- **证据**：`DESIGN.md:643`（`%TEMP%` 暂存 + rename）、`:641-646`（journal 语义）；`workbench.desktop.main.js` @22,596,531 与 `sessions.desktop.main.js` @51,459,291 的 `_isPure`/`_showNotification`；`DESIGN.md:812` 仍把运行时校验标为“待验证”。
- **严重度**：P1（P2 for 本机跨卷，P1 for 顺序/窗口）。
- **必须怎么改**：暂存目录放到与目标同卷（例如 `<app>/out/.devin-zh-stage` 或 `<target>.tmp-<token>` 旁）；先写并 fsync journal（含每个文件的 `before` 哈希、目标临时文件、期望 `after`），再逐个 rename；`product.json` checksums 作为**最后一步**，并在下一次启动时用 journal + 哈希对账；文档明确“崩溃窗口可能触发 sticky 完整性警告，需重跑 `--restore`/`patch` 消除”。

### P1-6 OTA 后自动重打链缺失；桌面快捷方式仍直指 Devin.exe（审查点 8）

- **结论**：T16 只创建 `bin\devin-zh.cmd` + `patch --launch`，但本机桌面快捷方式 `Devin.lnk` 的 TargetPath 是 `C:\Devin\App\Devin.exe`（WScript.Shell 实测），没有 Start Menu/taskbar 快捷方式指向 wrapper；用户正常双击图标就会绕过 wrapper。旧扩展被卸载后，OTA 替换 `resources/app`，补丁消失，没有任何 `onStartupFinished` 兜底（设计把扩展检测列为“可选 Phase 5”，且不在 17 个任务里）。
- **证据**：`Devin.lnk -> C:\Devin\App\Devin.exe`；`DESIGN.md:704-713`（wrapper 时序）、`:782`（T16）、`:791`（Phase 5 可选）。
- **严重度**：P1（升级后用户看到英文，且以为补丁坏了）。
- **必须怎么改**：加任务改写桌面/开始菜单/任务栏快捷方式指向 wrapper（或提供安装脚本），并加一条验收“双击桌面图标后 build 指纹变化会自动重打”；或者提供一个轻量 `onStartupFinished` 检测器（发现 build 变化只提示重启，不静默改运行中文件），把它从“可选”提到必做。

### P1-7 `L2` 把中文合并进 `en`、`fallbackLng:"en"`，ja/pt/es 用户会看到中文兜底（审查点 5/6）

- **结论**：注入是 `r.en[n]=Object.assign({}, 英文, 中文)`，且 `lng:"en"`、`fallbackLng:"en"` 不变。`Ad(lang)` 会 `changeLanguage(lang)`；用户若在语言选择器选了 ja/pt/es，缺失键会回退到已被改成中文的 `en`，而不是英文。设计 §2.3 说“用户切到 ja/pt/es 仍按原逻辑工作”不成立。`localStorage['devin-language']` 默认 en，但历史值可能是 ja/pt/es。
- **证据**：`DESIGN.md:281`；`entry-host-editor-mode-menu-DkFgenhN.js` 的 `Nd` 与 `Ad`（`changeLanguage(e)`）、`Bd()` 读 `devin-language`；init 的 `fallbackLng:"en"`。
- **严重度**：P1（非目标 locale 的行为回归，且设计声明相反）。
- **必须怎么改**：二选一并写进验收：(a) 新增 `zh` locale，注入 `resources.zh`，仅在存储语言为 en/空时 `lng:"zh"`，ja/pt/es 仍回退英文；(b) 明确只支持 en/zh，检测到 ja/pt/es 时提示并重置为 en。加一条测试：`localStorage['devin-language']='ja'` 时缺失键必须是英文而非中文。

### P1-8 `A11` 的 20,629 与 L1 的“只并 53 个 Devin 模块”口径不一致（审查点 6/7）

- **结论**：如果只把 53 个 Devin 模块的 klarkxy 译文并入语言包，pack+kl 的 CJK 是 **20,398**；要达到 `A11` 的 **20,629**，必须把 klarkxy 的**全部 1,786 个模块**按“pack 优先、只补缺”并入，多出的 231 条来自非 Devin 模块。设计 §4.1 L1 写的是“Devin 模块 53 / 361”，§2.2 却按 20,629 验收，T10 没有说明是否合并非 Devin 模块。
- **证据**：实测 `pack=20,195`、`union devinOnly=20,398`、`union all=20,629`、`new from other modules=231`；`DESIGN.md:469`（L1 主词库 53 模块）、`:739`（A11 20,629）。
- **严重度**：P1（验收会失败或实现范围漂移）。
- **必须怎么改**：明确 L5 merge 的范围是“全部 1,786 模块，pack 优先、只补缺”，并在 A10 里断言“非 Devin 模块的已有键值不被覆盖”；或者把 A11 改成 20,398 并缩小 L5 的范围。

### P1-9 缺总编排任务，任务依赖有倒置（审查点 8）

- **结论**：17 个任务里没有 `src/patch.mjs`（或等价的总编排）负责“门禁 → 迁移/还原 → 词库 → 注入 → NLS → DOM → 校验和 → 缓存”的单一事务；T08/T10/T11 分别写文件，T12 却要在所有 bundle 写完后才算 checksums；T15（迁移）列在 T13 之后，但必须在 T08/T10/T11 之前跑；T11 改的是 T08 同一批文件，却不依赖 T08。按现在的表实施，很容易分多次提交、崩溃后半截。
- **证据**：`DESIGN.md:765-783`（任务表）；`:785`（推荐顺序）；`:643-646`（两阶段提交）没有对应任务。
- **严重度**：P1。
- **必须怎么改**：加一个总编排任务（例如 T18），依赖全部子步骤，负责“先 restore/migrate，再一次性 stage 所有输出，最后统一 commit”；把 T15 改成 T08/T10/T11 的硬前置；T12 作为所有 bundle 写入后的统一后置步骤；T11 显式依赖 T08 并使用同一份 state/commit。

### P1-10 校验和白名单检查顺序会误抛（审查点 2/8）

- **结论**：§6.2 写“`if (!ALLOWED.has(rel)) throw`；`if (!(rel in pj.checksums)) continue`”。如果 `modified` 列表包含 webapp chunk（模式 A 确实会改它），它在 `ALLOWED` 里没有、也不在 `checksums`，会先 `throw`，整个 patch 失败。旧扩展的代码顺序相反（先 `TARGETS.includes` 再 `hasOwn`），且它只传自己的两个 target，所以不会踩到；新方案直接照抄顺序就会踩。
- **证据**：`DESIGN.md:664`；旧扩展 `lib/devin-files.js:51-52`（`if (!TARGETS.includes(rel)) throw` 然后 `if (!Object.hasOwn(pj.checksums, rel)) continue`）。
- **严重度**：P1（会在写完 bundle 后、提交前抛）。
- **必须怎么改**：先把 `modified` 过滤成 `{sessions, chat}` 两个受校验目标，再进白名单；或者先判断 `rel in pj.checksums`，不在清单的直接 `continue`，只有在清单内且不在白名单时才 `throw`。

---

## 四、P2（建议修，不影响主路线但会让验收/文档对不上）

| # | 缺陷 | 证据 | 必须怎么改 |
|---|---|---|---|
| P2-1 | `A10` 写“contents 模块数 1,877 → 1,954+Δ” | `DESIGN.md:738`；实测官方原版 1,877，1,954 是旧扩展补丁后的数量 | 改成“还原后 1,877 → 1,877 + 本次新增模块数”；1,954 只作为“迁移前旧扩展态”的记录 |
| P2-2 | §4.2 说冲突 1,522，A-5 说 4,497 | `DESIGN.md:492` vs `:866`；实测冲突键 4,497 | 统一为 4,497（或说明 1,522 是“三方互不相同”的另一口径），否则人工复核量被低估 3 倍 |
| P2-3 | 复数键 473 / 折叠后 15,066 | `DESIGN.md:517`；实测 `_one` 458 + `_other` 467 = 925 个后缀键，467 个基族，仅 21 个基族同时有 base key，10 个基族只译了 `_other` | 改成 925/467；补一条 A3b：每个复数基族要么 `_one`+`_other` 都译，要么都不译（中文可把 `_other` 复制到 `_one`），避免单数/复数一半英文一半中文 |
| P2-4 | `api-zh.json` 说只有 5 条日语转义键 | `DESIGN.md:526`；实测 1,615 个键含字面 `\uXXXX`（多为日语源），1620 个含反斜杠 u | 规则 1 仍可拦，但报告/测试期望值改成 1,615；不要写“未复现非英文键”这种结论 |
| P2-5 | 脚手架“+161 字节” | `DESIGN.md:35/358`；实测 `scaffoldDelta=99`（不含词典 JSON） | 改用实测值或删除该断言；A1 只断言“命中 1 次 + acorn OK”，不要绑定字节数 |
| P2-6 | `anchors.matchIndex` 用 grep 字节偏移 | `DESIGN.md:599` 的 `1445632`；JS 字符串下标约 `1443447`（webapp） | 不要存/比较 `matchIndex`；若必须存，存 code-unit 下标并注明来源 |
| P2-7 | 模式 B“零校验和改动”自相矛盾 | `DESIGN.md:667-671` 说两个旧 bundle 保持原版/先还原；`:674` 又要求 12/12 且 bundle == `.en-backup` | 明确“零”是相对官方值；若旧扩展已回写补丁哈希，模式 B 必须恢复两个 checksum，否则完整性警告 |
| P2-8 | §2.5 说“只做精确匹配”，L4 实际有模板 | `DESIGN.md:296`；旧 state `templates:1571`，`dom-runtime.js` 的 `buildRuntime` 按 `{n}` 拆模板 | 明确模板是启用的，并复用上游的“slot 必须含数字/不得是整句”防护；只禁 91 条正则，不禁模板 |
| P2-9 | `nls.messages.json` 默认消息被写成中文 | `DESIGN.md:269-272/432` | 明确副作用：`--locale en` 下 Devin 模块也会显示中文；要么接受并写入文档，要么只在 pack 层写中文、默认层保持英文（但顶栏无 pack 时就没有中文） |
| P2-10 | 语言包自动更新未处理 | `DESIGN.md:198/301/793` 说不升级/不重装；但扩展 gallery 可能自动更新，覆盖 contents | 在 patch 时记录 pack 版本/hash，`--verify` 发现 pack 被替换就提示重打；或禁用该扩展自动更新 |
| P2-11 | 缺 `--verify`、`--rollback-dict`、`--force-unknown`、`nls.overrides.json` 的任务/产物 | `DESIGN.md:606`（`--verify`）、`:719`（`--rollback-dict`）、`:717`（`--force-unknown`）、`:498`（`nls.overrides.json`）；任务表无对应项 | 要么补进 T05/T12/T13，要么从设计里删掉，避免实施者以为有而实际没有 |
| P2-12 | 526 个非字符串属性只靠构建期过滤 | `DESIGN.md:521`；实测 526 个（数组/对象） | 构建期用“字符串类型目录”过滤；运行时 `Object.assign` 前也加 `typeof` 守卫，防止未来词典把数组覆盖成字符串 |
| P2-13 | 复用 `.zh-state.json` 命名 | `DESIGN.md:581-587`；旧扩展的 `patch-state.source` 会读同一文件并在 `applyDom` 时覆盖 | 用独立命名（如 `.zh-desktop-state.json`）或在 P1-1 的硬门禁下强制卸载；不要和旧扩展共用状态文件名 |
| P2-14 | 退出检查只查 `Devin.exe` | `DESIGN.md:575` 的 `tasklist` 判据 | 同时检查 `inno_updater.exe`、目标文件可写/无锁；否则 OTA/更新器运行中写 54MB 文件会失败或半截 |
| P2-15 | 内存阈值 800 MB 偏低 | `DESIGN.md:646`；acorn 解析 54 MB bundle 的峰值通常远高于 800 MB（旧扩展在 4 秒定时器里做过，但那是已承担的风险） | 用独立子进程 + `--max-old-space-size=4096`，阈值按实测峰值设；不要把 acorn 放在主进程 |
| P2-16 | 8 文件指纹不覆盖实际 entry chunks | `host-builds.json` 的 8 个文件里没有 `app-initial-Ccb6pcej.js` / `D78eNrlP.js` / `entry-host-index-Cc0X6sKl.js`，而 `devin-webapp-host/index.js` 实际 import 这三个 | 说明“index.js 的哈希已间接锁定 import 名”；如果未来要更强指纹，把实际 import 图纳入 gate，或至少把 `index.js` 作为必检项写进 A8 |
| P2-17 | §4.4 与 §4.1 矛盾：api-zh 被声明“不用”，却为它写整套过滤 | `DESIGN.md:469` 明确不用 `api-zh.json`；`:523` 又“针对 api-zh 与所有 flat 词典” | 删掉对 api-zh 的处理，或把它降级为“数据来源审计”，不要让它影响 L4 词典 |
| P2-18 | chat/sessions 目录逐键相等未验证 | `DESIGN.md:810` 自己标“待验证” | 不影响正确性（缺键回退英文），但影响 L3 覆盖率口径；T04 加逐键 diff，若不同则按目标过滤并在报告中写明 |
| P2-19 | `A6 changed=0` 只比 `dictHash`/`build.commit` | `DESIGN.md:627` | 还要比对 pack、`nls.messages.json`、两个 bundle 的当前哈希是否都等于 state 的 `patchedHash`；否则旧扩展把 pack 还原后 `changed=0` 会“假成功” |
| P2-20 | 运行时完整性校验被标为“待验证” | `DESIGN.md:812` | 改成已确认：`workbench.desktop.main.js` / `sessions.desktop.main.js` 的 `_isPure()` 会校验 12 条，失败只弹 sticky 警告（消息 26909），不阻止启动；因此 12/12 自洽是必须的，但不是“防启动”级别 |

---

## 五、8 个审查点的逐项结论（速查）

| 审查点 | 结论 | 对应缺陷 |
|---|---|---|
| 1 锚点安全性 | 三处 pristine 各 1 次，2,108 个 chunk 中只有 1 个含 `init({resources:`；无第二 i18next init（其它 `.init` 是 interpolator/Sentry/tree-sitter）。但实现有两个陷阱：共享 `/g` 正则 `lastIndex` 会跳文件；正则可能命中字符串字面量而 acorn 仍通过 | P1-4、P2-6 |
| 2 校验和逻辑 | 43 字符无填充成立；只更新已存在的键足够（webapp assets/nls/pack 都不在清单）；**运行时有校验**：不是 Devin.exe，而是 workbench/sessions 的 `_isPure()`，失败弹 sticky 警告、不阻止启动 | P1-5、P1-10、P2-7、P2-20 |
| 3 还原优先的迁移 | `.en-backup`+`sourceHash` 只证明“备份没变”，不证明“备份是官方”；升级后 manifest/旧 state 需要按 `build.commit` 识别并作废；`.en-backup` 丢失目前只能重装；多文件写入缺 journal 顺序/同卷 rename | P1-2、P1-3、P1-5、P2-19 |
| 4 旧扩展冲突 | `paused:true` 确实阻止 4 秒自动重打（`workflow.js:34` 的 `!options.manual` 判据），但阻止不了手动 `apply`/`restore`；旧 apply 对新补丁会退化为“只加 DOM + 覆盖 state”，旧 restore 会还原语言包。卸载更安全，且应强制 | P1-1 |
| 5 数据合并 | kl>up>gw 的覆盖数字复现（10,743/828）；术语归一化 56 条复现；但 §4.4 的 CJK 过滤会清空 flat 词典；复数键口径错；`api-zh` 统计错；`gw` 有 263 条源不对齐、30 条多 pair，设计只在 §4.2 口头“丢”，没写进 §4.3/T04 | P0-2、P2-2、P2-3、P2-4 |
| 6 语言包路线 | 只写 `nls.messages.json` + pack + 清 `clp` 与 `lib/lang-pack.js` 的 merge 通道**机制上兼容**；但 pack 的 `version` 是 `1.0.0`，门禁取错字段；L1 合并范围与 A11 的 20,629 不一致；`clp` 删除后首次启动会重建、无永久副作用 | P0-1、P1-8、P2-9、P2-10 |
| 7 幂等与验收 | `changed=0` 的判据不够（只比 dict/build，不比所有受管文件）；`--restore` 的“官方值”依赖自证备份；覆盖率口径本身清楚，但 A10/A11 的目标值有错 | P1-2、P1-4、P1-8、P2-1、P2-19 |
| 8 遗漏项 | 没有总编排任务；没有“旧扩展卸载”硬门禁；没有注入 marker/二次运行计数断言；没有 OTA 后自动重打入口（快捷方式仍指 Devin.exe）；没有 webapp 多候选的选择策略（当前唯一，但未来多候选只 fail-closed）；没有 `--verify`/`--rollback-dict`/`--force-unknown` 任务 | P1-6、P1-9、P1-4、P2-11、P2-16 |

**一句话总体判断：方案需重做？不；可实施？不；修完 P0 再实施。** 核心注入与校验和路线是对的，但 P0-1 会让工具在本机直接拒绝执行，P0-2 会让 L4 变成空层；再叠加旧扩展状态覆盖、备份自证、事务顺序、OTA 入口这四个 P1，当前版本直接实施会产生“半截补丁 + 无法干净还原”的高概率结果。
