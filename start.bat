@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 交通路線動畫

set "PORT=8000"
set "URL=http://localhost:%PORT%"

where python >nul 2>nul
if %errorlevel%==0 (
    set "PYCMD=python"
    goto :start
)

where py >nul 2>nul
if %errorlevel%==0 (
    set "PYCMD=py -3"
    goto :start
)

echo 找不到 Python 請先安裝 Python 3 https://www.python.org/downloads/
echo 安裝時請勾選 Add python.exe to PATH
pause
exit /b 1

:start
echo 啟動交通路線動畫 %URL%
echo 停止伺服器請在此視窗按 Ctrl+C
echo.

rem Open the browser after a short delay so the server is ready first.
start "" /min cmd /c "timeout /t 2 /nobreak >nul && start %URL%"

%PYCMD% -m http.server %PORT%

echo.
echo 伺服器已停止
pause
endlocal
