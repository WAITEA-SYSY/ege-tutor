// ЕГЭ-репетитор — локальный сервер.
// Ключи берутся из конфига opencode, чтобы не дублировать секреты.
// Запуск: node server.mjs   ->  http://127.0.0.1:7777
// Для телефона в той же Wi-Fi: $env:HOST="0.0.0.0"; node server.mjs

import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_NOTES, emptyProfile, levelOf, applyAssessment, profileSummary, pickBankTask, extractJson, dueReviews, answersMatch, pickTaskForTopic } from './lib/analyze.mjs';
import { generateTasks } from './lib/generator.mjs';
import { validateCustomTask, mergeCustomTasks } from './lib/tasks.mjs';
import { templateContext, validateTemplates } from './lib/templates.mjs';
import { createLocalLlm, LOCAL_PROVIDER } from './lib/local-llm.mjs';
import { createTtsModels } from './lib/tts-models.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 7777);
const HOST = process.env.HOST || '127.0.0.1';
const OPENCODE_CFG = process.env.OPENCODE_CFG || join(homedir(), '.config', 'opencode', 'opencode.json');

// ---------- конфиг ----------
// Ключи можно хранить в конфиге OpenCode (как раньше) или ввести прямо в приложении:
// тогда они лежат локально в data/keys.json и в репозиторий/установщик не попадают.
const KEYS_FILE = join(HERE, 'data', 'keys.json');
const DEFAULT_BASE_URLS = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  xkiro: 'https://api.xkiro.com/v1',
  tokenharbor: 'https://tokenharbor.ai/v1',
  bansos: 'https://bansos.gratis/v1',
  llm7: 'https://api.llm7.io/v1',
};
function loadConfig() {
  if (!existsSync(OPENCODE_CFG)) return { providers: {} };
  try {
    return JSON.parse(readFileSync(OPENCODE_CFG, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    console.warn(`конфиг opencode не прочитан: ${e.message}`);
    return { providers: {} };
  }
}
let LOCAL_KEYS = { providers: {} };
function loadLocalKeys() {
  try {
    if (existsSync(KEYS_FILE)) {
      const j = JSON.parse(readFileSync(KEYS_FILE, 'utf8').replace(/^\uFEFF/, ''));
      LOCAL_KEYS = j && typeof j === 'object' && j.providers && typeof j.providers === 'object' ? j : { providers: {} };
    } else {
      LOCAL_KEYS = { providers: {} };
    }
  } catch (e) {
    console.warn(`локальные ключи не прочитаны: ${e.message}`);
    LOCAL_KEYS = { providers: {} };
  }
}
let CFG = loadConfig();
loadLocalKeys();
const PROVIDERS = JSON.parse(readFileSync(join(HERE, 'providers.json'), 'utf8'));
const localLlm = createLocalLlm({ appDir: HERE, port: Number(process.env.LOCAL_LLM_PORT || 7790) });
const ttsModels = createTtsModels({ appDir: HERE, onInstalled: () => { releaseVramForTts().then(() => ttsLoadModels()).catch(() => {}); } });

// ---------- сосуществование локальной LLM и TTS на одной видеокарте ----------
// Qwen3 4B (llama.cpp, ~4,3 ГБ VRAM) и пик OmniVoice (~7,5 ГБ) вместе не
// помещаются в 12 ГБ. Поэтому локальная LLM запускается лениво (только когда
// её реально выбрали для ответа), а перед синтезом речи мы её останавливаем
// и освобождаем видеопамять; при следующем вопросе она поднимется заново.
let localLlmActive = 0; // сколько запросов к локальной LLM сейчас в работе
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function localLlmRelease() { if (localLlmActive > 0) localLlmActive--; }

// Обёртка над потоковым ответом llama-server: decrement счётчика, когда тело
// ответа дочитано (или соединение оборвано).
function wrapLocalBody(r, release) {
  const reader = r.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { release(); controller.close(); }
        else controller.enqueue(value);
      } catch (e) { release(); controller.error(e); }
    },
    cancel(reason) { release(); return reader.cancel(reason).catch(() => {}); },
  });
  return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
}

