// Загрузчик моделей нейро-TTS (OmniVoice + Whisper) для ЕГЭ-репетитора.
//
// Качает веса в tts/models/<repo__name>/ (туда же, куда setup_models.bat и установщик)
// и умеет продолжать загрузку с места остановки. Большие файлы режутся на куски по
// 4 МиБ; какие куски уже скачаны, хранится рядом с .part в <файл>.part.json:
//   { "version": 1, "size": ..., "chunkSize": ..., "done": [0, 1, ...] }
// Тот же формат использует tts/fetch.py, поэтому загрузку можно прервать в установщике
// (или setup_models.bat) и продолжить в настройках приложения — и наоборот.
// После скачивания файлы проверяются по sha256 из Hugging Face, и только потом
// в папку репозитория пишется маркер .fetched (его ждёт tts/ov_service.py).
import { createHash } from 'node:crypto';
import {
  createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync,
  truncateSync, writeFileSync, openSync, closeSync, readSync, writeSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const TTS_MODELS_DIR = 'tts/models';
export const TTS_CHUNK_SIZE = 4 * 1024 * 1024;

export const TTS_REPOS = [
  {
    repo: 'k2-fsa/OmniVoice',
    label: 'OmniVoice',
    title: 'OmniVoice (голос)',
    files: [
      { path: 'README.md', size: 9424 },
      { path: 'audio_tokenizer/LICENSE', size: 9171 },
      { path: 'audio_tokenizer/README.md', size: 734 },
      { path: 'audio_tokenizer/config.json', size: 2531 },
      { path: 'audio_tokenizer/model.safetensors', size: 805665628, sha256: 'fe7c5e8785e0a05833e1bfc3e002ec7f55af21e306b2e7154a448c1f54ccfb0d' },
      { path: 'audio_tokenizer/preprocessor_config.json', size: 206 },
      { path: 'chat_template.jinja', size: 4168 },
      { path: 'config.json', size: 2238 },
      { path: 'model.safetensors', size: 2450344112, sha256: '730839316de585f4c8298ec0e1712efc10fb19c6fa4e36eb741cb8d51ebcf6aa' },
      { path: 'tokenizer.json', size: 11423986, sha256: '408f669b7e2b045fdf54201d815bd364e6667dbd845115da81239c40bc6dcfd1' },
      { path: 'tokenizer_config.json', size: 533 },
    ],
  },
  {
    repo: 'openai/whisper-large-v3-turbo',
    label: 'Whisper',
    title: 'Whisper (распознавание)',
    files: [
      { path: 'README.md', size: 21196 },
      { path: 'added_tokens.json', size: 34648 },
      { path: 'config.json', size: 1256 },
      { path: 'generation_config.json', size: 3772 },
      { path: 'merges.txt', size: 493869 },
      { path: 'model.safetensors', size: 1617824864, sha256: '542566a422ae4f3fd23f1ba11add198fca01bbf82e66e6a2857b3f608b1eb9d1' },
      { path: 'normalizer.json', size: 52666 },
      { path: 'preprocessor_config.json', size: 340 },
      { path: 'special_tokens_map.json', size: 2186 },
      { path: 'tokenizer.json', size: 2710337 },
      { path: 'tokenizer_config.json', size: 282843 },
      { path: 'vocab.json', size: 1036558 },
    ],
  },
];

const MANIFEST_FILE = '.manifest.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => Object.assign(new Error('загрузка отменена'), { name: 'AbortError' });
const errMsg = (e) => (e && e.message) || String(e);

function safeRel(p) {
  const s = String(p || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').includes('..')) {
    throw new Error('недопустимый путь файла: ' + p);
  }
  return s;
}
function repoDirName(repo) { return String(repo).replace('/', '__'); }
function chunkCount(size, chunkSize) { return Math.max(0, Math.ceil(size / chunkSize)); }
function chunkBytes(size, chunkSize, idx) {
  const start = idx * chunkSize;
  return Math.max(0, Math.min(size, start + chunkSize) - start);
}
function rmQuiet(p) { try { rmSync(p, { recursive: true, force: true }); } catch {} }

// Проверка, что .safetensors не нулевой/битый: заголовок — 8 байт длины + JSON.
function saneSafetensors(path, size) {
  if (size < 16) return false;
  let fd;
  try {
    fd = openSync(path, 'r');
    const hb = Buffer.alloc(8);
    if (readSync(fd, hb, 0, 8, 0) !== 8) return false;
    const hlen = Number(hb.readBigUInt64LE(0));
    if (!(hlen >= 2 && hlen < size - 8 && hlen < 256 * 1024 * 1024)) return false;
    const head = Buffer.alloc(Math.min(hlen, 64));
    if (readSync(fd, head, 0, head.length, 8) !== head.length) return false;
    return head.includes(0x7b) && head.subarray(0, 16).some((b) => b !== 0);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}
function fileDone(file, dest) {
  try {
    if (!existsSync(dest)) return false;
    const st = statSync(dest);
    if (st.size !== file.size) return false;
    if (file.path.endsWith('.safetensors')) return saneSafetensors(dest, file.size);
    return true;
  } catch {
    return false;
  }
}
function readPartState(statePath, size, chunkSize) {
  try {
    const s = JSON.parse(readFileSync(statePath, 'utf8'));
    if (!s || s.version !== 1 || Number(s.size) !== size || Number(s.chunkSize) !== chunkSize) return null;
    if (!Array.isArray(s.done)) return null;
    const max = chunkCount(size, chunkSize);
    const done = new Set();
    for (const i of s.done) if (Number.isInteger(i) && i >= 0 && i < max) done.add(i);
    return done;
  } catch {
    return null;
  }
}
function writePartState(statePath, file, chunkSize, done) {
  const tmp = statePath + '.tmp';
  const payload = JSON.stringify({
    version: 1,
    size: file.size,
    chunkSize,
    sha256: file.sha256 || null,
    done: [...done].sort((a, b) => a - b),
  });
  try {
    writeFileSync(tmp, payload);
    renameSync(tmp, statePath);
  } catch {
    try { writeFileSync(statePath, payload); } catch {}
    try { rmSync(tmp, { force: true }); } catch {}
  }
}
function hashFile(path, signal) {
  return new Promise((resolveHash, rejectHash) => {
    const h = createHash('sha256');
    const rs = createReadStream(path, { highWaterMark: 4 * 1024 * 1024 });
    let settled = false;
    const finish = (fn, v) => { if (!settled) { settled = true; if (signal) signal.removeEventListener('abort', onAbort); fn(v); } };
    function onAbort() { try { rs.destroy(); } catch {} finish(rejectHash, abortError()); }
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    rs.on('data', (d) => h.update(d));
    rs.on('error', (e) => finish(rejectHash, e));
    rs.on('end', () => finish(resolveHash, h.digest('hex')));
  });
}

export function createTtsModels(options = {}) {
  const appDir = resolve(options.appDir || process.cwd());
  const modelsDir = join(appDir, ...TTS_MODELS_DIR.split('/'));
  const defaultRepos = options.repos || TTS_REPOS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const workers = Math.max(1, Math.min(48, Number(options.workers || process.env.TTS_WORKERS || 24)));
  const chunkSize = Number(options.chunkSize || TTS_CHUNK_SIZE);
  const hfBase = String(options.hfBase || 'https://huggingface.co').replace(/\/+$/, '');
  const maxAttempts = Math.max(1, Number(options.maxAttempts || 6));
  const retryDelay = Number(options.retryDelay ?? 500);
  const onInstalled = typeof options.onInstalled === 'function' ? options.onInstalled : null;

  const repos = defaultRepos.map((r) => ({
    repo: r.repo,
    label: r.label || r.repo,
    title: r.title || r.label || r.repo,
    files: (r.files || []).map((f) => ({ path: safeRel(f.path), size: Number(f.size) || 0, sha256: f.sha256 || null })),
  }));

  let job = null;          // активная загрузка
  let lastError = '';      // ошибка последней попытки (если не installed)

  function savedManifest() {
    try {
      const j = JSON.parse(readFileSync(join(modelsDir, MANIFEST_FILE), 'utf8'));
      if (!j || !Array.isArray(j.repos)) return null;
      const out = [];
      for (const r of repos) {
        const found = j.repos.find((x) => x.repo === r.repo);
        if (!found || !Array.isArray(found.files) || !found.files.length) return null;
        let files;
        try {
          files = found.files.map((f) => ({ path: safeRel(f.path), size: Number(f.size) || 0, sha256: f.sha256 || null }));
        } catch {
          return null;
        }
        if (!files.some((f) => f.path === 'model.safetensors')) return null;
        out.push({ ...r, files });
      }
      return out;
    } catch {
      return null;
    }
  }
  function writeManifest(manifest) {
    try {
      mkdirSync(modelsDir, { recursive: true });
      writeFileSync(join(modelsDir, MANIFEST_FILE), JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        repos: manifest.map((m) => ({ repo: m.repo, files: m.files })),
      }, null, 1));
    } catch {}
  }
  function currentManifest() {
    return (job && job.manifest) || savedManifest() || repos;
  }
  function filePaths(repo, relPath) {
    const repoDir = join(modelsDir, repoDirName(repo));
    const dest = join(repoDir, ...safeRel(relPath).split('/'));
    return { repoDir, dest };
  }

  function scan(manifest) {
    let totalBytes = 0, receivedBytes = 0, partialBytes = 0;
    const models = [];
    for (const model of manifest) {
      const repoDir = join(modelsDir, repoDirName(model.repo));
      const fetched = existsSync(join(repoDir, '.fetched'));
      let total = 0, received = 0, filesDone = 0, allFinal = true;
      for (const f of model.files) {
        total += f.size; totalBytes += f.size;
        const { dest } = filePaths(model.repo, f.path);
        if (fileDone(f, dest)) {
          received += f.size; filesDone++;
          continue;
        }
        allFinal = false;
        const part = dest + '.part';
        if (existsSync(part)) {
          const done = readPartState(part + '.json', f.size, chunkSize);
          if (done) {
            for (const idx of done) {
              const b = chunkBytes(f.size, chunkSize, idx);
              received += b; partialBytes += b;
            }
          }
        }
      }
      const ready = fetched && allFinal;
      receivedBytes += received;
      models.push({
        repo: model.repo,
        label: model.label,
        title: model.title,
        dir: `tts/models/${repoDirName(model.repo)}`,
        ready,
        filesDone,
        filesTotal: model.files.length,
        total,
        received: Math.min(received, total),
        bytes: total,
      });
    }
    return { totalBytes, receivedBytes: Math.min(receivedBytes, totalBytes), partialBytes, models };
  }

  function isInstalled() {
    return scan(currentManifest()).models.every((m) => m.ready);
  }

  function speedOf(j) {
    if (!j) return 0;
    const now = Date.now();
    j.samples.push([now, j.received]);
    while (j.samples.length > 2 && now - j.samples[0][0] > 6000) j.samples.shift();
    const [t0, r0] = j.samples[0];
    const dt = (now - t0) / 1000;
    if (dt < 0.3) return j.speedBps || 0;
    return Math.max(0, (j.received - r0) / dt);
  }

  function status() {
    const manifest = currentManifest();
    const sc = scan(manifest);
    const installed = sc.models.every((m) => m.ready);
    const active = !!job;
    let state = installed ? 'ready' : lastError ? 'error' : 'not_installed';
    let progress = null;
    let receivedBytes = sc.receivedBytes;
    if (active) {
      state = job.state;
      const total = job.total || 0;
      const recv = Math.min(total, Math.max(0, job.received || 0));
      const speedBps = job.state === 'downloading' ? speedOf(job) : 0;
      receivedBytes = recv;
      progress = {
        stage: job.state === 'verifying' ? 'verifying' : job.state === 'resolving' ? 'resolving' : 'downloading',
        percent: total > 0 ? Math.min(100, Math.round((recv / total) * 1000) / 10) : 0,
        received: recv,
        total,
        speedBps: Math.round(speedBps),
        etaSec: speedBps > 0 && total > recv ? Math.max(1, Math.round((total - recv) / speedBps)) : null,
        file: job.currentFile || '',
        fileIndex: job.fileIndex || 0,
        filesCount: job.filesCount || 0,
      };
    }
    const envPy = join(appDir, 'tts', 'ov.venv', 'Scripts', 'python.exe');
    const envSvc = join(appDir, 'tts', 'ov_service.py');
    return {
      kind: 'tts',
      label: 'Нейро-TTS: OmniVoice + Whisper',
      dir: TTS_MODELS_DIR,
      dirAbs: modelsDir,
      installed,
      state,
      error: active ? '' : (installed ? '' : lastError),
      progress,
      totalBytes: sc.totalBytes,
      approxBytes: sc.totalBytes,
      receivedBytes: installed ? sc.totalBytes : receivedBytes,
      partialBytes: installed ? 0 : sc.partialBytes,
      models: sc.models,
      envAvailable: existsSync(envPy) && existsSync(envSvc),
      workers,
      chunkSize,
    };
  }

  function throwIfCancelled(j) {
    if (j.cancelled) throw abortError();
  }

  async function fetchChunk(j, url, start, end, display) {
    const expected = end - start + 1;
    let lastErr = null;
    let fatal = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      throwIfCancelled(j);
      const timeoutSig = AbortSignal.timeout(120000);
      const signal = AbortSignal.any([j.controller.signal, timeoutSig]);
      fatal = false;
      try {
        const r = await fetchImpl(url, {
          headers: { Range: `bytes=${start}-${end}`, Accept: 'application/octet-stream', 'User-Agent': 'ege-tutor-tts' },
          redirect: 'follow',
          signal,
        });
        if (r.status !== 206) {
          if (!(r.status === 200 && start === 0)) {
            fatal = r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404 || r.status === 416;
            throw new Error(`HTTP ${r.status}`);
          }
        }
        const cr = r.headers.get('content-range');
        if (r.status === 206 && cr) {
          const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(cr.trim());
          if (m && (Number(m[1]) !== start || Number(m[2]) !== end)) throw new Error(`сервер отдал другой диапазон (${cr})`);
        }
        if (r.status === 200) {
          const cl = Number(r.headers.get('content-length') || 0);
          if (cl > expected) {
            try { await r.body?.cancel(); } catch {}
            throw new Error('сервер проигнорировал Range и отдал файл целиком');
          }
        }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length !== expected) throw new Error(`короткое чтение ${buf.length}/${expected} байт`);
        return buf;
      } catch (e) {
        if (j.cancelled) throw abortError();
        if (j.controller.signal.aborted) throw abortError();
        lastErr = e;
        if (fatal || attempt === maxAttempts) break;
        await sleep(retryDelay * Math.pow(2, attempt - 1) + Math.random() * Math.min(300, retryDelay));
      }
    }
    throw new Error(`${display}: ${errMsg(lastErr || 'ошибка сети')}`);
  }

  async function downloadFile(j, task) {
    const f = task.file;
    const { dest, part } = task;
    const statePath = part + '.json';
    throwIfCancelled(j);
    mkdirSync(dirname(part), { recursive: true });
    if (fileDone(f, dest)) return;

    let done = readPartState(statePath, f.size, chunkSize);
    if (!done || !existsSync(part)) {
      rmQuiet(part); rmQuiet(statePath);
      try {
        const fd0 = openSync(part, 'w');
        closeSync(fd0);
        truncateSync(part, f.size);
      } catch (e) {
        throw new Error(`${task.display}: не удалось создать файл: ${errMsg(e)}`);
      }
      done = new Set();
      writePartState(statePath, f, chunkSize, done);
    } else {
      try { if (statSync(part).size !== f.size) truncateSync(part, f.size); } catch {}
    }

    const totalChunks = chunkCount(f.size, chunkSize);
    const missing = [];
    for (let i = 0; i < totalChunks; i++) if (!done.has(i)) missing.push(i);
    task.fileReceived = 0;

    if (missing.length) {
      const url = `${hfBase}/${task.repo}/resolve/main/${f.path.split('/').map(encodeURIComponent).join('/')}`;
      let cursor = 0;
      let failedErr = null;
      let lastSave = 0;
      const saveState = (force) => {
        const now = Date.now();
        if (!force && now - lastSave < 250) return;
        lastSave = now;
        writePartState(statePath, f, chunkSize, done);
      };
      const workerCount = Math.min(workers, missing.length);
      const worker = async () => {
        let fd = null;
        try {
          while (true) {
            if (j.cancelled || failedErr) return;
            const pos = cursor++;
            if (pos >= missing.length) return;
            const idx = missing[pos];
            const start = idx * chunkSize;
            const end = Math.min(f.size, start + chunkSize) - 1;
            const buf = await fetchChunk(j, url, start, end, task.display);
            if (j.cancelled) return;
            if (fd === null) fd = openSync(part, 'r+');
            writeSync(fd, buf, 0, buf.length, start);
            done.add(idx);
            j.received = Math.min(j.total, (j.received || 0) + buf.length);
            task.fileReceived += buf.length;
            saveState(false);
          }
        } catch (e) {
          if (j.cancelled) return;
          if (e && e.name === 'AbortError' && j.controller.signal.aborted) return;
          if (!failedErr) {
            failedErr = e;
            try { j.controller.abort(); } catch {}
          }
        } finally {
          if (fd !== null) { try { closeSync(fd); } catch {} }
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      saveState(true);
      if (j.cancelled) throw abortError();
      if (failedErr) throw failedErr;
    }

    if (j.cancelled) throw abortError();
    if (f.size > 0) {
      let actualSize = -1;
      try { actualSize = statSync(part).size; } catch {}
      if (actualSize !== f.size) throw new Error(`${task.display}: неверный размер файла`);
    }
    if (f.sha256) {
      j.state = 'verifying';
      let actual;
      try {
        actual = await hashFile(part, j.controller.signal);
      } catch (e) {
        j.state = 'downloading';
        if (j.cancelled) throw abortError();
        throw new Error(`${task.display}: не удалось проверить файл (${errMsg(e)})`);
      }
      j.state = 'downloading';
      if (j.cancelled) throw abortError();
      if (actual !== f.sha256) {
        rmQuiet(part); rmQuiet(statePath);
        throw new Error(`${task.display}: контрольная сумма не совпала — файл повреждён, повторите установку`);
      }
    }
    if (j.cancelled) throw abortError();
    try {
      if (existsSync(dest)) rmSync(dest, { force: true });
      renameSync(part, dest);
      rmQuiet(statePath);
    } catch (e) {
      throw new Error(`${task.display}: не удалось сохранить файл: ${errMsg(e)}`);
    }
  }

  async function resolveManifest() {
    const out = [];
    for (const r of repos) {
      let resolved = null;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15000);
        let resp;
        try {
          resp = await fetchImpl(`${hfBase}/api/models/${r.repo}?blobs=true`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        } finally {
          clearTimeout(timer);
        }
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        const files = (data.siblings || [])
          .filter((s) => s && s.rfilename && !String(s.rfilename).endsWith('.gitattributes'))
          .map((s) => ({ path: safeRel(s.rfilename), size: Number(s.size) || 0, sha256: (s.lfs && s.lfs.sha256) || null }))
          .filter((f) => Number.isFinite(f.size) && f.size >= 0);
        if (!files.length || !files.some((f) => f.path === 'model.safetensors')) throw new Error('в ответе нет model.safetensors');
        resolved = { ...r, files };
      } catch {
        resolved = { ...r, files: r.files.map((f) => ({ ...f })) };
      }
      out.push(resolved);
    }
    return out;
  }

  async function buildPlan(manifest) {
    const tasks = [];
    let total = 0, filesCount = 0, initialReceived = 0;
    for (const model of manifest) {
      const repoDir = join(modelsDir, repoDirName(model.repo));
      const trustedRepo = existsSync(join(repoDir, '.fetched'));
      for (const f of model.files) {
        total += f.size; filesCount++;
        const { dest } = filePaths(model.repo, f.path);
        let usable = false;
        if (existsSync(dest)) {
          let okSize = false;
          try { okSize = statSync(dest).size === f.size; } catch {}
          if (okSize) {
            if (trustedRepo && fileDone(f, dest)) usable = true;
            else if (!trustedRepo) {
              if (f.sha256) {
                // финальный файл без .fetched (старый прерванный fetch.py) нельзя принимать на веру
                let h;
                try { h = await hashFile(dest); } catch { h = ''; }
                usable = h === f.sha256;
              } else {
                usable = !f.path.endsWith('.safetensors') || saneSafetensors(dest, f.size);
              }
            }
          }
          if (!usable) rmQuiet(dest);
        }
        if (usable) { initialReceived += f.size; continue; }
        const part = dest + '.part';
        const done = existsSync(part) ? readPartState(part + '.json', f.size, chunkSize) : null;
        if (done) for (const idx of done) initialReceived += chunkBytes(f.size, chunkSize, idx);
        tasks.push({
          model, repo: model.repo, repoLabel: model.label, relPath: f.path, file: f,
          dest, part, display: `${model.label} · ${f.path}`,
        });
      }
    }
    return { tasks, total, filesCount, initialReceived };
  }

  async function runJob(j) {
    j.done = (async () => {
      try {
        j.state = 'resolving';
        j.manifest = await resolveManifest();
        throwIfCancelled(j);
        writeManifest(j.manifest);
        const plan = await buildPlan(j.manifest);
        throwIfCancelled(j);
        j.total = plan.total;
        j.filesCount = plan.filesCount;
        j.received = plan.initialReceived;
        j.samples = [[Date.now(), j.received]];
        j.speedBps = 0;
        j.state = 'downloading';
        for (let i = 0; i < plan.tasks.length; i++) {
          const task = plan.tasks[i];
          throwIfCancelled(j);
          j.currentFile = task.display;
          j.fileIndex = i + 1;
          await downloadFile(j, task);
          j.speedBps = speedOf(j);
        }
        throwIfCancelled(j);
        for (const model of j.manifest) {
          const repoDir = join(modelsDir, repoDirName(model.repo));
          const all = model.files.every((f) => fileDone(f, filePaths(model.repo, f.path).dest));
          if (all) writeFileSync(join(repoDir, '.fetched'), model.repo + '\n');
        }
        mkdirSync(modelsDir, { recursive: true });
        writeFileSync(join(modelsDir, '.installed.json'), JSON.stringify({
          installedAt: new Date().toISOString(),
          repos: j.manifest.map((m) => m.repo),
        }, null, 1));
      } catch (e) {
        if (j.cancelled || (e && e.name === 'AbortError')) {
          j.cancelled = true;
        } else {
          lastError = errMsg(e);
        }
      } finally {
        const cancelled = j.cancelled;
        const failed = !cancelled && !!lastError;
        job = null;
        if (!cancelled && !failed) {
          lastError = '';
          if (onInstalled) { try { onInstalled(); } catch {} }
        }
      }
    })();
    await j.done;
  }

  function startInstall() {
    if (job) return status();
    if (isInstalled()) return status();
    lastError = '';
    const j = {
      state: 'resolving', cancelled: false, controller: new AbortController(),
      startedAt: Date.now(), manifest: null, total: 0, received: 0, filesCount: 0,
      fileIndex: 0, currentFile: '', samples: [[Date.now(), 0]], speedBps: 0, done: null,
    };
    job = j;
    runJob(j);
    return status();
  }

  async function cancelInstall() {
    const j = job;
    if (!j) return status();
    j.cancelled = true;
    try { j.controller.abort(); } catch {}
    try { await j.done; } catch {}
    return status();
  }

  async function uninstall() {
    if (job) throw new Error('идёт загрузка — сначала отмените её');
    const manifest = currentManifest();
    for (const model of manifest) {
      rmQuiet(join(modelsDir, repoDirName(model.repo)));
    }
    rmQuiet(join(modelsDir, MANIFEST_FILE));
    rmQuiet(join(modelsDir, '.installed.json'));
    lastError = '';
    return status();
  }

  function shutdownSync() {
    if (job) {
      job.cancelled = true;
      try { job.controller.abort(); } catch {}
    }
  }
  function init() { /* модели качаются только по кнопке */ }

  return {
    dir: modelsDir,
    status, isInstalled, init, startInstall, cancelInstall, uninstall, shutdownSync,
    _internal: { resolveManifest, chunkCount, chunkBytes, readPartState, writePartState, saneSafetensors },
  };
}
