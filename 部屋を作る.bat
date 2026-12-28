@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist app\server.js cd app
if not exist node.exe goto missing
if not exist server.js goto missing
set OPEN=1
if exist update.js node.exe update.js
node.exe server.js
pause
exit /b
:missing
echo.
echo  必要なプログラムが見つかりません。
echo.
echo  ・zipの中から直接開いているときは、zipを右クリックして「すべて展開」してから開いてください。
echo  ・「Code」からダウンロードしたものでは動きません。次の場所からzipを取ってください。
echo    https://github.com/yubi-fc/nora-server/releases
echo.
pause