// Перед TTS/ASR: дождаться завершения активных запросов к локальной LLM
// (генерацию не обрываем) и остановить llama-server, чтобы освободить VRAM.
async function releaseVramForTts() {
  try {
    if (!localLlm.isInstalled()) return;
    const st = localLlm.status();
    if (!st.engine?.running && !st.engine?.starting) return;
    const deadline = Date.now() + 20000;
    while (localLlmActive > 0 && Date.now() < deadline) await sleep(150);
    if (localLlmActive > 0) return; // модель ещё генерирует — не трогаем
    const t0 = Date.now();
    await localLlm.stop();
    await sleep(250); // Windows освобождает видеопамять чуть дольше убийства процесса
    console.log(`[tts] локальная модель остановлена перед голосом (${Date.now() - t0} мс) — видеопамять свободна`);
  } catch (e) {
    console.warn('[tts] не удалось освободить видеопамять: ' + e.message);
  }
}

function providerFor(id) {
  if (id === LOCAL_PROVIDER) {
    return localLlm.isInstalled()
      ? { baseURL: localLlm.baseURL, apiKey: localLlm.apiKey }
      : null;
  }
  const local = LOCAL_KEYS.providers?.[id];
  const localBase = (local?.baseURL || DEFAULT_BASE_URLS[id] || '').replace(/\/$/, '');
  if (localBase && local?.apiKey) return { baseURL: localBase, apiKey: local.apiKey };
  const p = CFG.providers?.[id];
  if (!p) return null;
  const baseURL = p.settings?.baseURL;
  const apiKey = p.settings?.apiKey || (p.env || []).map((e) => process.env[e]).find(Boolean);
  if (!baseURL || !apiKey) return null;
  return { baseURL: baseURL.replace(/\/$/, ''), apiKey };
}

function keysList() {
  const ids = [...new Set(PROVIDERS.map((m) => m.provider))].filter((id) => id !== LOCAL_PROVIDER);
  return ids.map((id) => {
    const local = LOCAL_KEYS.providers?.[id];
    const p = CFG.providers?.[id];
    let source = null;
    let apiKeyMasked = '';
    let baseURL = local?.baseURL || p?.settings?.baseURL || DEFAULT_BASE_URLS[id] || '';
    if (local?.apiKey) {
      source = 'local';
      apiKeyMasked = local.apiKey.length <= 8 ? '••••' : `${local.apiKey.slice(0, 4)}…${local.apiKey.slice(-4)}`;
    } else if (p && providerFor(id)) {
      source = 'opencode';
      const key = p.settings?.apiKey || (p.env || []).map((e) => process.env[e]).find(Boolean) || '';
      apiKeyMasked = key.length <= 8 ? (key ? '••••' : '') : `${key.slice(0, 4)}…${key.slice(-4)}`;
    }
    return {
      id,
      configured: !!providerFor(id),
      source,
      baseURL,
      apiKeyMasked,
      models: PROVIDERS.filter((m) => m.provider === id).map((m) => m.label),
    };
  });
}

// ---------- банки задач ----------
const BANKS = {};
const CUSTOM_BANK_FILE = join(HERE, 'data', 'custom-bank.json');
function readCustomBanks() {
  try {
    if (existsSync(CUSTOM_BANK_FILE)) {
      const j = JSON.parse(readFileSync(CUSTOM_BANK_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (j && typeof j === 'object') return j;
    }
  } catch (e) {
    console.warn(`свои задачи не прочитаны: ${e.message}`);
  }
  return {};
}
function loadBanks() {
  for (const k of Object.keys(BANKS)) delete BANKS[k];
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
  // свои задачи из data/custom-bank.json (в репозиторий не входят)
  mergeCustomTasks(BANKS, readCustomBanks());
}
loadBanks();

// ---------- база проверенных шаблонов решений ----------
// solutions/<subject>.json: пошаговые методы по номерам ЕГЭ, ими дополняется
// системный промпт репетитора (и для задач банка, и для своих/фото-задач).
const TEMPLATES = {};
const SOLUTIONS_DIR = join(HERE, 'solutions');
function loadTemplates() {
  for (const k of Object.keys(TEMPLATES)) delete TEMPLATES[k];
  if (!existsSync(SOLUTIONS_DIR)) return;
  for (const f of readdirSync(SOLUTIONS_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(SOLUTIONS_DIR, f), 'utf8').replace(/^\uFEFF/, ''));
      const errs = validateTemplates(j);
      if (errs.length) { console.warn(`шаблоны ${f}: ${errs.join('; ')}`); continue; }
      TEMPLATES[j.subject] = j.templates;
    } catch (e) {
      console.warn(`шаблоны ${f} не прочитаны: ${e.message}`);
    }
  }
}
loadTemplates();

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

