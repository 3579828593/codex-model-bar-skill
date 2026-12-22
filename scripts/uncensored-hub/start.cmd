@echo off
rem uncensored-hub launcher (127.0.0.1:3010). Survives shell exit via cmd /c start.
cd /d "%~dp0"
if not exist "%~dp0logs" mkdir "%~dp0logs"
start "" /min cmd /c ""C:\Program Files\nodejs\node.exe" "%~dp0server.js" >> "%~dp0logs\hub.log" 2>&1"
