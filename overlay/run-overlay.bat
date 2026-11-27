@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo First run: installing Electron, please wait 1-2 minutes...
  call npm install
)
call npm start
pause
