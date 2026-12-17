# -*- coding: utf-8 -*-
"""
Локальный TTS-сервис ЕГЭ-репетитора.

Держит Qwen3-TTS (1.7B Base, русский) на GPU и отдаёт WAV по HTTP.
- POST /tts  {"text": "...", "instruct": "...", "speed": 1.0, "voice": "ref|tsundere|sensei|..."}
  -> audio/wav (PCM 16-bit моно 24 кГц)
- GET  /health -> {"ok": true, "model": "...", "voices": [...], "device": "..."}
- POST /reload  -> перечитать personas/reference

Голос задаётся референс-клипом (клонирование голоса) + опционально инструкцией
(эмоция/манера) и скоростью. Голос клонируется из 3-секундного образца.

Запуск:
    tts\.venv\Scripts\python.exe tts\tts_service.py
Порт: TTS_PORT (по умолчанию 7788), хост: TTS_HOST (по умолчанию 127.0.0.1).
"""
import io
import json
import os
import sys
import time
import traceback
import wave
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
APP = HERE.parent
DATA = APP / "data" / "tts"
REFS = DATA / "voices"
CACHE = DATA / "cache"
for d in (DATA, REFS, CACHE):
    d.mkdir(parents=True, exist_ok=True)

PORT = int(os.environ.get("TTS_PORT", "7788"))
HOST = os.environ.get("TTS_HOST", "127.0.0.1")

