@echo off
chcp 65001 >nul
title Telmenty Agent AI - Start & Test Runner
cd /d "%~dp0"

echo ========================================================
echo   Telmenty Agent AI - Security Test & Launch (RULE-18)
echo ========================================================
echo.

if not exist "node_modules\electron\dist\electron.exe" (
  echo [WARN] Electron binary not found. Please check node_modules\electron.
  pause
  exit /b 1
)

echo [1/3] Closing any stale Telmenty_AIAgent Electron processes...
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.ExecutablePath -like '*Telmenty_AIAgent*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1

echo [2/3] Running Security and MVVM Verification Tests...
call npm.cmd test
if errorlevel 1 (
  echo [ERROR] Tests failed! Aborting launch.
  pause
  exit /b 1
)

echo.
echo [3/3] Starting Telmenty Agent AI...
call npm.cmd start
if errorlevel 1 (
  echo [ERROR] Application exited with an error.
  pause
  exit /b 1
)
