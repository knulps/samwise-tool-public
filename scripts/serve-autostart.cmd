@echo off
rem Wrapper run by the Task Scheduler task "samwise serve" (see register-autostart.ps1).
rem Rules: logging is optional (the server starts even if the log cannot be opened);
rem "the log can be opened" is decided by actually opening the file once, never by folder existence;
rem paths are derived, never hard-coded (repo = parent of this file, node = PATH, home = SAMWISE_HOME);
rem no retry here and none in the task (conhost --headless reports exit code 0 whatever happens).
rem Extra arguments are passed to "samwise serve" (e.g. --port 4399 for a test run).
setlocal

cd /d "%~dp0.." || exit /b 1

set "NODE=node"
where node >nul 2>&1 || set "NODE=%ProgramFiles%\nodejs\node.exe"

set "HOME_DIR=%SAMWISE_HOME%"
if "%HOME_DIR%"=="" set "HOME_DIR=%USERPROFILE%\samwise"
if not exist "%HOME_DIR%\" mkdir "%HOME_DIR%" >nul 2>&1
set "LOG=%HOME_DIR%\serve.log"

rem Probe the log file. cmd skips a command whose redirect cannot be opened (missing folder,
rem read-only, locked by a running server, path is a directory) and leaves errorlevel untouched,
rem so preset errorlevel to 1 with (call); a successful empty append resets it to 0.
(call)
(type nul >> "%LOG%") 2>nul
if errorlevel 1 (
  "%NODE%" bin\samwise.mjs serve %*
) else (
  "%NODE%" bin\samwise.mjs serve %* >> "%LOG%" 2>&1
)
