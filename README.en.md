# EGE Tutor

**Русская версия:** [README.md](README.md) · **License:** [PolyForm Noncommercial 1.0.0](LICENSE)

A local, voice-first tutor for the Russian Unified State Exam (ЕГЭ). You ask a question
by voice or text, or attach a photo of a problem — the model reads it, guides you step
by step (it never hands out the answer), draws precise geometry diagrams, speaks in a
neural voice and keeps track of your weak spots. Subjects: profile mathematics, computer
science, Russian language.

Everything runs on your own machine: a Node server, neural TTS (OmniVoice) and speech
recognition (Whisper) run locally on the GPU. Only the LLM requests go to the provider
you choose.

![Main screen: chat with the tutor, task bank and task bar with a diagram](docs/screenshots/chat.png)

> **License: PolyForm Noncommercial 1.0.0** — personal and non-commercial use only.
> Third-party components and their licenses are listed at the end.

## Features

- **🗣 Hands-free voice dialogue.** The **Диалог** button enables the full loop:
  listen → transcribe → ask the model → speak the answer → listen again. End of
  utterance is detected by silence (VAD), no button presses needed.
- **🔊 Local neural TTS.** OmniVoice on your NVIDIA GPU: a 10-second phrase is
  synthesised in ~1.5–2 s (**RTF 0.17–0.39**). Speech is played as a whole, without
  pauses in the middle of an answer. Browser voice is the fallback when no GPU is
  available.
- **🎙 Local speech recognition.** Whisper large-v3-turbo in the same TTS service,
  forced Russian language, **RTF 0.05–0.12**. Browser recognition (Chrome) is the
  fallback when local ASR is not reachable.
- **🧑‍🏫 Three tutor personas.** 🎓 Neutral (calm mentor), 💢 Tsundere (sharp-tongued
  but caring; rhymes and teases) and 🥋 Sensei (strict, demands tidy solutions). Each
  persona has its own system prompt and voice.
- **📚 Three subjects and a bank of 71 tasks.** Profile maths (23), computer
  science (20), Russian (28). Tasks include reference answers, solutions and ФИПИ
  grading criteria — the tutor sees them but never gives the answer away.
- **🎯 Mock exam (Пробник) on a timer.** Pick a subject, number of tasks and time;
  solve without hints. Short answers are checked automatically, extended solutions are
  graded by AI against ФИПИ criteria. At the end you get a score, a per-task review
  and the result is written to the profile.
- **🔁 Mistake revision.** Incorrectly solved tasks come back after 1, 3, 7 and 21 days
  of successful reviews until the topic sticks. The **Прогресс** panel has a
  «Повторить сегодня» block, and «Дай задачу» first picks overdue and unattempted tasks.
- **📷 Photo solution check.** The **«Проверить»** button in the task bar sends a photo
  of a handwritten solution to a vision model, which checks it against the reference
  and ФИПИ criteria and shows the score, what went well and where the mistake is.
- **♾ Variant generator and custom tasks.** Parametric maths (№1, 3, 5, 7) and computer
  science (№1, 4) tasks are generated with exact answers and can be mixed into the mock
  exam for endless practice. You can add your own task to the bank with the «+» button.
- **📐 Exact SVG diagrams, not AI-generated pictures.** For geometry the model sends
  a figure description (points, segments, circles, arcs, right angles, tick marks,
  labels) and the app computes the scale and renders a clean SVG.
- **📊 Strong and weak spot analytics.** Every attempt is graded by a methodologist
  model; per topic it tracks the score, errors and notes on what to improve. The
  **Прогресс** panel shows the picture and offers a **«Дай задачу»** button for weak
  topics.
- **📷 Photo of a problem.** Take a photo or paste from the clipboard — a vision model
  reads the statement and confirms what it understood before guiding the solution.
- **🧠 A tutor, not an answer key.** Each subject has its own prompt: one step per
  turn, a question at the end, an explanation of the exact mistake rather than just
  «wrong». When the student solves correctly, the tutor briefly confirms it and moves
  on instead of asking to explain the solution over and over.
- **🔄 Reliable model fallback.** Models are listed in `providers.json`; if the chosen
  one is down (429/503/timeout), the server switches to the next live model and says
  so in chat. Answers cut off mid-sentence are detected and re-requested.
