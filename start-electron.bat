@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="

if exist "%~dp0.venv\Scripts\python.exe" (
  set "RP_PYTHON=%~dp0.venv\Scripts\python.exe"
)

if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo [ResearchPilot] Electron not found. Run "npm install" first.
  pause
  exit /b 1
)

if not exist "%~dp0web\app.js" (
  call npm.cmd run build
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

start "" /D "%~dp0" "%~dp0node_modules\electron\dist\electron.exe" .
exit /b 0
