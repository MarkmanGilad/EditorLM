@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Clean-Test.ps1" -SkipAccountReset
pause