- **💾 Dialog memory.** Every dialog is saved to `data/sessions/` and restored after a
  reload — together with the attached bank task and persona.
- **📱 PWA and desktop app window.** Installable on a phone (same Wi-Fi); on Windows a
  shortcut opens a separate Chrome `--app` window without address bar or tabs.
- **🔒 Privacy.** Voice, recognition, history and statistics stay on your machine;
  only LLM requests go to the provider.

## Screenshots

| Main screen: chat, task bank and task bar | Diagram in the tutor's answer |
|---|---|
| ![Chat](docs/screenshots/chat.png) | ![Diagram](docs/screenshots/figure.png) |
| **Voice dialogue mode: speak — I listen and answer by voice** | **Student progress: revision queue and weak topics** |
| ![Dialogue](docs/screenshots/dialogue.png) | ![Progress](docs/screenshots/review.png) |
| **Mock exam on a timer** | **Checking a handwritten solution from a photo** |
| ![Mock exam](docs/screenshots/exam.png) | ![Photo check](docs/screenshots/photo-check.png) |

<p align="center">
  <img src="docs/screenshots/mobile.png" width="260" alt="Mobile view" />
  <br />
  <sub>Mobile view (PWA): header, chat, task bar with a diagram and voice controls.</sub>
</p>

*Screenshots show demo dialogs and statistics prepared for this README; no real student
data is included.*

## Mock exam, revision and photo check

**🎯 Mock exam.** The sidebar button opens a setup screen: subject, number of tasks
(5 / 10 / 15 / all), time and a «add generated variants» checkbox. No hints during the
exam: type an answer, skip a task or go back; the countdown timer is always visible.
On finish (or when time runs out):

- short answers are compared with the reference after normalisation: `0,4` = `0.4`,
  extra spaces, case, `Ответ:`, `x = `, plus the task's `accept` field (allowed variants);
- tasks with criteria (math 13, 15, 18, 19, essay 27 and custom tasks with criteria) are
  graded by the methodologist model against the reference and ФИПИ criteria;
- the result is shown task by task (correct, mistake, right answer) and goes into the
  profile; wrong tasks enter the revision queue. The **«Разобрать с репетитором»**
  button moves a task into the chat.

**🔁 Mistake revision.** A wrong or partial answer schedules the task for the next day.
A successful review increases the interval: 1 → 3 → 7 → 21 days; after four successful
reviews the task is considered mastered, and a new mistake restarts the cycle. The
sidebar shows **«🔁 Повторить · N»**, and the **Прогресс** panel has a «Повторить
сегодня» block with a «Решить» button for every task. The «Дай задачу» recommendation
also picks a concrete bank task: overdue first, then unattempted, then the weakest.

**📷 Photo solution check.** Select a bank task (the task bar at the bottom) and click
**«📷 Проверить»** — a file/camera picker opens. The photo is downscaled to 1400 px and
sent to a vision model together with the statement, reference and criteria. The reply is
JSON: verdict, percentage, strengths, errors, what to improve and (when criteria exist)
a per-criterion breakdown. The check card stays in the dialog, the attempt goes to the
profile.

**♾ Variant generator.** `lib/generator.mjs` computes parametrised tasks with formulas,
so the answer is always exact: maths — right triangle and inradius (№1), coin
probability (№3), linear equation (№5), derivative at a point (№7); computer science —
ones in binary (№1), bitmap image size in bytes (№4). In the mock exam variants are
mixed into the bank set (up to half of the set). Russian has no generator — it uses the
bank and custom tasks.

**Custom tasks.** The «+» button next to «Банк задач» opens a form: number, topic,
statement (may contain `$...$` formulas), answer, extra accepted answers, solution,
criteria and an optional JSON figure. Tasks are stored in `data/custom-bank.json` (not
committed) and immediately appear in the bank, mock exam and revision. If criteria are
filled in, the answer is graded by AI; otherwise it is checked automatically.

## Implementation highlights

- **Whole-answer, gapless speech.** The client waits for the complete answer, splits it
  into ~260-character chunks, synthesises them in 2 workers and plays them via Web Audio
  back-to-back (0 ms gap). The trade-off is that speech starts after the model finishes
  writing, but there are no pauses in the middle.
- **Voice cache keyed by voice, rate and text** (`voice|rate|text`), so switching a
  voice or persona is heard immediately even if the phrase was already spoken.
