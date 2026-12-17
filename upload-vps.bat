@echo off
setlocal EnableExtensions
chcp 65001 >nul

set "REPO_ROOT=%~dp0"
if "%REPO_ROOT:~-1%"=="\" set "REPO_ROOT=%REPO_ROOT:~0,-1%"

set "VPS_HOST=root@161.248.147.4"
if not "%~1"=="" set "VPS_HOST=%~1"

echo ======================================================================
echo   DAY POCKETBASE HOOKS ^& MIGRATIONS LEN VPS (%VPS_HOST%)
echo ======================================================================
echo.

where scp >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay lenh scp. Hay cai OpenSSH Client tren Windows.
  goto :fail
)

where ssh >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay lenh ssh. Hay cai OpenSSH Client tren Windows.
  goto :fail
)

set "NODE_BIN="
if exist "%REPO_ROOT%\node-v26.13.1-win-x64\node.exe" (
  set "NODE_BIN=%REPO_ROOT%\node-v26.13.1-win-x64\node.exe"
) else (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_BIN=node"
)

if defined NODE_BIN (
  echo [1/4] Kiem tra cu phap pb_hooks...
  for %%F in ("%REPO_ROOT%\pocketbase\pb_hooks\*.js") do (
    "%NODE_BIN%" --check "%%~fF"
    if errorlevel 1 (
      echo [LOI] Loi cu phap trong file: %%~nxF
      goto :fail
    )
  )
  echo [OK] Cu phap pb_hooks hop le.
) else (
  echo [CANH BAO] Khong tim thay Node.js, bo qua buoc kiem tra cu phap.
)

echo.
echo [2/4] Upload pb_migrations...
scp -r "%REPO_ROOT%\pocketbase\pb_migrations\*" "%VPS_HOST%:/opt/pocketbase/pb_migrations/"
if errorlevel 1 (
  echo [LOI] Upload pb_migrations that bai!
  goto :fail
)

echo.
echo [3/4] Upload pb_hooks...
scp -r "%REPO_ROOT%\pocketbase\pb_hooks\*" "%VPS_HOST%:/opt/pocketbase/pb_hooks/"
if errorlevel 1 (
  echo [LOI] Upload pb_hooks that bai!
  goto :fail
)

echo.
echo [4/4] Cap quyen ^& khoi dong lai PocketBase tren VPS...
ssh "%VPS_HOST%" "chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase && sleep 2 && systemctl status pocketbase --no-pager -l && journalctl -u pocketbase -n 25 --no-pager"
if errorlevel 1 (
  echo [LOI] Khoi dong lai hoac kiem tra systemd pocketbase that bai!
  goto :fail
)

echo.
where curl.exe >nul 2>nul
if not errorlevel 1 (
  echo [CHECK] Kiem tra API health: https://api.dragonlivescore.com/api/health
  curl.exe -fsS --max-time 10 "https://api.dragonlivescore.com/api/health"
  echo.
)

echo.
echo ======================================================================
echo   [THANH CONG] Da day len VPS va khoi dong lai PocketBase!
echo ======================================================================
echo.
pause
exit /b 0

:fail
echo.
echo ======================================================================
echo   [THAT BAI] Vui long kiem tra thong bao loi o tren.
echo ======================================================================
echo.
pause
exit /b 1
