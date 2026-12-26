# -*- coding: utf-8 -*-
"""
TTS-сервис OmniVoice (k2-fsa/OmniVoice) — быстрый многоязычный TTS с клонированием
голоса и voice design. Замена Qwen3-TTS-сервиса с тем же HTTP-API.

- POST /tts    {"text": "...", "voice": "narrator|tsundere|sensei|...", "speed": 1.0}
               -> audio/wav (PCM16 моно 24 кГц)
- POST /asr    audio/wav (16 кГц моно) -> {"text": "распознанный текст"}
               (Whisper-large-v3-turbo внутри OmniVoice; включается OV_ASR=1)
- GET  /health -> {"ok": true, "model": "k2-fsa/OmniVoice", "voices": {...}, ...}
- POST /reload -> сбросить кэш голосовых промптов

Голоса:
  * если есть data/tts/voices/<id>/ref.wav + ref.txt — клонирование голоса (стабильный режим);
  * иначе — voice design по описанию из VOICE_SPECS[id]["instruct"] (без референса).

Запуск: tts\\ov.venv\\Scripts\\python.exe tts\\ov_service.py
Порт: OV_PORT (по умолчанию 7788), хост: OV_HOST (127.0.0.1).
"""
import io
import json
import os
import re
import threading
import time
import traceback
import wave
from collections import Counter
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
APP = HERE.parent
DATA = APP / "data" / "tts"
REFS = DATA / "voices"
CACHE = DATA / "ov_cache"
for d in (DATA, REFS, CACHE):
    d.mkdir(parents=True, exist_ok=True)

PORT = int(os.environ.get("OV_PORT", "7788"))
HOST = os.environ.get("OV_HOST", "127.0.0.1")
MODEL_ID = os.environ.get("OV_MODEL", "k2-fsa/OmniVoice")
LOCAL_MODELS = HERE / "models"

# Распознавание речи (для режима диалога). Своя модель Whisper внутри OmniVoice,
# чтобы не плодить окружения. Выключить: OV_ASR=0.
ASR_ENABLED = os.environ.get("OV_ASR", "1").strip().lower() not in ("0", "false", "no", "off", "")
ASR_MODEL = os.environ.get("OV_ASR_MODEL", "openai/whisper-large-v3-turbo")
ASR_LANG = os.environ.get("OV_ASR_LANG", "russian")
# Словарь-подсказка для Whisper: редкие для общего корпуса школьные термины и имена.
# Без него модель часто «не слышит» слова вроде «логарифм», «ОДЗ», «дискриминант».
ASR_PROMPT = os.environ.get(
    "OV_ASR_PROMPT",
    "Репетитор ЕГЭ: математика, информатика и русский язык. Уравнение, неравенство, "
    "логарифм, производная, вероятность, планиметрия, стереометрия, ОДЗ, система счисления, "
    "алгоритм, блок-схема, рекурсия, теория игр, орфография, пунктуация, паронимы, сочинение.",
)

# Голоса: id -> описание (voice design) / референс.
# Атрибуты instruct: gender, age, pitch, style; см. docs/voice-design.md.
VOICE_SPECS = {
    "narrator": {
        "label": "Тёплый женский",
        "instruct": "female, young adult, moderate pitch",
        "speed": 1.0,
    },
    "tsundere": {
        "label": "Цундере",
        "instruct": "female, young adult, high pitch",
        "speed": 1.05,
    },
    "sensei": {
        "label": "Сенсей",
        "instruct": "male, middle-aged, low pitch",
        "speed": 0.95,
    },
}


AUTO_VOICES = set()  # голоса, найденные автоматически (чтобы убирать исчезнувшие)


