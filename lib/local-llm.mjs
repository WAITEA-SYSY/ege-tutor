// Локальная LLM для ЕГЭ-репетитора: всё ставится в <папку приложения>/local-llm.
// Скачивает llama.cpp (Vulkan + CPU) и GGUF-модель Qwen3 4B Instruct 2507 (Q4_K_M),
// запускает llama-server на 127.0.0.1 и даёт OpenAI-совместимый /v1/chat/completions.
// Работает без API-ключа и без интернета после установки.
import {
  createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync,
  statSync, rmSync, renameSync, unlinkSync, readdirSync, openSync, closeSync, appendFileSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export const LOCAL_PROVIDER = 'local';
export const LOCAL_MODEL_ID = 'qwen3-4b-instruct-2507';
export const LOCAL_MODEL_LABEL = 'Qwen3 4B (локальная)';
export const LOCAL_MODEL_FILE = 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf';
export const LOCAL_MODEL_BYTES = 2497281120;
export const LOCAL_MODEL_URL = 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf?download=true';
const LOCAL_API_KEY = 'ege-local';
const PINNED_TAG = 'b13710';
const FALLBACK_RUNTIME = {
  vulkan: { name: `llama-${PINNED_TAG}-bin-win-vulkan-x64.zip`, size: 31191983 },
  cpu: { name: `llama-${PINNED_TAG}-bin-win-cpu-x64.zip`, size: 27791539 },
};
const BACKENDS = ['vulkan', 'cpu'];
const MAX_ATTEMPTS = 6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => Object.assign(new Error('установка отменена'), { name: 'AbortError' });

function runtimeFallback(tag = PINNED_TAG) {
  const base = `https://github.com/ggml-org/llama.cpp/releases/download/${tag}`;
  const assets = {};
  for (const b of BACKENDS) {
    const name = `llama-${tag}-bin-win-${b}-x64.zip`;
    assets[b] = {
      name,
      url: `${base}/${name}`,
      size: FALLBACK_RUNTIME[b]?.size || 0,
    };
  }
  return { tag, assets };
}

// Ищем свежую сборку llama.cpp для Windows x64 (на GitHub Releases).
// Если API недоступен/лимит — берём закреплённую сборку b13710.
async function resolveRuntime(fetchImpl = fetch) {
  try {
    const r = await fetchImpl('https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20', {
      headers: { 'User-Agent': 'ege-tutor-local-llm', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    if (r.ok) {
      const list = await r.json();
      for (const rel of Array.isArray(list) ? list : []) {
        const assets = rel.assets || [];
        const found = {};
        for (const b of BACKENDS) {
          const rx = new RegExp(`^llama-(b\\d+)-bin-win-${b}-x64\\.zip$`);
          const a = assets.find((x) => rx.test(x.name || ''));
          if (!a) continue;
          const tag = (a.name.match(rx) || [])[1];
          found[b] = {
            name: a.name,
            tag,
            url: a.browser_download_url || `https://github.com/ggml-org/llama.cpp/releases/download/${rel.tag_name}/${a.name}`,
            size: Number(a.size) || FALLBACK_RUNTIME[b]?.size || 0,
          };
        }
        if (found.vulkan && found.cpu && found.vulkan.tag === found.cpu.tag) {
          return { tag: found.vulkan.tag, assets: { vulkan: found.vulkan, cpu: found.cpu } };
        }
      }
    }
  } catch {}
  return runtimeFallback();
}

function extractZip(zip, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const attempts = [
    ['tar.exe', ['-xf', zip, '-C', dest]],
    ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `Expand-Archive -LiteralPath ${psQuote(zip)} -DestinationPath ${psQuote(dest)} -Force`]],
  ];
  let lastErr = 'не удалось распаковать архив';
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8', timeout: 180000 });
    if (r.status === 0) return;
    lastErr = `${cmd}: ${(r.stderr || r.stdout || '').trim().slice(0, 240) || 'ошибка ' + r.status}`;
  }
  throw new Error(lastErr);
}

function findExeRel(dir, depth = 0) {
  if (!existsSync(dir) || depth > 3) return null;
  if (existsSync(join(dir, 'llama-server.exe'))) return 'llama-server.exe';
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const r = findExeRel(join(dir, e.name), depth + 1);
    if (r) return e.name + '/' + r;
  }
  return null;
}

