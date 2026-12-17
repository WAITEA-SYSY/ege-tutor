# -*- coding: utf-8 -*-
"""
Готовит референс-клипы голосов для клонирования.

Base-модель умеет только клонировать голос из образца, поэтому образцы
создаём моделью VoiceDesign по текстовому описанию (документированный путь
«Voice Design then Clone»), а потом Base+LoRA их клонирует.

Результат: data/tts/voices/<id>/ref.wav + ref.txt

Запуск:
    tts\\.venv\\Scripts\\python.exe tts\\make_voices.py
"""
import os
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

DESIGN_REPO = os.environ.get("TTS_DESIGN", "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign")
DESIGN_DIR = MODELS / DESIGN_REPO.replace("/", "__")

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


def main():
    from qwen_tts import Qwen3TTSModel

    only = sys.argv[1:] or list(TEXTS)
    dev = "cuda:0" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if dev.startswith("cuda") else torch.float32

    print(f"гружу {DESIGN_REPO} из {DESIGN_DIR}", flush=True)
    t0 = time.time()
    model = Qwen3TTSModel.from_pretrained(str(DESIGN_DIR), device_map=dev, dtype=dtype)
    print(f"загружено за {time.time()-t0:.1f} с", flush=True)

    for vid in only:
        text = TEXTS[vid]
        ins = INSTRUCT[vid]
        t0 = time.time()
        wavs, sr = model.generate_voice_design(text=text, language="Russian", instruct=ins)
        a = wavs[0]
        if isinstance(a, torch.Tensor):
            a = a.detach().float().cpu().numpy()
        a = np.asarray(a, dtype=np.float32).reshape(-1)
        d = OUT / vid
        d.mkdir(parents=True, exist_ok=True)
        sf.write(str(d / "ref.wav"), a, sr)
        (d / "ref.txt").write_text(text, encoding="utf-8")
        (d / "instruct.txt").write_text(ins, encoding="utf-8")
        print(f"  {vid}: {len(a)/sr:.1f} с за {time.time()-t0:.1f} с -> {d}", flush=True)

    print("готово", flush=True)


if __name__ == "__main__":
    main()
