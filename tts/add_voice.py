# -*- coding: utf-8 -*-
"""
Делает голос-референс для клонирования из любого WAV: свой записанный голос или чужой образец.

Запуск:
    tts\\ov.venv\\Scripts\\python.exe tts\\add_voice.py --id myvoice --wav my.wav --text "Точный текст записи" --label "Мой голос"

Что делает:
  * читает WAV (или FLAC/OGG/MP3, если поддерживает soundfile),
  * сводит в моно и приводит к 24 кГц,
  * обрезает тишину по краям, выравнивает громкость (пик -3 дБ),
  * пишет data/tts/voices/<id>/ref.wav, ref.txt и label.txt.

После этого голос сам появится в списке: TTS перечитает голоса по
POST http://127.0.0.1:7788/reload (или POST /api/tts/reload через сервер приложения)
либо при следующем запуске.

Требования к записи: 3–10 секунд чистой речи, без музыки и эха, один диктор,
текст ref.txt должен СОВПАДАТЬ с тем, что сказано (до знаков препинания).
"""
import argparse
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
APP = HERE.parent
OUT = APP / "data" / "tts" / "voices"
TARGET_SR = 24000

VOICE_ID_RE = re.compile(r"^[a-z0-9_-]{2,32}$")


def resample_linear(x, sr_in, sr_out):
    if int(sr_in) == int(sr_out) or x.size == 0:
        return x
    n_out = max(1, int(round(x.size * float(sr_out) / float(sr_in))))
    idx = np.linspace(0, x.size - 1, n_out)
    return np.interp(idx, np.arange(x.size), x).astype(np.float32)


def trim_silence(x, sr, thresh=0.01, pad=0.12):
    """Обрезает тишину в начале и конце, оставляя небольшой запас."""
    if x.size == 0:
        return x
    win = max(1, int(sr * 0.02))
    n = x.size // win
    if n == 0:
        return x
    rms = np.sqrt((x[: n * win].reshape(n, win) ** 2).mean(axis=1))
    loud = np.where(rms > thresh)[0]
    if loud.size == 0:
        return x
    a = max(0, int((loud[0] * win) - pad * sr))
    b = min(x.size, int(((loud[-1] + 1) * win) + pad * sr))
    return x[a:b]


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")   # чтобы русский текст не ломался в перенаправленном выводе
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Сделать голос-референс из WAV")
    ap.add_argument("--id", required=True, help="id голоса (латиница, цифры, _ и -), например myvoice")
    ap.add_argument("--wav", required=True, help="файл с записью голоса (wav/flac/ogg)")
    ap.add_argument("--text", default="", help="точный текст записи (для ref.txt)")
    ap.add_argument("--text-file", default="", help="то же самое, но из файла .txt (удобнее, чем длинная строка в кавычках)")
    ap.add_argument("--label", default="", help="подпись в списке голосов (по умолчанию — id)")
    ap.add_argument("--start", type=float, default=0.0, help="с какой секунды брать фрагмент")
    ap.add_argument("--dur", type=float, default=0.0, help="сколько секунд взять (0 — до конца)")
    args = ap.parse_args()

    if not args.text and not args.text_file:
        print("нужен текст записи: --text \"...\" или --text-file myvoice.txt")
        return 1
    if args.text_file:
        tf = Path(args.text_file)
        if not tf.exists():
            print(f"нет файла с текстом: {tf}")
            return 1
        raw = tf.read_text(encoding="utf-8-sig")
        # строки-комментарии (# …) в файле допустимы — они не часть произнесённого текста
        args.text = "\n".join(l for l in raw.splitlines() if not l.lstrip().startswith("#"))

    vid = args.id.strip().lower()
    if not VOICE_ID_RE.match(vid):
        print("id должен быть из латиницы/цифр/_- (2–32 символа), например myvoice")
        return 1
    src = Path(args.wav)
    if not src.exists():
        print(f"нет файла: {src}")
        return 1

    # m4a/mp3/aac/opus: конвертируем через ffmpeg из imageio-ffmpeg (если установлен)
    if src.suffix.lower() not in (".wav", ".flac", ".ogg"):
        try:
            import imageio_ffmpeg
            import subprocess
            import tempfile

            ff = imageio_ffmpeg.get_ffmpeg_exe()
            tmp = Path(tempfile.gettempdir()) / f"voice_{vid}.wav"
            subprocess.run(
                [ff, "-y", "-loglevel", "error", "-i", str(src), "-ac", "1", "-ar", str(TARGET_SR), "-c:a", "pcm_s16le", str(tmp)],
                check=True,
            )
            print(f"сконвертировал {src.name} -> wav через ffmpeg")
            src = tmp
        except Exception as e:
            print(f"не смог прочитать {src.suffix}: {e}")
            print("пересохрани запись в WAV или поставь: uv pip install imageio-ffmpeg")
            return 1

    text = " ".join(args.text.split())
    if len(text) < 10:
        print("текст слишком короткий — укажи полную фразу, которая звучит в записи")
        return 1

    data, sr = sf.read(str(src), dtype="float32", always_2d=True)
    x = data.mean(axis=1)  # моно
    if args.start > 0:
        x = x[int(args.start * sr):]
    if args.dur > 0:
        x = x[: int(args.dur * sr)]
    if x.size == 0:
        print("пустой фрагмент — проверь --start/--dur")
        return 1

    x = resample_linear(x, sr, TARGET_SR)
    x = trim_silence(x, TARGET_SR)
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak < 1e-4:
        print("в записи тишина — проверь файл")
        return 1
    x = x * (0.7079 / peak)  # пик ≈ -3 дБ
    dur = x.size / TARGET_SR

    d = OUT / vid
    d.mkdir(parents=True, exist_ok=True)
    sf.write(str(d / "ref.wav"), x, TARGET_SR, subtype="PCM_16")
    (d / "ref.txt").write_text(text, encoding="utf-8")
    (d / "label.txt").write_text((args.label or vid).strip(), encoding="utf-8")

    print(f"готово: {d}")
    print(f"  длительность: {dur:.1f} с  (лучше 3–10 с)")
    print(f"  текст: {text[:80]}{'…' if len(text) > 80 else ''}")
    if dur < 2.0:
        print("  [!] короче 2 с — клон может быть нестабильным")
    if dur > 20.0:
        print("  [!] длиннее 20 с — генерация станет в разы медленнее (RTF 10+).")
        print("      Возьми один фрагмент 5–10 с (--start/--dur) или отдельную запись — не склеивай реплики.")
    print("  чтобы применить без перезапуска: POST http://127.0.0.1:7788/reload (или /api/tts/reload)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
