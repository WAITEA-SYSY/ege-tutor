# -*- coding: utf-8 -*-
"""
Готовит референс-клипы голосов для клонирования.

Голос создаётся моделью VoiceDesign по текстовому описанию — без записи
реального человека, поэтому он «ничей» (не клон и не смесь чужих голосов,
согласия ни от кого не требуется). Документированный путь «Voice Design then
Clone»: VoiceDesign рождает образец, OmniVoice его клонирует.

Результат: data/tts/voices/<id>/ref.wav + ref.txt (+ label.txt, instruct.txt)

Запуск (встроенные голоса narrator/tsundere/sensei, все или выборочно):
    tts\\.venv\\Scripts\\python.exe tts\\make_voices.py
    tts\\.venv\\Scripts\\python.exe tts\\make_voices.py tsundere

Новый синтетический голос по своему описанию:
    tts\\.venv\\Scripts\\python.exe tts\\make_voices.py --id synth \\
        --label "Синтетический · с характером" \\
        --instruct "A young female voice speaking Russian, teasing and lively..." \\
        --text "Хм! Не думай, что я это для тебя стараюсь, просто мне скучно." \\
        --seed 42

После этого применить без перезапуска:
    POST http://127.0.0.1:7777/api/tts/reload
"""
import argparse
import os
import random
import re
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

HERE = Path(__file__).resolve().parent
APP = HERE.parent
MODELS = HERE / "models"
OUT = APP / "data" / "tts" / "voices"
OUT.mkdir(parents=True, exist_ok=True)
TARGET_SR = 24000

DESIGN_REPO = os.environ.get("TTS_DESIGN", "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign")
DESIGN_DIR = MODELS / DESIGN_REPO.replace("/", "__")

VOICE_ID_RE = re.compile(r"^[a-z0-9_-]{2,32}$")

# Тексты-образцы: спокойная учебная речь, 2-3 предложения (~10-14 с).
TEXTS = {
    "narrator": (
        "Привет! Я твой репетитор по математике. Давай спокойно разберём это задание "
        "по шагам. Сначала посмотрим, что нам дано, а потом решим, с чего начать."
    ),
    "tsundere": (
        "Хм! Не думай, что я это для тебя делаю, просто мне скучно. Ну и что ты уставился? "
        "Давай уже, показывай, где застрял, я подскажу. Только не тормози, ладно?"
    ),
    "sensei": (
        "Сядь ровно и слушай внимательно. Сначала выписываем условие и область допустимых "
        "значений. Решение без обоснования — это не решение, запомни это."
    ),
}

# Описания голоса для VoiceDesign (английский — надёжнее для инструкций).
INSTRUCT = {
    "narrator": (
        "A warm, natural young adult female voice speaking Russian. Calm, friendly and clear, "
        "like a patient tutor. Gentle smile in the voice, natural breathing, moderate pace, "
        "no exaggeration. Studio quality, close microphone."
    ),
    "tsundere": (
        "A young female voice, around twenty, speaking Russian. Slightly bratty and teasing, "
        "proud, a bit annoyed but secretly caring. Lively and emotional, with small huffs and "
        "playful sarcasm, natural intonation, medium-high pitch, fast-ish pace."
    ),
    "sensei": (
        "A calm, deep adult male voice speaking Russian, like a strict but fair mentor. "
        "Measured, weighty, confident. Clear articulation, slow steady pace, low pitch, "
        "no emotion, quiet authority."
    ),
}


def trim_silence(x, sr, thresh=0.01, pad=0.12):
    """Обрезает тишину по краям (как add_voice.py)."""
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


