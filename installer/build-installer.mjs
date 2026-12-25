#!/usr/bin/env node
// Сборка офлайн-установщика «ЕГЭ-репетитор» в один exe.
//
// Что делает:
//   1) собирает payload: приложение, node.exe, встроенный Python для venv,
//      tts/ov.venv (OmniVoice + Whisper) и синтетические голоса;
//      веса моделей (~4,7 ГБ) в exe не вшиваются: Windows не запускает exe больше 4 ГБ,
//      поэтому установщик скачивает их при установке (tts/fetch.py, галочка «скачать модели»);
//   2) компилирует installer/installer.cs и uninstaller.cs через csc (.NET Framework 4.x);
//   3) жмёт payload в 7z (LZMA2) и приклеивает архив к exe-заглушке;
//   4) кладёт результат в dist/EGE-Tutor-Setup.exe.
//
// Требования к машине сборки: Windows, .NET Framework 4.x (csc.exe), 7-Zip (7z.exe/7z.dll), Node.js.
// Запуск: node installer/build-installer.mjs [--tiny] [--keep]
//   --tiny  — быстрая тестовая сборка без TTS/моделей (проверка установщика);
//   --keep  — не удалять dist/build после сборки.

import { existsSync, mkdirSync, rmSync, readFileSync, writeFileSync, copyFileSync, cpSync, readdirSync, statSync, createReadStream, createWriteStream, appendFileSync } from 'node:fs';
import { dirname, join, resolve, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const args = new Set(process.argv.slice(2));
const TINY = args.has('--tiny');
const KEEP = args.has('--keep');

const DIST = join(ROOT, 'dist');
const BUILD = join(DIST, 'build');
const PAYLOAD = join(BUILD, 'payload');
const ARCHIVE = join(BUILD, 'payload.7z');
const OUT_NAME = TINY ? 'EGE-Tutor-Setup-tiny.exe' : 'EGE-Tutor-Setup.exe';
const OUT = join(DIST, OUT_NAME);

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = String(pkg.version || '0.1.0');
const version4 = version.split('.').concat(['0', '0', '0', '0']).slice(0, 4).join('.');

function fail(msg) {
  console.error('ОШИБКА: ' + msg);
  process.exit(1);
}
function log(msg) { console.log(msg); }

function findCsc() {
  const cands = [
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe',
  ].filter(existsSync);
  if (!cands.length) fail('не найден csc.exe (.NET Framework 4.x)');
  return cands[0];
}
function find7z() {
  const cands = [
    'C:/Program Files/7-Zip/7z.exe',
    'C:/Program Files (x86)/7-Zip/7z.exe',
    join(process.env.ProgramFiles || '', '7-Zip', '7z.exe'),
  ].filter((p) => p && existsSync(p));
  if (!cands.length) fail('не найден 7-Zip (7z.exe) — установи 7-Zip для сборки');
  return cands[0];
}
function findPython313() {
  const cands = [
    'C:/Program Files/Python313',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313'),
  ].filter((p) => p && existsSync(join(p, 'python.exe')));
  if (!cands.length) fail('не найден базовый Python 3.13 (нужен для переносимого venv)');
  return cands[0];
}
const CSC = findCsc();
const SEVEN = find7z();
const SEVEN_DIR = dirname(SEVEN);
const SEVEN_DLL = join(SEVEN_DIR, '7z.dll');
if (!existsSync(SEVEN_DLL)) fail('не найден 7z.dll рядом с 7z.exe');

function run(cmd, argv, opts = {}) {
  log('> ' + cmd.split(/[\\/]/).pop() + ' ' + argv.slice(0, 6).map((a) => (a.length > 60 ? '…' + a.slice(-40) : a)).join(' '));
  const r = spawnSync(cmd, argv, { stdio: opts.quiet ? 'ignore' : 'inherit', cwd: opts.cwd || ROOT });
  if (r.error) fail(`не запустился ${cmd}: ${r.error.message}`);
  if (r.status !== 0) fail(`${basename(cmd)} завершился с кодом ${r.status}`);
  return r;
}

function copyTree(src, dst, exclude = []) {
  if (!existsSync(src)) fail('нет папки для копирования: ' + src);
  const base = src.replace(/[\\/]+$/, '');
  cpSync(src, dst, {
    recursive: true,
    filter: (s) => {
      const rel = relative(base, s).replace(/\\/g, '/');
      if (!rel) return true;
      const name = basename(s);
      if (name === '__pycache__' || name.endsWith('.pyc')) return false;
      for (const ex of exclude) {
        if (typeof ex === 'function') { if (ex(rel, name)) return false; }
        else if (rel === ex || rel.startsWith(ex + '/')) return false;
      }
      return true;
    },
  });
}
function copyFile(src, dstRel) {
  const dst = join(PAYLOAD, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}
function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) total += statSync(p).size;
    }
  }
  return total;
}

// ---------- 1. staging ----------
log(`Режим: ${TINY ? 'tiny (тест установщика)' : 'full (полный офлайн-комплект)'}`);
if (existsSync(BUILD)) rmSync(BUILD, { recursive: true, force: true });
mkdirSync(PAYLOAD, { recursive: true });
mkdirSync(DIST, { recursive: true });

const rootFiles = [
  'server.mjs', 'package.json', 'package-lock.json', 'personas.json', 'providers.json',
  'README.md', 'LICENSE', 'start.bat', 'setup_omni.bat', 'setup_tts.bat', 'setup_models.bat',
  'ege-tutor.exe',
];
for (const f of rootFiles) if (existsSync(join(ROOT, f))) copyFile(join(ROOT, f), f);

