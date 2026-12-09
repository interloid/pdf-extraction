@echo off
rem One-time setup on Windows (double-click or run from a terminal).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 20+ is required: https://nodejs.org/ & pause & exit /b 1)
node scripts\setup.mjs
if errorlevel 1 (pause & exit /b 1)
pause
