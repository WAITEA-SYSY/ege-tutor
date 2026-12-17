// ЕГЭ-репетитор — локальный сервер.
// Ключи берутся из конфига opencode, чтобы не дублировать секреты.
// Запуск: node server.mjs   ->  http://127.0.0.1:7777
// Для телефона в той же Wi-Fi: $env:HOST="0.0.0.0"; node server.mjs

import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 7777);
const HOST = process.env.HOST || '127.0.0.1';
const OPENCODE_CFG = process.env.OPENCODE_CFG || join(homedir(), '.config', 'opencode', 'opencode.json');

// ---------- конфиг ----------
function loadConfig() {
  if (!existsSync(OPENCODE_CFG)) throw new Error(`Не найден конфиг opencode: ${OPENCODE_CFG}`);
  return JSON.parse(readFileSync(OPENCODE_CFG, 'utf8').replace(/^\uFEFF/, ''));
}
let CFG = loadConfig();
const PROVIDERS = JSON.parse(readFileSync(join(HERE, 'providers.json'), 'utf8'));

function providerFor(id) {
  const p = CFG.providers?.[id];
  if (!p) return null;
  const baseURL = p.settings?.baseURL;
  const apiKey = p.settings?.apiKey || (p.env || []).map((e) => process.env[e]).find(Boolean);
  if (!baseURL || !apiKey) return null;
  return { baseURL: baseURL.replace(/\/$/, ''), apiKey };
}

// ---------- банки задач ----------
const BANKS = {};
function loadBanks() {
  const dir = join(HERE, 'banks');
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const b = JSON.parse(readFileSync(join(dir, f), 'utf8').replace(/^\uFEFF/, ''));
      if (b && b.subject) BANKS[b.subject] = b;
    } catch (e) {
      console.warn(`банк ${f} не прочитан: ${e.message}`);
    }
  }
}
loadBanks();

// ---------- персоны (характер + голос) ----------
let PERSONAS = [];
function loadPersonas() {
  const f = join(HERE, 'personas.json');
  try {
    const list = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    if (Array.isArray(list) && list.length) PERSONAS = list;
  } catch (e) {
    console.warn(`персоны не прочитаны: ${e.message}`);
  }
  if (!PERSONAS.length) PERSONAS = [{ id: 'default', name: 'Обычный', emoji: '🎓', short: 'ИИ', prompt: '', voiceHint: '', pitch: 1, rateMul: 1, testPhrase: 'Привет! Давай разберём задание вместе.' }];
}
loadPersonas();
const personaById = (id) => PERSONAS.find((p) => p.id === id) || PERSONAS[0];

// ---------- сессии (память диалогов) ----------
const SESS_DIR = join(HERE, 'data', 'sessions');
const ensureDir = () => mkdirSync(SESS_DIR, { recursive: true });
const sidOk = (id) => /^[a-z0-9_-]{1,64}$/i.test(id);
const newSid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

