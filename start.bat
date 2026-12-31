@echo off
setlocal
cd /d "%~dp0"

set "RP_ROOT=%~dp0"
if exist "C:\Program Files\dotnet\dotnet.exe" (
  set "DOTNET_ROOT=C:\Program Files\dotnet"
  set "PATH=C:\Program Files\dotnet;%PATH%"
)
if exist "%~dp0.venv\Scripts\python.exe" (
  set "RP_PYTHON=%~dp0.venv\Scripts\python.exe"
)

if not exist "%~dp0web\app.js" (
  echo [ResearchPilot] Building frontend bundle...
  call npm.cmd run build
  if errorlevel 1 (
    echo [ResearchPilot] Frontend build failed.
    pause
    exit /b 1
  )
)

set "EXE=%~dp0desktop-dotnet\bin\Release\net8.0-windows\ResearchPilot.exe"
if not exist "%EXE%" (
  echo [ResearchPilot] Building native WebView2 shell...
  dotnet build "%~dp0desktop-dotnet\ResearchPilot.csproj" -c Release
  if errorlevel 1 (
    echo [ResearchPilot] .NET WebView2 build failed.
    pause
    exit /b 1
  )
)

start "" /D "%~dp0" "%EXE%"
exit /b 0
