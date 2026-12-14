@echo off
rem Start the Sound Cutter AI server. Add --model stable-audio or --model test to switch models.
cd /d "%~dp0"
if exist .venv\Scripts\activate.bat call .venv\Scripts\activate.bat
python server.py %*
pause
