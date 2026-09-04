@echo off
setlocal
title EditorLM signing-key backup
echo This creates a password-encrypted backup in your Dropbox folder.
echo Enter the password in this command window, never in chat.
echo Typed characters will not be displayed.
echo.
"C:\Program Files\nodejs\node.exe" "%~dp0backup-signing-key.cjs" "%LOCALAPPDATA%\EditorLM\release-signing\capabilities-2026-09-04\signing-key.dpapi.json" "%USERPROFILE%\Markman Dropbox\Gilad Markman\EditorLM Backups\Signing Keys\editorlm-capabilities-20260904.backup.json" --console
if errorlevel 1 (
  echo Backup was not completed. Existing files are never overwritten.
) else (
  echo Backup created and local recovery verified. Check Dropbox sync separately.
)
pause
endlocal
