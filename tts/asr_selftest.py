# -*- coding: utf-8 -*-
"""Сквозной тест: TTS -> WAV -> ASR -> текст."""
import io
import json
import sys
import time
import urllib.request
import wave

BASE = "http://127.0.0.1:7788"
PHRASE = "Привет! Давай разберём задание восемнадцать. Найди площадь треугольника."


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


def post_json(path, obj, timeout=180):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        BASE + path, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get("Content-Type", "")


def post_audio(path, wav_bytes, timeout=180):
    req = urllib.request.Request(
        BASE + path, data=wav_bytes, headers={"Content-Type": "audio/wav"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def wav_info(b):
    with wave.open(io.BytesIO(b), "rb") as w:
        return w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()


def main():
    deadline = time.time() + 180
    while time.time() < deadline:
        try:
            h = get("/health")
            break
        except Exception:
            time.sleep(3)
    else:
        print("сервис не поднялся")
        return 1

    print("health:", json.dumps(h, ensure_ascii=False)[:400])
    if not h.get("asr", {}).get("ok"):
        print("ASR НЕ готов:", h.get("asr"))
        return 1

    t0 = time.time()
    wav, ctype = post_json("/tts", {"text": PHRASE, "voice": "narrator", "speed": 1.0})
    sr, ch, sw, n = wav_info(wav)
    print(f"TTS: {len(wav)} байт, {n / sr:.2f} с, {sr} Гц/{ch} кан/{sw * 8} бит, за {time.time() - t0:.2f} с")

    t1 = time.time()
    j = post_audio("/asr", wav)
    print(f"ASR за {time.time() - t1:.2f} с: {j.get('text')!r}")
    print("ожидалось ~:", PHRASE)

    # короткий шумовой клип: ASR не должен падать
    import struct

    noise = b"".join(struct.pack("<h", 0) for _ in range(16000 // 2))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(noise)
    j2 = post_audio("/asr", buf.getvalue())
    print(f"тишина: {j2.get('text')!r} (должно быть пусто)")
    return 0


if __name__ == "__main__":
    sys.exit(main())