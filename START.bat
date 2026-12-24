@echo off
chcp 65001 >nul
setlocal EnableExtensions
title Arsegramm

if exist "%~dp0Arsegramm.exe" (
  echo [..] Запускаю Arsegramm.exe...
  start "" "%~dp0Arsegramm.exe"
  exit /b 0
)

echo [..] Arsegramm.exe не найден рядом — запускаю сервер через Node.js...
call "%~dp0scripts\START.bat"
exit /b %errorlevel%
