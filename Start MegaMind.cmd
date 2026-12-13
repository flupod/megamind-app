@echo off
setlocal
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22 or newer from https://nodejs.org then reopen MegaMind.
  pause
  exit /b 1
)
node "%~dp0src\launch.mjs" %*
if errorlevel 1 pause