def scan_voice_dirs():
    """Новые голоса из data/tts/voices/<id>/ (ref.wav + ref.txt): папка без описания
    в VOICE_SPECS автоматически становится голосом с подписью из label.txt (или id).
    Удалённые папки (из AUTO_VOICES) убираются из списка."""
    if not REFS.exists():
        return []
    for vid in list(AUTO_VOICES):
        d = REFS / vid
        if not (d / "ref.wav").exists() or not (d / "ref.txt").exists():
            VOICE_SPECS.pop(vid, None)
            AUTO_VOICES.discard(vid)
    added = []
    for d in sorted(REFS.iterdir()):
        if not d.is_dir():
            continue
        vid = d.name
        if vid in VOICE_SPECS:
            continue
        if not (d / "ref.wav").exists() or not (d / "ref.txt").exists():
            continue
        label_file = d / "label.txt"
        label = label_file.read_text(encoding="utf-8").strip() if label_file.exists() else vid
        VOICE_SPECS[vid] = {"label": label or vid, "instruct": "", "speed": 1.0}
        AUTO_VOICES.add(vid)
        added.append(vid)
    return added


scan_voice_dirs()


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def local_dir(repo):
    d = LOCAL_MODELS / repo.replace("/", "__")
    return str(d) if (d / ".fetched").exists() else None


