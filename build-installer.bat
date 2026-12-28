@echo off
chcp 65001 >nul
title Telmenty Agent AI - Build Windows Installer (.exe)
cd /d "%~dp0"

echo ========================================================
echo   Telmenty Agent AI - Build Windows NSIS Installer (.exe)
echo ========================================================
echo.

echo [1/3] Syncing latest Brain (.telmenty/trading/ai-memory.json) & Running Tests...
if exist "%USERPROFILE%\.telmenty\trading\ai-memory.json" (
  powershell -NoProfile -Command "$p=Get-Content 'package.json' -Raw|ConvertFrom-Json; $d=Get-Content \"$env:USERPROFILE\.telmenty\trading\ai-memory.json\" -Raw|ConvertFrom-Json; $d|Add-Member -NotePropertyName bundledVersion -NotePropertyValue $p.version -Force; New-Item -ItemType Directory -Force 'data\brain'|Out-Null; $out=Join-Path (Get-Location) 'data\brain\ai-memory.json'; [System.IO.File]::WriteAllText($out, ($d|ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding $false))" >nul 2>&1
)
call npm.cmd test
if errorlevel 1 (
  echo [ERROR] Tests failed! Build aborted.
  if /i not "%~1"=="--nopause" pause
  exit /b 1
)

echo.
echo [2/3] Closing stale Telmenty processes and cleaning previous dist output...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'Telmenty Agent AI.exe' -or $_.Name -eq 'electron.exe') -and $_.ExecutablePath -like '*Telmenty_AIAgent*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
if exist "dist" rmdir /s /q "dist" >nul 2>&1

set "OUT_DIR=dist"
if exist "dist" (
  for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "OUT_DIR=dist-%%i"
  echo [WARN] dist is locked by another process. Building into %OUT_DIR% instead...
)

echo.
echo [3/3] Building Windows Installer (.exe) via electron-builder...
if /i "%OUT_DIR%"=="dist" (
  call npm.cmd run build:win
) else (
  call npx.cmd electron-builder --win nsis -c.directories.output=%OUT_DIR%
)
if errorlevel 1 (
  echo [ERROR] Build failed!
  if /i not "%~1"=="--nopause" pause
  exit /b 1
)

echo.
echo ========================================================
echo   BUILD SUCCESS! Installer is located in: %~dp0%OUT_DIR%
echo ========================================================
dir /b "%OUT_DIR%\*.exe"
if /i not "%~1"=="--nopause" pause
