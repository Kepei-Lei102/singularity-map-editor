@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node -e "process.exit(parseInt(process.versions.node)>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo 需要 Node.js 20 以上。到 https://nodejs.org 装 LTS 版，再双击一次。
  pause
  exit /b 1
)
node online.cjs --html "奇点之后地图编辑器.html" --assets .
if errorlevel 1 pause
exit /b 0
