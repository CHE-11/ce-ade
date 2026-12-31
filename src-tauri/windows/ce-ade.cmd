@echo off
if "%~1"=="daemon" goto daemon
start "" "%~dp0..\ce-ade.exe" %*
exit /b %errorlevel%

:daemon
rem A batch file waits for a GUI executable, so the shell receives output and exit codes.
"%~dp0..\ce-ade.exe" %*
exit /b %errorlevel%