for (const d of ['public', 'banks', 'solutions', 'lib', 'launcher', 'docs']) {
  log('копирую ' + d + '…');
  copyTree(join(ROOT, d), join(PAYLOAD, d));
}
copyTree(join(ROOT, 'node_modules', 'katex'), join(PAYLOAD, 'node_modules', 'katex'));
log('копирую node.exe…');
copyFile(process.execPath, 'node.exe');

// TTS-скрипты (без окружений и моделей)
for (const f of readdirSync(join(ROOT, 'tts'))) {
  const p = join(ROOT, 'tts', f);
  if (statSync(p).isFile() && /\.(py|md)$/i.test(f)) copyFile(p, 'tts/' + f);
}

if (!TINY) {
  // --- Python runtime (базовый Python 3.13 без лишнего) ---
  const PY = findPython313();
  log('копирую встроенный Python из ' + PY + '…');
  const pyExclude = [
    'Doc', 'Tools', 'tcl', 'Scripts', 'include', 'libs', 'Lib/site-packages',
    'Lib/test', 'Lib/idlelib', 'Lib/tkinter', 'Lib/ensurepip', 'Lib/pydoc_data', 'Lib/venv',
    'share', 'NEWS.txt',
  ];
  copyTree(PY, join(PAYLOAD, 'runtime', 'python'), pyExclude);

  // --- ov.venv (OmniVoice + Whisper) ---
  log('копирую tts/ov.venv (≈3.6 ГБ, чистка кэшей)…');
  copyTree(join(ROOT, 'tts', 'ov.venv'), join(PAYLOAD, 'tts', 'ov.venv'), [
    'Lib/site-packages/torch/include',
    '.lock', '.gitignore', 'CACHEDIR.TAG',
    (rel) => /(^|\/)\.git(\/|$)/.test(rel),
  ]);

  // --- синтетические голоса ---
  log('копирую голоса…');
  copyTree(join(ROOT, 'data', 'tts', 'voices'), join(PAYLOAD, 'data', 'tts', 'voices'));
} else {
  // заглушки для проверки перенастройки venv в тестовом режиме
  mkdirSync(join(PAYLOAD, 'runtime', 'python'), { recursive: true });
  writeFileSync(join(PAYLOAD, 'runtime', 'python', 'python.exe'), 'dummy');
  mkdirSync(join(PAYLOAD, 'tts', 'ov.venv'), { recursive: true });
  writeFileSync(join(PAYLOAD, 'tts', 'ov.venv', 'pyvenv.cfg'), 'home = C:\\Program Files\\Python313\ninclude-system-site-packages = false\n');
}

// ---------- 2. uninstaller + stub ----------
log('компилирую uninstaller…');
const uninsSrc = join(ROOT, 'installer', 'uninstaller.cs');
const uninsExe = join(PAYLOAD, 'uninstall.exe');
const icon = join(ROOT, 'public', 'app.ico');
run(CSC, ['/nologo', '/target:winexe', '/optimize+', '/win32icon:' + icon,
  '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Core.dll',
  '/out:' + uninsExe, uninsSrc], { quiet: true });

const payloadBytes = dirSize(PAYLOAD);
log(`Размер payload: ${(payloadBytes / 1024 / 1024 / 1024).toFixed(2)} ГБ (${payloadBytes} байт)`);

log('компилирую установщик (заглушку)…');
let stubSrc = readFileSync(join(ROOT, 'installer', 'installer.cs'), 'utf8');
stubSrc = stubSrc.replaceAll('@@VERSION@@', version4).replaceAll('@@PAYLOAD_BYTES@@', String(payloadBytes));
const genCs = join(BUILD, 'installer.gen.cs');
writeFileSync(genCs, stubSrc);
const stubExe = join(BUILD, 'stub.exe');
run(CSC, ['/nologo', '/target:winexe', '/optimize+', '/win32icon:' + icon,
  '/resource:' + SEVEN + ',7z.exe', '/resource:' + SEVEN_DLL + ',7z.dll',
  '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Core.dll',
  '/out:' + stubExe, genCs], { quiet: true });

// ---------- 3. сжатие ----------
log('сжимаю payload в 7z (LZMA2, это может занять несколько минут)…');
const entries = readdirSync(PAYLOAD);
const t0 = Date.now();
// умеренные словарь и потоки: сжатие идёт и на машине, где часть ОЗУ занята другими программами
run(SEVEN, ['a', '-t7z', '-m0=lzma2', '-mx=7', '-md=16m', '-mfb=48', '-ms=on', '-mmt=3', '-bso0', '-bsp0', ARCHIVE, ...entries], { cwd: PAYLOAD, quiet: true });
log(`архив готов: ${(statSync(ARCHIVE).size / 1024 / 1024 / 1024).toFixed(2)} ГБ за ${Math.round((Date.now() - t0) / 1000)} с`);

// ---------- 4. склейка stub + 7z ----------
log('склеиваю установщик…');
await pipeline(createReadStream(stubExe), createWriteStream(OUT));
await pipeline(createReadStream(ARCHIVE), createWriteStream(OUT, { flags: 'a' }));
const total = statSync(OUT).size;
log(`\nГОТОВО: ${OUT}`);
log(`Размер установщика: ${(total / 1024 / 1024 / 1024).toFixed(2)} ГБ (${total} байт)`);
log(`Внутри: payload ${(payloadBytes / 1024 / 1024 / 1024).toFixed(2)} ГБ, сжатие ${(total / payloadBytes * 100).toFixed(0)}%`);

if (!KEEP) {
  rmSync(BUILD, { recursive: true, force: true });
} else {
  log('Папка сборки сохранена: ' + BUILD);
}
