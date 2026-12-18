# EGE Tutor

**Русская версия:** [README.md](README.md)

A local, voice-first tutor for the Russian Unified State Exam (ЕГЭ). You ask a question
by voice or text, or attach a photo of a problem — the model reads it, guides you step
by step (it never hands out the answer), draws geometry diagrams, speaks in a neural
voice and keeps track of your weak spots. Subjects: profile mathematics, computer
science, Russian language.

Everything runs on your own machine: a Node server, neural TTS (OmniVoice) and speech
recognition (Whisper) run locally on the GPU. Only the LLM requests go to the provider
you choose.

> **License: PolyForm Noncommercial 1.0.0** — personal and non-commercial use only.
> Third-party components and their licenses are listed at the end.

## Features

- **Chat with several LLM providers and automatic fallback** — if one model is down
  (429/503/timeout), the server switches to the next live one. Providers and models are
  configured in `providers.json`; API keys are read from your OpenCode config.
- **Photo of a problem** — paste or attach an image; vision models read it and the tutor
  confirms what it understood before guiding you.
- **Step-by-step tutoring prompts** — per subject (math / CS / Russian), the model is
  forbidden to give the final answer immediately; it asks one question per turn.
- **Task banks** — 61 curated tasks (`banks/*.json`): math 19, computer science 17,
  Russian 25. The tutor sees the reference answer, solution and ФИПИ grading criteria.
- **The model can send tasks from the bank** — ask «дай задачу по планиметрии» and the
  model replies with a `bank` block; the server resolves it and the UI shows a task card.
- **Geometry diagrams** — the model describes a figure as JSON (`figure` block) and the
  app renders it as precise SVG: triangles, circles, right-angle marks, arcs, tick marks,
  labels. No AI-generated images — those get geometry wrong.
- **Neural TTS (OmniVoice)** — cloned voices (`narrator`, `tsundere`, `sensei`), voice
  design fallback, RTF 0.17–0.39 on an RTX 5070. Speech starts after the full answer and
  is played gaplessly through Web Audio (0 ms gaps between chunks).
- **Voice dialogue mode** — press **🗣 Диалог**: listen → transcribe → send → answer by
  voice → listen again, hands-free. End of utterance is detected by silence (VAD).
- **Speech recognition (Whisper large-v3-turbo)** — local, on GPU, RTF 0.05–0.12;
  browser recognition is the fallback.
- **Student analytics** — every attempt is graded by a methodologist model
  (`/api/assess`): solved / partial / failed, score, topics, error types, what to work on.
  Scores are smoothed (0.65/0.35 EMA), so a topic moves from «weak» to «strong» as you
  improve. The **📊 Progress** panel shows topics, frequent mistakes and «what to work on»
  with a one-click «Дай задачу» button. The tutor's system prompt includes the profile,
  so it adapts: more step-by-step checks in weak topics, shorter hints in strong ones.
- **Sessions** — every dialog is saved to `data/sessions/` and restored on reload.
- **Personas** — neutral / tsundere / sensei: each has its own prompt and voice.
- **PWA** — installable on a phone (same Wi-Fi; microphone on a phone requires HTTPS or
  localhost, see Limitations).
- **Windows desktop app** — a shortcut opens a Chrome `--app` window; the launcher starts
  the server and TTS in the background and stops both when you close the window.

## Requirements

