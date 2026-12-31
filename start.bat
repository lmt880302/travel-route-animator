@echo off
setlocal
cd /d "%~dp0"
title Travel Route Animator
set "PORT=8000"
set "URL=http://localhost:%PORT%"
where python >nul 2>nul
if not errorlevel 1 (
    set "PYCMD=python"
    goto :start
)
where py >nul 2>nul
if not errorlevel 1 (
    set "PYCMD=py -3"
    goto :start
)
echo Python not found. Please install Python 3:
echo https://www.python.org/downloads/
echo During install, check "Add python.exe to PATH".
pause
exit /b 1
:start
echo Starting Travel Route Animator at %URL%
echo Press Ctrl+C in this window to stop the server.
echo.
rem Open the browser after a short delay so the server is ready first.
start "" /min cmd /c "timeout /t 2 /nobreak >nul && start %URL%"
%PYCMD% -m http.server %PORT%
echo.
echo Server stopped.
pause
endlocal
