// Тесты аналитики ученика (lib/analyze.mjs): накопление, сглаживание, рекомендации.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyProfile,
  levelOf,
  applyAssessment,
  profileSummary,
  pickBankTask,
  extractJson,
} from '../lib/analyze.mjs';

const attempt = (over = {}) => ({
  solved: 'yes',
  score: 1,
  topics: ['Планиметрия'],
  errors: [],
  strengths: [],
  needsWork: [],
  summary: 'ок',
  ...over,
});

test('levelOf: границы weak / mid / strong', () => {
  assert.equal(levelOf(0), 'weak');
  assert.equal(levelOf(0.49), 'weak');
  assert.equal(levelOf(0.5), 'mid');
  assert.equal(levelOf(0.74), 'mid');
  assert.equal(levelOf(0.75), 'strong');
  assert.equal(levelOf(1), 'strong');
});

test('applyAssessment: первый разбор создаёт тему и задачу', () => {
  const p = emptyProfile();
  applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1', now: 1000 });

  const t = p.topics['math/Планиметрия'];
  assert.ok(t, 'тема создана');
  assert.equal(t.attempts, 1);
  assert.equal(t.yes, 1);
  assert.equal(t.score, 1);
  assert.equal(t.lastAt, 1000);
  assert.equal(p.total, 1);
  assert.equal(p.tasks['math-1-1'].attempts, 1);
  assert.equal(p.tasks['math-1-1'].bestScore, 1);
  assert.equal(p.recent.length, 1);
  assert.equal(p.recent[0].taskId, 'math-1-1');
});

test('applyAssessment: сглаживание 0.65/0.35 — тянет тему вниз и обратно вверх', () => {
  const p = emptyProfile();
  applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1' });
  assert.equal(p.topics['math/Планиметрия'].score, 1);

  applyAssessment(p, attempt({ solved: 'no', score: 0 }), { subject: 'math', taskId: 'math-1-1' });
  assert.equal(p.topics['math/Планиметрия'].score, 0.65); // 1*0.65 + 0*0.35
  assert.equal(p.topics['math/Планиметрия'].no, 1);
  assert.equal(levelOf(0.65), 'mid');

  applyAssessment(p, attempt({ score: 1 }), { subject: 'math', taskId: 'math-1-1' });
  assert.equal(p.topics['math/Планиметрия'].score, 0.773); // 0.65*0.65 + 0.35 = 0.7725
  assert.equal(levelOf(0.773), 'strong');
  assert.equal(p.topics['math/Планиметрия'].attempts, 3);

  // у той же задачи сохраняется лучший результат
  assert.equal(p.tasks['math-1-1'].attempts, 3);
  assert.equal(p.tasks['math-1-1'].bestScore, 1);
  assert.equal(p.tasks['math-1-1'].lastScore, 1);
});

test('applyAssessment: несколько тем, ошибки, заметки «что проработать»', () => {
  const p = emptyProfile();
  applyAssessment(
    p,
    attempt({
      solved: 'partial',
      score: 0.5,
      topics: ['Планиметрия', 'Прямоугольный треугольник'],
      errors: [{ type: 'не знает формулу' }, { type: 'не доводит до конца' }, { type: 'не знает формулу' }],
      needsWork: ['Теорема Пифагора', 'Формула радиуса'],
    }),
    { subject: 'math', taskId: 'math-1-1' }
  );

  assert.equal(p.topics['math/Планиметрия'].attempts, 1);
  assert.equal(p.topics['math/Прямоугольный треугольник'].attempts, 1);
  assert.equal(p.errors['не знает формулу'], 2);
  assert.equal(p.errors['не доводит до конца'], 1);
  assert.deepEqual(p.topics['math/Планиметрия'].needsWork, ['Формула радиуса', 'Теорема Пифагора']);
});

test('applyAssessment: заметки не дублируются и ограничены MAX_NOTES, recent — 20', () => {
  const p = emptyProfile();
  // одна и та же заметка дважды подряд — должна остаться в единственном экземпляре
  applyAssessment(p, attempt({ needsWork: ['повтор'] }), { subject: 'math', taskId: 't' });
  applyAssessment(p, attempt({ needsWork: ['повтор'] }), { subject: 'math', taskId: 't' });
  assert.deepEqual(p.topics['math/Планиметрия'].needsWork, ['повтор']);

  for (let i = 0; i < 25; i++) {
    applyAssessment(p, attempt({ needsWork: [`заметка ${i}`, 'повтор'] }), { subject: 'math', taskId: 't' });
  }
  const nw = p.topics['math/Планиметрия'].needsWork;
  assert.equal(nw.length, 4, 'хранится не больше 4 заметок');
  assert.equal(new Set(nw).size, nw.length, 'дублей нет');
  assert.ok(nw.includes('заметка 24'), 'последняя заметка не выброшена');
  assert.equal(p.recent.length, 20, 'история ограничена 20 записями');
});