- **Synthetic "nobody's" voices.** Built-in references (`narrator`, `tsundere`, `sensei`)
  are generated by Qwen3-TTS-VoiceDesign from a text description
  (`tts/make_voices.py`) — no recordings of real people, no third-party consents.
- **Persona = prompt + voice.** Changing the character switches the voice too;
  teaching rules outrank the character, so even the tsundere never gives the answer.
- **Formulas and speech.** LaTeX is rendered by KaTeX on screen and converted to
  pronounceable Russian for TTS (`\log_2(x-3)` → «логарифм по основанию 2…»).
- **Tasks from the bank are suggested by the model.** On «give me a planimetry task»
  the model replies with a `bank` block; the server resolves it, sends the task to the
  client and attaches it to the dialog with its diagram, solution and criteria.
- **Smoothed analytics.** A topic score is updated as
  `0.65·old + 0.35·new`, so one lucky attempt does not erase history and an improved
  topic moves from "weak" to "strong" on its own. The profile is injected into the
  tutor's system prompt.
- **Optional stress marks.** U+0301 stress marks are stripped before synthesis;
  the stress-marker tool (`OV_STRESS=1`) is off by default — in testing it more often
  hurt ASR («уравнение» → «уровнение»).
- **Answer checking without false positives.** Short answers are compared after
  normalisation (`0,4` = `0.4`, case, spaces, `Ответ:`, `x = `) and the `accept` variants
  are honoured; extended tasks are graded by the model against criteria rather than by
  string comparison.
- **Revision based on the forgetting curve.** A mistake schedules the task for tomorrow;
  successful reviews push it out (1 → 3 → 7 → 21 days) and then mark it mastered; a new
  mistake resets that task's progress. The queue lives in `data/profile.json`.
- **Generator with exact answers.** Variant templates compute parameters and the answer
  with formulas (`lib/generator.mjs`), so the mock exam never contains a wrong key;
  geometry variants reuse the same SVG figure renderer.
- **Photo check against criteria.** `/api/solution` sends the photo only to
  vision-capable models (with fallback), requests strict JSON with criteria and updates
  the profile and revision queue; if the photo is unreadable the model must say so.

## Requirements

- **Ready installer (one exe, ~1.7 GB):** Windows 10/11 x64, ~8.5 GB of disk space; no
  Node.js or Python needed — everything is bundled. The installer needs internet to
  download the OmniVoice and Whisper model weights (~4.7 GB); you can untick the box and
  fetch them later with `setup_models.bat`.
- **NVIDIA GPU with ~6 GB VRAM** — for local voice and speech recognition. Without it the
  app still works: browser voice and browser speech recognition are used instead.
- **An API key for at least one LLM provider** (see «Provider keys»). Keys are not bundled
  into the installer — enter them in the app or in the OpenCode config.
