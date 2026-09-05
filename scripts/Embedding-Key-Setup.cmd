@echo off
setlocal
title EditorLM private embedding-key setup
"C:\Program Files\nodejs\node.exe" "%~dp0embedding-key-setup.cjs" menu "%LOCALAPPDATA%\EditorLM\embedding-security\beta-20260905"
if errorlevel 1 echo Setup did not complete. No secret diagnostics are displayed.
pause
endlocal
