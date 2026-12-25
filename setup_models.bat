@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo === Загрузка моделей нейро-TTS: OmniVoice (~3.3 ГБ) и Whisper (~1.6 ГБ), всего ~4.9 ГБ ===
echo Нужен интернет. Уже скачанные файлы будут пропущены.
echo.

if exist "runtime\python\python.exe" (
  "runtime\python\python.exe" tts\fetch.py k2-fsa/OmniVoice openai/whisper-large-v3-turbo --workers 24 --chunk 4
) else if exist "tts\ov.venv\Scripts\python.exe" (
  "tts\ov.venv\Scripts\python.exe" tts\fetch.py k2-fsa/OmniVoice openai/whisper-large-v3-turbo --workers 24 --chunk 4
) else (
  python tts\fetch.py k2-fsa/OmniVoice openai/whisper-large-v3-turbo --workers 24 --chunk 4
)
pause