- **Windows 10/11** — launcher and `.bat` scripts (the server itself is cross-platform)
- **Node.js 20+**
- **Python environment** — installed by the script through [`uv`](https://github.com/astral-sh/uv)
- **NVIDIA GPU with ~6 GB VRAM** — for local voice and speech recognition. Without it the
  app still works: browser voice and browser speech recognition are used instead.
- **An API key for at least one LLM provider** (see «Provider keys»)

## Installation

```powershell
git clone <repository-url> ege-tutor
cd ege-tutor
npm install
setup_omni.bat   # Python env + OmniVoice (~3.3 GB) + Whisper (~1.6 GB)
start.bat        # server + app window
```

The first launch takes a few minutes while models are downloaded. After that `start.bat`
(or the «ЕГЭ-репетитор» shortcut) brings everything up in about 25 seconds.

## Provider keys

Keys are never stored in the repository. The app reads them from the OpenCode config at
`%USERPROFILE%\.config\opencode\opencode.json` (override with the `OPENCODE_CFG` env
variable). You need at least one OpenAI-compatible provider:

```json
{
  "providers": {
    "myprovider": {
      "settings": {
        "baseURL": "https://api.example.com/v1",
        "apiKey": "sk-..."
      }
    }
  }
}
```

Which models appear in the header is defined in `providers.json` (provider, model, label,
whether it supports images). After editing keys press «Проверить» or call `GET /api/reload`.

## Not included in the repository

- `data/` — dialog history, student statistics, the browser profile, logs (personal data);
- `tts/models/`, `tts/*.venv/`, `node_modules/` — downloaded or installed locally.

## Running

**Desktop app:** the «ЕГЭ-репетитор» shortcut opens a separate window (Chrome `--app`
mode, no address bar or tabs). The server starts automatically and shuts down when the
window is closed. If the shortcut is gone, recreate it:

```powershell
cd ege-tutor
powershell -ExecutionPolicy Bypass -File launcher\install-shortcut.ps1
```

**Manually** (in a normal browser):

```powershell
cd ege-tutor
node server.mjs
```

Open http://127.0.0.1:7777

**From a phone on the same Wi-Fi:**

```powershell
$env:HOST="0.0.0.0"; node server.mjs
```

Then open `http://<computer-IP>:7777` and «Add to home screen». The port can be changed
with `$env:PORT="8080"`.

## Tests

```powershell
npm test        # = node --test, Node 20+ built-in runner, no dependencies
```

`test/` (28 tests) covers the most fragile parts:

- `figure.test.mjs` — diagram rendering (`public/figure.js`): triangles, right angle,
  dashed lines, circles, arcs, tick marks, hidden labels, y-up coordinates, HTML
  escaping, graceful failure on bad JSON;
- `text.test.mjs` — `looksCut` (truncated answers: dangling comma, unclosed `$$`,
  unclosed code fence), `splitForTts`, `cleanSpeechText` (figure JSON is never spoken),
  `latexToSpeech` (formulas → pronounceable Russian);
- `analyze.test.mjs` — analytics (`lib/analyze.mjs`): 0.65/0.35 score smoothing,
  weak/mid/strong levels, recommendations, note/history limits, bank task selection,
  JSON extraction from model replies;
- `banks.test.mjs` — validates all banks: required fields, unique ids, diagrams render
  and reference existing points.

## Custom voices

A voice is a reference in `data/tts/voices/<id>/ref.wav` + `ref.txt` (+ optional
`label.txt`). All built-in voices are **synthetic** — generated by Qwen3-TTS-VoiceDesign
from a text description (see `tts\make_voices.py`), so they belong to no real person and
need no one's consent or license. If you record your own voice, it becomes your recording
and its use (speaker consent, etc.) is on you. A recording should be 3–10 seconds of
clean single-speaker speech with the exact transcript.

1. **Your own voice.** Record 5–10 seconds of a neutral phrase — ready-made scripts are in
   [`tts/voice_texts.md`](tts/voice_texts.md) (Russian). Save the WAV and the transcript,
   then run:

   ```powershell
   tts\ov.venv\Scripts\python.exe tts\add_voice.py --id myvoice --wav myvoice.wav --text-file myvoice.txt --label "My voice"
   ```

   (or pass the text inline: `--text "Exact text of the recording"`).
   The script converts to mono 24 kHz, trims silence, normalises loudness and writes the
   reference files. For a fragment of a longer recording use `--start 12 --dur 8`.
   WAV, FLAC and OGG are read directly; m4a/mp3/aac are converted with ffmpeg from
   `imageio-ffmpeg` (installed by `setup_omni.bat`). Lines starting with `#` in
   `--text-file` are treated as comments and are not written to `ref.txt`.

2. **Synthetic voice from a description.** `tts/make_voices.py` generates a sample with
   Qwen3-TTS-VoiceDesign — no recording of a real person is involved, so the voice is
   "nobody's" (needs `Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign` in `tts/models` and the
   `tts\.venv` environment; if the model is missing, fetch it with
   `tts\.venv\Scripts\python.exe tts\fetch.py Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign`):

   ```powershell
   tts\.venv\Scripts\python.exe tts\make_voices.py --id synth --label "Synthetic · with attitude" --instruct "A young female voice speaking Russian, lively and expressive, slightly teasing, warm timbre, emotional." --text "Hm! Don't think I'm doing this for you, I'm just bored. Well? Show me where you're stuck — I'll give you one hint, so listen carefully!"
   ```

   `--seed 42` makes the result reproducible; `--text` should be 5–10 seconds of speech.
   With no arguments the script rebuilds the built-in `narrator`/`tsundere`/`sensei`.
   Mixing several real voices into one is not needed: such a blend is still derivative
   of other people's recordings, whereas a voice designed from a description is
   original and synthetic.

3. **Apply without restarting:** `POST http://127.0.0.1:7777/api/tts/reload` — the new
   voice appears in the dropdown as `🗣 <label>` and is picked up on the next TTS start.

OmniVoice also works without any reference files: it falls back to voice design using
`VOICE_SPECS[id]["instruct"]` (e.g. `female, young adult, high pitch`).

Keep each reference **5–10 seconds**: shorter than 2 s is unstable, longer than 20 s
slows generation dramatically (RTF 10+ instead of ~0.4). OmniVoice takes one reference
per call (there is no multi-clip array in the API), so **don't concatenate several
takes into one `ref.wav`** — keep them as separate voices and switch between them.

## How it works

| Part | Where | Port |
|---|---|---|
| App server (static, chat SSE, banks, sessions, profile) | `server.mjs` | 7777 |
| Neural TTS + speech recognition (OmniVoice + Whisper) | `tts/ov_service.py` | 7788 |
| Analytics (pure functions) | `lib/analyze.mjs` | — |
| UI (single-page, no build step) | `public/index.html`, `public/figure.js`, `public/text.js` | — |
| Desktop launcher | `launcher/launcher.mjs` | — |
| Task banks | `banks/{math,inf,russian}.json` | — |
| Personas (prompt + voice) | `personas.json` | — |
| Models shown in the UI | `providers.json` | — |

`/api/chat` is an SSE stream of `model` / `delta` / `task` / `fallback` / `done` events.
If a provider cuts the stream mid-sentence, the client detects it (`looksCut`) and
re-requests the answer, keeping the longer variant. The `[chat]` line in `data/server.log`
records the character count and `finish_reason` for every answer.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/providers` | models and whether keys are configured |
| GET | `/api/health` | pings all models |
| GET | `/api/banks` | list of banks |
| GET | `/api/bank?subject=math` | tasks of a bank |
| GET | `/api/personas` | personas (prompt + voice) |
| GET | `/api/sessions` | saved sessions |
| POST | `/api/sessions` | save a session |
| GET/DELETE | `/api/sessions/:id` | load / delete |
| POST | `/api/chat` | SSE stream `{messages, modelId, subject, taskId}` |
| GET | `/api/profile` | student statistics: topics, errors, weak spots, recommendations |
| DELETE | `/api/profile` | reset statistics |
| POST | `/api/assess` | grade an attempt `{subject, taskId, messages, modelId?}` → updates profile |
| GET/POST | `/api/tts/health`, `/api/tts` | local neural TTS |
| POST | `/api/tts/reload` | re-read voices (after `add_voice.py`) |
| GET/POST | `/api/asr/health`, `/api/asr` | local speech recognition |

## Limitations

- **Platform:** the launcher and `.bat` files are Windows-only. The server and the web UI
  work anywhere with Node 20+.
- **GPU:** local voice and recognition need an NVIDIA GPU with ~6 GB VRAM. Without it the
  app falls back to browser voice and browser speech recognition.
- **Phone microphone** over `http://<LAN-IP>:7777` is blocked by browsers: microphone
  access requires `localhost` or HTTPS.
- **Task bank** is a starter set (61 tasks), not the full ФИПИ bank. Add tasks by editing
  `banks/<subject>.json` and calling `/api/reload`.
- **Free LLM providers** are rate-limited and may cut responses — the client detects and
  retries them, but a paid key is more reliable.
- **This is a hobby project:** no CI, the whole UI is one `public/index.html`.

## Licenses and restrictions

The code in this repository is licensed under the **PolyForm Noncommercial License
1.0.0** (see `LICENSE`): personal, educational, hobby and non-profit use is allowed,
commercial use is not.

Models and data are **not** part of the repository and are downloaded by scripts:

- **OmniVoice** (k2-fsa/OmniVoice) — code Apache-2.0, **weights CC-BY-NC** (non-commercial only);
- **Whisper large-v3-turbo** (OpenAI) — MIT;
- **Qwen3-TTS** (optional second engine and voice sample generator) — Apache-2.0;
- **KaTeX** — MIT.

Voice reference clips are not committed. All built-in voices (`narrator`, `tsundere`,
`sensei`) are synthetic — generated by Qwen3-TTS-VoiceDesign from text descriptions, so
they require no consent from any real person. OmniVoice also works without any reference
clip (voice design from `VOICE_SPECS`). Generate additional voices with `tts\make_voices.py`;
record your own with `tts\add_voice.py` — but then it is your recording and its use is on you.

Tasks in `banks/` are a personal-use selection inspired by ЕГЭ (ФИПИ) tasks. This project
is not affiliated with ФИПИ.
