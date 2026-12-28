@echo off
chcp 65001 >nul
"%~dp0node.exe" "%~dp0app\bin\doc-sync.js" analysis-check %*
echo.
pause
