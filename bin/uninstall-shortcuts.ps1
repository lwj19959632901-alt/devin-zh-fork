#Requires -Version 7
# =============================================================================
# bin\uninstall-shortcuts.ps1 —— 卸载清理（H3：按“我们创建过什么”逐项还原）
#
# 运行（PS7 全路径）：
#   & "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass `
#       -File "{{LOCAL_PATH}}"
# 可选：-SkipRestore 不动应用文件（只还原快捷方式与记录）；-KeepRecords 保留状态文件。
#
# 清理清单（对应 manifest.writes）：
#   1) 应用文件：node bin\devin-zh.mjs --restore（需官方哈希已核验；失败时打印指引，不吞错误）
#   2) 快捷方式：按 shortcuts.json 的 beforeTarget/beforeArgs/beforeIcon 逐条还原
#   3) 旧扩展策略：按 legacy-policy.json 把 devin-zh.json 还原成写入前内容（无记录则只删我们加的字段）
#   4) 记录物：shortcuts.json / legacy-policy.json / force-unknown.ack.json / force-restore.ack.json
#      （-KeepRecords 时不删）
#   5) 提示：manifest.json 与 .zh-desktop-state.json / .en-backup 由 --restore 负责清理，脚本不手工删
# =============================================================================

param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$AppRoot  = 'D:\Devin\App',
    [string]$UserData = "$env:APPDATA\Devin",
    [switch]$SkipRestore,
    [switch]$KeepRecords
)

$ErrorActionPreference = 'Stop'

$Here        = $PSScriptRoot
$Cli         = Join-Path $RepoRoot 'bin\devin-zh.mjs'
$ManifestDir = Join-Path $UserData 'devin-zh-desktop'
$StateFile   = Join-Path $ManifestDir 'shortcuts.json'
$PolicyFile  = Join-Path $UserData 'devin-zh.json'
$PolicyRec   = Join-Path $ManifestDir 'legacy-policy.json'

# 1) 应用文件还原（--restore 自己会做全量预校验；拒绝时如实打印）
if (-not $SkipRestore) {
    if (Test-Path -LiteralPath $Cli) {
        Write-Host '== 1) 还原应用文件（node bin\devin-zh.mjs --restore）=='
        & node $Cli --restore --quiet
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "--restore 退出码 $LASTEXITCODE：应用文件未还原。请按上方指引（重装到官方 3.12.59 或 --record-official）处理后重试；快捷方式仍会继续还原。"
        }
    } else {
        Write-Warning "找不到 $Cli —— 跳过应用文件还原。"
    }
}

# 2) 快捷方式逐条还原
Write-Host '== 2) 还原快捷方式 =='
if (Test-Path -LiteralPath $StateFile) {
    $doc = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json
    $sh = New-Object -ComObject WScript.Shell
    foreach ($e in $doc.entries) {
        if (-not (Test-Path -LiteralPath $e.lnk)) {
            Write-Warning "跳过（.lnk 已不存在）：$($e.lnk)"
            continue
        }
        $sc = $sh.CreateShortcut($e.lnk)
        $sc.TargetPath   = $e.beforeTarget
        $sc.Arguments    = $e.beforeArgs
        $sc.IconLocation = $e.beforeIcon
        $sc.Save()
        $check = $sh.CreateShortcut($e.lnk)
        if ($check.TargetPath -ne $e.beforeTarget) {
            Write-Warning "还原验证失败：$($e.lnk) Target=$($check.TargetPath)（期望 $($e.beforeTarget)）"
        } else {
            Write-Host "  已还原 $($e.lnk) -> $($e.beforeTarget)"
        }
    }
    if (-not $KeepRecords) { Remove-Item -LiteralPath $StateFile -Force }
} else {
    Write-Host '  无 shortcuts.json（可能从未改指过）——跳过。'
}

# 3) 旧扩展策略还原
Write-Host '== 3) 还原旧扩展策略（devin-zh.json）=='
if (Test-Path -LiteralPath $PolicyFile) {
    $cur = Get-Content -LiteralPath $PolicyFile -Raw | ConvertFrom-Json
    if (Test-Path -LiteralPath $PolicyRec) {
        $rec = Get-Content -LiteralPath $PolicyRec -Raw | ConvertFrom-Json
        if ($rec.before) {
            $cur | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $PolicyFile -Encoding utf8
            Write-Host "  已按写入前内容还原 $PolicyFile"
        }
        if (-not $KeepRecords) { Remove-Item -LiteralPath $PolicyRec -Force }
    } else {
        # 无记录：只删我们加的字段（保守，不动其它内容）
        $obj = $cur
        if ($obj.PSObject.Properties['__devinZhDesktop']) { $obj.PSObject.Properties.Remove('__devinZhDesktop') }
        if ($obj.PSObject.Properties['autoApply'])        { $obj.PSObject.Properties.Remove('autoApply') }
        if ($obj.PSObject.Properties['paused'])           { $obj.PSObject.Properties.Remove('paused') }
        $obj | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $PolicyFile -Encoding utf8
        Write-Host "  已移除本工具写入的字段（autoApply/paused/__devinZhDesktop）：$PolicyFile"
    }
} else {
    Write-Host '  无 devin-zh.json —— 跳过。'
}

# 4) 记录物清理
Write-Host '== 4) 清理记录物 =='
if (-not $KeepRecords) {
    foreach ($f in @('force-unknown.ack.json', 'force-restore.ack.json')) {
        $p = Join-Path $ManifestDir $f
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force; Write-Host "  已删 $p" }
    }
}

Write-Host '== 完成 =='
Write-Host '残留提示：'
Write-Host '  - %APPDATA%\Devin\devin-zh-desktop\manifest.json 由 --restore/patch 管理（成功还原后为空记录）'
Write-Host '  - .en-backup 与 .zh-desktop-state.json 由 --restore 移除'
Write-Host '  - 语言偏好恢复步骤见 --restore 输出或 docs\known-limitations.md'
