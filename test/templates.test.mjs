// Тесты базы проверенных шаблонов решений: файлы валидны, шаблон подбирается
// по задаче банка и по тексту/фото из свободного диалога.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  validateTemplates,
  pickTemplates,
  templateContext,
  compactCatalog,
  compactDigest,
} from '../lib/templates.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const load = (name) => JSON.parse(readFileSync(ROOT + 'solutions/' + name + '.json', 'utf8'));
const files = { math: load('math'), inf: load('inf'), rus: load('russian') };
const banks = {
  math: JSON.parse(readFileSync(ROOT + 'banks/math.json', 'utf8')),
  inf: JSON.parse(readFileSync(ROOT + 'banks/inf.json', 'utf8')),
  rus: JSON.parse(readFileSync(ROOT + 'banks/russian.json', 'utf8')),
};

test('файлы шаблонов есть, валидны и покрывают номера банков', () => {
  for (const [subj, data] of Object.entries(files)) {
    assert.equal(data.subject, subj, `${subj}: subject не совпадает`);
    assert.deepEqual(validateTemplates(data), [], `${subj}: ошибки валидации`);
    const nums = new Set(data.templates.map((t) => t.number));
    for (const task of banks[subj].tasks) {
      assert.ok(nums.has(task.number), `${subj}: нет шаблона для №${task.number} (${task.topic})`);
    }
    // у каждого шаблона есть шаги, проверка и ловушки
    for (const t of data.templates) {
      assert.ok(t.steps.length >= 2, `${subj} №${t.number}: мало шагов`);
      assert.ok(t.check, `${subj} №${t.number}: нет проверки`);
      assert.ok(Array.isArray(t.pitfalls) && t.pitfalls.length, `${subj} №${t.number}: нет типичных ошибок`);
    }
  }
});

test('validateTemplates ловит дубли номеров и пустые поля', () => {
  const errs = validateTemplates({
    subject: 'math',
    templates: [{ number: 5, topic: 'x', steps: ['a'], keywords: [] }, { number: 5, topic: 'y', steps: ['a', 'b'], keywords: ['k'] }],
  });
  assert.ok(errs.some((e) => e.includes('дубль номера 5')));
  assert.ok(errs.some((e) => e.includes('мало шагов')));
  assert.ok(errs.some((e) => e.includes('нет keywords')));
});

test('задача из банка получает шаблон по своему номеру', () => {
  const task = banks.math.tasks.find((t) => t.number === 5);
  const out = templateContext('math', files.math.templates, { task, messages: [] });
  assert.ok(out.includes('Шаблон №5'), 'должен подставиться шаблон №5');
  assert.ok(out.includes('ОДЗ'), 'шаги шаблона должны попасть в промпт');
  assert.ok(out.includes('Проверка:'), 'нужен пункт проверки');
  assert.ok(out.includes('не показывай готовый ответ'), 'правило «не выдавать ответ сразу» должно быть');
});

test('своя задача без taskId подбирает шаблон по смыслу текста', () => {
  const math = templateContext('math', files.math.templates, {
    messages: [{ role: 'user', content: 'Реши уравнение log₅(x + 3) = 2, я забыл что делать' }],
  });
  assert.ok(math.includes('Шаблон №5'), 'уравнение с логарифмом → шаблон №5');

  const rus = templateContext('rus', files.rus.templates, {
    messages: [{ role: 'user', content: 'В каком слове верно выделена буква, обозначающая ударный гласный звук? звОнит, каталОг' }],
  });
  assert.ok(rus.includes('Шаблон №4'), 'ударение → шаблон №4');

  const inf = templateContext('inf', files.inf.templates, {
    messages: [{ role: 'user', content: 'Петя и Ваня играют в игру с кучей камней, кто выигрывает первым ходом?' }],
  });
  assert.ok(inf.includes('Шаблон №19'), 'теория игр → шаблон №19');
});

test('фото задачи без taskId получает сжатую шпаргалку по всем номерам', () => {
  const out = templateContext('math', files.math.templates, {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Проверь, пожалуйста' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }],
  });
  assert.ok(out.includes('ПРОВЕРЕННАЯ БАЗА ШАБЛОНОВ'), 'должен быть блок базы шаблонов');
  assert.ok(out.includes('№19'), 'шпаргалка должна содержать все номера');
  assert.ok(out.includes('Правила работы с шаблоном'));
});

test('приветствие без задачи не раздувает промпт', () => {
  const out = templateContext('math', files.math.templates, {
    messages: [{ role: 'user', content: 'Привет!' }],
  });
  assert.equal(out, '');
});

test('компактные каталог и шпаргалка не пустые и содержат номера', () => {
  const cat = compactCatalog(files.math.templates);
  assert.ok(cat.includes('№1') && cat.includes('№19'));
  const dig = compactDigest(files.rus.templates);
  assert.ok(dig.includes('№27') && dig.includes('→'));
});

test('pickTemplates возвращает не больше двух шаблонов и понятную причину', () => {
  const r = pickTemplates(files.math.templates, { task: banks.math.tasks[0] });
  assert.ok(r.items.length >= 1 && r.items.length <= 2);
  assert.equal(r.reason, 'task-number');
});
