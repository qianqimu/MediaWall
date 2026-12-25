@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting MediaWall...
where node >nul 2>nul
if %errorlevel%==0 (
  node server.js
) else (
  "C:\Users\zhang\.workbuddy\binaries\node\versions\22.22.2-2\node.exe" server.js
)
pause