def save_voice(vid, a, sr, text, label="", instruct=""):
    d = OUT / vid
    d.mkdir(parents=True, exist_ok=True)
    if int(sr) != TARGET_SR and a.size:
        n_out = max(1, int(round(a.size * float(TARGET_SR) / float(sr))))
        a = np.interp(np.linspace(0, a.size - 1, n_out), np.arange(a.size), a).astype(np.float32)
    a = trim_silence(np.asarray(a, dtype=np.float32).reshape(-1), TARGET_SR)
    peak = float(np.max(np.abs(a))) if a.size else 0.0
    if peak > 1e-4:
        a = a * (0.7079 / peak)  # пик ≈ -3 дБ
    sf.write(str(d / "ref.wav"), a, TARGET_SR, subtype="PCM_16")
    (d / "ref.txt").write_text(" ".join(text.split()), encoding="utf-8")
    if label:
        (d / "label.txt").write_text(label.strip(), encoding="utf-8")
    if instruct:
        (d / "instruct.txt").write_text(instruct.strip(), encoding="utf-8")
    return d, len(a) / TARGET_SR


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Синтетические голоса по описанию (Qwen3-TTS VoiceDesign)")
    ap.add_argument("voices", nargs="*", help="встроенные голоса: narrator, tsundere, sensei (по умолчанию все)")
    ap.add_argument("--id", dest="new_id", help="id нового синтетического голоса (латиница/цифры/_-)")
    ap.add_argument("--instruct", default="", help="описание голоса и манеры речи")
    ap.add_argument("--text", default="", help="текст-образец, который произнесёт голос (5–10 с речи)")
    ap.add_argument("--label", default="", help="подпись в списке голосов")
    ap.add_argument("--seed", type=int, default=None, help="зерно генерации (одинаковое зерно — один и тот же голос)")
    args = ap.parse_args()

    if args.new_id:
        vid = args.new_id.strip().lower()
        if not VOICE_ID_RE.match(vid):
            print("id должен быть из латиницы/цифр/_- (2–32 символа), например synth")
            return 1
        if not args.instruct.strip() or not args.text.strip():
            print("для нового голоса нужны --instruct (описание) и --text (образец речи)")
            return 1
        jobs = [(vid, args.text.strip(), args.instruct.strip(), args.label.strip() or vid)]
    else:
        ids = args.voices or list(TEXTS)
        bad = [v for v in ids if v not in TEXTS]
        if bad:
            print(f"неизвестный голос: {', '.join(bad)} (есть: {', '.join(TEXTS)}; для своего используй --id)")
            return 1
        jobs = [(v, TEXTS[v], INSTRUCT[v], "") for v in ids]

    if args.seed is not None:
        random.seed(args.seed)
        np.random.seed(args.seed)
        torch.manual_seed(args.seed)
        torch.cuda.manual_seed_all(args.seed)

    from qwen_tts import Qwen3TTSModel

    dev = "cuda:0" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if dev.startswith("cuda") else torch.float32

    print(f"гружу {DESIGN_REPO} из {DESIGN_DIR}", flush=True)
    t0 = time.time()
    # На Windows загрузка сразу на GPU (device_map="cuda:0") падает с access violation
    # в transformers 4.57 — грузим на CPU и переносим на карту.
    model = Qwen3TTSModel.from_pretrained(str(DESIGN_DIR), dtype=dtype)
    if dev.startswith("cuda"):
        model.model.to(dev)
        model.device = torch.device(dev)  # обёртка запоминает device при создании (cpu)
    print(f"загружено за {time.time() - t0:.1f} с", flush=True)

    for vid, text, ins, label in jobs:
        t0 = time.time()
        wavs, sr = model.generate_voice_design(text=text, language="Russian", instruct=ins)
        a = wavs[0]
        if isinstance(a, torch.Tensor):
            a = a.detach().float().cpu().numpy()
        a = np.asarray(a, dtype=np.float32).reshape(-1)
        d, dur = save_voice(vid, a, sr, text, label=label, instruct=ins)
        print(f"  {vid}: {dur:.1f} с за {time.time() - t0:.1f} с -> {d}", flush=True)
        if dur > 20:
            print("    [!] длиннее 20 с — клон будет медленным; сократи --text до 5–10 с речи", flush=True)

    print("готово. применить без перезапуска: POST http://127.0.0.1:7777/api/tts/reload", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
