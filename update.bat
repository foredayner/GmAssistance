@echo off
rem GM assistant: update in place. Drag the new zip onto this file, or leave it in Downloads.
rem The data folder, installed packages and local-env.bat are never touched.
if "%GM_UPD%"=="1" goto run
copy /y "%~f0" "%TEMP%\gm-upd.bat" >nul
set "GM_UPD=1"
set "GM_ROOT=%~dp0"
call "%TEMP%\gm-upd.bat" %*
set "GM_UPD="
exit /b

:run
setlocal
set "ROOT=%GM_ROOT%"
set "ZIP=%~1"
if not defined ZIP call :findzip
if not defined ZIP goto nozip
echo Updating from: %ZIP%
set "WORK=%TEMP%\gm-update-%RANDOM%"
powershell -NoProfile -Command "Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%WORK%' -Force"
if errorlevel 1 goto fail
set "SRC=%WORK%\gm-assistant"
if not exist "%SRC%\server.js" set "SRC=%WORK%"
if not exist "%SRC%\server.js" goto fail
robocopy "%SRC%" "%ROOT%." /E /XD data node_modules /XF local-env.bat config.json >nul
if errorlevel 8 goto fail
rmdir /s /q "%WORK%" >nul 2>&1
echo Done. Restarting...
call "%ROOT%start.bat"
exit /b 0

:findzip
for /f "delims=" %%f in ('dir /b /o-d "%USERPROFILE%\Downloads\gm-assistant*.zip" 2^>nul') do if not defined ZIP set "ZIP=%USERPROFILE%\Downloads\%%f"
exit /b

:nozip
echo No zip found. Drag the gm-assistant zip onto update.bat, or put it in Downloads.
pause
exit /b 1

:fail
echo Update failed. Your data and installed packages were not touched.
pause
exit /b 1