test('applyAssessment: пустые/битые поля не ломают профиль', () => {
  const p = emptyProfile();
  applyAssessment(p, { solved: 'что-то', score: 'abc' }, { subject: 'math', taskId: 'x', task: { topic: 'Вероятность' } });
  assert.equal(p.topics['math/Вероятность'].attempts, 1, 'тема взята из задачи, если модель её не указала');
  assert.equal(p.topics['math/Вероятность'].score, 0);
  assert.equal(p.topics['math/Вероятность'].no, 1, 'непонятный solved → no');
  assert.equal(p.total, 1);
});

test('profileSummary: weak / mid / strong, общий балл, рекомендации', () => {
  const p = emptyProfile();
  // слабая тема: две попытки по нулю
  applyAssessment(p, attempt({ solved: 'no', score: 0, topics: ['Логарифмы'], needsWork: ['ОДЗ логарифма'] }), { subject: 'math' });
  applyAssessment(p, attempt({ solved: 'no', score: 0, topics: ['Логарифмы'] }), { subject: 'math' });
  // сильная тема: две попытки по единице
  applyAssessment(p, attempt({ solved: 'yes', score: 1, topics: ['Вероятность'] }), { subject: 'math' });
  applyAssessment(p, attempt({ solved: 'yes', score: 1, topics: ['Вероятность'] }), { subject: 'math' });

  const s = profileSummary(p);
  assert.equal(s.total, 4);
  assert.equal(s.topics[0].topic, 'Логарифмы', 'слабые — первыми (сортировка по баллу)');
  assert.equal(s.weak.length, 1);
  assert.equal(s.weak[0].topic, 'Логарифмы');
  assert.equal(s.strong.length, 1);
  assert.equal(s.strong[0].topic, 'Вероятность');
  // общий балл: средневзвешенный по попыткам (2*0 + 2*1)/4 = 0.5
  assert.equal(s.totalScore, 0.5);
  // рекомендация — слабая тема с причиной из needsWork
  assert.equal(s.recs[0].topic, 'Логарифмы');
  assert.equal(s.recs[0].reason, 'ОДЗ логарифма');
});

test('profileSummary: если слабых тем нет, рекомендация всё равно есть', () => {
  const p = emptyProfile();
  applyAssessment(p, attempt({ solved: 'partial', score: 0.6, topics: ['Стереометрия'] }), { subject: 'math' });
  const s = profileSummary(p);
  assert.equal(s.weak.length, 0);
  assert.equal(s.recs.length, 1);
  assert.equal(s.recs[0].topic, 'Стереометрия');
  assert.match(s.recs[0].reason, /не получилось/);
});

test('profileSummary: пустой профиль', () => {
  const s = profileSummary(emptyProfile());
  assert.equal(s.total, 0);
  assert.deepEqual(s.topics, []);
  assert.equal(s.totalScore, 0);
  assert.deepEqual(s.recs, []);
});

test('pickBankTask: по id, по номеру, по теме; мусор — null', () => {
  const bank = {
    tasks: [
      { id: 'm-1', number: 1, topic: 'Планиметрия' },
      { id: 'm-2', number: 1, topic: 'Планиметрия' },
      { id: 'm-3', number: 6, topic: 'Планиметрия' },
      { id: 'm-4', number: 5, topic: 'Уравнения' },
    ],
  };
  assert.equal(pickBankTask(bank, { id: 'm-3' }).id, 'm-3');
  assert.equal(pickBankTask(bank, { id: 'нет' }), null);
  assert.equal(pickBankTask(bank, { number: 6 }).id, 'm-3');
  assert.equal(pickBankTask(bank, { number: 1 }, () => 0).id, 'm-1');
  assert.equal(pickBankTask(bank, { number: 1 }, () => 0.99).id, 'm-2');
  assert.equal(pickBankTask(bank, { topic: 'уравнения' }).id, 'm-4', 'тема без учёта регистра');
  assert.equal(pickBankTask(bank, { topic: 'Геометрия' }), null);
  assert.equal(pickBankTask(bank, {}), null);
  assert.equal(pickBankTask(null, { id: 'm-1' }), null);
  assert.equal(pickBankTask({}, { id: 'm-1' }), null);
});

test('extractJson: чистый JSON, ```json-обёртка, текст вокруг, мусор', () => {
  assert.deepEqual(extractJson('{"solved":"yes","score":1}'), { solved: 'yes', score: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('```\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('Вот оценка: {"solved":"no","score":0} — надеюсь, помог.'), { solved: 'no', score: 0 });
  assert.equal(extractJson('никакого json тут нет'), null);
  assert.equal(extractJson(''), null);
  assert.equal(extractJson(null), null);
});
