@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-vps-gemini.ps1" %*
echo.
pause
