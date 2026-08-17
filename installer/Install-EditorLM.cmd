@echo off
setlocal

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-EditorLM.ps1"
set "INSTALL_EXIT_CODE=%ERRORLEVEL%"

if not "%INSTALL_EXIT_CODE%"=="0" (
  echo.
  echo EditorLM installation did not complete. Read the message above and try again.
  pause
)

exit /b %INSTALL_EXIT_CODE%
