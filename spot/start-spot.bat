@echo off
cd /d "%~dp0"
echo Starting Spot offline classroom server...
start "" http://localhost:3000
node server.js
pause