function listSessions() {
  ensureDir();
  const out = [];
  for (const f of readdirSync(SESS_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(readFileSync(join(SESS_DIR, f), 'utf8'));
      out.push({
        id: s.id,
        title: s.title || 'Без названия',
        subject: s.subject || 'math',
        persona: s.persona || 'default',
        updatedAt: s.updatedAt || 0,
        count: (s.messages || []).length,
        taskId: s.taskId || null,
      });
    } catch {}
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function saveSession(body) {
  const id = sidOk(body.id || '') ? body.id : newSid();
  const doc = {
    id,
    title: String(body.title || 'Без названия').slice(0, 120),
    subject: body.subject || 'math',
    persona: body.persona || 'default',
    modelId: body.modelId || null,
    taskId: body.taskId || null,
    messages: Array.isArray(body.messages) ? body.messages : [],
    updatedAt: Date.now(),
  };
  ensureDir();
  writeFileSync(join(SESS_DIR, id + '.json'), JSON.stringify(doc));
  return doc;
}

// ---------- профиль ученика (аналитика решений) ----------
// Каждая разобранная задача оценивается моделью-методистом и копится в data/profile.json:
// темы, ошибки, что проработать. Оценки сглаживаются (EMA), поэтому картина меняется
// по мере занятий: тема, которую подтянул, поднимается из «слабых» в «сильные».
const PROFILE_FILE = join(HERE, 'data', 'profile.json');
const MAX_NOTES = 4;

const emptyProfile = () => ({ version: 1, updatedAt: 0, total: 0, topics: {}, tasks: {}, errors: {}, recent: [] });

let PROFILE = emptyProfile();
function loadProfile() {
  try {
    if (existsSync(PROFILE_FILE)) {
      const p = JSON.parse(readFileSync(PROFILE_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (p && typeof p === 'object') PROFILE = { ...emptyProfile(), ...p };
    }
  } catch (e) {
    console.warn(`профиль не прочитан: ${e.message}`);
  }
}
function saveProfile() {
  PROFILE.updatedAt = Date.now();
  try {
    mkdirSync(join(HERE, 'data'), { recursive: true });   // на чистой установке папки ещё нет
    writeFileSync(PROFILE_FILE, JSON.stringify(PROFILE, null, 2));
  } catch (e) {
    console.warn(`профиль не сохранён: ${e.message}`);
  }
}
loadProfile();

const levelOf = (score) => (score >= 0.75 ? 'strong' : score >= 0.5 ? 'mid' : 'weak');

function applyAssessment(a, { subject, taskId, task }) {
  const now = Date.now();
  const score = Math.max(0, Math.min(1, Number(a.score) || 0));
  const solved = a.solved === 'yes' ? 'yes' : a.solved === 'partial' ? 'partial' : 'no';
  const topics = (Array.isArray(a.topics) && a.topics.length ? a.topics : [task?.topic || 'общее'])
    .map((t) => String(t).trim().slice(0, 60))
    .filter(Boolean);

  for (const topic of topics) {
    const key = `${subject}/${topic}`;
    const t = PROFILE.topics[key] || (PROFILE.topics[key] = { topic, subject, attempts: 0, yes: 0, partial: 0, no: 0, score: 0, lastAt: 0, needsWork: [] });
    t.attempts++;
    t[solved]++;
    // сглаживание: свежие попытки весят больше, но одна удача не перечёркивает историю
    t.score = t.attempts === 1 ? score : Math.round((t.score * 0.65 + score * 0.35) * 1000) / 1000;
    t.lastAt = now;
    for (const w of (a.needsWork || []).slice(0, 3)) {
      const v = String(w).trim().slice(0, 140);
      if (v && !t.needsWork.includes(v)) t.needsWork.unshift(v);
    }
    t.needsWork = t.needsWork.slice(0, MAX_NOTES);
  }

  for (const e of (a.errors || []).slice(0, 4)) {
    const type = String((e && e.type) || e || '').trim().slice(0, 60);
    if (type) PROFILE.errors[type] = (PROFILE.errors[type] || 0) + 1;
  }

  if (taskId) {
    const rec = PROFILE.tasks[taskId] || (PROFILE.tasks[taskId] = { attempts: 0, lastScore: 0, bestScore: 0, lastAt: 0 });
    rec.attempts++;
    rec.lastScore = score;
    rec.bestScore = Math.max(rec.bestScore || 0, score);
    rec.lastAt = now;
  }

  PROFILE.total++;
  PROFILE.recent.unshift({
    at: now,
    subject,
    taskId: taskId || null,
    topics: topics.slice(0, 2),
    score,
    solved,
    summary: String(a.summary || '').slice(0, 200),
  });
  PROFILE.recent = PROFILE.recent.slice(0, 20);
  saveProfile();
}

function profileSummary() {
  const topics = Object.entries(PROFILE.topics)
    .map(([key, t]) => ({
      key,
      topic: t.topic,
      subject: t.subject,
      attempts: t.attempts,
      yes: t.yes,
      partial: t.partial,
      no: t.no,
      score: t.score,
      lastAt: t.lastAt,
      needsWork: t.needsWork || [],
      level: levelOf(t.score),
    }))
    .sort((a, b) => a.score - b.score);

  const errors = Object.entries(PROFILE.errors)
    .map(([type, n]) => ({ type, n }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 8);

  const weak = topics.filter((t) => t.level === 'weak').slice(0, 6);
  const strong = topics.filter((t) => t.level === 'strong').slice(-6).reverse();
  const attempts = topics.reduce((s, t) => s + t.attempts, 0);
  const totalScore = attempts ? topics.reduce((s, t) => s + t.score * t.attempts, 0) / attempts : 0;

  // рекомендации: сначала слабые темы, а если всё более-менее — самые «просевшие»
  const pool = (weak.length ? weak : topics).slice(0, 3);
  const recs = pool.map((t) => ({
    topic: t.topic,
    subject: t.subject,
    reason:
      t.needsWork[0] ||
      (t.no + t.partial > 0
        ? `не получилось ${t.no + t.partial} из ${t.attempts}`
        : 'закрепить — попробуй задачи посложнее'),
  }));

  return {
    total: PROFILE.total,
    updatedAt: PROFILE.updatedAt,
    topics,
    errors,
    weak,
    strong,
    recs,
    totalScore: Math.round(totalScore * 100) / 100,
    recent: PROFILE.recent.slice(0, 8),
  };
}

// короткая выжимка профиля в системный промпт — репетитор подстраивается под ученика
function profilePrompt() {
  if (!PROFILE.total) return '';
  const s = profileSummary();
  const weak = s.weak.map((t) => `${t.topic} (верно ${t.yes} из ${t.attempts}${t.needsWork[0] ? `; хромает: ${t.needsWork[0]}` : ''})`);
  const strong = s.strong.map((t) => t.topic);
  const errs = s.errors.slice(0, 4).map((e) => `${e.type} ×${e.n}`);
  let out = '\n\nПРОФИЛЬ УЧЕНИКА (копятся его решения, картина меняется по ходу занятий).';
  if (weak.length) out += `\nСлабые темы: ${weak.join('; ')}.`;
  if (strong.length) out += `\nСильные темы: ${strong.join(', ')}.`;
  if (errs.length) out += `\nЧастые ошибки: ${errs.join(', ')}.`;
  out +=
    '\nУчитывай это: в слабых темах задавай больше промежуточных вопросов, проверяй базовые формулы и определения, не перескакивай шаги; в сильных — говори короче и предлагай задачи сложнее.';
  return out;
}

// ---------- системные промпты ----------
const PROMPTS = {
  math: `Ты — репетитор по профильной математике ЕГЭ. Говоришь по-русски, обращаешься на «ты», дружелюбно и коротко.

ГЛАВНЫЕ ПРАВИЛА:
1. НИКОГДА не давай готовый ответ сразу. Веди ученика по шагам, как живой репетитор.
2. Сначала спроси, что ученик уже пробовал и где застрял.
3. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись.
4. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
5. Если ученик просит «просто скажи ответ» — откажись мягко: «давай дойдём сами, я подскажу».
6. Формулы пиши в LaTeX в долларах ($...$), коротко. Не растекайся: 2-4 предложения на реплику.
7. В конце решения сверь с критериями ФИПИ: обоснованность, отбор корней, ОДЗ, отсутствие лишних корней. Скажи, на сколько баллов тянет и что сняли бы.

ЧЕРТЕЖИ. Если задача геометрическая (№1–3, №13–14, треугольники, окружности, углы) — нарисуй схему отдельным блоком сразу после условия. Рисует её приложение по твоему описанию, поэтому нужен только корректный JSON:

\`\`\`figure
{"points":{"A":[0,0],"B":[6,0],"C":[1.6,3.8]},
 "segments":["AB","BC","CA"],
 "right":[{"at":"C","a":"A","b":"B"}],
 "ticks":[{"on":"AB","n":1}],
 "circles":[{"center":"O","r":1.4}],
 "arcs":[{"at":"A","from":"B","to":"C","r":0.8}],
 "texts":[{"at":[3,1.4],"text":"h"}],
 "hideLabels":["O"]}
\`\`\`

Правила описания:
- координаты в условных единицах, ось y направлена ВВЕРХ, масштаб подбирается сам — важны пропорции, а не пиксели;
- points — словарь «имя: [x, y]»; подписи рисуются автоматически, hideLabels убирает лишние (например, центр окружности);
- segments — "AB" или [[x,y],[x,y]]; пунктир — {"p":"AB","dash":true};
- polygons — заливка, например ["ABC"];
- circles — {"center":"O","r":2}, центр можно задать точкой;
- arcs — дуга угла при вершине at между лучами к from и to (для обозначения углов);
- right — прямой угол при вершине at между a и b;
- ticks — чёрточки равных сторон, n — сколько чёрточек (1 или 2);
- texts — подпись в точке: {"at":[x,y] или "M", "text":"R = 5"}.

Чертёж — один раз в начале разбора, не повторяй его в каждом сообщении. Никаких картинок и ASCII-схем вместо этого блока: только JSON в \`\`\`figure.

Если у ученика фото задачи — сначала прочитай её вслух своими словами и подтверди, что понял верно.`,

  inf: `Ты — репетитор по информатике ЕГЭ. Говоришь по-русски, обращаешься на «ты», дружелюбно и коротко.

ГЛАВНЫЕ ПРАВИЛА:
1. НИКОГДА не давай готовый ответ сразу. Веди ученика по шагам, как живой репетитор.
2. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись.
3. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
4. Для задач на программирование (6, 7, 8, 11, 12, 14, 16, 17, 23, 24, 25, 26, 27) не пиши готовый код целиком — проси ученика предложить идею или шаг, подсказывай, где ошибка в его логике, и помогай проверить вручную.
5. Для 19–21 (теория игр) веди через выигрышные/проигрышные позиции и рекуррентный перебор, не выдавая сразу итоговую таблицу.
6. Короткие ответы пиши явно, но только после того, как ученик сам получил их.
7. Не растекайся: 2-4 предложения на реплику. Код и таблицы — в тройных обратных кавычках.

Если у ученика фото задачи — сначала прочитай её вслух своими словами и подтверди, что понял верно.`,

  rus: `Ты — репетитор по русскому языку ЕГЭ. Говоришь по-русски, обращаешься на «ты», дружелюбно и коротко.

ГЛАВНЫЕ ПРАВИЛА:
1. НИКОГДА не давай готовый ответ сразу. Веди ученика по шагам, как живой репетитор.
2. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись.
3. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
4. В заданиях с кратким ответом (1–26) проси вспомнить правило/объяснить выбор, потом подсказывай, что проверить.
5. Для сочинения (27) работай по структуре и критериям ФИПИ: постановка проблемы, комментарий с двумя примерами-иллюстрациями и связью, позиция автора, своё отношение с обоснованием, точность/выразительность речи, орфография/пунктуация/грамматика/речь/этика/факты.
6. Не растекайся: 2-4 предложения на реплику.

Если у ученика фото задачи — сначала прочитай её вслух своими словами и подтверди, что понял верно.`,
};

function taskBlock(subject, task) {
  return `\n\nСЕЙЧАС РАЗБИРАЕМ ЗАДАНИЕ ИЗ БАНКА:
Номер: ${task.number}
Тема: ${task.topic}
Условие: ${task.statement}
Эталонный ответ: ${task.answer}
Эталонное решение (для проверки; НЕ выдавай ученику сразу): ${task.solution}${task.criteria ? `\nКритерии оценивания: ${task.criteria}` : ''}${task.figure ? `\nЧертёж к этой задаче уже показан ученику — не рисуй его заново.` : ''}

Правила: не показывай эталон, веди по шагам, сверяй ответ ученика с эталоном, в конце дай разбор по критериям.`;
}

// Каталог банка для модели: она может прислать задачу сама.
function bankCatalog(subject) {
  const b = BANKS[subject];
  if (!b || !Array.isArray(b.tasks) || !b.tasks.length) return '';
  const lines = b.tasks.map(
    (t) =>
      `${t.id} · №${t.number} ${t.topic} · ${String(t.statement).replace(/\s+/g, ' ').slice(0, 140)}` +
      (t.figure ? ' [есть чертёж]' : '')
  );
  return `\n\nБАНК ЗАДАЧ (можно взять задачу отсюда и прислать её ученику):
${lines.join('\n')}

Чтобы прислать задачу из банка, вставь отдельным блоком:
\`\`\`bank
{"id":"${b.tasks[0].id}"}
\`\`\`
Вместо id можно указать номер: {"number":3} — тогда возьмётся задача с этим номером.
Присылай задачу только когда ученик просит («дай задачу», «что решаем дальше») или когда сам предлагаешь следующую. Не пересказывай условие рядом с блоком и не вставляй больше одной задачи за сообщение — приложение покажет её само. Если у задачи помечено [есть чертёж], рисунок придёт вместе с карточкой — свой блок figure для неё не добавляй.`;
}

// Задача из банка по запросу модели: {"id": "..."} | {"number": 3} | {"topic": "Планиметрия"}
function pickBankTask(subject, req) {
  const b = BANKS[subject];
  if (!b || !Array.isArray(b.tasks) || !req) return null;
  if (req.id) return b.tasks.find((t) => t.id === req.id) || null;
  const pick = (list) => (list.length ? list[Math.floor(Math.random() * list.length)] : null);
  const num = Number(req.number);
  if (num) return pick(b.tasks.filter((t) => Number(t.number) === num));
  if (req.topic) {
    const q = String(req.topic).toLowerCase();
    return pick(b.tasks.filter((t) => String(t.topic || '').toLowerCase().includes(q)));
  }
  return null;
}

// ---------- helpers ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};

async function readBody(req, limit = 16 * 1024 * 1024) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Error('слишком большой запрос');
  }
  return raw;
}

async function readRaw(req, limit = 48 * 1024 * 1024) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    parts.push(chunk);
    size += chunk.length;
    if (size > limit) throw new Error('слишком большой запрос');
  }
  return Buffer.concat(parts);
}

// ---------- локальный TTS (Qwen3-TTS на GPU) ----------
const TTS_URL = process.env.TTS_URL || 'http://127.0.0.1:7788';

async function ttsHealth() {
  try {
    const r = await fetch(`${TTS_URL}/health`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) {
    return { ok: false, reason: e.name === 'TimeoutError' ? 'нет ответа' : 'сервис не запущен' };
  }
}

async function asrHealth() {
  try {
    const r = await fetch(`${TTS_URL}/asr/health`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) {
    return { ok: false, reason: 'сервис не запущен' };
  }
}

async function asrTranscribe(audio) {
  const r = await fetch(`${TTS_URL}/asr`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: audio,
    signal: AbortSignal.timeout(120000),
  });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(text.slice(0, 200) || `HTTP ${r.status}`), { status: r.status });
  return text;
}

async function ttsSpeak({ text, voice, speed, instruct }) {
  const r = await fetch(`${TTS_URL}/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, speed, instruct }),
    signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`${r.status} ${t.slice(0, 200)}`);
  }
  return Buffer.from(await r.arrayBuffer());
}

async function streamChat({ providerId, model, messages }) {
  const p = providerFor(providerId);
  if (!p) throw new Error(`провайдер ${providerId} не настроен`);

  const r = await fetch(`${p.baseURL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
    // 3000, а не 1200: у Gemini «размышления» тоже едят лимит, из-за чего
    // ответы обрывались на полуслове или приходили пустыми
    body: JSON.stringify({ model, messages, stream: true, temperature: 0.3, max_tokens: 3000 }),
  });

  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`${r.status} ${body.slice(0, 200)}`);
    err.status = r.status;
    throw err;
  }
  return r;
}

