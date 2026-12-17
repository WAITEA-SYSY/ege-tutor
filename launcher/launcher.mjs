// Запуск «ЕГЭ-репетитор» как обычного приложения Windows.
// 1) поднимает локальный сервер (Node, порт 7777), если он ещё не работает;
// 2) поднимает локальный нейро-TTS OmniVoice (порт 7788) в фоне, если его ещё нет;
// 3) открывает отдельное окно Chrome в режиме приложения;
// 4) когда окно закрыли — гасит сервер и TTS, которые запустил сам.
//
// Запускается из ярлыка через start.vbs (без чёрного окна консоли).

import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, openSync, appendFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(HERE, '..');
const PORT = Number(process.env.PORT || 7777);
const TTS_PORT = Number(process.env.TTS_PORT || 7788);
const URL = `http://127.0.0.1:${PORT}`;
const DATA = join(APP_DIR, 'data');
const PROFILE = join(DATA, 'app-profile');
const LOG = join(DATA, 'server.log');
const TTS_LOG = join(DATA, 'tts.log');

const OV_PY = join(APP_DIR, 'tts', 'ov.venv', 'Scripts', 'python.exe');
const OV_SVC = join(APP_DIR, 'tts', 'ov_service.py');

mkdirSync(DATA, { recursive: true });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { appendFileSync(LOG, line); } catch {}
}

function portOpen(port, timeout = 700) {
  return new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeout);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const c = [
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  return c.find((p) => p && existsSync(p)) || null;
}

function chromePidsWithProfile() {
  return new Promise((resolve) => {
    const ps =
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | ` +
      `Where-Object { $_.CommandLine -like '*app-profile*' } | ` +
      `Select-Object -ExpandProperty ProcessId`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    });
  });
}

function killByPort(port) {
  const ps = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, () => resolve());
  });
}

async function startTts() {
  if (await portOpen(TTS_PORT, 400)) {
    log('TTS уже работает — переиспользую');
    return null;
  }
  if (!existsSync(OV_PY) || !existsSync(OV_SVC)) {
    log('TTS-окружение не найдено (tts/ov.venv) — работаем на браузерном голосе');
    return null;
  }
  log('TTS не запущен — стартую OmniVoice');
  const out = openSync(TTS_LOG, 'a');
  const proc = spawn(OV_PY, ['-u', '-W', 'ignore', OV_SVC], {
    cwd: APP_DIR,
    stdio: ['ignore', out, out],
    windowsHide: true,
    env: {
      ...process.env,
      OV_PORT: String(TTS_PORT),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      HF_HUB_DISABLE_PROGRESS_BARS: '1',
      TQDM_DISABLE: '1',
    },
  });
  proc.on('exit', (code) => log(`TTS завершился, код ${code}`));
  // ждём загрузки модели (до 90 с), но окно не держим
  return proc;
}

async function main() {
  let server = null;
  let tts = null;
  const already = await portOpen(PORT);

  if (!already) {
    log('сервер не запущен — стартую');
    const out = openSync(LOG, 'a');
    server = spawn(process.execPath, [join(APP_DIR, 'server.mjs')], {
      cwd: APP_DIR,
      stdio: ['ignore', out, out],
      windowsHide: true,
      env: { ...process.env, PORT: String(PORT), TTS_PORT: String(TTS_PORT) },
    });
    server.on('exit', (code) => log(`сервер завершился, код ${code}`));

    let ok = false;
    for (let i = 0; i < 100; i++) {
      await sleep(200);
      if (await portOpen(PORT, 400)) { ok = true; break; }
    }
    if (!ok) log('сервер не поднялся за 20 с — открываю браузер всё равно');
  } else {
    log('сервер уже работает — переиспользую');
  }

  // TTS стартует параллельно: окно откроется сразу, а клиент сам дождётся /api/tts/health
  tts = await startTts();

  const browser = findBrowser();
  if (!browser) {
    log('Chrome/Edge не найден — открываю браузером по умолчанию');
    execFile('cmd.exe', ['/c', 'start', '', URL], { windowsHide: true });
    return;
  }

  const args = [
    `--app=${URL}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter',
    '--window-size=1280,900',
  ];

  log(`запускаю окно приложения: ${browser}`);
  const win = spawn(browser, args, { detached: false, stdio: 'ignore', windowsHide: false });

  await new Promise((resolve) => {
    win.on('exit', resolve);
    win.on('error', (e) => { log('ошибка запуска браузера: ' + e.message); resolve(); });
  });

  for (let i = 0; i < 20; i++) {
    const pids = await chromePidsWithProfile();
    if (pids.length === 0) break;
    await sleep(500);
  }

  const stillOpen = (await chromePidsWithProfile()).length > 0;
  if (stillOpen) {
    log('окно приложения ещё открыто в другом процессе — сервер оставляю');
    return;
  }

  if (server) {
    log('окно закрыто — останавливаю сервер, который запустил сам');
    server.kill();
    await sleep(400);
    if (await portOpen(PORT, 300)) await killByPort(PORT);
  } else {
    log('сервер был запущен не мной — оставляю работать');
  }

  if (tts) {
    log('окно закрыто — останавливаю TTS, который запустил сам');
    tts.kill();
    await sleep(400);
    if (await portOpen(TTS_PORT, 300)) await killByPort(TTS_PORT);
  }
}

main().catch((e) => {
  log('критическая ошибка: ' + (e?.stack || e));
  process.exit(1);
});