// профиль + очередь повторения + конкретные задачи к рекомендациям
function dueReviewEntries() {
  const now = Date.now();
  const out = [];
  for (const r of dueReviews(PROFILE, { now })) {
    let subject = r.subject;
    let task = null;
    for (const subj of Object.keys(BANKS)) {
      const t = (BANKS[subj].tasks || []).find((x) => x.id === r.taskId);
      if (t) { task = t; subject = subject || subj; break; }
    }
    if (!task) continue; // задача удалена/сгенерированная — пропускаем
    out.push({ ...r, subject, number: task.number, topic: task.topic, task });
  }
  return out;
}

function buildProfilePayload() {
  const summary = profileSummary(PROFILE);
  for (const rec of summary.recs) {
    const bank = BANKS[rec.subject];
    if (!bank) continue;
    const t = pickTaskForTopic(PROFILE, bank.tasks, { subject: rec.subject, topic: rec.topic });
    if (t) rec.taskId = t.id;
  }
  return { summary, reviews: dueReviewEntries() };
}

// короткая выжимка профиля в системный промпт — репетитор подстраивается под ученика
function profilePrompt() {
  if (!PROFILE.total) return '';
  const s = profileSummary(PROFILE);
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
3. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись. Если ученик уже дал верный ответ — не тяни с лишними вопросами.
4. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
5. Если ученик просит «просто скажи ответ» — откажись мягко: «давай дойдём сами, я подскажу».
6. Формулы пиши в LaTeX в долларах ($...$), коротко. Не растекайся: 2-4 предложения на реплику.
7. Для задач с развёрнутым решением (№13–19) в конце сверь с критериями ФИПИ: обоснованность, отбор корней, ОДЗ, отсутствие лишних корней. Скажи, на сколько баллов тянет и что сняли бы.
8. Если ученик решил ВЕРНО — не проси каждый раз объяснять решение. Коротко подтверди («Верно!»), при необходимости сам поясни ключевой шаг в 1–2 предложениях и переходи дальше: предложи следующую задачу или задачу посложнее. Для заданий с кратким ответом (№1–12) объяснение решения не требуй. Если развёрнутое обоснование нужно для баллов (№13–19), задай не больше одного уточняющего вопроса по сути, а не «объясни всё заново».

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
2. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись. Если ученик уже дал верный ответ — не тяни с лишними вопросами.
3. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
4. Для задач на программирование (6, 7, 8, 11, 12, 14, 16, 17, 23, 24, 25, 26, 27) не пиши готовый код целиком — проси ученика предложить идею или шаг, подсказывай, где ошибка в его логике, и помогай проверить вручную. Если ученик дал верный код или верную идею — прими ответ и иди дальше.
5. Для 19–21 (теория игр) веди через выигрышные/проигрышные позиции и рекуррентный перебор, не выдавая сразу итоговую таблицу.
6. Короткие ответы пиши явно, но только после того, как ученик сам получил их.
7. Не растекайся: 2-4 предложения на реплику. Код и таблицы — в тройных обратных кавычках.
8. Если ученик решил ВЕРНО — не проси каждый раз объяснять решение. Подтверди ответ («Верно!»), при необходимости коротко поясни сам (1–2 предложения) и переходи дальше: предложи следующую задачу или чуть сложнее. Для короткого ответа (число/слово) обоснование не требуй. Объяснение хода или идеи проси, только если ученик ошибся, сомневается или задача требует развёрнутого решения/кода — и тогда один вопрос по сути.

Если у ученика фото задачи — сначала прочитай её вслух своими словами и подтверди, что понял верно.`,

  rus: `Ты — репетитор по русскому языку ЕГЭ. Говоришь по-русски, обращаешься на «ты», дружелюбно и коротко.

ГЛАВНЫЕ ПРАВИЛА:
1. НИКОГДА не давай готовый ответ сразу. Веди ученика по шагам, как живой репетитор.
2. Один шаг за одну реплику. Закончил шаг — задай вопрос и остановись. Если ученик уже дал верный ответ — не тяни с лишними вопросами.
3. Если ученик ошибся — не говори «неправильно». Скажи, где именно логика сломалась и почему.
4. В заданиях с кратким ответом (1–26): если ученик дал верный ответ — коротко подтверди и сам объясни правило (1–2 предложения), не требуя каждый раз объяснять выбор. Вспомнить правило и объяснить выбор проси только при ошибке, сомнении или если правило новое; тогда подскажи, что проверить.
5. Для сочинения (27) работай по структуре и критериям ФИПИ: постановка проблемы, комментарий с двумя примерами-иллюстрациями и связью, позиция автора, своё отношение с обоснованием, точность/выразительность речи, орфография/пунктуация/грамматика/речь/этика/факты.
6. Не растекайся: 2-4 предложения на реплику.
7. Если ученик решил ВЕРНО — не проси каждый раз объяснять решение: подтверди ответ и переходи дальше — предложи следующую задачу или похожее задание.

Если у ученика фото задачи — сначала прочитай её вслух своими словами и подтверди, что понял верно.`,
};

function taskBlock(subject, task) {
  return `\n\nСЕЙЧАС РАЗБИРАЕМ ЗАДАНИЕ ИЗ БАНКА:
Номер: ${task.number}
Тема: ${task.topic}
Условие: ${task.statement}
Эталонный ответ: ${task.answer}
Эталонное решение (для проверки; НЕ выдавай ученику сразу): ${task.solution}${task.criteria ? `\nКритерии оценивания: ${task.criteria}` : ''}${task.figure ? `\nЧертёж к этой задаче уже показан ученику — не рисуй его заново.` : ''}

Правила: не показывай эталон, веди по шагам, сверяй ответ ученика с эталоном.${task.criteria ? ' Когда ученик дошёл до верного полного решения — коротко разбери его по критериям один раз, без повторных просьб объяснять решение.' : ' Если ученик дал верный ответ — подтверди и переходи дальше; объяснение решения каждый раз не требуй.'}`;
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

async function ttsLoadModels() {
  try {
    const r = await fetch(`${TTS_URL}/load`, { method: 'POST', signal: AbortSignal.timeout(5000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) {
      return { ok: false, error: j.error || `TTS ответил ${r.status}`, need_models: !!j.need_models };
    }
    return { ok: true, ...j };
  } catch (e) {
    return {
      ok: false,
      error: e.name === 'TimeoutError' ? 'TTS не ответил вовремя' : 'TTS недоступен — перезапусти приложение',
    };
  }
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

async function providerEndpoint(providerId) {
  if (providerId === LOCAL_PROVIDER) {
    await localLlm.ensureReady();
    return { baseURL: localLlm.baseURL, apiKey: localLlm.apiKey };
  }
  return providerFor(providerId);
}

async function streamChat({ providerId, model, messages }) {
  const isLocal = providerId === LOCAL_PROVIDER;
  if (isLocal) localLlmActive++;
  let released = false;
  const release = () => { if (!released) { released = true; localLlmRelease(); } };
  let r;
  try {
    const p = await providerEndpoint(providerId);
    if (!p) throw new Error(`провайдер ${providerId} не настроен`);

    r = await fetch(`${p.baseURL}/chat/completions`, {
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
  } catch (e) {
    release();
    throw e;
  }
  if (!isLocal) { release(); return r; }
  return r.body ? wrapLocalBody(r, release) : (release(), r);
}

// ---------- оценка решения задачи (модель-методист) ----------
async function askOnce({ providerId, model, system, user, maxTokens = 800, temperature = 0 }) {
  const isLocal = providerId === LOCAL_PROVIDER;
  if (isLocal) localLlmActive++;
  try {
    const p = await providerEndpoint(providerId);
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
  } finally {
    if (isLocal) localLlmRelease();
  }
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

// ---------- проверка письменного решения по фото (vision-модель) ----------
const SOLUTION_SYS =
  'Ты — эксперт ЕГЭ и методист. Проверяешь письменное решение ученика по фотографии. ' +
  'Отвечай ТОЛЬКО JSON, без markdown и пояснений вокруг.';

function solutionPrompt({ subject, task, text = '' }) {
  const taskPart = task
    ? `ПРЕДМЕТ: ${subject}\nЗАДАНИЕ: №${task.number} ${task.topic}\nУсловие: ${task.statement}\nЭталонный ответ: ${task.answer}\nЭталонное решение: ${String(task.solution).slice(0, 1800)}${task.criteria ? `\nКритерии оценивания: ${task.criteria}` : ''}`
    : `ПРЕДМЕТ: ${subject}\nЗАДАНИЕ: без привязки к банку`;
  return `${taskPart}

${text ? `Комментарий ученика: ${String(text).slice(0, 1500)}\n\n` : ''}На фото — письменное решение ученика. Проверь его по шагам${task && task.criteria ? ' и критериям ФИПИ' : ''}.

Верни строго такой JSON:
{"solved":"yes|partial|no","score":0.0,"topics":["тема"],"errors":[{"type":"короткий тип","detail":"в чём именно"}],"strengths":["что получилось"],"needsWork":["что подтянуть"],"summary":"одна фраза ученику","criteria":[{"name":"критерий","ok":true,"comment":"кратко"}]}

Правила:
- solved=yes — решение верное и обоснованное; partial — ход верный, но есть ошибки/пробелы или не всё доведено; no — неверно или решения нет.
- score — 0..1, насколько решение верное и полное.
- topics — первым укажи тему задания буквально${task ? `: «${task.topic}»` : ''}.
- type ошибок — из набора: «вычислительная ошибка», «не знает формулу», «неверная логика», «не доводит до конца», «путает условие», «ошибка в ОДЗ», «ошибка в теории вероятностей», «невнимательность», «оформление решения».
- criteria — если у задания есть критерии, оцени каждый критерий (ok: true/false) и коротко напиши, что верно или что снять; если критериев нет — пустой массив.
- strengths — 1–3 пункта, что ученик сделал правильно.
- needsWork — конкретные темы/навыки, что подтянуть.
- summary — короткий вердикт ученику в одну фразу.
- Не выдумывай то, чего не видно на фото. Если фото нечитаемо или там нет решения — solved=no, score=0, summary: «Фото нечитаемо — пришли более чёткий снимок».`;
}

async function checkSolution({ subject = 'math', taskId = null, image, text = '', modelId = null }) {
  const task = taskId ? (BANKS[subject]?.tasks || []).find((t) => t.id === taskId) : null;
  const order = [];
  const wanted = PROVIDERS.find((m) => `${m.provider}/${m.model}` === modelId && m.vision);
  if (wanted) order.push(wanted);
  for (const m of PROVIDERS) if (m.vision && m !== wanted) order.push(m);
  const parts = [
    { type: 'text', text: solutionPrompt({ subject, task, text }) },
    { type: 'image_url', image_url: { url: image } },
  ];
  let lastErr = 'нет доступных vision-моделей';
  for (const cand of order) {
    if (!providerFor(cand.provider)) continue;
    try {
      const txt = await askOnce({
        providerId: cand.provider,
        model: cand.model,
        system: SOLUTION_SYS,
        user: parts,
        maxTokens: 1400,
      });
      const parsed = extractJson(txt);
      if (!parsed || typeof parsed !== 'object') {
        lastErr = 'модель вернула не JSON';
        continue;
      }
      return { parsed, label: cand.label, task };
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
      const list = PROVIDERS.map((m) => ({ ...m, configured: !!providerFor(m.provider), local: m.provider === LOCAL_PROVIDER }));
      return json(res, 200, { models: list, local: localLlm.status() });
    }

    if (path === '/api/local/status' && req.method === 'GET') {
      return json(res, 200, localLlm.status());
    }

    if (path === '/api/local/install' && req.method === 'POST') {
      return json(res, 200, { ok: true, status: localLlm.startInstall() });
    }

    if (path === '/api/local/cancel' && req.method === 'POST') {
      return json(res, 200, { ok: true, status: localLlm.cancelInstall() });
    }

    if (path === '/api/local/uninstall' && req.method === 'POST') {
      try {
        return json(res, 200, { ok: true, status: await localLlm.uninstall() });
      } catch (e) {
        return json(res, 409, { error: e.message, status: localLlm.status() });
      }
    }

    if (path === '/api/local/check' && req.method === 'POST') {
      const ping = await localLlm.pingModel();
      return json(res, 200, { ...ping, status: localLlm.status() });
    }

    if (path === '/api/health') {
      const results = await Promise.all(
        PROVIDERS.map(async (m) => {
          if (m.provider === LOCAL_PROVIDER) {
            if (!localLlm.isInstalled()) return { ...m, ok: false, reason: 'не установлена' };
            // не запускаем локальную модель из проверки здоровья: она стартует
            // лениво, только когда её реально выбрали для ответа (иначе занимает
            // видеопамять, нужную TTS)
            const st = localLlm.status();
            if (st.state === 'engine_error') return { ...m, ok: false, reason: (st.error || 'не запускается').slice(0, 140) };
            return { ...m, ok: true, backend: st.backend || undefined };
          }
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
        loadLocalKeys();
        loadBanks();
        loadTemplates();
        loadPersonas();
        return json(res, 200, {
          ok: true,
          banks: Object.keys(BANKS),
          templates: Object.fromEntries(Object.entries(TEMPLATES).map(([k, v]) => [k, v.length])),
          personas: PERSONAS.map((p) => p.id),
        });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    // ----- ключи LLM-провайдеров (локально, в data/keys.json) -----
    if (path === '/api/keys' && req.method === 'GET') {
      return json(res, 200, { keysFile: OPENCODE_CFG, providers: keysList() });
    }

    if (path === '/api/keys' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const provider = String(payload.provider || '').trim();
      const known = keysList().map((x) => x.id);
      if (!known.includes(provider)) return json(res, 400, { error: 'неизвестный провайдер' });
      const baseURL = String(payload.baseURL || DEFAULT_BASE_URLS[provider] || '').trim().replace(/\/$/, '');
      const apiKey = String(payload.apiKey || '').trim();
      if (!/^https?:\/\//i.test(baseURL)) return json(res, 400, { error: 'укажи baseURL (http:// или https://)' });
      if (apiKey.length < 8) return json(res, 400, { error: 'ключ слишком короткий' });
      const next = { providers: { ...(LOCAL_KEYS.providers || {}), [provider]: { baseURL, apiKey } } };
      try {
        mkdirSync(join(HERE, 'data'), { recursive: true });
        writeFileSync(KEYS_FILE, JSON.stringify(next, null, 2));
      } catch (e) {
        return json(res, 500, { error: 'не удалось сохранить ключ: ' + e.message });
      }
      LOCAL_KEYS = next;
      return json(res, 200, {
        ok: true,
        providers: keysList(),
        configured: PROVIDERS.filter((m) => providerFor(m.provider)).length,
      });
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
      return json(res, 200, buildProfilePayload());
    }

    if (path === '/api/profile' && req.method === 'DELETE') {
      PROFILE = emptyProfile();
      saveProfile();
      return json(res, 200, { ok: true, ...buildProfilePayload() });
    }

    if (path === '/api/assess' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const { messages = [], subject = 'math', taskId = null, modelId = null } = payload;
      if (!Array.isArray(messages) || !messages.length) return json(res, 400, { error: 'пустой диалог' });
      try {
        const { parsed, label } = await assessDialog({ subject, taskId, messages, modelId });
        applyAssessment(PROFILE, parsed, {
          subject,
          taskId,
          task: taskId ? BANKS[subject]?.tasks?.find((t) => t.id === taskId) : null,
        });
        saveProfile();
        console.log(`[assess] ${taskId || 'без задачи'}: solved=${parsed.solved} score=${parsed.score} (${label})`);
        const payloadOut = buildProfilePayload();
        return json(res, 200, { ok: true, report: parsed, model: label, summary: payloadOut.summary, reviews: payloadOut.reviews });
      } catch (e) {
        return json(res, 502, { error: `оценить не удалось: ${String(e.message).slice(0, 200)}` });
      }
    }

    // ----- проверка письменного решения по фото -----
    if (path === '/api/solution' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const { subject = 'math', taskId = null, image, text = '', modelId = null } = payload;
      if (!image || !/^data:image\/(png|jpe?g|webp);base64,/i.test(String(image))) {
        return json(res, 400, { error: 'нужно прикрепить фото решения' });
      }
      try {
        const { parsed, label, task } = await checkSolution({ subject, taskId, image: String(image), text, modelId });
        applyAssessment(PROFILE, parsed, { subject, taskId: task ? task.id : null, task });
        saveProfile();
        console.log(`[check] ${taskId || 'без задачи'}: solved=${parsed.solved} score=${parsed.score} (${label})`);
        const payloadOut = buildProfilePayload();
        return json(res, 200, { ok: true, report: parsed, model: label, summary: payloadOut.summary, reviews: payloadOut.reviews });
      } catch (e) {
        return json(res, 502, { error: `проверить не удалось: ${String(e.message).slice(0, 200)}` });
      }
    }

    // ----- пробник: массовая проверка ответов и обновление профиля -----
    if (path === '/api/exam' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const { subject = 'math', items = [], modelId = null } = payload;
      if (!Array.isArray(items) || !items.length) return json(res, 400, { error: 'пустой список заданий' });
      const bankTasks = BANKS[subject]?.tasks || [];
      const results = [];
      for (const it of items) {
        const embedded = it && it.task && typeof it.task === 'object' ? it.task : null;
        const task = embedded || bankTasks.find((t) => t.id === it.taskId);
        if (!task || !task.statement) {
          results.push({ taskId: (it && it.taskId) || null, status: 'error', error: 'задача не найдена' });
          continue;
        }
        const given = String((it && it.answer) ?? '').trim().slice(0, 8000);
        // сгенерированные вариации не попадают в банк, поэтому profile.tasks для них не ведём
        const persistTaskId = embedded ? null : (task.id || null);
        const base = {
          taskId: persistTaskId,
          number: task.number,
          topic: task.topic,
          statement: task.statement,
          answer: task.answer,
          given,
          criteria: task.criteria || null,
          detailed: !!task.criteria,
          task: { ...task, subject },
        };
        if (!given) {
          const parsed = {
            solved: 'no', score: 0, topics: [task.topic],
            errors: [{ type: 'не доводит до конца', detail: 'нет ответа' }],
            strengths: [], needsWork: [`повторить: ${task.topic}`], summary: 'Задание пропущено',
          };
          applyAssessment(PROFILE, parsed, { subject, taskId: persistTaskId, task });
          results.push({ ...base, status: 'no', score: 0, report: parsed });
          continue;
        }
        if (task.criteria) {
          try {
            const msgs = [{ role: 'user', content: `Моё решение:\n${given}` }];
            const { parsed, label } = await assessDialog({ subject, taskId: persistTaskId, messages: msgs, modelId });
            if (!Array.isArray(parsed.topics) || !parsed.topics.length) parsed.topics = [task.topic];
            else if (task.topic && parsed.topics[0] !== task.topic) parsed.topics = [task.topic, ...parsed.topics.filter((x) => x !== task.topic)];
            applyAssessment(PROFILE, parsed, { subject, taskId: persistTaskId, task });
            results.push({ ...base, status: parsed.solved, score: Number(parsed.score) || 0, report: parsed, model: label });
          } catch (e) {
            results.push({ ...base, status: 'unchecked', error: `не удалось проверить развёрнутое решение: ${String(e.message).slice(0, 160)}` });
          }
          continue;
        }
        const ok = answersMatch(given, task.answer, task.accept || []);
        const parsed = ok
          ? { solved: 'yes', score: 1, topics: [task.topic], errors: [], strengths: ['верный ответ'], needsWork: [], summary: 'Верно' }
          : {
              solved: 'no', score: 0, topics: [task.topic],
              errors: [{ type: 'неверный ответ', detail: `получено: ${given.slice(0, 80)}` }],
              strengths: [], needsWork: [`повторить: ${task.topic}`], summary: 'Неверно',
            };
        applyAssessment(PROFILE, parsed, { subject, taskId: persistTaskId, task });
        results.push({ ...base, status: ok ? 'yes' : 'no', score: ok ? 1 : 0, report: parsed });
      }
      saveProfile();
      console.log(`[exam] ${subject}: ${results.filter((r) => r.status === 'yes').length} верно из ${results.length}`);
      return json(res, 200, { ok: true, results, ...buildProfilePayload() });
    }

    // ----- генератор однотипных вариаций -----
    if (path === '/api/generate' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const subject = String(payload.subject || 'math');
      const tasks = generateTasks(subject, payload.count);
      return json(res, 200, { ok: true, tasks });
    }

    // ----- добавление своей задачи в банк (хранится в data/custom-bank.json) -----
    if (path === '/api/bank/tasks' && req.method === 'POST') {
      let payload;
      try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
      const subject = String(payload.subject || '');
      if (!BANKS[subject]) return json(res, 400, { error: 'неизвестный предмет' });
      const existing = new Set(Object.values(BANKS).flatMap((b) => (b.tasks || []).map((t) => t.id)));
      const v = validateCustomTask(subject, payload, existing);
      if (!v.ok) return json(res, 400, { error: v.errors.join('; '), errors: v.errors });
      const custom = readCustomBanks();
      if (!Array.isArray(custom[subject])) custom[subject] = [];
      custom[subject].push(v.task);
      try {
        mkdirSync(join(HERE, 'data'), { recursive: true });
        writeFileSync(CUSTOM_BANK_FILE, JSON.stringify(custom, null, 2));
      } catch (e) {
        return json(res, 500, { error: 'не удалось сохранить задачу: ' + e.message });
      }
      loadBanks();
      return json(res, 200, { ok: true, task: v.task, count: (BANKS[subject]?.tasks || []).length });
    }

    // ----- модели голоса (TTS): OmniVoice + Whisper, загрузка с докачкой -----
    if (path === '/api/tts-models/status' && req.method === 'GET') {
      return json(res, 200, ttsModels.status());
    }
    if (path === '/api/tts-models/install' && req.method === 'POST') {
      return json(res, 200, { ok: true, status: ttsModels.startInstall() });
    }
    if (path === '/api/tts-models/cancel' && req.method === 'POST') {
      return json(res, 200, { ok: true, status: await ttsModels.cancelInstall() });
    }
    if (path === '/api/tts-models/uninstall' && req.method === 'POST') {
      try {
        return json(res, 200, { ok: true, status: await ttsModels.uninstall() });
      } catch (e) {
        return json(res, 409, { error: e.message, status: ttsModels.status() });
      }
    }

    // ----- локальный TTS: OmniVoice на GPU -----
    if (path === '/api/tts/health') {
      return json(res, 200, await ttsHealth());
    }

    // попросить TTS-сервис загрузить модель из tts/models (если он ждал модели)
    if (path === '/api/tts/load' && req.method === 'POST') {
      await releaseVramForTts();
      const r = await ttsLoadModels();
      return json(res, r.ok ? 200 : 502, r);
    }

    // ----- локальное распознавание речи (для режима диалога) -----
    if (path === '/api/asr/health') {
      return json(res, 200, await asrHealth());
    }

    // перечитать голоса и сбросить кэш голосовых промптов TTS (после add_voice.py)
    if (path === '/api/tts/reload' && req.method === 'POST') {
      try {
        const r = await fetch(`${TTS_URL}/reload`, { method: 'POST', signal: AbortSignal.timeout(10000) });
        if (!r.ok) return json(res, 502, { ok: false, error: `TTS ответил ${r.status}` });
        return json(res, 200, { ok: true, health: await ttsHealth() });
      } catch (e) {
        return json(res, 502, { ok: false, error: 'TTS недоступен' });
      }
    }

    if (path === '/api/asr' && req.method === 'POST') {
      let audio;
      try { audio = await readRaw(req); } catch (e) { return json(res, 413, { error: e.message }); }
      if (!audio.length) return json(res, 400, { error: 'пустое аудио' });
      try {
        await releaseVramForTts();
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
        await releaseVramForTts();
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
      if (primary && (!hasImage || primary.vision)) order.push(primary);
      if (allowFallback) {
        for (const m of PROVIDERS) {
          if (m === primary) continue;
          if (hasImage && !m.vision) continue;
          order.push(m);
        }
      }
      if (order.length === 0) {
        const msg = hasImage
          ? 'Для фото нужна vision-модель: добавьте API-ключ в настройках (например, Gemini) — локальная модель понимает только текст.'
          : (primary ? `модель ${primary.label} не настроена — проверьте ключ или установите локальную модель` : `неизвестная модель: ${modelId}`);
        return json(res, 400, { error: msg });
      }

      const task = taskId ? BANKS[subject]?.tasks?.find((t) => t.id === taskId) : null;
      let system = PROMPTS[subject] || PROMPTS.math;
      const per = personaById(persona);
      if (per && per.prompt) system += `\n\n${per.prompt}`;
      if (task) system += taskBlock(subject, task);
      system += templateContext(subject, TEMPLATES[subject], { task, messages });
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
            const t = pickBankTask(BANKS[subject], req2);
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

      send({ type: 'error', error: 'ни одна модель не ответила — проверьте ключи в настройках или установите локальную модель' });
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
  const lst = localLlm.status();
  console.log(`  локальная модель: ${lst.installed ? 'установлена' : 'не установлена (кнопка в настройках)'}`);
  console.log(`  банков: ${Object.values(BANKS).map((b) => `${b.subject} (${b.tasks.length})`).join(', ')}\n`);
});

// Локальная модель НЕ стартует вместе с сервером: она запускается лениво при
// первом запросе к провайдеру local, чтобы не занимать видеопамять, пока
// пользователь работает с облачной моделью или TTS.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { localLlm.shutdownSync(); ttsModels.shutdownSync(); process.exit(0); });
}
process.on('exit', () => { localLlm.shutdownSync(); ttsModels.shutdownSync(); });
