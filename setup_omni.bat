@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo === Установка нейро-TTS OmniVoice + распознавания Whisper (один раз, ~4.9 ГБ) ===
echo Нужен интернет. Займёт 5-20 минут в зависимости от скорости.

where uv >nul 2>nul
if errorlevel 1 (
  echo [!] Не найден uv. Установи:  pip install uv
  pause
  exit /b 1
)

if not exist "tts\ov.venv\Scripts\python.exe" (
  echo [1/5] создаю окружение Python 3.13 ...
  uv venv tts\ov.venv --python 3.13 || goto :fail
)

echo [2/5] ставлю torch с CUDA ...
uv pip install --python tts\ov.venv\Scripts\python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cu130 || goto :fail

echo [3/5] ставлю omnivoice и ffmpeg для m4a-записей голоса ...
uv pip install --python tts\ov.venv\Scripts\python.exe omnivoice imageio-ffmpeg || goto :fail

echo [4/5] качаю модель OmniVoice (~3.3 ГБ) ...
if exist "tts\.venv\Scripts\python.exe" (
  tts\.venv\Scripts\python.exe tts\fetch.py k2-fsa/OmniVoice --workers 24 --chunk 4 || goto :fail
) else (
  tts\ov.venv\Scripts\python.exe tts\fetch.py k2-fsa/OmniVoice --workers 24 --chunk 4 || goto :fail
)

echo [5/5] качаю Whisper для режима диалога (~1.6 ГБ) ...
if exist "tts\.venv\Scripts\python.exe" (
  tts\.venv\Scripts\python.exe tts\fetch.py openai/whisper-large-v3-turbo --workers 24 --chunk 4 || goto :fail
) else (
  tts\ov.venv\Scripts\python.exe tts\fetch.py openai/whisper-large-v3-turbo --workers 24 --chunk 4 || goto :fail
)

echo.
echo Готово. Теперь запускай start.bat или ярлык «ЕГЭ-репетитор»
pause
exit /b 0

:fail
echo.
echo [!] Что-то пошло не так. Смотри сообщение выше.
pause
exit /b 1