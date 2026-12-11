@echo off
rem Installs the Work Timer panel for Premiere Pro and After Effects (Window > Extensions > Work Timer).
rem Copies the "panel" folder next to this file into Adobe's extensions folder for your Windows user.
setlocal
set "SRC=%~dp0panel"
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.fsg.worktimer"
if not exist "%SRC%\CSXS\manifest.xml" (
  echo The "panel" folder is missing. Unzip the whole download first, then run Install.cmd again.
  pause
  exit /b 1
)
rem An older copy is replaced. A link (junction) is removed on its own, never followed.
if exist "%DEST%" rmdir "%DEST%" 2>nul
if exist "%DEST%" rmdir /s /q "%DEST%"
xcopy "%SRC%" "%DEST%\" /e /i /q /y >nul || (echo Couldn't copy the panel. & pause & exit /b 1)
rem Adobe only loads panels from its own store unless this is on (one switch per CEP version).
for /l %%v in (9,1,16) do reg add "HKCU\Software\Adobe\CSXS.%%v" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
echo.
echo Installed. Restart Premiere, then open Window ^> Extensions ^> Work Timer.
echo The panel shows the Work Timer app's numbers, so install and run the app too.
echo.
pause
