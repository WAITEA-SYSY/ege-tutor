// Тесты новых возможностей: проверка ответов, повторение ошибок, генератор вариаций,
// импорт своих задач.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyProfile,
  applyAssessment,
  normalizeAnswer,
  answersMatch,
  dueReviews,
  pickTaskForTopic,
  REVIEW_INTERVALS,
} from '../lib/analyze.mjs';
import { generateTasks } from '../lib/generator.mjs';
import { validateCustomTask, mergeCustomTasks } from '../lib/tasks.mjs';

const DAY = 24 * 60 * 60 * 1000;
const attempt = (over = {}) => ({
  solved: 'yes', score: 1, topics: ['Планиметрия'], errors: [], strengths: [], needsWork: [], summary: 'ок', ...over,
});

test('normalizeAnswer и answersMatch: числа, пробелы, регистр, «Ответ:», accept', () => {
  assert.equal(normalizeAnswer(' 0,4 '), '0.4');
  assert.equal(normalizeAnswer('0.40'), '0.4');
  assert.equal(normalizeAnswer('Ответ: 2'), '2');
  assert.equal(normalizeAnswer('x = 2'), '2');
  assert.equal(normalizeAnswer('ЁЖИК.'), 'ежик');
  assert.equal(normalizeAnswer('личное  местоимение'), normalizeAnswer('личное местоимение'));

  assert.ok(answersMatch('0,4', '0.4'));
  assert.ok(answersMatch('Ответ: 13', '13'));
  assert.ok(answersMatch('2', '2', ['2', 'два']));
  assert.ok(answersMatch('положи', '4 — правильно «положи»', ['4', 'положи']), 'вариант из accept');
  assert.ok(answersMatch('24', '24'));
  assert.ok(!answersMatch('25', '24'));
  assert.ok(!answersMatch('', '24'));
  assert.ok(!answersMatch('   ', '0'));
  assert.ok(!answersMatch('2', '24'), 'подстрока не должна засчитываться');
});

test('повторение ошибок: неверный ответ ставит задачу в очередь, верные повторения отдаляют срок', () => {
  const p = emptyProfile();
  const now = 10 * DAY;

  // первая попытка верная — повторение не назначается
  applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1', now });
  assert.equal(p.tasks['math-1-1'].reviewAt, undefined);
  assert.equal(dueReviews(p, { now: now + 30 * DAY }).length, 0);

  // ошибка — задача в очереди через 1 день
  applyAssessment(p, attempt({ solved: 'no', score: 0 }), { subject: 'math', taskId: 'math-1-1', now: now + DAY });
  const rec = p.tasks['math-1-1'];
  assert.equal(rec.reviewStep, 0);
  assert.equal(rec.reviewAt, now + 2 * DAY);
  assert.equal(rec.subject, 'math');
  assert.equal(dueReviews(p, { now: now + 2 * DAY - 1 }).length, 0);
  assert.equal(dueReviews(p, { now: now + 2 * DAY }).length, 1);
  assert.equal(dueReviews(p, { subject: 'inf', now: now + 2 * DAY }).length, 0, 'фильтр по предмету');

  // успешные повторения: интервалы 3 → 7 → 21 день, потом закреплено
  let t = now + 2 * DAY;
  for (let step = 1; step < REVIEW_INTERVALS.length; step++) {
    applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1', now: t });
    assert.equal(p.tasks['math-1-1'].reviewStep, step);
    assert.equal(p.tasks['math-1-1'].reviewAt, t + REVIEW_INTERVALS[step] * DAY);
    assert.equal(p.tasks['math-1-1'].mastered, false);
    t = p.tasks['math-1-1'].reviewAt;
  }
  applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1', now: t });
  assert.equal(p.tasks['math-1-1'].mastered, true);
  assert.equal(p.tasks['math-1-1'].reviewAt, 0);
  assert.equal(dueReviews(p, { now: t + 100 * DAY }).length, 0);

  // снова ошибся — цикл повторения начинается заново
  applyAssessment(p, attempt({ solved: 'no', score: 0.2 }), { subject: 'math', taskId: 'math-1-1', now: t + DAY });
  assert.equal(p.tasks['math-1-1'].mastered, false);
  assert.equal(p.tasks['math-1-1'].reviewStep, 0);
  assert.equal(dueReviews(p, { now: t + 2 * DAY }).length, 1);
});

test('pickTaskForTopic: сначала просроченные, потом нерешённые, потом самые слабые', () => {
  const now = 100 * DAY;
  const tasks = [
    { id: 'a', topic: 'Планиметрия' },
    { id: 'b', topic: 'Планиметрия' },
    { id: 'c', topic: 'Планиметрия' },
    { id: 'd', topic: 'Стереометрия' },
  ];
  const p = emptyProfile();
  p.tasks.a = { lastScore: 0, lastAt: now - DAY, reviewAt: now - DAY, attempts: 1 };
  p.tasks.c = { lastScore: 0.2, lastAt: now - 2 * DAY, attempts: 1 };
  p.tasks.b = { lastScore: 1, lastAt: now - 3 * DAY, attempts: 1 };

  assert.equal(pickTaskForTopic(p, tasks, { subject: 'math', topic: 'планиметрия', now }).id, 'a', 'просроченная задача — первой');
  const noA = tasks.filter((t) => t.id !== 'a');
  delete p.tasks.b;
  assert.equal(pickTaskForTopic(p, noA, { subject: 'math', topic: 'Планиметрия', now }).id, 'b', 'нерешённая — раньше слабой');
  p.tasks.b = { lastScore: 1, lastAt: now - DAY, attempts: 1 };
  assert.equal(pickTaskForTopic(p, noA, { subject: 'math', topic: 'Планиметрия', now }).id, 'c', 'слабая — раньше решённой');
  const fallback = pickTaskForTopic(p, tasks, { subject: 'math', topic: 'Неизвестная тема', now });
  assert.ok(fallback && tasks.includes(fallback), 'если темы нет — любая задача из банка');
  assert.equal(pickTaskForTopic(p, [], { subject: 'math', topic: 'Планиметрия', now }), null);
});

