@echo off
title Firdavs AI - Local AI Gateway
echo Starting Firdavs AI Authenticated Local Gateway...
echo Make sure Ollama is installed and running on http://127.0.0.1:11434.
echo.
if "%FIRDAVS_GATEWAY_TOKEN%"=="" (
  echo Tip: Set FIRDAVS_GATEWAY_TOKEN before running to keep a fixed token across restarts.
)
node "%~dp0firdavs-local-gateway.mjs"
pause
