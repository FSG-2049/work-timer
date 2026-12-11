@echo off
rem Removes the Work Timer panel. Your times and splits (Documents\work-timer) are not touched.
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.fsg.worktimer"
if not exist "%DEST%" (
  echo The panel isn't installed.
  pause
  exit /b 0
)
if exist "%DEST%" rmdir "%DEST%" 2>nul
if exist "%DEST%" rmdir /s /q "%DEST%"
echo Removed. Restart Premiere.
pause
