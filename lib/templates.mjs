// База проверенных шаблонов решений по номерам/темам ЕГЭ.
// Чистые функции: подбор шаблона под задачу из банка или под текст/фото
// из диалога, сборка компактного блока для системного промпта.

export function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

function stem(word) {
  if (word.length <= 4) return word;
  return word.replace(/(иями|ями|ами|ов|ев|ей|ой|ий|ый|ая|яя|ое|ее|ые|ие|ую|юю|ах|ях|ом|ем|ам|ям|а|я|о|е|ы|и|у|ю|ь|й)$/, '');
}

// Есть ли слово/фраза в тексте с учётом простых окончаний
function hasTerm(text, term) {
  const t = normalizeText(term);
  if (!t) return false;
  if (text.includes(t)) return true;
  const words = t.split(' ');
  if (words.length > 1) return words.every((w) => hasTerm(text, w));
  const st = stem(t);
  return st.length >= 4 && text.includes(st);
}

function kwWeight(kw) {
  const t = normalizeText(kw);
  return t.length >= 7 ? 2 : 1;
}

export function explicitNumbers(text) {
  const out = new Set();
  const s = normalizeText(text);
  const re = /(?:№|номер|задани[ея]|тип|вопрос)\s*[-–—:]?\s*(\d{1,2})\b/g;
  let m;
  while ((m = re.exec(s))) out.add(Number(m[1]));
  return out;
}

// Насколько шаблон подходит к тексту: совпадения ключевых слов + явный номер
export function scoreTemplate(tpl, text, numbers = new Set()) {
  const t = normalizeText(text);
  let score = 0;
  if (numbers.has(Number(tpl.number))) score += 12;
  for (const kw of tpl.keywords || []) {
    if (hasTerm(t, kw)) score += kwWeight(kw);
  }
  // слова из темы (кроме служебных) тоже дают небольшой плюс
  for (const w of normalizeText(tpl.topic).split(/[^a-zа-я0-9]+/)) {
    if (w.length >= 5 && !['задача', 'задачи', 'текста', 'слова', 'предложения'].includes(w) && hasTerm(t, w)) {
      score += 1;
    }
  }
  return score;
}

function messageText(m) {
  const c = m?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (p?.type === 'text' ? p.text : '')).join(' ');
  return '';
}

function dialogText(messages, limit = 6) {
  if (!Array.isArray(messages)) return '';
  return messages
    .slice(-limit)
    .map(messageText)
    .filter(Boolean)
    .join('\n');
}

