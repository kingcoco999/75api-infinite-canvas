@echo off
setlocal
pushd "%~dp0"
set "RUNTIME=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node"
if exist "%RUNTIME%\node_modules\pnpm\bin\pnpm.cjs" (
    set "PATH=%RUNTIME%\bin;%PATH%"
    "%RUNTIME%\bin\node.exe" "%RUNTIME%\node_modules\pnpm\bin\pnpm.cjs" %*
) else (
    call pnpm %*
)
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
