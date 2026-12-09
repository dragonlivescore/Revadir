@echo off
chcp 65001 >nul
cd /d "%~dp0"
for /d %%D in ("node-v*") do set "PATH=%~dp0%%D;%PATH%"
echo [Dragon Golf Links] Starting Vite dev server...
call npm run dev
pause
