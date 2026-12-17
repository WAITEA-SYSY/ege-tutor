// Валидация банков задач: структура, уникальность, чертежи рендерятся.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadBrowserScript } from './helpers.mjs';

const BANKS_DIR = fileURLToPath(new URL('../banks/', import.meta.url));
const { figureSvg } = loadBrowserScript('../public/figure.js');
const files = readdirSync(BANKS_DIR).filter((f) => f.endsWith('.json'));
const banks = files.map((f) => ({ file: f, data: JSON.parse(readFileSync(BANKS_DIR + f, 'utf8')) }));

test('в банках есть файлы и обязательные поля', () => {
  assert.ok(files.length >= 3, 'ожидаем банки math / inf / russian');
  for (const { file, data } of banks) {
    assert.ok(['math', 'inf', 'rus'].includes(data.subject), `${file}: неизвестный предмет ${data.subject}`);
    assert.ok(data.title && typeof data.title === 'string', `${file}: нет title`);
    assert.ok(Array.isArray(data.tasks) && data.tasks.length > 0, `${file}: нет задач`);
  }
});

test('каждая задача заполнена, id уникальны', () => {
  const seen = new Set();
  for (const { file, data } of banks) {
    for (const t of data.tasks) {
      const where = `${file} ${t.id || '?'}`;
      assert.match(String(t.id), /^[a-z0-9-]+$/, `${where}: плохой id`);
      assert.ok(!seen.has(t.id), `${where}: дублируется id`);
      seen.add(t.id);
      assert.ok(Number.isInteger(t.number) && t.number > 0, `${where}: номер задачи`);
      assert.ok(t.topic && t.topic.trim().length > 1, `${where}: нет темы`);
      assert.ok(t.statement && t.statement.trim().length > 10, `${where}: короткое условие`);
      assert.ok(t.answer !== undefined && String(t.answer).length > 0, `${where}: нет ответа`);
      assert.ok(t.solution && t.solution.trim().length > 10, `${where}: нет решения`);
    }
  }
});

test('чертежи в банках корректны и рендерятся', () => {
  let count = 0;
  for (const { file, data } of banks) {
    for (const t of data.tasks) {
      if (!t.figure) continue;
      count++;
      const svg = figureSvg(t.figure);
      assert.ok(svg && svg.includes('<svg'), `${file} ${t.id}: чертёж не рендерится`);
      // каждый отрезок ссылается на существующие точки
      const names = new Set(Object.keys(t.figure.points || {}));
      for (const s of t.figure.segments || []) {
        const key = typeof s === 'string' ? s : s && s.p;
        if (typeof key !== 'string') continue;
        const ok = [...names].some((a) => key === a || key.startsWith(a));
        assert.ok(ok, `${file} ${t.id}: отрезок "${key}" не ссылается на известные точки`);
      }
    }
  }
  assert.ok(count >= 4, 'в банке math должны быть готовые чертежи (ожидаем не меньше 4)');
});
