@echo off
setlocal
cd /d "%~dp0.."

if not exist "data\server.pid" (
    echo LAN Drive is not running.
    pause
    exit /b 0
)

set /p SERVER_PID=<data\server.pid
echo Stopping LAN Drive (PID %SERVER_PID%) and child zrok2 tunnel...
taskkill /PID %SERVER_PID% /T /F >nul 2>&1
del /f /q "data\server.pid" >nul 2>&1
echo LAN Drive stopped.
pause