test('генератор вариаций: математика (4 шаблона) считается верно', () => {
  const tasks = generateTasks('math', 4, () => 0);
  assert.equal(tasks.length, 4);
  assert.deepEqual(tasks.map((t) => t.number), [1, 3, 5, 7]);
  for (const t of tasks) {
    assert.match(t.id, /^gen-math-/);
    assert.equal(t.generated, true);
    assert.ok(t.statement.length > 10 && t.solution.length > 10 && String(t.answer).length > 0);
  }
  // при rnd=()=>0 параметры всегда первые из диапазонов
  assert.equal(tasks[0].answer, '1');
  assert.ok(tasks[0].figure && tasks[0].figure.points.C, 'у геометрии есть чертёж');
  assert.equal(tasks[1].answer, '0,5');
  assert.equal(tasks[2].answer, '2');
  assert.equal(tasks[3].answer, '43');
});

test('генератор вариаций: случайные параметры дают корректную структуру и верные ответы', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const math = generateTasks('math', 20, rnd);
  const inf = generateTasks('inf', 12, rnd);
  assert.equal(math.length, 20);
  assert.equal(inf.length, 12);
  for (const t of [...math, ...inf]) {
    assert.ok(t.statement && t.answer && t.solution);
    assert.ok(Number.isInteger(Number(t.answer)) || /^\d+,\d+$/.test(t.answer), `${t.id}: ответ ${t.answer}`);
  }
  // у информатики 1-й шаблон — единицы в двоичной записи
  const bin = inf[0];
  const n = Number(bin.statement.match(/числа (\d+)/)[1]);
  assert.equal(bin.answer, String(n.toString(2).split('').filter((c) => c === '1').length));
  // у 2-го шаблона — объём изображения
  const img = inf[1];
  const m = img.statement.match(/размер (\d+)×(\d+).*?(\d+) битами/);
  assert.equal(img.answer, String((Number(m[1]) * Number(m[2]) * Number(m[3])) / 8));
  assert.deepEqual(generateTasks('rus', 3), [], 'для русского генератора нет');
  assert.equal(generateTasks('math', 100, rnd).length, 20, 'ограничение count');
});

test('импорт своих задач: валидация, accept, чертёж, уникальный id', () => {
  const raw = {
    number: 12,
    topic: 'Своя тема',
    statement: 'Найдите значение выражения 2 + 2 · 2.',
    answer: '6',
    solution: 'Сначала умножение: 2 · 2 = 4, затем сложение: 2 + 4 = 6.',
    accept: '6; шесть',
    figure: '{"points":{"A":[0,0],"B":[1,0]},"segments":["AB"]}',
  };
  const v = validateCustomTask('math', raw, new Set());
  assert.equal(v.ok, true);
  assert.equal(v.task.number, 12);
  assert.deepEqual(v.task.accept, ['6', 'шесть']);
  assert.equal(v.task.figure.points.A[0], 0);
  assert.match(v.task.id, /^custom-math-/);

  const again = validateCustomTask('math', raw, new Set([v.task.id]));
  assert.equal(again.ok, true);
  assert.notEqual(again.task.id, v.task.id, 'id не повторяется');

  const bad = validateCustomTask('math', { number: 0, topic: '', statement: 'коротко', answer: '', solution: 'мало' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 4);

  const badFig = validateCustomTask('inf', { ...raw, figure: '{не json' });
  assert.equal(badFig.ok, false);
  assert.ok(badFig.errors.some((e) => e.includes('чертёж')));

  const dup = validateCustomTask('math', { ...raw, id: 'mine-1' }, new Set(['mine-1']));
  assert.equal(dup.ok, false);
});

test('mergeCustomTasks: добавляет задачи в банк и не плодит дубли', () => {
  const banks = {
    math: { subject: 'math', tasks: [{ id: 'math-1-1', number: 1, topic: 'Планиметрия', statement: 'x', answer: '2', solution: 'y' }] },
    inf: { subject: 'inf', tasks: [] },
  };
  const custom = {
    math: [
      { id: 'custom-math-1', number: 5, topic: 'Уравнения', statement: 'Условие задачи', answer: '7', solution: 'Решение задачи' },
      { id: 'math-1-1', number: 1, topic: 'Дубль', statement: 'Дубль', answer: '1', solution: 'Дубль' },
      { id: 'broken', number: 'abc' },
    ],
    inf: [{ id: 'custom-inf-1', number: 2, topic: 'Логика', statement: 'Условие задачи', answer: '1', solution: 'Решение задачи' }],
    unknown: [{ id: 'x', number: 1 }],
  };
  mergeCustomTasks(banks, custom);
  assert.deepEqual(banks.math.tasks.map((t) => t.id), ['math-1-1', 'custom-math-1']);
  assert.equal(banks.inf.tasks.length, 1);
  assert.equal(banks.math.tasks[1].accept, undefined);
  mergeCustomTasks(banks, custom);
  assert.equal(banks.math.tasks.length, 2, 'повторный merge идемпотентен');
});