def to_wav_bytes(samples, sr):
    x = np.asarray(samples, dtype=np.float32)
    if x.ndim > 1:
        x = x.reshape(-1)
    x = np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak > 0.98:
        x = x * (0.985 / peak)
    pcm = (x * 32767.0).clip(-32768, 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def free_cuda_cache():
    """Вернуть драйверу свободные блоки CUDA после генерации.

    Без этого PyTorch держит в резерве ~7,5 ГБ (пик на длинной фразе), и
    локальной LLM (llama.cpp, ~4,3 ГБ) уже не хватает видеопамяти.
    """
    if torch.cuda.is_available():
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass


# --- проставление ударений (чтобы OmniVoice не «плавал» на сложных словах) ---
_ACCENT_RE = re.compile(r"([а-яёА-ЯЁ])\u0301")


def strip_accents(text):
    return _ACCENT_RE.sub(r"\1", text or "")


# --- лёгкая простановка русских ударений (опционально: OV_STRESS=1) ---
# Словарь: слово -> индекс ударной гласной среди гласных слова.
# Только слова, про которые уверены на 100%: неверное ударение хуже отсутствия.
_RU_STRESS = {
    "звонит": 1,   # звони́т (гласные: о, и)
    "звонить": 1,  # звони́ть
    "молоко": 2,   # молоко́ (о, о, о)
    "коробка": 1,  # коро́бка (о, о, а)
    "лимонад": 3,  # лимона́д (и, о, а)
    "красивый": 0, # кра́сивый (а, и, ы)
    "работа": 0,   # ра́бота (а, о, а)
    "начать": 1,   # нача́ть (а, а)
    "например": 1, # нари́мер (а, и, е)
    "интеграл": 2, # интегра́л (и, е, а)
    "логарифм": 0, # ло́гарифм (о, а, и)
    "корень": 0,   # ко́рень (о, е)
    "уравнение": 3,# уравне́ние (а, е, е, и, е)
    "функция": 1,  # функци́я (у, и, я)
    "диаметр": 1,  # диаме́тр (и, а, е)
    "радиус": 0,   # ра́диус (а, и, у)
    "степень": 1,  # степе́нь (е, е, ь)
    "модуль": 0,   # мо́дуль (о, у)
    "вектор": 0,   # ве́ктор (е, о)
    "матрица": 0,  # ма́трица (а, и, а)
}
_RU_VOWELS = set("аеёиоуыэюяАЕЁИОУЫЭЮЯ")


def _stress_word(word):
    """Вернуть слово с U+0301 после ударной гласной, или None если слова нет в словаре."""
    vi = _RU_STRESS.get(word.lower())
    if vi is None:
        return None
    vowel_pos = [i for i, ch in enumerate(word) if ch in _RU_VOWELS]
    if not vowel_pos or vi < 0 or vi >= len(vowel_pos):
        return None
    pos = vowel_pos[vi]
    return word[: pos + 1] + "\u0301" + word[pos + 1 :]


def apply_stress(text):
    """Расставить ударения U+0301 для Known-слов, оставив остальное без изменений."""
    if os.environ.get("OV_STRESS") != "1":
        return text
    out = []
    i = 0
    n = len(text)
    while i < n:
        if text[i].isalpha():
            j = i
            while j < n and text[j].isalpha():
                j += 1
            repl = _stress_word(text[i:j])
            out.append(repl if repl is not None else text[i:j])
            i = j
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def resample_linear(x, sr_in, sr_out):
    """Простая линейная передискретизация (для 16 кГц входа Whisper)."""
    x = np.asarray(x, dtype=np.float32).reshape(-1)
    if int(sr_in) == int(sr_out) or x.size == 0:
        return x
    n_out = max(1, int(round(x.size * float(sr_out) / float(sr_in))))
    idx = np.linspace(0, x.size - 1, n_out)
    return np.interp(idx, np.arange(x.size), x).astype(np.float32)


def wav_to_float(wav_bytes):
    """WAV-байты (любой канал/битность) -> mono float32 16 кГц."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if sw == 2:
        x = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    elif sw == 1:
        x = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError(f"не понимаю WAV: {sw * 8} бит на отсчёт")
    if ch > 1:
        x = x[: (x.size // ch) * ch].reshape(-1, ch).mean(axis=1)
    return resample_linear(x, sr, 16000)


# --- защита ASR от галлюцинаций Whisper -------------------------------------
# Whisper-large-v3-turbo на тишине/ровном шуме и на длинных паузах после речи
# любит «додумывать» титры из обучающего корпуса: «Редактор субтитров А.Семкин
# Корректор А.Семкин …». Поэтому: (1) проверяем, есть ли в записи речь вообще;
# (2) обрезаем тишину до и после речи; (3) вычищаем такие титры из результата.
ASR_SR = 16000
ASR_FRAME = 400   # 25 мс
ASR_HOP = 160     # 10 мс


def asr_frame_stats(x, sr=ASR_SR):
    """Статистика громкости по кадрам 25 мс: фон, контраст, длительность речи."""
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    rms_all = float(np.sqrt(np.mean(np.square(x, dtype=np.float64)))) if x.size else 0.0
    st = dict(peak=peak, rms=rms_all, noise=0.0, ratio=0.0, active_dur=0.0,
              first=None, last=None, dur=float(x.size) / sr)
    if x.size < ASR_FRAME:
        return st
    n = 1 + (x.size - ASR_FRAME) // ASR_HOP
    idx = np.arange(n, dtype=np.int64)[:, None] * ASR_HOP + np.arange(ASR_FRAME, dtype=np.int64)[None, :]
    frames = x[idx]
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    noise = float(np.percentile(rms, 20))
    # максимум, а не 95-й процентиль: короткая фраза в длинной записи (3 с речи
    # на 90 с) занимает меньше 5% кадров, и процентиль её «не видит»
    loud = float(np.max(rms))
    thr = max(0.0018, noise * 2.5)
    act = rms > thr
    st["noise"] = noise
    st["ratio"] = loud / max(noise, 1e-6)
    st["active_dur"] = float(act.sum() * ASR_HOP) / sr
    if act.any():
        st["first"] = int(np.argmax(act))
        st["last"] = int(len(act) - 1 - np.argmax(act[::-1]))
    return st


def prepare_asr_audio(x):
    """Отрезать тишину/шум вокруг речи и нормализовать уровень.

    Возвращает (audio | None, stats). None — в записи нет речи (шум, тишина,
    ровный гул): Whisper на таком материале почти гарантированно галлюцинирует.
    """
    st = asr_frame_stats(x)
    # речь модулирована по громкости: есть хотя бы ~0.2 с громких кадров,
    # и они заметно громче фона (у ровного шума контраст ~1.0–1.2)
    if st["first"] is None or st["active_dur"] < 0.2 or st["ratio"] < 2.2:
        return None, st
    start = max(0, st["first"] * ASR_HOP - int(0.25 * ASR_SR))
    end = min(x.size, st["last"] * ASR_HOP + ASR_FRAME + int(0.5 * ASR_SR))
    y = np.asarray(x[start:end], dtype=np.float32)
    if y.size < 1600:
        return None, st
    peak = float(np.max(np.abs(y)))
    if peak < 0.5 and peak > 0:
        # тихий микрофон: подтягиваем уровень (не более ×8) — Whisper так устойчивее
        y = (y * min(8.0, 0.9 / peak)).astype(np.float32)
    return y, st


# титры/заставки, которые Whisper «вспоминает» на тишине и шуме
_CREDIT_NAME = r"(?-i:(?:[А-ЯЁA-Z]\.\s*)?[А-ЯЁA-Z][а-яёa-z]+)"
_ASR_CREDIT_RE = re.compile(
    r"(?i)(?<![А-ЯЁA-Za-z0-9])(?:"
    r"(?:редактор(?:\s+субтитров)?|корректор|продюсер|переводчик|диктор)\s*[:.—–-]?\s*" + _CREDIT_NAME +
    r"|(?:субтитры\s+(?:сделал[аи]?|создавал[аи]?|подготовил[аи]?|перев[её]л[аи]?)|перевод\s+субтитров)"
    r"(?:\s*[:.—–-]?\s*[A-Za-zА-Яа-яЁё0-9_.-]+)?"
    r"|(?:редактор\s+субтитров|спасибо\s+за\s+(?:просмотр|внимание)|подписывайтесь\s+на\s+канал|"
    r"ставьте\s+лайки|продолжение\s+следует|amara\.org)"
    r"|(?:subtitles?|transcribed)\s+by\s+[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё.\s]{0,40}"
    r"|thank(?:s|\s+you)\s+for\s+watching|please\s+subscribe"
    r")"
)
_ASR_CREDIT_WORDS = {"редактор", "корректор", "продюсер", "переводчик", "диктор", "субтитры"}


def clean_asr_text(text):
    """Убрать из ответа Whisper титры-галлюцинации и зацикленные повторы."""
    t = (text or "").strip()
    if not t:
        return ""

    def letters(s):
        return re.sub(r"[^0-9A-Za-zА-Яа-яЁё]", "", s)

    t2 = _ASR_CREDIT_RE.sub(" ", t)
    had_credits = t2 != t
    t2 = re.sub(r"\s+", " ", t2)
    t2 = re.sub(r"\s+([,.;:!?])", r"\1", t2).strip(" \t\r\n,;:—–-")
    words = re.findall(r"[0-9A-Za-zА-Яа-яЁё]+", t2.lower())
    if not words:
        return ""
    if had_credits and len(words) <= 2:
        # кроме титров ничего содержательного не осталось (или обрывок имени)
        return ""
    if len(words) == 1 and words[0] in _ASR_CREDIT_WORDS:
        return ""
    # зацикленный повтор: одно и то же слово/фраза много раз подряд
    if len(words) >= 8 and len(set(words)) / len(words) < 0.4:
        return ""
    if len(words) >= 8:
        for n in (2, 3):
            grams = [tuple(words[i:i + n]) for i in range(len(words) - n + 1)]
            counts = Counter(grams)
            top = max(counts.values()) if counts else 0
            if top >= 4 and top * n > 0.5 * len(words):
                return ""
    return t2


class Engine:
    def __init__(self):
        self.model = None
        self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
        self.prompts = {}  # voice -> VoiceClonePrompt | None (None = voice design)
        self.lock = threading.Lock()  # GPU-генерация строго по одной за раз
        self.sr = 24000
        self.max_len = 1024
        self.asr_ready = False
        self.asr_error = None
        self.asr_prompt_ids = None
        # состояние фоновой загрузки модели (сервис поднимается сразу, даже пока модели нет)
        self.ready = False
        self.loading = False
        self.need_models = False
        self.load_error = None
        self.state_lock = threading.Lock()

    def start_load(self):
        """Запустить загрузку модели в фоне. Возвращает: ready | loading | need_models | error."""
        with self.state_lock:
            if self.ready:
                return "ready"
            if self.loading:
                return "loading"
            if not local_dir(MODEL_ID):
                self.need_models = True
                self.load_error = None
                return "need_models"
            self.loading = True
            self.need_models = False
            self.load_error = None
        threading.Thread(target=self._load_worker, name="ov-load", daemon=True).start()
        return "loading"

    def _load_worker(self):
        try:
            self.load()
        except Exception as e:
            self.ready = False
            self.load_error = f"{type(e).__name__}: {e}"
            log(f"ERROR загрузка модели: {self.load_error}")
        finally:
            with self.state_lock:
                self.loading = False

    def load(self):
        os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
        os.environ.setdefault("TQDM_DISABLE", "1")
        try:
            import transformers.utils.logging as hf_logging

            hf_logging.disable_progress_bar()
            hf_logging.set_verbosity_error()
        except Exception:
            pass
        from omnivoice import OmniVoice

        t0 = time.time()
        src = local_dir(MODEL_ID)
        if not src:
            raise RuntimeError(f"модели {MODEL_ID} не установлены (tts/models/{MODEL_ID.replace('/', '__')})")
        log(f"гружу {src} на {self.device}…")
        dtype = torch.float16 if self.device.startswith("cuda") else torch.float32
        self.model = OmniVoice.from_pretrained(
            src,
            device_map=self.device,
            dtype=dtype,
            load_asr=False,
            use_kernels=False,
        )
        self.sr = int(self.model.sampling_rate or 24000)
        self.device = str(self.model.device)
        log(f"модель загружена за {time.time() - t0:.1f} с (sr {self.sr})")
        if self.device.startswith("cuda"):
            try:
                tw = time.time()
                self.model.generate(
                    text="Привет.", language="Russian",
                    instruct="female, young adult, moderate pitch",
                    num_step=8,
                )
                log(f"прогрев CUDA за {time.time() - tw:.1f} с")
            except Exception as e:
                log(f"WARN: прогрев не удался ({type(e).__name__}: {e})")
        self.load_asr()
        self.ready = True
        self.load_error = None
        self.need_models = False

    def load_asr(self):
        if not ASR_ENABLED:
            self.asr_error = "распознавание выключено (OV_ASR=0)"
            log("ASR выключен (OV_ASR=0)")
            return
        try:
            t0 = time.time()
            src = local_dir(ASR_MODEL)
            if not src:
                self.asr_ready = False
                self.asr_error = "модель Whisper не установлена"
                log(f"WARN: {self.asr_error} — диалог будет без распознавания")
                return
            log(f"гружу ASR {src}…")
            self.model.load_asr_model(src, device=self.device)
            self.asr_ready = True
            self.asr_error = None
            log(f"ASR готов за {time.time() - t0:.1f} с ({ASR_MODEL})")
            # промпт-словарь Whisper (domain terms) — готовим один раз при загрузке
            self.asr_prompt_ids = None
            if ASR_PROMPT:
                try:
                    tok = getattr(self.model._asr_pipe, "tokenizer", None)
                    if tok is not None:
                        ids = tok.get_prompt_ids(ASR_PROMPT, return_tensors="pt")
                        if not torch.is_tensor(ids):
                            ids = torch.tensor(ids, dtype=torch.long)
                        ids = ids.reshape(-1)
                        dev = getattr(getattr(self.model._asr_pipe, "model", None), "device", None) or self.device
                        self.asr_prompt_ids = ids.to(dev)
                        log(f"ASR: словарь-подсказка {self.asr_prompt_ids.numel()} токенов")
                except Exception as e:
                    self.asr_prompt_ids = None
                    log(f"WARN: промпт ASR не подготовлен ({type(e).__name__}: {e})")
            # первый вызов Whisper всегда медленный (ленивая инициализация ядер) —
            # прогреваем на тихой синтетике, чтобы первая реплика не ждала ~8 с
            try:
                tw = time.time()
                quiet = (np.random.randn(16000 * 2).astype(np.float32) * 0.0008)
                pipe = self.model._asr_pipe
                pipe(
                    {"array": quiet, "sampling_rate": 16000},
                    generate_kwargs={"language": ASR_LANG, "task": "transcribe"},
                )
                log(f"прогрев ASR за {time.time() - tw:.1f} с")
            except Exception as e:
                log(f"WARN: прогрев ASR не удался ({type(e).__name__}: {e})")
        except Exception as e:
            self.asr_ready = False
            self.asr_error = f"{type(e).__name__}: {e}"
            log(f"WARN: ASR не загрузился ({self.asr_error}); диалог будет без распознавания")
        if torch.cuda.is_available():
            try:
                torch.cuda.empty_cache()
            except Exception:
                pass

    def transcribe(self, wav_bytes):
        """WAV-байты -> текст. GPU занят по одному (тот же lock, что и синтез)."""
        if not self.asr_ready:
            raise RuntimeError(self.asr_error or "ASR не загружен")
        x = wav_to_float(wav_bytes)
        if x.size < 1600:  # меньше 0.1 с — нечего распознавать
            return ""
        st0 = asr_frame_stats(x)
        x, st = prepare_asr_audio(x)
        if x is None:
            log(
                f"ASR: речи не найдено ({st['dur']:.2f} с, пик {st['peak']:.4f}, "
                f"активно {st['active_dur']:.2f} с, контраст {st['ratio']:.2f}) — пропускаю Whisper"
            )
            return ""
        if st["dur"] - x.size / 16000.0 > 0.5:
            log(
                f"ASR: обрезана тишина {st['dur']:.2f} -> {x.size / 16000.0:.2f} с "
                f"(пик {st0['peak']:.4f}, контраст {st['ratio']:.1f})"
            )
        with self.lock:
            t0 = time.time()
            pipe = self.model._asr_pipe
            gen_kwargs = {"language": ASR_LANG, "task": "transcribe"}
            if self.asr_prompt_ids is not None:
                gen_kwargs["prompt_ids"] = self.asr_prompt_ids
            dur_probe = x.size / 16000.0
            extra = {}
            # Whisper принимает за один проход не больше 30 с; для длинной реплики
            # включаем long-form с временными метками (иначе pipeline падает с 413)
            if dur_probe > 29.5:
                extra["return_timestamps"] = True
            try:
                out = pipe(
                    {"array": x, "sampling_rate": 16000},
                    generate_kwargs=gen_kwargs,
                    **extra,
                )
            finally:
                free_cuda_cache()
            raw = (out.get("text") or "").strip() if isinstance(out, dict) else str(out).strip()
            text = clean_asr_text(raw)
            if raw and not text:
                log(f"ASR: отброшена галлюцинация Whisper ({len(raw)} симв.): {raw[:90]!r}")
            dur = x.size / 16000.0
            log(
                f"ASR {dur:.2f} с звука -> {len(text)} симв. за {time.time() - t0:.2f} с "
                f"(RTF {(time.time() - t0) / max(dur, 0.01):.2f})"
            )
            return text

    def get_prompt(self, voice):
        """VoiceClonePrompt из ref.wav/ref.txt, если они есть; иначе None (voice design)."""
        if voice in self.prompts:
            return self.prompts[voice]
        vdir = REFS / voice
        wav = vdir / "ref.wav"
        txt = vdir / "ref.txt"
        prompt = None
        if wav.exists() and txt.exists():
            try:
                t0 = time.time()
                prompt = self.model.create_voice_clone_prompt(
                    ref_audio=str(wav),
                    ref_text=strip_accents(txt.read_text(encoding="utf-8").strip()),
                )
                log(f"голос '{voice}': клон по {wav.name} ({time.time() - t0:.2f} с)")
            except Exception as e:
                log(f"WARN: не удалось подготовить клон '{voice}' ({type(e).__name__}: {e}); voice design")
                prompt = None
        self.prompts[voice] = prompt
        return prompt

    def synthesize(self, text, voice="narrator", rate=1.0, instruct=None, num_step=None, guidance=None):
        with self.lock:
            return self._synthesize(text, voice, rate, instruct, num_step, guidance)

    def _synthesize(self, text, voice="narrator", rate=1.0, instruct=None, num_step=None, guidance=None):
        spec = VOICE_SPECS.get(voice, VOICE_SPECS["narrator"])
        text = text.strip() if os.environ.get("OV_KEEP_ACCENTS") == "1" else strip_accents(text).strip()
        text = apply_stress(text)
        prompt = self.get_prompt(voice)
        kwargs = {}
        # больше шагов диффузии — чуть плавнее и чище речь (32 по умолчанию у модели;
        # 64 стоит ~2x времени, но RTF остаётся ~0.3). Переопределяется OV_STEPS или запросом.
        kwargs["num_step"] = int(num_step or os.environ.get("OV_STEPS", "64"))
        if guidance:
            kwargs["guidance_scale"] = float(guidance)
        if prompt is not None:
            kwargs["voice_clone_prompt"] = prompt
        else:
            kwargs["instruct"] = instruct if instruct is not None else spec.get("instruct")
        kwargs["language"] = "Russian"
        kwargs["speed"] = float(rate or 1.0)

        t0 = time.time()
        try:
            audio = self.model.generate(text=text, **kwargs)
        finally:
            free_cuda_cache()
        wav = np.asarray(audio[0], dtype=np.float32).reshape(-1)
        dur = len(wav) / self.sr
        log(
            f"синтез {len(text)} симв. -> {dur:.2f} с за {time.time() - t0:.2f} с "
            f"(RTF {(time.time() - t0) / max(dur, 0.01):.2f}, голос {voice}, "
            f"{'клон' if prompt is not None else 'design'})"
        )
        return wav, self.sr


ENGINE = Engine()


def read_json(handler):
    n = int(handler.headers.get("Content-Length") or 0)
    raw = handler.rfile.read(n) if n else b"{}"
    return json.loads(raw.decode("utf-8"))


def read_raw(handler, limit=48 * 1024 * 1024):
    n = int(handler.headers.get("Content-Length") or 0)
    if n > limit:
        raise ValueError("слишком длинное аудио")
    return handler.rfile.read(n) if n else b""


def asr_info():
    reason = ENGINE.asr_error
    if reason is None and not ENGINE.ready:
        reason = "модели TTS не установлены" if ENGINE.need_models else ("модель ещё загружается" if ENGINE.loading else ENGINE.load_error)
    return {
        "ok": bool(ENGINE.asr_ready),
        "engine": "whisper" if ENGINE.asr_ready else None,
        "model": ASR_MODEL if ASR_ENABLED else None,
        "language": ASR_LANG,
        "device": ENGINE.device,
        "reason": reason,
    }


def health_info():
    """Состояние сервиса: ok=true только когда модель реально загружена и готова к синтезу."""
    base = {
        "engine": "omnivoice",
        "model": MODEL_ID,
        "device": ENGINE.device,
        "sr": ENGINE.sr,
    }
    if not ENGINE.ready:
        reason = ENGINE.load_error or (
            "модели голоса (OmniVoice и Whisper) не установлены — скачайте их в настройках приложения"
            if ENGINE.need_models
            else ("модель загружается" if ENGINE.loading else "модель не загружена")
        )
        return {
            **base,
            "ok": False,
            "loading": bool(ENGINE.loading),
            "need_models": bool(ENGINE.need_models),
            "reason": reason,
            "asr": asr_info(),
        }
    return {
        **base,
        "ok": True,
        "loading": False,
        "need_models": False,
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "voices": {k: v["label"] for k, v in VOICE_SPECS.items()},
        "asr": asr_info(),
    }


def main():
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    start_state = ENGINE.start_load()
    log(f"OmniVoice-сервис слушает http://{HOST}:{PORT} (модель: {start_state})")

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def handle(self):
            try:
                super().handle()
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass

        def _send(self, code, body, ctype):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(body)
            except ConnectionError:
                pass

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            if self.path.startswith("/asr/health"):
                body = json.dumps(asr_info(), ensure_ascii=False).encode("utf-8")
                return self._send(200, body, "application/json; charset=utf-8")
            if self.path.startswith("/health"):
                body = json.dumps(health_info(), ensure_ascii=False).encode("utf-8")
                return self._send(200, body, "application/json; charset=utf-8")
            return self._send(404, b'{"error":"not found"}', "application/json")

        def do_POST(self):
            try:
                if self.path.startswith("/load"):
                    st = ENGINE.start_load()
                    if st == "need_models":
                        body = json.dumps(
                            {"ok": False, "need_models": True, "error": "модели TTS не установлены"},
                            ensure_ascii=False,
                        ).encode("utf-8")
                        return self._send(409, body, "application/json; charset=utf-8")
                    if st == "error":
                        body = json.dumps(
                            {"ok": False, "error": ENGINE.load_error or "модель не загрузилась"},
                            ensure_ascii=False,
                        ).encode("utf-8")
                        return self._send(500, body, "application/json; charset=utf-8")
                    body = json.dumps({"ok": True, "state": st}, ensure_ascii=False).encode("utf-8")
                    return self._send(200, body, "application/json; charset=utf-8")
                if self.path.startswith("/reload"):
                    ENGINE.prompts.clear()
                    added = scan_voice_dirs()
                    try:
                        if torch.cuda.is_available():
                            torch.cuda.empty_cache()   # отдать драйверу кэш после экспериментов с длинными референсами
                    except Exception:
                        pass
                    if added:
                        log(f"перечитаны голоса, новые: {', '.join(added)}")
                    return self._send(200, b'{"ok":true}', "application/json")
                if self.path.startswith("/tts"):
                    if not ENGINE.ready:
                        body = json.dumps(
                            {"error": ENGINE.load_error or "модель TTS ещё не загружена"},
                            ensure_ascii=False,
                        ).encode("utf-8")
                        return self._send(503, body, "application/json; charset=utf-8")
                    p = read_json(self)
                    text = (p.get("text") or "").strip()
                    if not text:
                        return self._send(400, b'{"error":"no text"}', "application/json")
                    voice = p.get("voice") or "narrator"
                    rate = float(p.get("speed") or 1.0)
                    if voice not in VOICE_SPECS:
                        voice = "narrator"
                    # скорость учитывает сам OmniVoice (speed= в generate) —
                    # повторно растягивать wav через apply_rate не нужно
                    wav, sr = ENGINE.synthesize(
                        text[:2000],
                        voice=voice,
                        rate=rate,
                        instruct=p.get("instruct"),
                        num_step=p.get("num_step"),
                        guidance=p.get("guidance"),
                    )
                    return self._send(200, to_wav_bytes(wav, sr), "audio/wav")
                if self.path.startswith("/asr"):
                    if not ENGINE.asr_ready:
                        body = json.dumps(
                            {"error": ENGINE.asr_error or "ASR не загружен"}, ensure_ascii=False
                        ).encode("utf-8")
                        return self._send(503, body, "application/json; charset=utf-8")
                    try:
                        audio = read_raw(self)
                        text = ENGINE.transcribe(audio)
                    except ValueError as e:
                        body = json.dumps({"error": str(e)}, ensure_ascii=False).encode("utf-8")
                        return self._send(413, body, "application/json; charset=utf-8")
                    body = json.dumps({"text": text}, ensure_ascii=False).encode("utf-8")
                    return self._send(200, body, "application/json; charset=utf-8")
                return self._send(404, b'{"error":"not found"}', "application/json")
            except Exception as e:
                tb = traceback.format_exc()
                log("ERROR " + tb[-1500:])
                body = json.dumps(
                    {"error": f"{type(e).__name__}: {e}"}, ensure_ascii=False
                ).encode("utf-8")
                return self._send(500, body, "application/json; charset=utf-8")

    srv = ThreadingHTTPServer((HOST, PORT), H)
    srv.serve_forever()


if __name__ == "__main__":
    main()
