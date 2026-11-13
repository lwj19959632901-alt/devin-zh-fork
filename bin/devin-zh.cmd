@echo off
rem ============================================================
rem bin\devin-zh.cmd —— Devin Desktop 汉化 wrapper（DESIGN §7.3 / P1-6 / T19+T20）
rem 流程：patch --launch（运行中→直接启动；门禁失败→仍启动原版；成功→启动）
rem       随后跑启动检测器（detect），只提示，不阻塞、不改运行中的文件。
rem 安装方式：以 bin\install-shortcuts.ps1（PS7）把桌面/开始菜单快捷方式改指到本脚本。
rem ============================================================
setlocal
set "HERE=%~dp0"
set "APP=%DEVIN_ZH_APP%"
if "%APP%"=="" set "APP=C:\Devin\App\resources\app"
set "USERDATA=%DEVIN_ZH_USERDATA%"
if "%USERDATA%"=="" set "USERDATA=%APPDATA%\Devin"

where node >nul 2>nul
if errorlevel 1 (
  echo [devin-zh] 未找到 node：跳过补丁，直接启动原版 Devin。
  start "" "C:\Devin\App\Devin.exe"
  exit /b 0
)

node "%HERE%devin-zh.mjs" patch --launch --app "%APP%" --userdata "%USERDATA%" --quiet
set "PATCH_RC=%ERRORLEVEL%"

node "%HERE%devin-zh.mjs" detect --app "%APP%" --userdata "%USERDATA%" --quiet >nul 2>nul

if not "%PATCH_RC%"=="0" (
  echo [devin-zh] patch 退出码 %PATCH_RC%（详见上方输出）。已按原样启动 Devin，未阻塞。
)
endlocal
exit /b 0