// Выбрать 1–2 наиболее релевантных шаблона.
// task — задача из банка (тогда номер известен точно); messages — диалог для своих/фото-задач.
export function pickTemplates(list, { task = null, messages = [], limit = 2 } = {}) {
  const all = Array.isArray(list) ? list : [];
  if (!all.length) return { items: [], reason: 'empty' };

  if (task) {
    const text = `${task.topic || ''} ${task.statement || ''}`;
    const exact = all.filter((t) => Number(t.number) === Number(task.number));
    if (exact.length === 1) return { items: exact, reason: 'task-number' };
    if (exact.length > 1) {
      const ranked = exact
        .map((t) => ({ t, s: scoreTemplate(t, text, new Set()) }))
        .sort((a, b) => b.s - a.s);
      return { items: ranked.slice(0, 1).map((x) => x.t), reason: 'task-number' };
    }
    const textAll = `${text} ${dialogText(messages)}`;
    const scored = all
      .map((t) => ({ t, s: scoreTemplate(t, textAll, explicitNumbers(textAll)) }))
      .filter((x) => x.s >= 2)
      .sort((a, b) => b.s - a.s);
    if (scored.length) return { items: scored.slice(0, limit).map((x) => x.t), reason: 'keywords' };
    return { items: [], reason: 'none' };
  }

  const text = dialogText(messages);
  if (!text.trim()) return { items: [], reason: 'none' };
  const nums = explicitNumbers(text);
  const scored = all
    .map((t) => ({ t, s: scoreTemplate(t, text, nums) }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s);
  if (scored.length) {
    const top = scored[0].s;
    // берём только близкие к лучшему, чтобы не подмешивать случайные темы
    const picked = scored.filter((x) => x.s >= Math.max(2, top - 1)).slice(0, limit);
    return { items: picked.map((x) => x.t), reason: nums.size ? 'number' : 'keywords' };
  }
  return { items: [], reason: 'none' };
}

export function formatTemplate(t) {
  const steps = (t.steps || []).map((s, i) => `${i + 1}) ${s}`).join('\n');
  const pitfalls = (t.pitfalls || []).join('; ');
  return `Шаблон №${t.number} «${t.topic}»
Шаги:
${steps}${t.check ? `\nПроверка: ${t.check}` : ''}${pitfalls ? `\nТипичные ошибки: ${pitfalls}` : ''}`;
}

// Компактный набор: только номера, темы и ключевые слова — чтобы модель поняла тип задания
export function compactCatalog(list) {
  const all = Array.isArray(list) ? list : [];
  if (!all.length) return '';
  return all
    .map((t) => {
      const kw = (t.keywords || []).slice(0, 5).join(', ');
      return `№${t.number} ${t.topic}${kw ? ` (${kw})` : ''}`;
    })
    .join('\n');
}

// Сжатая шпаргалка по всем шаблонам: первый шаг каждого этапа через стрелку.
// Нужна, когда по сообщению/фото тип задания ещё не определён.
export function compactDigest(list) {
  const all = Array.isArray(list) ? list : [];
  if (!all.length) return '';
  return all
    .map((t) => {
      const steps = (t.steps || [])
        .map((s) => String(s).split(/[.;]/)[0].trim())
        .filter(Boolean)
        .join(' → ');
      return `№${t.number} ${t.topic}: ${steps}`;
    })
    .join('\n');
}

const RULES =
  'Правила работы с шаблоном: веди ученика по этим шагам, один шаг за одну реплику; не показывай готовый ответ, пока ученик сам к нему не пришёл; если ученик отклонился — верни его к нужному шагу; при проверке опирайся на пункт «Проверка» и предупреждай о типичных ошибках.';

// Готовый текст для системного промпта по предмету.
export function templateContext(subject, list, { task = null, messages = [] } = {}) {
  const all = Array.isArray(list) ? list : [];
  if (!all.length) return '';
  const { items, reason } = pickTemplates(all, { task, messages });

  if (items.length) {
    let out = `\n\nПРОВЕРЕННАЯ БАЗА ШАБЛОНОВ РЕШЕНИЙ (${reason === 'task-number' || reason === 'number' ? 'по номеру задания' : 'по типу задания'}): эталонный метод людей, а не импровизация.\n`;
    out += items.map(formatTemplate).join('\n\n');
    out += `\n${RULES}`;
    if (!task) {
      // в свободном диалоге тип задания может смениться — даём краткий список остальных
      const rest = all.filter((t) => !items.some((x) => x.number === t.number));
      if (rest.length) out += `\n\nДругие типы заданий этого предмета:\n${compactCatalog(rest)}`;
    }
    return out;
  }

  // Ничего не подошло по словам: если сообщение похоже на задачу или есть фото —
  // отдаём сжатую шпаргалку по всем номерам, чтобы модель сама определила тип.
  const text = dialogText(messages);
  const hasImage = Array.isArray(messages) && messages.some((m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === 'image_url'));
  const looksLikeTask = hasImage || text.length >= 12 || /[0-9=+\-*/^]|найди|реши|вычисли|докажи|определи/i.test(text);
  if (!looksLikeTask) return '';
  return `\n\nПРОВЕРЕННАЯ БАЗА ШАБЛОНОВ РЕШЕНИЙ (тип задания определи по условию/фото и веди по шагам соответствующего номера):
${compactDigest(all)}
${RULES}`;
}

// Проверка файла базы шаблонов (используется тестами и при загрузке)
export function validateTemplates(data) {
  const errors = [];
  if (!data || typeof data !== 'object') return ['файл не объект'];
  if (!data.subject) errors.push('нет subject');
  if (!Array.isArray(data.templates) || !data.templates.length) errors.push('нет templates');
  const seen = new Set();
  for (const t of data.templates || []) {
    if (!Number.isInteger(t.number) || t.number < 1) errors.push(`неверный number: ${t.number}`);
    if (seen.has(t.number)) errors.push(`дубль номера ${t.number}`);
    seen.add(t.number);
    if (!t.topic) errors.push(`№${t.number}: нет topic`);
    if (!Array.isArray(t.steps) || t.steps.length < 2) errors.push(`№${t.number}: мало шагов`);
    if (!Array.isArray(t.keywords) || !t.keywords.length) errors.push(`№${t.number}: нет keywords`);
    if (!t.check) errors.push(`№${t.number}: нет check`);
  }
  return errors;
}