function killTreeSync(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      return;
    } catch {}
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
}

function removeFile(p) {
  try { if (existsSync(p)) unlinkSync(p); } catch {}
}

// PID процесса, слушающего TCP-порт (Windows, netstat). Нужен, чтобы остановить
// llama-server, доставшийся от прошлого запуска (adopted), и освободить VRAM.
function pidListeningOnPort(port) {
  if (process.platform !== 'win32') return null;
  try {
    const r = spawnSync('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
    for (const line of (r.stdout || '').split(/\r?\n/)) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
      if (m && Number(m[1]) === Number(port)) return Number(m[2]);
    }
  } catch {}
  return null;
}

function isLlamaPid(pid) {
  try {
    const r = spawnSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
    return /llama-server/i.test(r.stdout || '');
  } catch { return false; }
}

export function createLocalLlm({ appDir, port = Number(process.env.LOCAL_LLM_PORT || 7790), contextSize = Number(process.env.LOCAL_LLM_CTX || 12288), fetchImpl = fetch } = {}) {
  if (!appDir) throw new Error('createLocalLlm: нужен appDir');
  const dir = join(appDir, 'local-llm');
  const tmpDir = join(dir, 'tmp');
  const runtimeDir = join(dir, 'runtime');
  const modelsDir = join(dir, 'models');
  const metaFile = join(dir, 'meta.json');
  const logFile = join(appDir, 'data', 'local-llm.log');
  const modelPath = join(modelsDir, LOCAL_MODEL_FILE);
  const apiBase = `http://127.0.0.1:${port}`;
  const baseURL = `${apiBase}/v1`;
  const apiKey = LOCAL_API_KEY;

  let job = null;
  let lastError = '';
  let startupError = '';
  const engine = { child: null, pids: [], backend: null, starting: null, ready: false, adopted: false, error: '' };

  const logLine = (msg) => {
    try {
      mkdirSync(dirname(logFile), { recursive: true });
      appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`);
    } catch {}
  };
  const readLogTail = (n = 500) => {
    try { return readFileSync(logFile, 'utf8').slice(-n).replace(/\s+/g, ' ').trim(); } catch { return ''; }
  };

  function readMeta() {
    try {
      if (!existsSync(metaFile)) return null;
      const j = JSON.parse(readFileSync(metaFile, 'utf8'));
      if (!j || typeof j !== 'object' || !j.runtime || !j.runtime.backends) return null;
      return j;
    } catch { return null; }
  }
  function writeMeta(meta) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  }

  // Установлена ли модель: есть модель нужного размера и хотя бы один рабочий runtime.
  function isInstalled() {
    const meta = readMeta();
    if (!meta) return false;
    try {
      if (!existsSync(modelPath)) return false;
      const need = Number(meta.model?.size || LOCAL_MODEL_BYTES);
      const sz = statSync(modelPath).size;
      if (!(sz > 0) || (need > 0 && sz < Math.floor(need * 0.98))) return false;
    } catch { return false; }
    for (const b of BACKENDS) {
      const info = meta.runtime?.backends?.[b];
      if (info && info.exe && existsSync(join(dir, info.dir || `runtime/${b}`, info.exe))) return true;
    }
    return false;
  }

  function modelPresent() {
    try {
      if (!existsSync(modelPath)) return false;
      const sz = statSync(modelPath).size;
      return sz >= Math.floor(LOCAL_MODEL_BYTES * 0.98);
    } catch { return false; }
  }

  function partialBytes() {
    let sum = 0;
    const addParts = (d) => {
      try {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) { addParts(join(d, e.name)); continue; }
          if (!e.name.endsWith('.part')) continue;
          try { sum += statSync(join(d, e.name)).size; } catch {}
        }
      } catch {}
    };
    addParts(dir); // .part лежат и в tmp/ (runtime), и в models/ (модель)
    return sum;
  }

  function backendOrder(meta) {
    const last = meta?.runtime?.lastBackend;
    const list = BACKENDS.filter((b) => meta?.runtime?.backends?.[b]);
    if (last && list.includes(last)) return [last, ...list.filter((b) => b !== last)];
    return list;
  }

  async function isHealthy(timeoutMs = 900) {
    try {
      const r = await fetchImpl(`${apiBase}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return false;
      const j = await r.json().catch(() => ({}));
      return j.status === 'ok' || j.status === 'no slot available' || r.ok;
    } catch { return false; }
  }

  async function waitHealthy(child, timeoutMs, backend) {
    const t0 = Date.now();
    let last = '';
    while (Date.now() - t0 < timeoutMs) {
      if (child && child.exitCode !== null) {
        throw new Error(`процесс завершился (код ${child.exitCode})${readLogTail(260) ? ': ' + readLogTail(260) : ''}`);
      }
      try {
        const r = await fetchImpl(`${apiBase}/health`, { signal: AbortSignal.timeout(1200) });
        if (r.ok) {
          const j = await r.json().catch(() => ({}));
          if (j.status === 'ok' || r.ok) return true;
        }
        last = `HTTP ${r.status}`;
      } catch (e) { last = e.name === 'TimeoutError' ? 'таймаут' : (e.message || 'сеть'); }
      await sleep(350);
    }
    throw new Error(`не дождались готовности (${last || 'таймаут'})`);
  }

  async function startBackend(backend, exe, meta) {
    mkdirSync(join(appDir, 'data'), { recursive: true });
    logLine(`start ${backend}: ${exe}`);
    const args = [
      '-m', modelPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '-c', String(contextSize),
      '-ngl', backend === 'cpu' ? '0' : '99',
      '--parallel', '1',
      '--api-key', apiKey,
      '--alias', LOCAL_MODEL_ID,
    ];
    let fd = null;
    try { fd = openSync(logFile, 'a'); } catch {}
    let child;
    try {
      child = spawn(exe, args, {
        cwd: dirname(exe),
        windowsHide: true,
        stdio: ['ignore', fd != null ? fd : 'ignore', fd != null ? fd : 'ignore'],
      });
    } finally {
      if (fd != null) { try { closeSync(fd); } catch {} }
    }
    const pid = child.pid;
    const onGone = () => {
      engine.pids = engine.pids.filter((x) => x !== pid);
      if (engine.child === child) {
        engine.child = null;
        engine.ready = false;
        engine.backend = null;
        logLine(`llama-server завершился (код ${child.exitCode})`);
      }
    };
    child.on('exit', onGone);
    child.on('error', (e) => { lastError = e.message; logLine('spawn error: ' + e.message); });
    engine.pids.push(pid);
    try {
      await waitHealthy(child, 90000, backend);
    } catch (e) {
      try { killTreeSync(child.pid); } catch {}
      engine.pids = engine.pids.filter((x) => x !== pid);
      throw e;
    }
    engine.child = child;
    engine.backend = backend;
    engine.ready = true;
    engine.adopted = false;
    engine.error = '';
    if (meta) {
      try { meta.runtime.lastBackend = backend; writeMeta(meta); } catch {}
    }
    logLine(`ready ${backend} on ${apiBase}`);
  }

  async function ensureReady() {
    if (!isInstalled()) {
      throw Object.assign(new Error('локальная модель не установлена'), { code: 'NOT_INSTALLED' });
    }
    if (engine.starting) return engine.starting;
    engine.starting = (async () => {
      if (engine.ready && await isHealthy()) return { backend: engine.backend };
      engine.error = '';
      startupError = '';
      if (await isHealthy()) {
        // Порт уже обслуживает llama-server (например, остался от прошлого запуска).
        engine.ready = true;
        engine.adopted = true;
        // запоминаем PID чужого процесса, чтобы stop() мог его остановить
        const adoptedPid = pidListeningOnPort(port);
        if (adoptedPid && isLlamaPid(adoptedPid) && !engine.pids.includes(adoptedPid)) engine.pids.push(adoptedPid);
        if (!engine.backend) engine.backend = readMeta()?.runtime?.lastBackend || 'vulkan';
        return { backend: engine.backend };
      }
      const meta = readMeta();
      const order = backendOrder(meta);
      if (!order.length) throw new Error('в папке local-llm нет установленного runtime');
      let lastErr = '';
      for (const backend of order) {
        const info = meta.runtime.backends[backend];
        const exe = join(dir, info.dir || `runtime/${backend}`, info.exe);
        if (!existsSync(exe)) { lastErr = `${backend}: нет ${exe}`; continue; }
        try {
          engine.ready = false;
          await startBackend(backend, exe, meta);
          return { backend };
        } catch (e) {
          lastErr = `${backend}: ${e.message}`;
          logLine(`backend ${backend} failed: ${e.message}`);
        }
      }
      engine.ready = false;
      engine.error = lastErr || 'не удалось запустить локальную модель';
      startupError = engine.error;
      throw new Error('локальная модель не запустилась: ' + engine.error);
    })().catch((e) => {
      engine.error = startupError || e.message || String(e);
      throw e;
    }).finally(() => { engine.starting = null; });
    return engine.starting;
  }

  async function stop() {
    if (engine.starting) { try { await engine.starting; } catch {} }
    const child = engine.child;
    const pids = [...new Set([...(engine.pids || []), ...(child?.pid ? [child.pid] : [])])];
    if (!pids.length) {
      const p = pidListeningOnPort(port);
      if (p && isLlamaPid(p)) pids.push(p);
    }
    engine.child = null;
    engine.ready = false;
    engine.backend = null;
    engine.adopted = false;
    if (pids.length) {
      for (const pid of pids) killTreeSync(pid);
      engine.pids = [];
      // даём Windows время освободить файлы/порт
      await sleep(600);
    }
  }

  function shutdownSync() {
    const pids = [...new Set([...(engine.pids || []), ...(engine.child?.pid ? [engine.child.pid] : [])])];
    for (const pid of pids) {
      try { spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 4000 }); } catch {}
    }
    engine.child = null; engine.pids = []; engine.ready = false; engine.backend = null;
  }

  function tickSpeed(j, received) {
    const now = Date.now();
    if (!j._speedT) { j._speedT = now; j._speedB = received; return; }
    const dt = (now - j._speedT) / 1000;
    if (dt < 0.6) return;
    const inst = Math.max(0, (received - j._speedB) / dt);
    j.speedBps = j.speedBps > 0 ? (j.speedBps * 0.65 + inst * 0.35) : inst;
    j._speedT = now; j._speedB = received;
  }

  async function downloadFile(f, j, baseReceived) {
    mkdirSync(dirname(f.dest), { recursive: true });
    const part = f.dest + '.part';
    // уже скачано целиком?
    if (existsSync(f.dest)) {
      try {
        const s = statSync(f.dest).size;
        if (f.size > 0 && Math.abs(s - f.size) <= 1024 * 1024) { j.received = baseReceived + s; return; }
      } catch {}
      removeFile(f.dest);
    }
    let attempt = 0;
    while (true) {
      if (j.cancelled) throw abortError();
      attempt++;
      let start = 0;
      try { start = existsSync(part) ? statSync(part).size : 0; } catch { start = 0; }
      if (f.size > 0 && start >= f.size) {
        if (start > f.size) { removeFile(part); start = 0; }
        else break;
      }
      let ws = null;
      try {
        const headers = { 'User-Agent': 'ege-tutor-local-llm' };
        if (start > 0) headers.Range = `bytes=${start}-`;
        const r = await fetchImpl(f.url, { headers, redirect: 'follow', signal: j.controller.signal });
        if (r.status === 416 && f.size > 0) {
          removeFile(part);
          start = 0;
          throw new Error('HTTP 416');
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const append = start > 0 && r.status === 206;
        if (start > 0 && r.status !== 206) start = 0;
        const lenHeader = Number(r.headers.get('content-length') || 0);
        if (!r.body) throw new Error('пустой ответ');
        // уточняем размер файла по Content-Length (на случай, если в релизе поменялся размер)
        if (lenHeader > 0) {
          const actual = append ? start + lenHeader : lenHeader;
          if (f.size > 0 && Math.abs(actual - f.size) > 1024 * 1024) {
            if (j.total > 0) j.total += actual - f.size;
            f.size = actual;
          } else if (!f.size) {
            f.size = actual;
            if (j.total > 0) j.total += actual;
          }
        }
        ws = createWriteStream(part, { flags: append ? 'a' : 'w' });
        await new Promise((resolve, reject) => {
          const onOpen = () => { ws.off('error', onErr); resolve(); };
          const onErr = (e) => { ws.off('open', onOpen); reject(e); };
          ws.once('open', onOpen); ws.once('error', onErr);
        });
        let received = start;
        j.fileReceived = received;
        j.received = baseReceived + received;
        j.currentFile = f.name;
        const reader = r.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (j.cancelled) { try { await reader.cancel(); } catch {} throw abortError(); }
            const buf = Buffer.from(value);
            if (!ws.write(buf)) {
              await new Promise((res, rej) => {
                const onDrain = () => { ws.off('error', onErr); res(); };
                const onErr = (e) => { ws.off('drain', onDrain); rej(e); };
                ws.once('drain', onDrain); ws.once('error', onErr);
              });
            }
            received += buf.length;
            j.fileReceived = received;
            j.received = baseReceived + received;
            tickSpeed(j, j.received);
          }
          await new Promise((res, rej) => {
            const onEnd = () => { ws.off('error', onErr); res(); };
            const onErr = (e) => { ws.off('finish', onEnd); rej(e); };
            ws.once('finish', onEnd); ws.once('error', onErr); ws.end();
          });
        } catch (e) {
          try { ws.destroy(); } catch {}
          throw e;
        }
        ws = null;
        if (j.cancelled) throw abortError();
        if (f.size > 0 && received < f.size) throw new Error('соединение закрылось раньше времени');
        break;
      } catch (e) {
        if (ws) { try { ws.destroy(); } catch {} }
        if (j.cancelled || e.name === 'AbortError') throw abortError();
        if (attempt >= MAX_ATTEMPTS) throw new Error(`не удалось скачать ${f.name}: ${e.message}`);
        await sleep(Math.min(8000, 700 * attempt));
      }
    }
    if (existsSync(f.dest)) removeFile(f.dest);
    renameSync(part, f.dest);
    j.received = baseReceived + (f.size || (existsSync(f.dest) ? statSync(f.dest).size : 0));
  }

  async function runInstall(j) {
    mkdirSync(tmpDir, { recursive: true });
    mkdirSync(runtimeDir, { recursive: true });
    mkdirSync(modelsDir, { recursive: true });

    j.stage = 'resolving';
    const runtime = await resolveRuntime(fetchImpl);
    if (j.cancelled) throw abortError();
    j.runtimeTag = runtime.tag;

    const metaOld = readMeta();
    const needRuntime = BACKENDS.filter((b) => {
      const info = metaOld?.runtime?.backends?.[b];
      const upToDate = metaOld?.runtime?.tag === runtime.tag && info?.exe && existsSync(join(dir, info.dir || `runtime/${b}`, info.exe));
      return !upToDate;
    });
    const files = [];
    for (const b of needRuntime) {
      const a = runtime.assets[b];
      files.push({ key: b, name: a.name, url: a.url, size: Number(a.size) || 0, dest: join(tmpDir, `${b}.zip`), kind: 'runtime' });
    }
    if (!modelPresent()) {
      files.push({
        key: 'model', name: LOCAL_MODEL_FILE, url: LOCAL_MODEL_URL,
        size: LOCAL_MODEL_BYTES, dest: join(modelsDir, LOCAL_MODEL_FILE), kind: 'model',
      });
    }
    j.files = files;
    j.total = files.reduce((s, f) => s + (f.size || 0), 0);
    j.received = 0;

    // если все нужные файлы уже лежат на диске — не качаем
    let base = 0;
    for (const f of files) {
      if (j.cancelled) throw abortError();
      j.stage = 'downloading';
      j.currentFile = f.name;
      j.completedBytes = base;
      // стартовое значение прогресса с учётом .part
      const part = f.dest + '.part';
      const existing = (() => { try { return existsSync(f.dest) ? statSync(f.dest).size : (existsSync(part) ? statSync(part).size : 0); } catch { return 0; } })();
      j.received = base + Math.min(existing, f.size || existing);
      j._speedT = Date.now(); j._speedB = j.received; j.speedBps = 0;
      await downloadFile(f, j, base);
      base += f.size || 0;
      j.received = base;
      j.completedBytes = base;
    }

    // распаковка runtime
    j.stage = 'extracting';
    const backendsMeta = { ...(metaOld?.runtime?.backends || {}) };
    if (metaOld?.runtime?.tag !== runtime.tag) { /* старые runtime-папки перезапишем ниже */ }
    for (const b of needRuntime) {
      if (j.cancelled) throw abortError();
      const zip = join(tmpDir, `${b}.zip`);
      const dest = join(runtimeDir, b);
      extractZip(zip, dest);
      const exeRel = findExeRel(dest);
      if (!exeRel) throw new Error(`в архиве ${b} не найден llama-server.exe`);
      backendsMeta[b] = { dir: `runtime/${b}`, exe: exeRel };
      removeFile(zip); removeFile(zip + '.part');
    }
    const meta = {
      version: 1,
      installedAt: new Date().toISOString(),
      model: { id: LOCAL_MODEL_ID, file: LOCAL_MODEL_FILE, size: LOCAL_MODEL_BYTES, url: LOCAL_MODEL_URL },
      runtime: { tag: runtime.tag, backends: backendsMeta, lastBackend: metaOld?.runtime?.lastBackend },
    };
    writeMeta(meta);

    j.stage = 'starting';
    j.currentFile = '';
    // запускаем: сначала Vulkan, при проблеме — CPU
    const ready = await ensureReady();
    j.backend = ready.backend;
    logLine(`install complete: model=${LOCAL_MODEL_FILE} runtime=${runtime.tag} backend=${ready.backend} dir=${dir}`);
  }

  function startInstall() {
    if (job && !job.done) return status();
    lastError = '';
    if (isInstalled()) {
      ensureReady().catch((e) => { startupError = e.message; });
      return status();
    }
    if (process.platform !== 'win32' || process.arch !== 'x64') {
      lastError = 'автоустановка локальной модели поддерживается только в Windows x64';
      return status();
    }
    const controller = new AbortController();
    const j = {
      controller, cancelled: false, done: false, stage: 'resolving', startedAt: Date.now(),
      received: 0, total: 0, speedBps: 0, currentFile: '', currentIndex: 0, files: [], fileReceived: 0,
    };
    job = j;
    runInstall(j).then(() => {
      j.done = true;
      if (job === j) job = null;
    }).catch((e) => {
      j.done = true;
      if (job === j) job = null;
      if (j.cancelled || e?.name === 'AbortError') {
        logLine('install cancelled; partial files kept for resume');
        lastError = '';
      } else {
        lastError = e?.message || String(e);
        logLine('install failed: ' + lastError);
      }
    });
    return status();
  }

  function cancelInstall() {
    if (job && !job.done) {
      job.cancelled = true;
      try { job.controller.abort(); } catch {}
    }
    return status();
  }

  async function uninstall() {
    if (job && !job.done) throw new Error('идёт установка — сначала отмените её');
    await stop();
    startupError = '';
    engine.error = '';
    lastError = '';
    try { rmSync(dir, { recursive: true, force: true }); } catch (e) { throw new Error('не удалось удалить папку local-llm: ' + e.message); }
    return status();
  }

  async function pingModel() {
    try {
      await ensureReady();
    } catch (e) {
      return { ok: false, reason: (e.message || 'не запустилась').slice(0, 140) };
    }
    try {
      const r = await fetchImpl(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: LOCAL_MODEL_ID,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 4,
          temperature: 0,
          stream: false,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
      await r.json().catch(() => ({}));
      return { ok: true, backend: engine.backend };
    } catch (e) {
      return { ok: false, reason: e.name === 'TimeoutError' ? 'таймаут' : (e.message || 'сеть') };
    }
  }

  function status() {
    const meta = readMeta();
    const inst = isInstalled();
    const j = job && !job.done ? job : null;
    let state;
    if (j) state = j.stage;
    else if (inst) state = engine.error ? 'engine_error' : (engine.ready ? 'ready' : (engine.starting ? 'starting' : 'stopped'));
    else if (lastError) state = 'error';
    else state = 'not_installed';
    const jTotal = j ? (j.total || 0) : 0;
    const jRecv = j ? Math.min(j.received || 0, jTotal || Number.MAX_SAFE_INTEGER) : 0;
    const progress = j ? {
      stage: j.stage,
      percent: jTotal > 0 ? Math.min(100, Math.round((jRecv / jTotal) * 1000) / 10) : (j.stage === 'starting' ? 100 : 0),
      received: j.received || 0,
      total: jTotal,
      speedBps: Math.round(j.speedBps || 0),
      etaSec: j.speedBps > 0 && jTotal > jRecv ? Math.max(1, Math.round((jTotal - jRecv) / j.speedBps)) : null,
      file: j.currentFile || '',
      filesCount: (j.files || []).length,
    } : null;
    const err = j ? '' : (inst ? (engine.error || startupError || '') : (lastError || ''));
    return {
      provider: LOCAL_PROVIDER,
      model: `${LOCAL_PROVIDER}/${LOCAL_MODEL_ID}`,
      modelId: LOCAL_MODEL_ID,
      label: LOCAL_MODEL_LABEL,
      modelName: 'Qwen3 4B Instruct 2507',
      modelFile: LOCAL_MODEL_FILE,
      modelBytes: LOCAL_MODEL_BYTES,
      approxBytes: LOCAL_MODEL_BYTES + 58900000,
      installed: inst,
      installedAt: meta?.installedAt || null,
      runtimeTag: meta?.runtime?.tag || null,
      backend: engine.backend || meta?.runtime?.lastBackend || null,
      contextSize,
      port,
      baseURL,
      dir: 'local-llm',
      dirAbs: dir,
      state,
      error: err,
      engine: {
        ready: !!engine.ready,
        running: !!(engine.child && engine.child.exitCode === null) || (engine.adopted && engine.ready),
        starting: !!engine.starting,
        backend: engine.backend || null,
        error: engine.error || '',
        adopted: !!engine.adopted,
      },
      progress,
      partialBytes: inst ? 0 : partialBytes(),
    };
  }

  async function init() {
    if (isInstalled()) {
      ensureReady().catch((e) => { logLine('init start failed: ' + e.message); });
    }
  }

  return {
    provider: LOCAL_PROVIDER, modelId: LOCAL_MODEL_ID, dir, logFile, baseURL, apiBase, apiKey, port, contextSize,
    isInstalled, status, init, ensureReady, pingModel, startInstall, cancelInstall, uninstall, stop,
    shutdownSync, readLogTail, resolveRuntime,
    _internal: { resolveRuntime, runtimeFallback, extractZip, findExeRel, LOCAL_MODEL_FILE, LOCAL_MODEL_ID },
  };
}
