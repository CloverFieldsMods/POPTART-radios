@echo off
setlocal
cd /d "%~dp0"
echo ============================================
echo   POP Studio - Windows .EXE Builder
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)

if not exist node_modules\.bin\electron-builder.cmd (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
) else if not exist node_modules\jimp (
  echo Installing missing desktop build dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo Building POP Studio desktop bundle and Windows .EXE...
call npm run build:exe
if errorlevel 1 (
  echo [ERROR] EXE build failed.
  pause
  exit /b 1
)

echo.
echo Done! Your .EXE installers are ready in the "release" folder:
dir /b release\*.exe
echo.
pause
