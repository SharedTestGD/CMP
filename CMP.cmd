@echo off
rem Runs CMP from its source code (for developers).
rem To just use CMP, download the Windows zip from the Releases page and run CMP.exe.
set "ELECTRON=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON%" goto notbuilt
start "" "%ELECTRON%" "%~dp0."
exit /b 0

:notbuilt
echo.
echo   This folder is CMP's source code, not the app.
echo.
echo   To use CMP:
echo     1. Go to https://github.com/SharedTestGD/CMP/releases/latest
echo     2. Download the file ending in -windows-x64.zip
echo     3. Unzip it and run CMP.exe
echo.
echo   Opening that page in your browser now...
echo.
echo   Developers: install Node.js, run "npm install" in this folder, then run CMP.cmd again.
echo.
start "" "https://github.com/SharedTestGD/CMP/releases/latest"
pause
exit /b 1