# Модели. Qwen/Qwen3-TTS-12Hz-1.7B-Base: клонирование голоса + русский.
MODEL_ID = os.environ.get("TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
# Русский LoRA с расстановкой ударений (знак U+0301 после ударной гласной).
LORA_ID = os.environ.get("TTS_LORA", "siriusfreak/qwen3-tts-12hz-1.7b-ru-stress-cf")
USE_LORA = os.environ.get("TTS_LORA", "1") != "0"

# Локальные папки моделей (их наполняет tts/fetch.py) — чтобы не ходить в сеть.
LOCAL_MODELS = HERE / "models"


def local_dir(repo):
    """Локальная папка репозитория, если она скачана целиком."""
    d = LOCAL_MODELS / repo.replace("/", "__")
    return str(d) if (d / ".fetched").exists() else None

# Голоса: имя -> описание референс-клипа и инструкция для интонации.
# Референс-клипы подготавливаются один раз (tts\make_voices.py) из нейтральных
# русских фраз; сюда можно положить свои wav и указать их в base_voices.json.
VOICE_SPECS = {
    "narrator": {
        "label": "Тёплый женский (по умолчанию)",
        "instruct": "Тёплый, спокойный женский голос. Говорит по-русски чётко, дружелюбно, с лёгкой улыбкой. Естественная интонация репетитора.",
    },
    "tsundere": {
        "label": "Цундере",
        "instruct": "Молодой женский голос, немного капризный и ехидный. Говорит с гордыми нотками, иногда с лёгким раздражением и ворчанием, но в глубине добрая. Живая, эмоциональная речь.",
    },
    "sensei": {
        "label": "Сенсей",
        "instruct": "Строгий, уверенный мужской голос наставника. Говорит спокойно, веско, с достоинством, чётко и размеренно. Требовательный, но справедливый.",
    },
}


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def to_wav_bytes(samples, sr):
    """float32 [-1..1] -> PCM16 WAV bytes."""
    x = np.asarray(samples, dtype=np.float32)
    if x.ndim > 1:
        x = x.reshape(-1)
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak > 0.98:
        x = x * (0.98 / peak)
    pcm = (x * 32767.0).clip(-32768, 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def apply_rate(samples, rate):
    """Простое изменение скорости без сдвига тона: линейная передискретизация
    (при 1.0 ничего не делаем). Для 0.9-1.15 качество приемлемое; основной
    контроль темпа — в инструкции, чтобы голос не «плыл»."""
    if not rate or abs(rate - 1.0) < 0.01:
        return samples
    x = np.asarray(samples, dtype=np.float32).reshape(-1)
    n_out = max(1, int(round(len(x) / rate)))
    idx = np.linspace(0, len(x) - 1, n_out)
    return np.interp(idx, np.arange(len(x)), x).astype(np.float32)


class Engine:
    def __init__(self):
        self.model = None
        self.sr = 24000
        self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
        self.prompts = {}  # voice -> voice_clone_prompt

    def load(self):
        from qwen_tts import Qwen3TTSModel
        from peft import LoraConfig, inject_adapter_in_model, set_peft_model_state_dict
        from safetensors.torch import load_file

        t0 = time.time()
        src = local_dir(MODEL_ID) or MODEL_ID
        log(f"гружу {src} на {self.device}…")
        dtype = torch.bfloat16 if self.device.startswith("cuda") else torch.float32
        self.model = Qwen3TTSModel.from_pretrained(
            src,
            device_map=self.device,
            dtype=dtype,
        )
        log(f"базовая модель загружена за {time.time() - t0:.1f} с")

        if USE_LORA:
            try:
                t1 = time.time()
                lora_dir = local_dir(LORA_ID)
                if not lora_dir:
                    from huggingface_hub import snapshot_download
                    lora_dir = snapshot_download(
                        LORA_ID,
                        allow_patterns=["lora/*", "README.md", "config.json"],
                    )
                cfg = json.load(open(os.path.join(lora_dir, "lora", "adapter.json"), encoding="utf-8"))
                lcfg = LoraConfig(
                    r=cfg["r"],
                    lora_alpha=cfg["alpha"],
                    lora_dropout=0.0,
                    target_modules=cfg["target_modules"],
                )
                inject_adapter_in_model(lcfg, self.model.model.talker.model)
                self.model.model.eval()
                sd = load_file(os.path.join(lora_dir, "lora", "adapter.safetensors"))
                set_peft_model_state_dict(self.model.model.talker.model, sd)
                self.lora_checked = True
                # Важно: LoRA обучена читать ударения (U+0301 после гласной), поэтому
                # текст обязан приходить с проставленными ударениями (см. stress.py).
                log(f"русская LoRA (ударения) подключена за {time.time() - t1:.1f} с")
            except Exception as e:
                log(f"WARN: LoRA не подключена ({type(e).__name__}: {e}); работаю без неё")
                self.lora_checked = False

    def voice_ref(self, voice):
        """Возвращает (path, ref_text) референс-клипа голоса."""
        vdir = REFS / voice
        wav = vdir / "ref.wav"
        txt = vdir / "ref.txt"
        if not wav.exists() or not txt.exists():
            return None, None
        return str(wav), txt.read_text(encoding="utf-8").strip()

    def get_prompt(self, voice):
        if voice in self.prompts:
            return self.prompts[voice]
        wav, txt = self.voice_ref(voice)
        if not wav:
            return None
        prompt = self.model.create_voice_clone_prompt(ref_audio=wav, ref_text=txt)
        self.prompts[voice] = prompt
        return prompt

    def synthesize(self, text, voice="narrator", instruct=None, rate=1.0):
        spec = VOICE_SPECS.get(voice, VOICE_SPECS["narrator"])
        prompt = self.get_prompt(voice)
        if prompt is None:
            # нет референса — генерируем без клона только если есть CustomVoice-модель;
            # с Base без референса нельзя, поэтому громко сообщаем.
            raise RuntimeError(f"нет референс-клипа для голоса '{voice}' в {REFS / voice}")

        kwargs = dict(
            text=text,
            language="Russian",
            voice_clone_prompt=prompt,
            max_new_tokens=2048,
        )
        # Character/emotion is carried by the reference clip (Base model has no instruct).

        t0 = time.time()
        wavs, sr = self.model.generate_voice_clone(**kwargs)
        self.sr = int(sr)
        audio = wavs[0]
        if isinstance(audio, torch.Tensor):
            audio = audio.detach().float().cpu().numpy()
        else:
            audio = np.asarray(audio, dtype=np.float32)
        audio = apply_rate(audio, float(rate or 1.0))
        dur = len(audio) / self.sr
        log(f"синтез {len(text)} симв. -> {dur:.1f} с звука за {time.time() - t0:.1f} с (голос {voice})")
        return audio, self.sr


ENGINE = Engine()


def read_json(handler):
    n = int(handler.headers.get("Content-Length") or 0)
    raw = handler.rfile.read(n) if n else b"{}"
    return json.loads(raw.decode("utf-8"))


def main():
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    ENGINE.load()
    log(f"TTS-сервис слушает http://{HOST}:{PORT}")

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _send(self, code, body, ctype):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            if self.path.startswith("/health"):
                body = json.dumps({
                    "ok": True,
                    "model": MODEL_ID,
                    "lora": bool(getattr(ENGINE, "lora_checked", False)),
                    "device": ENGINE.device,
                    "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
                    "voices": {k: v["label"] for k, v in VOICE_SPECS.items()},
                }, ensure_ascii=False).encode("utf-8")
                return self._send(200, body, "application/json; charset=utf-8")
            return self._send(404, b'{"error":"not found"}', "application/json")

        def do_POST(self):
            try:
                if self.path.startswith("/reload"):
                    ENGINE.prompts.clear()
                    return self._send(200, b'{"ok":true}', "application/json")
                if self.path.startswith("/tts"):
                    p = read_json(self)
                    text = (p.get("text") or "").strip()
                    if not text:
                        return self._send(400, b'{"error":"no text"}', "application/json")
                    voice = p.get("voice") or "narrator"
                    instruct = p.get("instruct")
                    rate = float(p.get("speed") or 1.0)
                    audio, sr = ENGINE.synthesize(text[:2000], voice=voice, instruct=instruct, rate=rate)
                    return self._send(200, to_wav_bytes(audio, sr), "audio/wav")
                return self._send(404, b'{"error":"not found"}', "application/json")
            except Exception as e:
                tb = traceback.format_exc()
                log("ERROR " + tb[-1200:])
                body = json.dumps({"error": f"{type(e).__name__}: {e}"}, ensure_ascii=False).encode("utf-8")
                return self._send(500, body, "application/json; charset=utf-8")

    srv = ThreadingHTTPServer((HOST, PORT), H)
    srv.serve_forever()


if __name__ == "__main__":
    main()