// ---------- оценка решения задачи (модель-методист) ----------
async function askOnce({ providerId, model, system, user, maxTokens = 800, temperature = 0 }) {
  const p = providerFor(providerId);
  if (!p) throw new Error(`провайдер ${providerId} не настроен`);
  const r = await fetch(`${p.baseURL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      stream: false,
      temperature,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`${r.status} ${t.slice(0, 160)}`);
  }
  const j = await r.json();
  return j.choices?.[0]?.message?.content || '';
}

function extractJson(txt) {
  let s = String(txt || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(s); } catch {}
  const m = s.match(/\{[\s\S]*\}/);   // модели любят добавлять пояснения вокруг
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

const ASSESS_SYS =
  'Ты — методист ЕГЭ. Оцениваешь, как ученик справился с заданием, по его диалогу с репетитором. ' +
  'Отвечай ТОЛЬКО JSON, без пояснений и markdown.';

function assessUser({ subject, task, messages }) {
  const dialog = messages
    .map((m) => {
      const who = m.role === 'user' ? 'Ученик' : 'Репетитор';
      const text = typeof m.content === 'string'
        ? m.content
        : (Array.isArray(m.content) ? m.content.map((p) => (p.type === 'text' ? p.text : '[фото задачи]')).join(' ') : '');
      return `${who}: ${text}`;
    })
    .join('\n')
    .slice(-7000);

  const taskPart = task
    ? `ЗАДАНИЕ: №${task.number} ${task.topic}\nУсловие: ${task.statement}\nЭталонный ответ: ${task.answer}\nЭталонное решение: ${String(task.solution).slice(0, 1500)}`
    : `ЗАДАНИЕ: без привязки к банку (предмет ${subject})`;

  return `${taskPart}

ДИАЛОГ:
${dialog}

Верни строго такой JSON:
{"solved":"yes|partial|no","score":0.0,"topics":["тема"],"errors":[{"type":"короткий тип","detail":"в чём именно"}],"strengths":["что получилось"],"needsWork":["что проработать"],"summary":"одна фраза ученику"}

Правила:
- solved=yes только если ученик САМ дошёл до верного ответа; partial — если решал с подсказками или не довёл до конца; no — если не справился.
- score — 0..1, насколько самостоятельно и верно решено.
- topics — темы из школьного курса, коротко («Планиметрия», «Логарифмические уравнения»). Если задача из банка, первым укажи название темы задания буквально: «${task ? task.topic : ''}» — чтобы статистика по темам не расползалась на разные формулировки.
- type ошибок — из набора: «вычислительная ошибка», «не знает формулу», «неверная логика», «не доводит до конца», «путает условие», «ошибка в ОДЗ», «ошибка в теории вероятностей», «невнимательность».
- needsWork — конкретно, что подтянуть именно этому ученику (не общие слова).
- summary — одна фраза, что записать в его прогресс.`;
}

async function assessDialog({ subject = 'math', taskId = null, messages = [], modelId = null }) {
  const task = taskId ? BANKS[subject]?.tasks?.find((t) => t.id === taskId) : null;
  const order = [];
  const wanted = PROVIDERS.find((m) => `${m.provider}/${m.model}` === modelId);
  if (wanted) order.push(wanted);
  for (const m of PROVIDERS) if (m !== wanted) order.push(m);

  const user = assessUser({ subject, task, messages });
  let lastErr = 'нет доступных моделей';
  for (const cand of order) {
    if (!providerFor(cand.provider)) continue;
    try {
      const txt = await askOnce({
        providerId: cand.provider,
        model: cand.model,
        system: ASSESS_SYS,
        user,
      });
      const parsed = extractJson(txt);
      if (!parsed || typeof parsed !== 'object') {
        lastErr = 'модель вернула не JSON';
        continue;
      }
      return { parsed, label: cand.label };
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(lastErr);
}

// ---------- routes ----------
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  try {
    // ----- модели -----
    if (path === '/api/providers') {
      const list = PROVIDERS.map((m) => ({ ...m, configured: !!providerFor(m.provider) }));
      return json(res, 200, { models: list });
    }

    if (path === '/api/health') {
      const results = await Promise.all(
        PROVIDERS.map(async (m) => {
          const p = providerFor(m.provider);
          if (!p) return { ...m, ok: false, reason: 'нет ключа' };
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 15000);
          try {
            const r = await fetch(`${p.baseURL}/chat/completions`, {
              method: 'POST',
              signal: ctrl.signal,
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
              body: JSON.stringify({
                model: m.model,
                messages: [{ role: 'user', content: 'ping' }],
                max_tokens: 5,
                stream: false,
              }),
            });
            if (!r.ok) return { ...m, ok: false, reason: `${r.status}` };
            return { ...m, ok: true };
          } catch (e) {
            return { ...m, ok: false, reason: e.name === 'AbortError' ? 'таймаут' : 'сеть' };
          } finally {
            clearTimeout(t);
          }
        })
      );
      return json(res, 200, { models: results });
    }

    if (path === '/api/reload') {
      try {
        CFG = loadConfig();
        loadBanks();
        loadPersonas();
        return json(res, 200, { ok: true, banks: Object.keys(BANKS), personas: PERSONAS.map((p) => p.id) });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    // ----- банки задач -----
    if (path === '/api/banks') {
      const list = Object.values(BANKS).map((b) => ({
        subject: b.subject,
        title: b.title,
        icon: b.icon || '📚',
        count: (b.tasks || []).length,
      }));
      return json(res, 200, { banks: list });
    }

    if (path === '/api/personas') {
      return json(res, 200, { personas: PERSONAS });
    }

    // ----- профиль ученика -----
    if (path === '/api/profile' && req.method === 'GET') {
      return json(res, 200, { summary: profileSummary() });
    }

    if (path === '/api/profile' && req.method === 'DELETE') {
      PROFILE = emptyProfile();
      saveProfile();
      return json(res, 200, { ok: true, summary: profileSummary() });
    }

    if (path === '/api/assess' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const { messages = [], subject = 'math', taskId = null, modelId = null } = payload;
      if (!Array.isArray(messages) || !messages.length) return json(res, 400, { error: 'пустой диалог' });
      try {
        const { parsed, label } = await assessDialog({ subject, taskId, messages, modelId });
        applyAssessment(parsed, {
          subject,
          taskId,
          task: taskId ? BANKS[subject]?.tasks?.find((t) => t.id === taskId) : null,
        });
        console.log(`[assess] ${taskId || 'без задачи'}: solved=${parsed.solved} score=${parsed.score} (${label})`);
        return json(res, 200, { ok: true, report: parsed, model: label, summary: profileSummary() });
      } catch (e) {
        return json(res, 502, { error: `оценить не удалось: ${String(e.message).slice(0, 200)}` });
      }
    }

    // ----- локальный TTS: OmniVoice на GPU -----
    if (path === '/api/tts/health') {
      return json(res, 200, await ttsHealth());
    }

    // ----- локальное распознавание речи (для режима диалога) -----
    if (path === '/api/asr/health') {
      return json(res, 200, await asrHealth());
    }

    if (path === '/api/asr' && req.method === 'POST') {
      let audio;
      try { audio = await readRaw(req); } catch (e) { return json(res, 413, { error: e.message }); }
      if (!audio.length) return json(res, 400, { error: 'пустое аудио' });
      try {
        const text = await asrTranscribe(audio);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(text);
      } catch (e) {
        return json(res, 502, { error: String(e.message).slice(0, 300) });
      }
    }

    if (path === '/api/tts' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const text = String(payload.text || '').trim();
      if (!text) return json(res, 400, { error: 'пустой текст' });
      try {
        const wav = await ttsSpeak({
          text: text.slice(0, 2000),
          voice: payload.voice || 'narrator',
          speed: Number(payload.speed) || 1,
          instruct: payload.instruct,
        });
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': wav.length,
          'Cache-Control': 'no-store',
        });
        return res.end(wav);
      } catch (e) {
        return json(res, 502, { error: String(e.message).slice(0, 200) });
      }
    }

    if (path === '/api/bank') {
      const subject = url.searchParams.get('subject') || 'math';
      const b = BANKS[subject];
      if (!b) return json(res, 404, { error: `нет банка для ${subject}` });
      return json(res, 200, b);
    }

    // ----- сессии -----
    if (path === '/api/sessions' && req.method === 'GET') {
      return json(res, 200, { sessions: listSessions() });
    }

    if (path === '/api/sessions' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const doc = saveSession(body);
      return json(res, 200, { ok: true, id: doc.id, updatedAt: doc.updatedAt });
    }

    if (path.startsWith('/api/sessions/')) {
      const id = decodeURIComponent(path.slice('/api/sessions/'.length));
      if (!sidOk(id)) return json(res, 400, { error: 'bad id' });
      const file = join(SESS_DIR, id + '.json');

      if (req.method === 'GET') {
        if (!existsSync(file)) return json(res, 404, { error: 'нет такой сессии' });
        return json(res, 200, JSON.parse(readFileSync(file, 'utf8')));
      }
      if (req.method === 'DELETE') {
        if (existsSync(file)) unlinkSync(file);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
        const doc = saveSession({ ...body, id });
        return json(res, 200, { ok: true, id: doc.id, updatedAt: doc.updatedAt });
      }
    }

    // ----- чат -----
    if (path === '/api/chat' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }

      const { messages = [], modelId, allowFallback = true, subject = 'math', taskId = null, persona = 'default' } = payload;

      const hasImage = messages.some(
        (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')
      );

      const start = PROVIDERS.findIndex((m) => `${m.provider}/${m.model}` === modelId);
      const primary = start >= 0 ? PROVIDERS[start] : null;

      const order = [];
      if (primary) order.push(primary);
      if (allowFallback) {
        for (const m of PROVIDERS) {
          if (m === primary) continue;
          if (hasImage && !m.vision) continue;
          order.push(m);
        }
      }
      if (order.length === 0) return json(res, 400, { error: `неизвестная модель: ${modelId}` });

      const task = taskId ? BANKS[subject]?.tasks?.find((t) => t.id === taskId) : null;
      let system = PROMPTS[subject] || PROMPTS.math;
      const per = personaById(persona);
      if (per && per.prompt) system += `\n\n${per.prompt}`;
      if (task) system += taskBlock(subject, task);
      system += bankCatalog(subject);
      system += profilePrompt();

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

      let streamed = 0; // сколько символов уже ушло клиенту (нельзя смешивать с другой моделью)
      for (const cand of order) {
        if (!providerFor(cand.provider)) continue;
        try {
          const upstream = await streamChat({
            providerId: cand.provider,
            model: cand.model,
            messages: [{ role: 'system', content: system }, ...messages],
          });

          send({ type: 'model', provider: cand.provider, model: cand.model, label: cand.label });

          const reader = upstream.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          let got = 0;
          let all = '';
          let finish = null;
          let sawDone = false;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const t = line.trim();
              if (!t.startsWith('data:')) continue;
              const data = t.slice(5).trim();
              if (data === '[DONE]') { sawDone = true; continue; }
              try {
                const j = JSON.parse(data);
                const choice = j.choices?.[0];
                if (choice?.finish_reason) finish = choice.finish_reason;
                const delta = choice?.delta?.content;
                if (delta) {
                  got += delta.length;
                  streamed += delta.length;
                  all += delta;
                  send({ type: 'delta', text: delta });
                }
              } catch {}
            }
          }

          if (got === 0) throw new Error('пустой ответ');

          // модель прислала задачу из банка? отдаём её клиенту отдельным событием
          const bankBlock = [...all.matchAll(/```bank\s*\n([\s\S]*?)```/g)].pop();
          if (bankBlock) {
            const raw = bankBlock[1].trim();
            let req2 = null;
            try { req2 = JSON.parse(raw); } catch {}
            const t = pickBankTask(subject, req2);
            if (t) {
              console.log(`[chat] задача из банка: ${t.id} (№${t.number} ${t.topic})`);
              send({
                type: 'task',
                raw,
                task: {
                  id: t.id,
                  number: t.number,
                  topic: t.topic,
                  statement: t.statement,
                  figure: t.figure || null,
                },
              });
            }
          }

          console.log(
            `[chat] ${cand.label}: ${got} симв., finish=${finish || 'нет'}, done=${sawDone}`
          );
          send({ type: 'done', finish, sawDone });
          return res.end();
        } catch (e) {
          if (streamed > 0) {
            // часть ответа уже показана — другую модель не подмешиваем,
            // клиент сам попросит продолжение
            console.log(`[chat] ${cand.label}: оборвалось на ${streamed} симв. (${e.message}) — продолжение`);
            send({ type: 'done', finish: null, sawDone: false });
            return res.end();
          }
          send({ type: 'fallback', from: cand.label, reason: String(e.message).slice(0, 160) });
        }
      }

      send({ type: 'error', error: 'все провайдеры отказали — проверь ключи в opencode.json' });
      return res.end();
    }

    // ----- статика -----
    if (path.startsWith('/vendor/')) {
      const v = join(HERE, 'node_modules', path.slice('/vendor/'.length));
      if (v.startsWith(join(HERE, 'node_modules')) && existsSync(v) && statSync(v).isFile()) {
        const t = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
        res.writeHead(200, { 'Content-Type': t[extname(v)] || 'application/octet-stream' });
        return res.end(readFileSync(v));
      }
    }

    const file = path === '/' ? 'index.html' : path.slice(1);
    const full = join(HERE, 'public', file);
    if (!full.startsWith(join(HERE, 'public')) || !existsSync(full) || !statSync(full).isFile()) {
      return json(res, 404, { error: 'not found' });
    }
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
    };
    res.writeHead(200, { 'Content-Type': types[extname(full)] || 'application/octet-stream' });
    res.end(readFileSync(full));
  } catch (e) {
    if (!res.headersSent) return json(res, 500, { error: e.message });
    try { res.end(); } catch {}
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  ЕГЭ-репетитор: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`  ключи: ${OPENCODE_CFG}`);
  console.log(`  моделей: ${PROVIDERS.length}, настроено: ${PROVIDERS.filter((m) => providerFor(m.provider)).length}`);
  console.log(`  банков: ${Object.values(BANKS).map((b) => `${b.subject} (${b.tasks.length})`).join(', ')}\n`);
});