- **For running from source:** Node.js 20+, Python environment installed by the script
  through [`uv`](https://github.com/astral-sh/uv).

## Installation

### Ready installer (everything in one exe)

Download: [GitHub Releases — v0.1.0](https://github.com/WAITEA-SYSY/ege-tutor/releases/tag/v0.1.0) (`EGE-Tutor-Setup.exe`, ~1.7 GB).

Run `EGE-Tutor-Setup.exe` (~1.7 GB) → choose a folder → «Установить». The installer
unpacks the app, Node.js, the Python environment, OmniVoice neural TTS, Whisper speech
recognition and synthetic voices into the chosen folder; with the «Скачать модели» box
ticked (default) it also downloads the OmniVoice and Whisper weights (~4.7 GB) — about
8.5 GB on disk in total. Internet is only needed for that download; untick the box and
run `setup_models.bat` later if you prefer. It creates desktop and Start menu shortcuts
and registers «Удалить ЕГЭ-репетитор» in Apps & Features. The default folder is
`%LOCALAPPDATA%\Programs\EGE-Tutor` (no administrator rights required); any other folder
can be selected. Installing over an existing copy keeps personal data in `data/` and does
not re-download models that are already present.

The first launch takes ~1 minute (OmniVoice and Whisper load). LLM API keys are not
included: click **«🔑 Ключи»** in the app header and paste a provider key. The program can
be removed via Apps & Features or the «Удалить ЕГЭ-репетитор» shortcut — the uninstaller
can either keep the `data` folder or delete everything.

Why the models are not inside the exe: Windows refuses to start executables larger than
4 GB (verified: a 4.1 GB PE file does not launch), while the compressed OmniVoice +
Whisper weights exceed 4 GB. So the exe contains everything except the weights, and the
installer downloads them.

Build the installer from source (requires Node.js, 7-Zip and .NET Framework 4.x/csc):

```powershell
node installer/build-installer.mjs          # → dist/EGE-Tutor-Setup.exe (full, ~1.7 GB)
node installer/build-installer.mjs --tiny   # quick test installer without TTS
```

Inside is a small WinForms stub (folder picker, progress bar, shortcuts, uninstall
registry entry) with a 7z archive appended to it. The optional Qwen3-TTS models (second
engine and voice generator) and `tts/.venv` are not included — install them manually via
`setup_tts.bat` if needed. `dist/` is not committed to the repository.

### From source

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

Keys are never stored in the repository. You can enter them directly in the app: the
**«🔑 Ключи»** button in the header lists providers, saves the baseURL and API key to
`data/keys.json` (locally) and re-checks the models immediately. The app also reads the
OpenCode config at `%USERPROFILE%\.config\opencode\opencode.json` (override with the
`OPENCODE_CFG` env variable). You need at least one OpenAI-compatible provider:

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

Keys from `data/keys.json` take priority over the OpenCode config. Which models appear in
the header is defined in `providers.json` (provider, model, label, whether it supports
images). After editing keys press «Проверить» or call `GET /api/reload`.

## Running

**Desktop app:** the «ЕГЭ-репетитор» shortcut opens a separate window (Chrome `--app`
mode, no address bar or tabs). The server and TTS start automatically and shut down when
the window is closed. Clicking again while the window is open does not spawn another one.
If the shortcut is gone, recreate it:

```powershell
cd ege-tutor
powershell -ExecutionPolicy Bypass -File launcher\install-shortcut.ps1
```

How it works: shortcut → `wscript.exe launcher\start.vbs` (no console window) →
`launcher/launcher.mjs` → server + Chrome window. Startup log: `data\server.log`.
The browser profile lives in `data\app-profile` and does not touch your main Chrome.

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

## Voice and TTS

The main voice is **OmniVoice** (k2-fsa/OmniVoice, 0.6B, 600+ languages, CC-BY-NC
weights) running on your GPU via a separate service `tts\ov_service.py` (port 7788,
environment `tts\ov.venv`). **RTF 0.17–0.39**: a 10-second phrase takes ~1.5–2 s, i.e.
3–6× faster than real time. The indicator at the bottom shows `● нейро-TTS` (local) or
`○ браузерный` (service not running, falls back to the browser voice).

- Voices are **synthetic references** in `data/tts/voices/<id>/ref.wav` + `ref.txt`
  (built-in: `narrator` — warm female, `tsundere` — tsundere, `sensei` — sensei, plus
  any you add). All built-in samples were generated by Qwen3-TTS-VoiceDesign
  (`tts\make_voices.py`) from text descriptions: they belong to no real person and need
  no one's consent. OmniVoice clones such a sample via `create_voice_clone_prompt`
  ("voice design → clone"). If a voice has no `ref.wav`, OmniVoice falls back to **voice
  design** using `VOICE_SPECS[id]["instruct"]`.
- **Voice selection.** A persona sets its own voice: switching the character
  (Цундере/Сенсей/Обычный) switches the voice dropdown automatically and saves it. You
  can also pick a voice manually; that overrides the persona voice until the next
  persona change.
- **Speech starts after the full answer, but is gapless.** The client splits the
  finished answer into ~260-character chunks, synthesises them in 2 workers and schedules
  them back-to-back via Web Audio (0 ms gap).
- Speakable formulas (`latexToSpeech`) are pronounced as «логарифм по основанию 5» etc.
- Speech rate is a tempo multiplier (linear resampling); quality is best at 0.9–1.15×.
  Stress marks (U+0301) are stripped before synthesis; the optional stress-marker tool
  (`OV_STRESS=1`) is off by default.
- The browser voice remains a fallback: choose «🖥 Браузерный (быстрый)» in the dropdown
  or simply don't start the TTS service.
- A second engine is still included — **Qwen3-TTS 1.7B** (`tts\tts_service.py`,
  `tts\.venv`, Russian stress LoRA). It is more accurate with stress but slower
  (RTF ~1.7). Stop OmniVoice and run
  `tts\.venv\Scripts\python.exe tts\tts_service.py`: the API is the same, server and
  client stay unchanged.

First run: `setup_omni.bat` (Python 3.13 environment + torch CUDA + omnivoice + model
download, ~3.3 GB). After that `start.bat` or the desktop shortcut brings up both the
server and OmniVoice in the background (logs in `data\server.log` and `data\tts.log`)
and stops them when the window closes. Manual TTS launch:
`tts\ov.venv\Scripts\python.exe tts\ov_service.py` (models are looked up in
`tts\models\`, fetched by `tts\fetch.py` with resume and 24 threads).
Dialogue mode also needs Whisper (~1.6 GB):
`tts\fetch.py openai/whisper-large-v3-turbo`. It loads in ~4 s and takes ~1.6 GB VRAM
(~5.6 GB total together with OmniVoice).

### Custom voices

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

Keep each reference **5–10 seconds**: shorter than 2 s is unstable, longer than 20 s
slows generation dramatically (RTF 10+ instead of ~0.4). OmniVoice takes one reference
per call (there is no multi-clip array in the API), so **don't concatenate several
takes into one `ref.wav`** — keep them as separate voices and switch between them.

## Voice dialogue mode

The **🗣 Диалог** button in the composer enables the hands-free voice loop:

1. listen → 2. transcribe → 3. send to the model → 4. speak the answer → 5. listen again.

- End of utterance is detected by silence (~0.9 s) via browser VAD; if you say nothing,
  it simply keeps listening.
- Recognition is **Whisper-large-v3-turbo** inside `ov_service.py` (the same process as
  TTS); `POST /api/asr` accepts 16 kHz WAV. After warm-up **RTF 0.05–0.12**: 5 seconds
  of speech are transcribed in 0.2–0.4 s. Language is forced to Russian (`OV_ASR_LANG`),
  so short phrases don't drift into Ukrainian/Polish. Whisper converts numbers to digits
  («восемнадцать» → «18») — a plus for maths.
- The button shows the state: `🗣 слушаю…` → `🗣 распознаю…` → `🗣 Диалог · вкл`. `⏹`
  stops both speech and dialogue mode.
- If local ASR is unavailable, **browser recognition** (Chrome, needs internet, audio
  goes to Google) is used as a fallback. That path is not local.
- The microphone permission is asked once. `127.0.0.1` is a secure context; on a phone
  via `http://192.168.x.x:7777` the browser blocks the microphone — use HTTPS or a tunnel.
- Disable recognition completely with `OV_ASR=0` before starting TTS.

**Voice input into the box.** 🎤 or Ctrl+Space transcribes into the input (local ASR or
browser). **Photo.** 📷, Ctrl+V or the phone camera; images are downscaled to 1400 px.
When a dialog contains a photo, fallback models are limited to vision-capable ones.

## Personas

The dropdown next to the voice. A persona sets two layers at once:

- *model character* — an extra block appended to the system prompt on the server;
- *voice* — preferred voice, pitch and rate.

There are three personas (`personas.json`):

| Persona | Character | Voice |
|---|---|---|
| 🎓 Обычный | neutral tutor | `narrator` (synthetic warm female), 1.0× |
| 💢 Цундере | proud, sharp-tongued, praises through denial, genuinely wants you to understand; rhymes, teases, may swear when the student is lazy or jokes | `anime` («Аниме-цундере») or `synth` («Синтетический») if generated, otherwise `tsundere` — all synthetic; rate 1.06× |
| 🥋 Сенсей | strict but fair mentor, demands order in written solutions | `sensei` (synthetic, male, low), rate 0.94× |

Voice character is defined by the reference clip (and its description for voice design);
the pitch slider was removed — OmniVoice does not change pitch on the fly.

The tsundere avatar in chat becomes 💢 and the bubble gets a pink border. Teaching rules
outrank the character: she never gives the answer even if asked.

To add a persona: append an object to `personas.json` (`id`, `name`, `emoji`, `prompt`,
`rateMul`, `testPhrase`), add a voice with the same `id` to `VOICE_SPECS` in
`tts\ov_service.py` (description `instruct` and label), optionally put
`data\tts\voices\<id>\ref.wav` + `ref.txt`, restart TTS and call `/api/reload`. The
persona is saved with the session, so old dialogs reopen with the character they were
held with.

## Task banks and diagrams

**Task banks.** 71 tasks in `banks/`:

- `math.json` — 23 tasks (№1–19, including 13, 15, 16, 18, 19 with ФИПИ criteria);
- `inf.json` — 20 tasks (number systems, logic, algorithms, networks, game theory);
- `russian.json` — 28 tasks (stress, paronyms, spelling, punctuation, essay 27 with criteria).

Clicking a task starts a new dialog with the task attached to the context. The model
sees the statement, reference answer, solution and criteria, but is forbidden to give the
answer — only to guide step by step. The statement stays in the bar above the input and
can be removed with ×. Tasks with ambiguous text answers have an `accept` field listing
allowed variants for automatic checking (e.g. «проницательный» or «тонкий»).

**Generator and custom tasks.** Besides the bank there is a parametrised variant
generator (`lib/generator.mjs`, `POST /api/generate`) and adding your own tasks via the
«+» button next to «Банк задач» (`POST /api/bank/tasks`, stored in
`data/custom-bank.json`). Custom task fields: number, topic, statement, answer, `accept`,
solution, criteria and optional `figure` in the same format as the `figure` block.

**Diagrams.** For geometry the tutor draws the scheme itself — not an AI image, but a
precise SVG built by the app. The model sends the figure description, the app computes
the scale and renders it:

````
```figure
{"points":{"C":[0,0],"A":[0,6],"B":[8,0]},
 "segments":["CA","CB","AB"],
 "right":[{"at":"C","a":"A","b":"B"}],
 "circles":[{"center":[2,2],"r":2}],
 "texts":[{"at":[-0.7,3],"text":"6"}]}
```
````

Supported: `points` (arbitrary units, y axis up, scale chosen automatically), `segments`
(`"AB"` or coordinates, `{"p":"AB","dash":true}` for dashed), `polygons` (fill),
`circles` (centre as coordinates or point name), `arcs` (angle arc at a vertex), `right`
(right-angle mark), `ticks` (equal-side tick marks, `n` per side), `texts` (labels),
`hideLabels`. Vertex labels are placed automatically outside the figure. The model
rules live in `PROMPTS.math` in `server.mjs`.

**The model can send tasks from the bank.** You don't have to click the list: ask «дай
задачу по планиметрии» and the server passes the bank catalogue (id · number · topic ·
statement start · `[has diagram]`) to the model, which answers with a block:

````
```bank
{"id":"math-1-1"}
```
````

(`{"number":3}` by number, `{"topic":"Планиметрия"}` by topic). The server resolves the
task in the bank, sends it to the client as a `task` event; the client shows a task card
with the statement and diagram, attaches the task to the dialog (task bar above the
input, highlight in the list, saved in the session) — from there the tutor uses the
reference solution and criteria from the bank. If the model still duplicates the drawing
in its own `figure` block, the duplicate is dropped. A bank task's diagram is the `figure`
field in `banks/*.json`, same format as the `figure` block (`math-1-1`, `math-1-2`,
`math-6-1`, `math-8-1` already have one).

## Student analytics

The app keeps a student profile in `data/profile.json` and updates it as you study.

- **Grading an attempt.** After a solution, the dialog is sent to a methodologist model
  (`POST /api/assess`): it determines `solved` (yes/partial/no), `score` 0..1, topics,
  error types («doesn't know the formula», «arithmetic error», «doesn't finish»…), what
  to work on and a one-line summary.
- **When it runs.** Manually via the **🏁 Разбор** button in the task bar (the result is
  shown as a card in chat). Automatically and silently when you abandon a task: pick
  another bank task, press «Новый диалог», switch subject — if the attempt had at least
  2 student messages.
- **How it accumulates.** Per topic: number of attempts, correct/partial/failed, up to 4
  "what to improve" notes and a smoothed score
  `score = 0.65·score + 0.35·new_attempt` — recent attempts weigh more, but one lucky
  attempt does not erase history. Error types are counted globally; the last 20 attempts
  are kept in history.
- **The 📊 Прогресс panel** (sidebar button, also shows the overall score): overall
  percentage, topics with bars (red weak, yellow mid, green strong), a **«Что проработать»**
  block with reasons and a **«Дай задачу»** button that asks the tutor for a bank task on
  that topic, frequent errors and a reset button.
- **The tutor adapts.** A profile summary (weak/strong topics, frequent errors) is added
  to the system prompt: more intermediate questions and basic-formula checks in weak
  topics, shorter hints and harder tasks in strong ones.

Reset: the reset button in the panel or `DELETE /api/profile`. You can also delete
`data/profile.json` manually.

## Models, truncation and formulas

**Models.** The list is in `providers.json`, the dropdown is in the header, 👁 means
vision-capable. If a model fails (429/503/timeout), the server moves to the next live one
and tells you in chat which one it switched to. The «Проверить» button pings all of them.

**Truncated answers.** Providers (Gemini in particular) sometimes cut the stream
mid-sentence: 60–250 characters arrive and the stream closes with `finish_reason: stop`
or none at all. Therefore:

- the answer limit is raised to 3000 tokens (`max_tokens` in `server.mjs`) — at 1200 the
  model's "thinking" ate the budget and answers were cut or empty;
- the client checks for truncation (`looksCut`: unclosed `$$`/code fence, dangling comma,
  long sentence without a final period) and **re-requests** the answer, keeping the
  longer variant; the footer shows `· повтор`;
- if a provider returned part of the text and then failed, the server does not mix in
  another model's answer (that produced gibberish) — it closes the turn and the client
  re-requests;
- `data\server.log` records a line per answer:
  `[chat] Gemini 3.5 Flash Lite: 374 симв., finish=stop, done=true` — `finish=нет,
  done=false` means the stream was cut on the provider side.

**Formulas** are rendered by KaTeX, never shown as raw LaTeX.

## PWA and mobile view

Manifest + service worker: installable to the phone home screen; the shell is cached
(the API never is — it carries live answers). On narrow screens the sidebar becomes a
slide-out drawer opened by ☰, the header wraps, and the composer plus buttons stay under
your thumb.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/providers` | models and whether keys are configured |
| GET | `/api/health` | pings all models |
| GET/POST | `/api/keys` | provider list and key status / save a key to `data/keys.json` |
| GET | `/api/banks` | list of banks |
| GET | `/api/bank?subject=math` | tasks of a bank |
| GET | `/api/personas` | personas (prompt + voice) |
| GET | `/api/sessions` | saved sessions |
| POST | `/api/sessions` | save a session |
| GET/DELETE | `/api/sessions/:id` | load / delete |
| POST | `/api/chat` | SSE stream `{messages, modelId, subject, taskId}` |
| GET | `/api/profile` | student statistics: topics, errors, weak spots, recommendations + `reviews` (revision queue) |
| DELETE | `/api/profile` | reset statistics |
| POST | `/api/assess` | grade an attempt `{subject, taskId, messages, modelId?}` → updates profile |
| POST | `/api/exam` | grade a mock exam `{subject, items:[{taskId, answer}]}` → results, profile, revision |
| POST | `/api/solution` | check a handwritten solution from a photo `{subject, taskId, image}` (vision model) |
| POST | `/api/generate` | generate variants `{subject, count}` (math / inf) |
| POST | `/api/bank/tasks` | add a custom task to the bank (saved to `data/custom-bank.json`) |
| GET/POST | `/api/tts/health`, `/api/tts` | local neural TTS |
| POST | `/api/tts/reload` | re-read voices (after `add_voice.py`) |
| GET/POST | `/api/asr/health`, `/api/asr` | local speech recognition |

## Files

- `server.mjs` — server: static files, banks, sessions, chat with fallback, profile, `/api/assess`, `/api/exam`, `/api/solution`, `/api/generate`, custom tasks.
- `lib/analyze.mjs` — pure student analytics (no fs/network): scores, summary, recommendations, answer checking (`normalizeAnswer`/`answersMatch`), revision queue, task selection, JSON extraction.
- `lib/generator.mjs` — parametrised variant generator with exact answers (maths, computer science).
- `lib/tasks.mjs` — validation and merging of custom tasks from `data/custom-bank.json`.
- `launcher/launcher.mjs` — starts the server and the app window.
- `launcher/start.vbs` — launch without a console window (from the shortcut).
- `launcher/install-shortcut.ps1` — creates desktop and Start menu shortcuts.
- `providers.json` — list of models.
- `personas.json` — tutor characters (prompt + voice/rate).
- `banks/*.json` — task banks.
- `public/index.html` — the whole UI.
- `public/figure.js`, `public/text.js` — pure client functions (diagrams, text parsers) kept separate for tests.
- `public/app.ico` — app and shortcut icon.
- `public/sw.js`, `public/manifest.webmanifest`, `public/icon-*.png` — PWA.
- `docs/screenshots/` — README screenshots.
- `test/` — automated tests (`npm test`).
- `tts/ov_service.py` — local OmniVoice + Whisper (port 7788).
- `tts/tts_service.py` — optional second engine, Qwen3-TTS (same API).
- `tts/add_voice.py` — build your own voice reference from WAV.
- `tts/make_voices.py` — synthetic voices via Qwen3-TTS-VoiceDesign.
- `tts/voice_texts.md` — sample phrases for recording your voice.
- `installer/build-installer.mjs` — builds the offline one-exe installer (staging, csc, 7z, concatenation).
- `setup_models.bat` — downloads the OmniVoice and Whisper models if the installer was run without the «Скачать модели» box.
- `installer/installer.cs` — installer stub exe (folder picker, progress, shortcuts, registry, venv retargeting).
- `installer/uninstaller.cs` — uninstaller (keep `data` or delete everything).
- `data/sessions/` — saved dialogs (created automatically).
- `data/tts/voices/` — voice references (created automatically, not committed).
- `data/profile.json` — accumulated student statistics and revision queue.
- `data/custom-bank.json` — custom tasks added through the UI (created automatically, not committed).
- `data/keys.json` — provider API keys entered via «🔑 Ключи» (created automatically, not committed).
- `data/server.log` — app startup and chat log.

## Tests

```powershell
npm test        # = node --test, Node 20+ built-in runner, no dependencies
```

`test/` (35 tests) covers the most fragile parts:

- `figure.test.mjs` — diagram rendering (`public/figure.js`): triangles, right angle,
  dashed lines, circles, arcs, tick marks, hidden labels, y-up coordinates, HTML
  escaping, graceful failure on bad JSON;
- `text.test.mjs` — `looksCut` (truncated answers: dangling comma, unclosed `$$`,
  unclosed code fence), `splitForTts`, `cleanSpeechText` (figure JSON is never spoken),
  `latexToSpeech` (formulas → pronounceable Russian);
- `analyze.test.mjs` — analytics (`lib/analyze.mjs`): 0.65/0.35 score smoothing,
  weak/mid/strong levels, recommendations, note/history limits, bank task selection,
  JSON extraction from model replies;
- `features.test.mjs` — answer normalisation and matching (`0,4` = `0.4`, `accept`),
  revision schedule (1 → 3 → 7 → 21 days), topic task selection, variant generator
  (answers match the formulas), custom task validation and merging;
- `banks.test.mjs` — validates all banks: required fields, unique ids, diagrams render
  and reference existing points.

## Not included in the repository

- `data/` — dialog history, student statistics, the browser profile, logs, local API keys
  in `data/keys.json` (personal data);
- `dist/` — built installers (build locally, not committed);
- `tts/models/`, `tts/*.venv/`, `node_modules/` — downloaded or installed locally.

## Limitations

- **Platform:** the launcher and `.bat` files are Windows-only. The server and the web UI
  work anywhere with Node 20+.
- **GPU:** local voice and recognition need an NVIDIA GPU with ~6 GB VRAM. Without it the
  app falls back to browser voice and browser speech recognition.
- **Phone microphone** over `http://<LAN-IP>:7777` is blocked by browsers: microphone
  access requires `localhost` or HTTPS.
- **Task bank** is a starter set (71 tasks), not the full ФИПИ bank. Add tasks via «+»
  next to the bank (custom tasks) or manually in `banks/<subject>.json` followed by
  `/api/reload`. The variant generator covers only some numbers (maths 1, 3, 5, 7;
  computer science 1, 4).
- **Photo checks and extended answers** depend on the vision/LLM model: handwriting may
  be recognised imperfectly, and free providers have rate limits.
- **Free LLM providers** are rate-limited and may cut responses — the client detects and
  retries them, but a paid key is more reliable.
- **This is a hobby project:** there are automated tests (`npm test`, 35 of them), but no
  CI; the whole UI is one `public/index.html` with no build step.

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
