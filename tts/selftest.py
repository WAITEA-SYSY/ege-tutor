# -*- coding: utf-8 -*-
"""Быстрая проверка TTS-сервиса: шлёт фразу на /tts и сохраняет WAV.

Запуск (сервис уже поднят):
    tts\\.venv\\Scripts\\python.exe tts\\selftest.py [голос] [фраза]
"""
import json
import sys
import time
import urllib.request

URL = "http://127.0.0.1:7788"
voice = sys.argv[1] if len(sys.argv) > 1 else "narrator"
text = sys.argv[2] if len(sys.argv) > 2 else "Привет! Это проверка голоса. Один плюс один равно двум."

t0 = time.time()
req = urllib.request.Request(
    f"{URL}/tts",
    data=json.dumps({"text": text, "voice": voice}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
try:
    r = urllib.request.urlopen(req, timeout=180)
    wav = r.read()
    out = f"tts_test_{voice}.wav"
    open(out, "wb").write(wav)
    print(f"OK: {len(wav)} байт за {time.time()-t0:.1f} с -> {out}")
except Exception as e:
    body = getattr(e, "read", lambda: b"")()
    print("FAIL:", type(e).__name__, e, body[:300])
    sys.exit(1)
