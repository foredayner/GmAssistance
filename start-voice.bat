@echo off
rem GM assistant: Discord voice bot (speech to text). (ASCII only on purpose)
cd /d "%~dp0"
if exist local-env.bat call local-env.bat

where node >nul 2>&1
if errorlevel 1 goto nonode

if exist voice-bot\config.json goto haveconfig
copy voice-bot\config.sample.json voice-bot\config.json >nul
echo Created voice-bot\config.json. Fill in guildId, users, etc. then run this file again.
notepad voice-bot\config.json
pause
exit /b 1
:haveconfig

if defined DISCORD_TOKEN goto havetoken
echo DISCORD_TOKEN is not set. Add this line to local-env.bat:  set DISCORD_TOKEN=your-bot-token
pause
exit /b 1
:havetoken

if exist voice-bot\node_modules goto havemods
echo [first run] Installing voice bot packages...
pushd voice-bot
call npm install
popd
:havemods

rem optional: start the local whisper.cpp server if WHISPER_SERVER_EXE and WHISPER_MODEL are set in local-env.bat
if not defined WHISPER_SERVER_EXE goto nowhisper
if not defined WHISPER_MODEL goto nowhisper
start "whisper server" cmd /k ""%WHISPER_SERVER_EXE%" -m "%WHISPER_MODEL%" -l ko --port 8080"
timeout /t 5 /nobreak >nul
:nowhisper

start "GM voice bot" /d "%~dp0voice-bot" cmd /k "node bot.js"
echo Started. Use /gm-join in Discord. You can close this window.
timeout /t 5 >nul
exit /b 0

:nonode
echo Node.js was not found. Install it from https://nodejs.org and run again.
pause
exit /b 1
