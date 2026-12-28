@echo off
setlocal
cd /d "%~dp0.."

node src\status.ts >nul 2>&1
if %ERRORLEVEL%==0 (
    node src\status.ts
    echo.
    echo Server is already running in the background.
    echo Run scripts\stop.bat to stop it.
    pause
    exit /b 0
)

echo Starting LAN Drive...
node src\server.ts
pause
