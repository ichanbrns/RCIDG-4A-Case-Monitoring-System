@echo off
setlocal
title Case Monitoring System - Close this window to stop
cd /d "%~dp0" || goto failed
echo Starting Case Monitoring System. Keep this window open while using the system.
node scripts\launch-local.js %1
if not errorlevel 1 exit /b 0
:failed
echo Unable to launch. Check the error above.
pause
exit /b 1
