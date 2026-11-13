#Requires -Version 7
# =============================================================================
# bin\install-shortcuts.ps1 —— 快捷方式改指 wrapper（DESIGN §7.3 / P1-6 / T19，H3 留痕）
#
# 运行（PS7 全路径）：
#   & "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass `
#       -File "{{LOCAL_PATH}}"
#
# 行为：
#   1) 扫描 桌面\Devin.lnk、开始菜单\Programs\Devin\*.lnk（含 All Users）；
#   2) 备份每条 .lnk 的原 TargetPath/Arguments/IconLocation 到
#      %APPDATA%\Devin\devin-zh-desktop\shortcuts.json（H3：卸载按记录逐项还原）；
#   3) 改指 TargetPath 到 bin\devin-zh.cmd，图标保持 Devin.exe；
#   4) 读回验证（改后 Target 必须等于 wrapper），失败即报错。
# =============================================================================

param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$AppRoot  = 'C:\Devin\App',
    [string]$UserData = "$env:APPDATA\Devin"
)

$ErrorActionPreference = 'Stop'

$Here       = $PSScriptRoot
$Wrapper    = Join-Path $Here 'devin-zh.cmd'
$Exe        = Join-Path $AppRoot 'Devin.exe'
$ManifestDir = Join-Path $UserData 'devin-zh-desktop'
$StateFile  = Join-Path $ManifestDir 'shortcuts.json'

if (-not (Test-Path -LiteralPath $Wrapper)) { throw "wrapper 不存在：$Wrapper" }
if (-not (Test-Path -LiteralPath $Exe))     { throw "Devin.exe 不存在：$Exe" }

$desktopDirs = @([Environment]::GetFolderPath('Desktop'))
$commonDesktop = [Environment]::GetFolderPath('CommonDesktopDirectory')
if ($commonDesktop) { $desktopDirs += $commonDesktop }

$root = [Environment]::GetFolderPath('StartMenu')
$commonRoot = [Environment]::GetFolderPath('CommonStartMenu')
$dirs = @()
if ($root)       { $dirs += (Join-Path $root 'Programs\Devin') }
if ($commonRoot) { $dirs += (Join-Path $commonRoot 'Programs\Devin') }

$targets = @()
foreach ($d in $desktopDirs) {
    if ($d -and (Test-Path -LiteralPath $d)) {
        $targets += (Get-ChildItem -LiteralPath $d -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -eq 'Devin' })
    }
}
foreach ($d in $dirs) {
    if ($d -and (Test-Path -LiteralPath $d)) {
        $targets += (Get-ChildItem -LiteralPath $d -Filter '*.lnk' -ErrorAction SilentlyContinue)
    }
}

$sh = New-Object -ComObject WScript.Shell
$entries = @()
$changed = 0

foreach ($lnk in $targets) {
    $path = $lnk.FullName
    $sc = $sh.CreateShortcut($path)
    $before = @{
        lnk          = $path
        beforeTarget = $sc.TargetPath
        beforeArgs   = $sc.Arguments
        beforeIcon   = $sc.IconLocation
        afterTarget  = $Wrapper
        afterArgs    = ''
        afterIcon    = "$Exe,0"
    }
    if ($before.beforeTarget -ne $Wrapper) {
        $sc.TargetPath    = $Wrapper
        $sc.Arguments     = ''
        $sc.IconLocation  = "$Exe,0"
        $sc.Save()
        $changed++
        $before.changedAt = (Get-Date).ToString('o')
    }
    # 读回验证
    $check = $sh.CreateShortcut($path)
    if ($check.TargetPath -ne $Wrapper) {
        throw "读回验证失败：$path 的 Target 仍为 $($check.TargetPath)（期望 $Wrapper）"
    }
    $entries += $before
}

if ($targets.Count -eq 0) {
    Write-Warning '未找到 Devin 快捷方式（桌面/开始菜单都没有）——无改动。'
}

New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null
$doc = [ordered]@{
    schema      = 'devin-zh-shortcuts/v1'
    wrapper     = $Wrapper
    installedAt = (Get-Date).ToString('o')
    changed     = $changed
    entries     = $entries
}
$json = $doc | ConvertTo-Json -Depth 5
$tmp = "$StateFile.tmp-$PID"
Set-Content -LiteralPath $tmp -Value $json -Encoding utf8
Move-Item -LiteralPath $tmp -Destination $StateFile -Force

Write-Host "快捷方式改指完成：扫描 $($targets.Count) 条，改指 $changed 条；状态已写入 $StateFile"
Write-Host "还原：bin\uninstall-shortcuts.ps1（PS7）"
