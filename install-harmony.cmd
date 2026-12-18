@echo off
setlocal
cd /d "%~dp0"
if not defined DEVECO_SDK_HOME if exist "%ProgramFiles%\Huawei\DevEco Studio\sdk\default" set "DEVECO_SDK_HOME=%ProgramFiles%\Huawei\DevEco Studio\sdk"
if exist "%DEVECO_SDK_HOME%\..\jbr\bin\java.exe" set "PATH=%DEVECO_SDK_HOME%\..\jbr\bin;%PATH%"
set "HAP=%~f1"
if not defined HAP (
  echo Drag a WavePilot HAP onto this file.
  pause
  exit /b 1
)
set "PYTHONUTF8=1"
if defined WAVE_SIGN_DIR (
  python scripts\ci\install_device.py "%HAP%" --sign "%WAVE_SIGN_DIR%"
) else (
  python scripts\ci\install_device.py "%HAP%"
)
if errorlevel 1 (
  echo Installation did not complete.
  pause
  exit /b 1
)
pause
