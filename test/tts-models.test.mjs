// Тесты загрузчика моделей нейро-TTS (OmniVoice + Whisper) на локальном HTTP-фикстуре.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTtsModels, TTS_CHUNK_SIZE } from '../lib/tts-models.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// Валидный по заголовку .safetensors: 8 байт длины заголовка + JSON + данные.
function makeSafetensors(totalSize, seed = 1) {
  const headerJson = '{"__metadata__":{"format":"pt"},"w":{"dtype":"U8","shape":[1],"data_offsets":[0,1]}}';
  const headerBuf = Buffer.from(headerJson, 'utf8');
  const paddedLen = Math.ceil(headerBuf.length / 8) * 8;
  const header = Buffer.concat([headerBuf, Buffer.alloc(paddedLen - headerBuf.length, 0x20)]);
  const pre = Buffer.alloc(8);
  pre.writeBigUInt64LE(BigInt(header.length), 0);
  const buf = Buffer.alloc(totalSize);
  Buffer.concat([pre, header]).copy(buf, 0);
  for (let i = 8 + header.length; i < totalSize; i++) buf[i] = (i * 31 + seed) & 0xff;
  return buf;
}

function makeFiles() {
  return [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(8192, 1), checksum: true },
    { repo: 'k2-fsa/OmniVoice', path: 'config.json', buf: Buffer.from('{"model":"omni"}'), checksum: false },
    { repo: 'openai/whisper-large-v3-turbo', path: 'model.safetensors', buf: makeSafetensors(4096, 2), checksum: true },
    { repo: 'openai/whisper-large-v3-turbo', path: 'vocab.json', buf: Buffer.from('{"a":1,"b":2}'), checksum: false },
  ];
}

function makeRepos(files) {
  const byRepo = new Map();
  for (const f of files) {
    if (!byRepo.has(f.repo)) byRepo.set(f.repo, []);
    byRepo.get(f.repo).push({
      path: f.path,
      size: f.buf.length,
      sha256: f.checksum ? sha256(f.buf) : null,
    });
  }
  return [...byRepo.entries()].map(([repo, fl]) => ({
    repo,
    label: repo.split('/').pop(),
    title: repo,
    files: fl,
  }));
}

