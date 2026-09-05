@echo off
setlocal
title EditorLM private account-service setup
"C:\Program Files\nodejs\node.exe" "%~dp0account-service-setup.cjs" menu "%LOCALAPPDATA%\EditorLM\account-service\beta-20260905"
if errorlevel 1 echo Setup did not complete. No secret diagnostics are displayed.
pause
endlocal
