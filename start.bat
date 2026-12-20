@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo === ЕГЭ-репетитор ===

rem 1) локальный нейро-TTS OmniVoice (GPU) в отдельном окне
if not exist "tts\ov.venv\Scripts\python.exe" (
  echo [!] Нет окружения tts\ov.venv — запусти сначала setup_omni.bat
) else (
  echo [1/2] поднимаю OmniVoice на порту 7788 ...
  start "EGE TTS" cmd /c "chcp 65001 >nul && tts\ov.venv\Scripts\python.exe -u -W ignore tts\ov_service.py"
)

rem 2) веб-сервер репетитора
echo [2/2] поднимаю веб-сервер на порту 7777 ...
timeout /t 3 /nobreak >nul
start "" http://127.0.0.1:7777
if exist "%~dp0node.exe" (
  "%~dp0node.exe" server.mjs
) else (
  node server.mjs
)

endlocal