async function startFixture(files) {
  const hooks = {
    apiDown: false,
    onChunk: null, // async ({repo, path, start, end}) => { throw {httpStatus:500} | Buffer }
    requests: [],
    overrides: new Map(), // "repo/path" -> Buffer (подменить содержимое)
  };
  const byKey = new Map(files.map((f) => [`${f.repo}/${f.path}`, f]));
  const server = createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(u.pathname);
      if (pathname.startsWith('/api/models/')) {
        if (hooks.apiDown) { res.writeHead(503); res.end('down'); return; }
        const repo = pathname.slice('/api/models/'.length);
        const fl = files.filter((f) => f.repo === repo);
        if (!fl.length) { res.writeHead(404); res.end('{}'); return; }
        const siblings = fl.map((f) => ({
          rfilename: f.path,
          size: f.buf.length,
          lfs: f.checksum ? { sha256: sha256(f.buf), size: f.buf.length } : undefined,
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ siblings }));
        return;
      }
      const m = /^\/(.+?)\/resolve\/main\/(.+)$/.exec(pathname);
      if (!m) { res.writeHead(404); res.end('not found'); return; }
      const repo = m[1];
      const rel = m[2];
      const key = `${repo}/${rel}`;
      const f = byKey.get(key);
      if (!f) { res.writeHead(404); res.end('no file'); return; }
      const data = hooks.overrides.get(key) || f.buf;
      const rm = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
      if (!rm) { res.writeHead(200, { 'Content-Length': data.length }); res.end(data); return; }
      const start = Number(rm[1]);
      const end = Math.min(Number(rm[2]), data.length - 1);
      hooks.requests.push({ repo, path: rel, start, end });
      if (hooks.onChunk) {
        try {
          await hooks.onChunk({ repo, path: rel, start, end });
        } catch (e) {
          if (e && e.httpStatus) {
            if (!res.destroyed) { res.writeHead(e.httpStatus); res.end('err'); }
            return;
          }
          throw e;
        }
      }
      if (res.destroyed || res.writableEnded) return;
      const body = data.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
        'Content-Range': `bytes ${start}-${end}/${data.length}`,
      });
      res.on('error', () => {});
      res.end(body);
    } catch (e) {
      try { if (!res.headersSent) res.writeHead(500); res.end('fixture error'); } catch {}
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    hooks,
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      try { server.closeAllConnections?.(); } catch {}
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function makeManager(appDir, fixture, files, extra = {}) {
  return createTtsModels({
    appDir,
    repos: makeRepos(files),
    hfBase: fixture.base,
    workers: 2,
    chunkSize: 1024,
    retryDelay: 5,
    maxAttempts: 2,
    ...extra,
  });
}

async function waitFor(fn, { timeout = 8000, interval = 20 } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error('waitFor: не дождались условия');
}

async function waitDone(mgr, timeout = 8000) {
  return waitFor(() => {
    const st = mgr.status();
    return !['resolving', 'downloading', 'verifying'].includes(st.state) ? st : null;
  }, { timeout });
}

function tmpApp(prefix = 'ege-tts-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('tts-models: до установки — not_installed и корректные размеры', async () => {
  const files = makeFiles();
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    const mgr = makeManager(dir, fixture, files);
    const st = mgr.status();
    assert.equal(st.installed, false);
    assert.equal(st.state, 'not_installed');
    assert.equal(st.error, '');
    assert.equal(st.progress, null);
    assert.equal(st.partialBytes, 0);
    assert.equal(st.receivedBytes, 0);
    assert.equal(st.totalBytes, files.reduce((s, f) => s + f.buf.length, 0));
    assert.equal(st.models.length, 2);
    assert.equal(st.envAvailable, false);
    assert.equal(st.dir, 'tts/models');
    assert.equal(st.chunkSize, 1024);
    assert.ok(TTS_CHUNK_SIZE === 4 * 1024 * 1024);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: установка скачивает оба репозитория, проверяет sha256 и пишет .fetched', async () => {
  const files = makeFiles();
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    let installedCalls = 0;
    const mgr = makeManager(dir, fixture, files, { onInstalled: () => { installedCalls++; } });
    const first = mgr.startInstall();
    assert.ok(['resolving', 'downloading'].includes(first.state));
    const st = await waitDone(mgr);
    assert.equal(st.state, 'ready', st.error);
    assert.equal(st.error, '');
    assert.equal(st.installed, true);
    assert.equal(st.progress, null);
    assert.equal(st.receivedBytes, st.totalBytes);
    assert.ok(st.models.every((m) => m.ready && m.filesDone === m.filesTotal));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(installedCalls, 1);
    for (const f of files) {
      const repoDir = join(dir, 'tts', 'models', f.repo.replace('/', '__'));
      assert.equal(readFileSync(join(repoDir, ...f.path.split('/'))).equals(f.buf), true, f.path);
      assert.equal(existsSync(join(repoDir, '.fetched')), true);
      assert.equal(existsSync(join(repoDir, ...f.path.split('/')) + '.part'), false);
      assert.equal(existsSync(join(repoDir, ...f.path.split('/')) + '.part.json'), false);
    }
    // повторный запуск после установки ничего не качает
    const before = fixture.hooks.requests.length;
    const again = mgr.startInstall();
    assert.equal(again.state, 'ready');
    assert.equal(fixture.hooks.requests.length, before);
    // новый экземпляр поверх готовой папки видит установку без сети
    const mgr2 = makeManager(dir, fixture, files);
    assert.equal(mgr2.status().installed, true);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: отмена сохраняет куски, повторная загрузка докачивает только недостающее', async () => {
  const files = [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(8192, 3), checksum: true },
    { repo: 'k2-fsa/OmniVoice', path: 'config.json', buf: Buffer.from('{"x":1}'), checksum: false },
  ];
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    let releaseGate;
    let gateHitResolve;
    const gateHit = new Promise((res) => { gateHitResolve = res; });
    let armed = true;
    fixture.hooks.onChunk = async ({ path, start }) => {
      if (armed && path === 'model.safetensors' && start === 1024) {
        gateHitResolve();
        await new Promise((res) => { releaseGate = res; });
      }
    };
    const mgr = makeManager(dir, fixture, files, { workers: 1, onInstalled: () => {} });
    mgr.startInstall();
    // дождались, пока первый кусок записан, а второй висит в сети
    await gateHit;
    await waitFor(() => mgr.status().progress && mgr.status().progress.received >= 1024);
    const cancelled = await mgr.cancelInstall();
    if (releaseGate) releaseGate();
    assert.equal(cancelled.state, 'not_installed');
    assert.equal(cancelled.installed, false);
    assert.equal(cancelled.error, '');
    assert.equal(cancelled.progress, null);
    assert.equal(cancelled.receivedBytes, 1024);
    assert.equal(cancelled.partialBytes, 1024);

    const repoDir = join(dir, 'tts', 'models', 'k2-fsa__OmniVoice');
    const part = join(repoDir, 'model.safetensors.part');
    const statePath = part + '.json';
    assert.equal(existsSync(part), true);
    assert.equal(existsSync(statePath), true);
    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.size, 8192);
    assert.equal(saved.chunkSize, 1024);
    assert.deepEqual(saved.done, [0]);
    assert.equal(existsSync(join(repoDir, '.fetched')), false);

    // продолжаем: кусок 0 заново не запрашивается
    armed = false;
    const mark = fixture.hooks.requests.length;
    const resumed = mgr.startInstall();
    assert.ok(['resolving', 'downloading'].includes(resumed.state));
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    assert.equal(done.installed, true);
    const second = fixture.hooks.requests.slice(mark).filter((r) => r.path === 'model.safetensors');
    assert.equal(second.some((r) => r.start === 0 && r.end === 1023), false, 'кусок 0 не должен качаться заново');
    assert.equal(second.some((r) => r.start === 1024), true, 'недостающие куски должны докачаться');
    assert.equal(readFileSync(join(repoDir, 'model.safetensors')).equals(files[0].buf), true);
    assert.equal(readFileSync(join(repoDir, 'config.json')).equals(files[1].buf), true);
    assert.equal(existsSync(join(repoDir, '.fetched')), true);
    assert.equal(existsSync(statePath), false);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: ошибка сети сохраняет прогресс, «Продолжить» докачивает с места сбоя', async () => {
  const files = [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(8192, 4), checksum: true },
  ];
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    let failuresLeft = 2; // maxAttempts=2: два ответа 500 на куске 1 → ошибка
    fixture.hooks.onChunk = async ({ start }) => {
      if (start === 1024 && failuresLeft > 0) {
        failuresLeft--;
        throw { httpStatus: 500 };
      }
    };
    const mgr = makeManager(dir, fixture, files, { workers: 1 });
    mgr.startInstall();
    const failed = await waitDone(mgr);
    assert.equal(failed.state, 'error');
    assert.equal(failed.installed, false);
    assert.match(failed.error, /HTTP 500/);
    assert.equal(failed.partialBytes, 1024);
    assert.equal(failed.receivedBytes, 1024);
    const repoDir = join(dir, 'tts', 'models', 'k2-fsa__OmniVoice');
    assert.equal(existsSync(join(repoDir, '.fetched')), false);
    assert.equal(existsSync(join(repoDir, 'model.safetensors.part')), true);

    const mark = fixture.hooks.requests.length;
    mgr.startInstall();
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    assert.equal(done.installed, true);
    const second = fixture.hooks.requests.slice(mark);
    assert.equal(second.some((r) => r.start === 0), false, 'уже скачанный кусок не качается заново');
    assert.equal(second.some((r) => r.start === 1024), true);
    assert.equal(readFileSync(join(repoDir, 'model.safetensors')).equals(files[0].buf), true);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: несовпадение sha256 отбраковывает файл и не пишет .fetched', async () => {
  const files = [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(4096, 5), checksum: true },
  ];
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    const corrupted = Buffer.from(files[0].buf);
    corrupted[2000] ^= 0xff;
    fixture.hooks.overrides.set('k2-fsa/OmniVoice/model.safetensors', corrupted);
    const mgr = makeManager(dir, fixture, files, { workers: 1 });
    mgr.startInstall();
    const failed = await waitDone(mgr);
    assert.equal(failed.state, 'error');
    assert.match(failed.error, /контрольная сумма/i);
    const repoDir = join(dir, 'tts', 'models', 'k2-fsa__OmniVoice');
    assert.equal(existsSync(join(repoDir, 'model.safetensors')), false);
    assert.equal(existsSync(join(repoDir, 'model.safetensors.part')), false);
    assert.equal(existsSync(join(repoDir, '.fetched')), false);

    fixture.hooks.overrides.delete('k2-fsa/OmniVoice/model.safetensors');
    mgr.startInstall();
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    assert.equal(readFileSync(join(repoDir, 'model.safetensors')).equals(files[0].buf), true);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: при недоступном HF API используется закреплённый список файлов', async () => {
  const files = makeFiles();
  const fixture = await startFixture(files);
  fixture.hooks.apiDown = true;
  const dir = tmpApp();
  try {
    const mgr = makeManager(dir, fixture, files);
    mgr.startInstall();
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    assert.equal(done.installed, true);
    for (const f of files) {
      const repoDir = join(dir, 'tts', 'models', f.repo.replace('/', '__'));
      assert.equal(readFileSync(join(repoDir, ...f.path.split('/'))).equals(f.buf), true);
    }
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: нулевой .safetensors с .fetched не считается установкой и перекачивается', async () => {
  const files = [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(4096, 6), checksum: true },
    { repo: 'k2-fsa/OmniVoice', path: 'config.json', buf: Buffer.from('{"ok":true}'), checksum: false },
  ];
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    const repoDir = join(dir, 'tts', 'models', 'k2-fsa__OmniVoice');
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, 'model.safetensors'), Buffer.alloc(4096));
    writeFileSync(join(repoDir, 'config.json'), files[1].buf);
    writeFileSync(join(repoDir, '.fetched'), 'k2-fsa/OmniVoice\n');
    const mgr = createTtsModels({
      appDir: dir,
      repos: makeRepos(files),
      hfBase: fixture.base,
      workers: 2,
      chunkSize: 1024,
      retryDelay: 5,
      maxAttempts: 2,
    });
    const bad = mgr.status();
    assert.equal(bad.installed, false);
    assert.equal(bad.models[0].ready, false);
    assert.equal(bad.models[0].filesDone, 1); // config.json валиден, нулевой safetensors — нет
    mgr.startInstall();
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    assert.equal(readFileSync(join(repoDir, 'model.safetensors')).equals(files[0].buf), true);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tts-models: удаление трогает только управляемые модели и оставляет чужие', async () => {
  const files = [
    { repo: 'k2-fsa/OmniVoice', path: 'model.safetensors', buf: makeSafetensors(4096, 7), checksum: true },
  ];
  const fixture = await startFixture(files);
  const dir = tmpApp();
  try {
    const mgr = createTtsModels({
      appDir: dir,
      repos: makeRepos(files),
      hfBase: fixture.base,
      workers: 2,
      chunkSize: 1024,
      retryDelay: 5,
      maxAttempts: 2,
    });
    mgr.startInstall();
    const done = await waitDone(mgr);
    assert.equal(done.state, 'ready', done.error);
    const modelsDir = join(dir, 'tts', 'models');
    const foreign = join(modelsDir, 'Qwen__Qwen3-TTS-12Hz-1.7B-Base');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'keep.txt'), 'чужое не трогаем');
    const after = await mgr.uninstall();
    assert.equal(after.installed, false);
    assert.equal(after.state, 'not_installed');
    assert.equal(existsSync(join(modelsDir, 'k2-fsa__OmniVoice')), false);
    assert.equal(readFileSync(join(foreign, 'keep.txt'), 'utf8'), 'чужое не трогаем');
    assert.equal(mgr.isInstalled(), false);
  } finally {
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
