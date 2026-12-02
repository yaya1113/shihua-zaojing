@echo off
cd /d "%~dp0"
title 拾花造境 AI 生图代理
where node >nul 2>nul
if errorlevel 1 goto nonode
echo.
echo   拾花造境 · AI 生图代理
echo   ------------------------------------------------
echo   浏览器会自动打开：凭据就绪开落地页，缺凭据开配置向导。
echo   本窗口保持开着，关了代理就停。
echo.
node ai-proxy.js
echo.
echo   代理已退出。按任意键关闭窗口。
pause >nul
exit /b 0
:nonode
echo.
echo   [错误] 没有找到 Node.js，请先安装 Node.js 18 及以上版本。
echo.
pause
exit /b 1