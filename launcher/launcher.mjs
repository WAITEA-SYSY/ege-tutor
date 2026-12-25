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
import { get as httpGet } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(HERE, '..');
const PORT = Number(process.env.PORT || 7777);
const TTS_PORT = Number(process.env.TTS_PORT || 7788);
const URL = `http://127.0.0.1:${PORT}`;
const DATA = join(APP_DIR, 'data');
const PROFILE = process.env.APP_PROFILE_DIR || join(DATA, 'app-profile');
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
    const marker = PROFILE.replace(/'/g, "''");
    const ps =
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | ` +
      `Where-Object { $_.CommandLine -like '*${marker}*' } | ` +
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
function killPidTree(pid) {
  if (!pid) return Promise.resolve();
  return new Promise((resolve) => {
    execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}
function pidsByPort(port) {
  return new Promise((resolve) => {
    const ps = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s)));
    });
  });
}
function httpJson(port, path, timeout = 900) {
  return new Promise((resolve) => {
    const req = httpGet({ host: '127.0.0.1', port, path, timeout }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

// TTS запускается вместе с окном и останавливается при его закрытии.
// Если OmniVoice уже работает (например, остался от прошлого запуска) — «усыновляем»
// его и всё равно гасим при закрытии окна; чужие сервисы на порту не трогаем.
async function startTts() {
  if (await portOpen(TTS_PORT, 400)) {
    const health = await httpJson(TTS_PORT, '/health');
    if (health && health.ok && String(health.engine || '').toLowerCase().includes('omnivoice')) {
      const pids = await pidsByPort(TTS_PORT);
      log('TTS уже запущен (OmniVoice) — остановлю его при закрытии окна' + (pids.length ? `, pid ${pids.join(',')}` : ''));
      return { adopted: true, proc: null, pids };
    }
    log('порт TTS занят другим сервисом — не трогаю его');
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
  return { adopted: false, proc, pids: [] };
}

async function stopTts(tts) {
  if (!tts) return;
  log(tts.proc ? 'останавливаю TTS, запущенный лаунчером' : 'останавливаю TTS, работавший до запуска окна');
  if (tts.proc) {
    await killPidTree(tts.proc.pid);
    for (let i = 0; i < 8; i++) {
      await sleep(250);
      if (!(await portOpen(TTS_PORT, 250))) return;
    }
  }
  if (await portOpen(TTS_PORT, 300)) {
    log(`TTS всё ещё слушает порт ${TTS_PORT} — останавливаю процесс на порту`);
    await killByPort(TTS_PORT);
    await sleep(500);
  }
  if (await portOpen(TTS_PORT, 250)) log('не удалось остановить TTS — порт всё ещё занят');
  else log('TTS остановлен');
}

async function stopServer(server) {
  if (!server) {
    log('сервер был запущен не мной — оставляю работать');
    return;
  }
  log('останавливаю сервер, который запустил лаунчер');
  await killPidTree(server.pid);
  for (let i = 0; i < 6; i++) {
    await sleep(250);
    if (!(await portOpen(PORT, 250))) return;
  }
  if (await portOpen(PORT, 300)) await killByPort(PORT);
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

  const browser = process.env.APP_BROWSER || findBrowser();
  if (!browser) {
    log('Chrome/Edge не найден — открываю браузером по умолчанию');
    execFile('cmd.exe', ['/c', 'start', '', URL], { windowsHide: true });
    await stopServer(server);
    return;
  }

  // TTS стартует вместе с окном: модель грузится параллельно, клиент ждёт /api/tts/health.
  tts = await startTts();

  const args = [
    `--app=${URL}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--disable-features=Translate,MediaRouter',
    '--window-size=1280,900',
  ];

  log(`запускаю окно приложения: ${browser}`);
  // .mjs/.js в APP_BROWSER — тестовый «браузер»-заглушка (спит и завершается)
  const fakeJs = /\.(mjs|cjs|js)$/i.test(browser);
  const win = spawn(fakeJs ? process.execPath : browser, fakeJs ? [browser] : args, { detached: false, stdio: 'ignore', windowsHide: false });
  log('окно открыто — жду закрытия');

  const exit = await new Promise((resolve) => {
    win.once('exit', (code, signal) => resolve({ code, signal, error: null }));
    win.once('error', (e) => resolve({ error: e }));
  });
  if (exit.error) log('ошибка запуска браузера: ' + exit.error.message);
  else log(`процесс окна завершился (код ${exit.code ?? '—'})`);

  // Обычно процесс Chrome живёт ровно столько, сколько открыто окно приложения.
  // Если окно ушло в уже работающий процесс Chrome (или остались дочерние процессы) —
  // ждём, пока ВСЕ окна этого профиля закроются, и только тогда гасим сервисы.
  let remaining = [];
  for (let i = 0; i < 8; i++) {
    await sleep(350);
    remaining = await chromePidsWithProfile();
    if (remaining.length === 0) break;
  }
  if (remaining.length > 0) {
    log('окно приложения работает в уже запущенном процессе Chrome — жду его закрытия');
    while (true) {
      await sleep(1500);
      remaining = await chromePidsWithProfile();
      if (remaining.length === 0) break;
    }
    log('все окна приложения закрыты');
  }

  log('окно закрыто — останавливаю TTS и сервер');
  await stopTts(tts);
  await stopServer(server);
}

main().catch((e) => {
  log('критическая ошибка: ' + (e?.stack || e));
  process.exit(1);
});
