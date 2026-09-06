@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Clean-Install-Test.ps1"
if errorlevel 1 pause
