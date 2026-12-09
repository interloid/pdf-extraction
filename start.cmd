@echo off
rem Start backend + frontend on Windows. App: http://localhost:5173
cd /d "%~dp0"
node scripts\dev.mjs
