@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "SYS=%SystemRoot%\System32"
if not exist server.js goto missing

rem Node.js and cloudflared come from their makers, once, into "runtime"; only a file with the published SHA-256 is used. start.sh does the same for Mac and Linux: keep the versions alike
set "NODE_VER=26.15.1"
set "NODE_SUM=d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e"
set "CF_VER=2026.12.2"
set "CF_SUM=6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"
set "NODE=runtime\node-%NODE_VER%\node.exe"
set "CLOUDFLARED=%CD%\runtime\cloudflared-%CF_VER%.exe"

if exist "%NODE%" goto havenode
set "NAME=node-v%NODE_VER%-win-x64"
call :fetch "https://nodejs.org/dist/v%NODE_VER%/%NAME%.zip" %NODE_SUM%
if errorlevel 1 goto failed
"%SYS%\tar.exe" -xf runtime\part\file -C runtime\part "%NAME%/node.exe" "%NAME%/LICENSE"
if errorlevel 1 goto failed
"runtime\part\%NAME%\node.exe" -v >nul 2>&1
if errorlevel 1 goto cannot
move "runtime\part\%NAME%" "runtime\node-%NODE_VER%" >nul
if errorlevel 1 goto failed
:havenode

if exist "%CLOUDFLARED%" goto havecf
call :fetch "https://github.com/cloudflare/cloudflared/releases/download/%CF_VER%/cloudflared-windows-amd64.exe" %CF_SUM%
if errorlevel 1 goto failed
move runtime\part\file "%CLOUDFLARED%" >nul
if errorlevel 1 goto failed
:havecf

if exist runtime\part rd /s /q runtime\part
set OPEN=1
"%NODE%" update.js
"%NODE%" server.js
pause
exit /b

:fetch
if exist runtime\part rd /s /q runtime\part
md runtime\part
if errorlevel 1 exit /b 1
echo Downloading: %~1
"%SYS%\curl.exe" -fL --proto =https --proto-redir =https --connect-timeout 20 --progress-bar -o runtime\part\file "%~1"
if errorlevel 1 exit /b 1
"%SYS%\certutil.exe" -hashfile runtime\part\file SHA256 | "%SYS%\findstr.exe" /i /x "%~2" >nul
if errorlevel 1 echo The file does not match the published SHA-256. It is not used.
if errorlevel 1 exit /b 1
exit /b 0

:missing
echo.
echo server.js is not here.
goto stuck

:cannot
echo.
echo This Node.js does not run on this PC.
goto stuck

:failed
echo.
echo Could not get what is needed.

:stuck
if exist runtime\part rd /s /q runtime\part
echo.
"%SYS%\findstr.exe" /b /c:"* " < "%~f0"
echo.
pause
exit /b 1

rem What follows is shown by findstr and never read as commands: cmd can lose its place among Japanese letters in a UTF-8 file, so there are none above
* 始められませんでした。次を確かめて、もう一度開いてください。
* zipは「すべて展開」してから開く
* インターネットにつながっている
* ディスクの空きが300MB以上ある
* Windows 10か11の64ビット版
