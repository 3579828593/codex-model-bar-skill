@echo off
rem Weekly patrol for uncensored-hub lanes (writes to logs\patrol.log / patrol-report.json)
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" "%~dp0patrol.mjs" >> "%~dp0logs\patrol.log" 2>&1
