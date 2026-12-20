@echo off
setlocal
cd /d "%~dp0"

if not defined TRIPFLOW_NODE_DIR set "TRIPFLOW_NODE_DIR=C:\Users\mewon\.trae-cn\binaries\node\versions\26.14.0"

where node >nul 2>nul
if errorlevel 1 (
  if exist "%TRIPFLOW_NODE_DIR%\node.exe" set "PATH=%TRIPFLOW_NODE_DIR%;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [TripFlow] Node.js not found.
  echo Install Node.js 18+ or set TRIPFLOW_NODE_DIR to your Node folder.
  pause
  exit /b 1
)

echo [TripFlow] Starting dev server on http://localhost:3000 ...
call npm run dev
