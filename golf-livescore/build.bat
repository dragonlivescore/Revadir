@echo off
chcp 65001 >nul
cd /d "%~dp0"
for /d %%D in ("node-v*") do set "PATH=%~dp0%%D;%PATH%"
echo [Dragon Golf Links] Building production bundle to dist/...
call npm run build
if %ERRORLEVEL% EQU 0 (
  echo.
  echo [OK] Build thanh cong! Thu muc dist\ da san sang de deploy len Cloudflare Pages.
) else (
  echo.
  echo [LOI] Build that bai, vui long kiem tra thong bao o tren.
)
pause
