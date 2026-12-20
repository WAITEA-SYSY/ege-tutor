// lib/tasks.mjs — проверка и слияние пользовательских задач (импорт в банк).
// Чистые функции: используются сервером и тестами.

const SUBJECTS = ['math', 'inf', 'rus'];

/** Проверить и нормализовать задачу, добавленную пользователем. */
export function validateCustomTask(subject, raw, existingIds = new Set()) {
  const errors = [];
  if (!SUBJECTS.includes(subject)) errors.push('неизвестный предмет');
  const num = Number(raw?.number);
  if (!Number.isInteger(num) || num < 1 || num > 99) errors.push('номер — целое число от 1 до 99');
  const topic = String(raw?.topic ?? '').trim();
  if (topic.length < 2) errors.push('укажи тему (минимум 2 символа)');
  const statement = String(raw?.statement ?? '').trim();
  if (statement.length < 10) errors.push('условие слишком короткое (минимум 10 символов)');
  const answer = String(raw?.answer ?? '').trim();
  if (!answer) errors.push('укажи правильный ответ');
  const solution = String(raw?.solution ?? '').trim();
  if (solution.length < 10) errors.push('решение слишком короткое (минимум 10 символов)');
  const criteria = raw?.criteria ? String(raw.criteria).trim() : '';
  if (criteria && criteria.length > 2000) errors.push('критерии слишком длинные');

  let accept = [];
  if (Array.isArray(raw?.accept)) accept = raw.accept.map((x) => String(x).trim()).filter(Boolean);
  else if (typeof raw?.accept === 'string') accept = raw.accept.split(/[;\n]/).map((x) => x.trim()).filter(Boolean);

  let figure;
  if (typeof raw?.figure === 'string') {
    if (raw.figure.trim()) {
      try { figure = JSON.parse(raw.figure); } catch { errors.push('чертёж — невалидный JSON'); }
    }
  } else if (raw?.figure && typeof raw.figure === 'object') {
    figure = raw.figure;
  }
  if (figure !== undefined && (!figure || typeof figure !== 'object' || Array.isArray(figure))) {
    errors.push('чертёж должен быть JSON-объектом');
    figure = undefined;
  }

  let id = String(raw?.id ?? '').trim().toLowerCase();
  if (id && !/^[a-z0-9-]+$/.test(id)) errors.push('id: только латиница, цифры и дефис');
  if (!id) {
    const base = `custom-${subject}-${Date.now().toString(36)}`;
    id = base;
    let i = 1;
    while (existingIds.has(id)) id = `${base}-${++i}`;
  } else if (existingIds.has(id)) {
    errors.push('задача с таким id уже есть в банке');
  }

  if (errors.length) return { ok: false, errors };

  const task = {
    id,
    number: num,
    topic: topic.slice(0, 80),
    statement,
    answer,
    solution,
  };
  if (criteria) task.criteria = criteria;
  if (accept.length) task.accept = accept.slice(0, 8);
  if (figure) task.figure = figure;
  return { ok: true, task };
}

/** Добавить пользовательские задачи в банки (не мутируя исходный объект custom). */
export function mergeCustomTasks(banks, custom) {
  for (const [subject, list] of Object.entries(custom || {})) {
    if (!banks[subject] || !Array.isArray(list)) continue;
    const seen = new Set((banks[subject].tasks || []).map((t) => t.id));
    for (const t of list) {
      if (!t || !t.id || !Array.isArray(banks[subject].tasks)) continue;
      if (seen.has(t.id)) continue;
      // защита от битых записей в файле
      if (!Number.isInteger(Number(t.number)) || !t.statement || !t.answer || !t.topic) continue;
      banks[subject].tasks.push({ ...t, number: Number(t.number) });
      seen.add(t.id);
    }
  }
  return banks;
}
