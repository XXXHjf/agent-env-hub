@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\server\cli.js" (
  echo [AgentEnv Hub] Building production bundle...
  call npm run build
)
node dist\server\cli.js %*
