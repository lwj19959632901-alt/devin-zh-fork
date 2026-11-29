# NOTICE · 第三方来源与许可

本项目（Devin Desktop 汉化补丁工具链）自身代码为本机自研。

**许可分界**：本仓库自研代码采用 PolyForm Noncommercial License 1.0.0（仅限自用等非商业用途，禁止商用，全文见 `LICENSE`）；下表所列 MIT 来源资产继续适用其原 MIT 许可（著作权归各原作者）。

以下 MIT 许可项目的**思路、数据与实现片段**被复用，按其许可保留声明与出处（含 commit SHA）：

| 项目 | 仓库 | Commit | 许可 | 复用了什么 |
|---|---|---|---|---|
| devin-zh（现用扩展上游） | https://github.com/vvvvvvvvvashhh/devin-zh | `3bd7703a86aaf623b670888bec0467a812df57d2` | MIT | i18next 注入正则思路、`.en-backup` + `.zh-state.json` 状态与备份机制、`fixChecksums` 白名单语义、词库 `zh.translation.json`(10,359) / `dom-dict.json`(9,447) |
| devin-zh-hans | https://github.com/klarkxy/devin-zh-hans | `9543b1d02a721a173e27884b591ed2fbcbf1e108` | MIT | webapp i18next 注入思路（`Object.assign(ns,…)` → `en` 命名空间）、`assets/webapp-i18n.json`(11,747)、`assets/ui-dict.json`(9,775)、`ui-strings-zh.json`(11,233)、语言包 `main.i18n.json`(21,167) |
| devin-zh（GoodWay） | https://github.com/GoodWay0223/devin-zh | `1a5e9603556c3b0ded227c545e60d839e998f50e` | MIT | 构建指纹 `data/host-builds.json`（本机 3.12.59 8/8 SHA 匹配）、NLS 数组整体替换思路、人工审校 NLS 词典 1,085 条、`integrity-notice` 原生静音思路（未采用，仅记录） |

未复用：`okht/devin-desktop-zh-cn`（无许可证，仅作情报参考）。

英文原文版权归 Cognition / Microsoft 各自权利人所有；本仓库只保存中文译文与工具代码，不附带上游英文语料。

修改安装文件可能不符合 Cognition 的使用条款，使用前自行确认。
