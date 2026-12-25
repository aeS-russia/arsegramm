@echo off
chcp 65001 >nul
setlocal
title Arsegramm Server

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не установлен.
  echo Установите Node.js 20 или новее: https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\ws\package.json" (
  echo [..] Устанавливаю зависимости Arsegramm...
  call npm install
  if errorlevel 1 (
    echo [ОШИБКА] Не удалось установить зависимости.
    pause
    exit /b 1
  )
)

echo.
echo [..] Запускаю сервер Arsegramm...
echo [..] Не закрывайте это окно, пока сервер используется.
echo.
call npm start
if errorlevel 1 (
  echo.
  echo [ОШИБКА] Сервер завершился с ошибкой.
  pause
)
