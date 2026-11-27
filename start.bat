@echo off
rem GM assistant: start server and overlay together. (ASCII only on purpose)
cd /d "%~dp0"
if exist local-env.bat call local-env.bat

where node >nul 2>&1
if errorlevel 1 goto nonode

if exist overlay\node_modules goto haveoverlay
echo [first run] Installing the overlay - Electron. This takes 1-2 minutes...
pushd overlay
call npm install
popd
:haveoverlay

rem stop an old server on port 3000 so restarting after an update just works
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3000 " ^| findstr LISTENING') do taskkill /f /pid %%p >nul 2>&1

start "GM server" cmd /k "cd /d %~dp0 && node server.js"
timeout /t 2 /nobreak >nul
start "GM overlay" /d "%~dp0overlay" cmd /k "npm start"
start "" http://localhost:3000
echo Started. You can close this window.
timeout /t 5 >nul
exit /b 0

:nonode
echo Node.js was not found. Install it from https://nodejs.org and run start.bat again.
pause
exit /b 1
