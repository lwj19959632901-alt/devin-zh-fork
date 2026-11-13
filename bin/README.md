# bin/ —— 入口与安装脚本

| 文件 | 作用 | 用法 |
|---|---|---|
| `devin-zh.mjs` | 统一 CLI 入口（转发 `src/cli.mjs`，参数一致） | `node bin/devin-zh.mjs patch [--dry-run]` / `--restore` / `--verify` / `patch --record-official --from-install-dir <干净安装>` / `--rollback-dict --layer mt-batch1` |
| `devin-zh.cmd` | 双击/快捷方式 wrapper：`patch --launch`（运行中→直接启动；门禁失败→仍启动原版）+ 启动检测器 | 双击或 `bin\devin-zh.cmd`；环境变量 `DEVIN_ZH_APP` / `DEVIN_ZH_USERDATA` 可覆盖默认路径 |
| `install-shortcuts.ps1` | 桌面/开始菜单 Devin 快捷方式改指 `bin\devin-zh.cmd`（保留图标），原 TargetPath 备份到 `%APPDATA%\Devin\devin-zh-desktop\shortcuts.json` | `& "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass -File bin\install-shortcuts.ps1` |
| `uninstall-shortcuts.ps1` | 按“我们创建过什么”逐项清理：还原应用文件（`--restore`）→ 还原快捷方式 → 还原旧扩展策略 → 清记录物 | `& "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass -File bin\uninstall-shortcuts.ps1`（`-SkipRestore` / `-KeepRecords` 可选） |

## 退出码（src/cli.mjs，DESIGN §8.3）

`0` 成功 / `2` 用法错误 / `3` 版本未适配或官方哈希未核验 / `4` 锚点失配或旧补丁态 /
`5` 校验失败 / `6` 权限、进程占用（含单实例锁被另一实例持有）或资源不足。

## 常见流程

```console
:: 首次（本机已是旧扩展补丁态时，先卸载旧扩展）
node bin\devin-zh.mjs patch --dry-run
node bin\devin-zh.mjs patch
node bin\devin-zh.mjs --verify
& "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass -File bin\install-shortcuts.ps1

:: 官方哈希未核验时（P1-2）
node bin\devin-zh.mjs patch --record-official --from-install-dir <干净安装目录> [--pack <语言包目录>]

:: OTA 更新后：退出 Devin，双击桌面图标（wrapper 自动重打）
```
