// lib/analyze.mjs — чистая логика аналитики ученика: без fs, сети и глобалов,
// поэтому её легко тестировать (см. test/analyze.test.mjs).

export const MAX_NOTES = 4;

export const emptyProfile = () => ({
  version: 1,
  updatedAt: 0,
  total: 0,
  topics: {},
  tasks: {},
  errors: {},
  recent: [],
});

export const levelOf = (score) => (score >= 0.75 ? 'strong' : score >= 0.5 ? 'mid' : 'weak');

/**
 * Добавляет оценку попытки в профиль (мутирует profile).
 * meta: { subject, taskId?, task?, now? }
 */
export function applyAssessment(profile, a, { subject, taskId = null, task = null, now = Date.now() } = {}) {
  const score = Math.max(0, Math.min(1, Number(a.score) || 0));
  const solved = a.solved === 'yes' ? 'yes' : a.solved === 'partial' ? 'partial' : 'no';
  const topics = (Array.isArray(a.topics) && a.topics.length ? a.topics : [task?.topic || 'общее'])
    .map((t) => String(t).trim().slice(0, 60))
    .filter(Boolean);

  for (const topic of topics) {
    const key = `${subject}/${topic}`;
    const t =
      profile.topics[key] ||
      (profile.topics[key] = {
        topic,
        subject,
        attempts: 0,
        yes: 0,
        partial: 0,
        no: 0,
        score: 0,
        lastAt: 0,
        needsWork: [],
      });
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
    if (type) profile.errors[type] = (profile.errors[type] || 0) + 1;
  }

  if (taskId) {
    const rec = profile.tasks[taskId] || (profile.tasks[taskId] = { attempts: 0, lastScore: 0, bestScore: 0, lastAt: 0 });
    rec.attempts++;
    rec.lastScore = score;
    rec.bestScore = Math.max(rec.bestScore || 0, score);
    rec.lastAt = now;
  }

  profile.total++;
  profile.recent.unshift({
    at: now,
    subject,
    taskId: taskId || null,
    topics: topics.slice(0, 2),
    score,
    solved,
    summary: String(a.summary || '').slice(0, 200),
  });
  profile.recent = profile.recent.slice(0, 20);
  return profile;
}

/** Сводка для панели прогресса и рекомендаций. */
export function profileSummary(profile) {
  const topics = Object.entries(profile.topics)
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

  const errors = Object.entries(profile.errors)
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
    total: profile.total,
    updatedAt: profile.updatedAt,
    topics,
    errors,
    weak,
    strong,
    recs,
    totalScore: Math.round(totalScore * 100) / 100,
    recent: profile.recent.slice(0, 8),
  };
}

/** Задача из банка по запросу модели: {"id": "..."} | {"number": 3} | {"topic": "Планиметрия"} */
export function pickBankTask(bank, req, rnd = Math.random) {
  if (!bank || !Array.isArray(bank.tasks) || !req) return null;
  if (req.id) return bank.tasks.find((t) => t.id === req.id) || null;
  const pick = (list) => (list.length ? list[Math.floor(rnd() * list.length)] : null);
  const num = Number(req.number);
  if (num) return pick(bank.tasks.filter((t) => Number(t.number) === num));
  if (req.topic) {
    const q = String(req.topic).toLowerCase();
    return pick(bank.tasks.filter((t) => String(t.topic || '').toLowerCase().includes(q)));
  }
  return null;
}

/** Достаёт JSON из ответа модели (иногда в ```json-обёртке или с пояснениями вокруг). */
export function extractJson(txt) {
  let s = String(txt || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(s); } catch {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}
