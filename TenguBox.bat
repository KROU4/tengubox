@echo off
setlocal
python.exe "%~dp0tengubox.py" gui
if errorlevel 1 pause
