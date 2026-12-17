@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo === Установка локального нейро-TTS (один раз, ~4 ГБ) ===
echo Нужен интернет. Займёт 10-30 минут в зависимости от скорости.

where uv >nul 2>nul
if errorlevel 1 (
  echo [!] Не найден uv. Установи:  pip install uv
  pause
  exit /b 1
)

if not exist "tts\.venv\Scripts\python.exe" (
  echo [1/4] создаю окружение Python 3.13 ...
  uv venv tts\.venv --python 3.13 || goto :fail
)

echo [2/4] ставлю torch с CUDA ...
uv pip install --python tts\.venv\Scripts\python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cu130 || goto :fail

echo [3/4] ставлю qwen-tts и peft ...
uv pip install --python tts\.venv\Scripts\python.exe qwen-tts peft hf_xet || goto :fail

echo [4/4] качаю модель и русскую LoRA ...
tts\.venv\Scripts\python.exe tts\fetch.py --workers 32 --chunk 4 --skip "meter/,scripts/,eval/" || goto :fail

echo.
echo Готово. Теперь запускай start.bat
pause
exit /b 0

:fail
echo.
echo [!] Что-то пошло не так. Смотри сообщение выше.
pause
exit /b 1
