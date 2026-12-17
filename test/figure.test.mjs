// Тесты рендера чертежей (public/figure.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserScript } from './helpers.mjs';

const { figureSvg } = loadBrowserScript('../public/figure.js');

test('прямоугольный треугольник: линии, подписи вершин, прямой угол', () => {
  const svg = figureSvg({
    points: { C: [0, 0], A: [0, 6], B: [8, 0] },
    segments: ['CA', 'CB', 'AB'],
    right: [{ at: 'C', a: 'A', b: 'B' }],
  });
  assert.ok(svg && svg.startsWith('<div class="figure"><svg'), 'должен вернуться контейнер с svg');
  assert.equal((svg.match(/<line /g) || []).length, 3, 'три стороны — три линии');
  assert.match(svg, /<path d="M[\d.,]+ L[\d.,]+ L[\d.,]+"/, 'отметка прямого угла — уголок');
  for (const name of ['C', 'A', 'B']) assert.ok(svg.includes(`>${name}</text>`), `подпись ${name}`);
});

test('ось y направлена вверх: больший y — выше на экране', () => {
  const svg = figureSvg({
    points: { low: [0, 0], high: [0, 10] },
    hideLabels: ['low', 'high'],
  });
  const ys = [...svg.matchAll(/<circle cx="[^"]+" cy="([^"]+)"/g)].map((m) => Number(m[1]));
  assert.equal(ys.length, 2);
  const [first, second] = ys;
  // low нарисован первым, high — вторым; high должен быть выше (меньше y)
  assert.ok(second < first, `high (${second}) должен быть выше low (${first})`);
});

test('пунктир, окружность, заливка, насечки', () => {
  const svg = figureSvg({
    points: { A: [0, 0], B: [6, 0], C: [3, 4], H: [3, 0] },
    segments: ['AB', 'BC', 'CA', { p: 'CH', dash: true }],
    polygons: [['A', 'B', 'C']],
    circles: [{ center: [3, 1.5], r: 1.5 }],
    ticks: [{ on: 'AC', n: 2 }],
  });
  assert.match(svg, /stroke-dasharray="6 5"/, 'пунктирная высота');
  assert.match(svg, /<circle [^>]*fill="none"/, 'окружность');
  assert.match(svg, /<polygon /, 'заливка треугольника');
  // 3 стороны + 1 пунктир + 2 насечки = 6 линий
  assert.equal((svg.match(/<line /g) || []).length, 6);
});

test('дуга угла и подписи-тексты', () => {
  const svg = figureSvg({
    points: { A: [0, 0], B: [5, 0], C: [2, 4] },
    segments: ['AB', 'AC'],
    arcs: [{ at: 'A', from: 'B', to: 'C', r: 0.7 }],
    texts: [{ at: [2.5, -0.5], text: '5 см' }],
  });
  assert.match(svg, /<path d="M[\d.,]+ A[\d.]+,[\d.]+ 0 0 [01] [\d.,]+"/, 'дуга угла');
  assert.ok(svg.includes('>5 см</text>'), 'текстовая подпись');
});

test('hideLabels убирает подпись, но не точку', () => {
  const svg = figureSvg({
    points: { A: [0, 0], B: [5, 0] },
    hideLabels: ['A'],
  });
  assert.ok(!svg.includes('>A</text>'), 'A скрыта');
  assert.ok(svg.includes('>B</text>'), 'B на месте');
  assert.equal((svg.match(/<circle /g) || []).length, 2, 'обе точки нарисованы');
});

test('отрезок координатами и полигон строкой', () => {
  const svg = figureSvg({
    points: { A: [0, 0], B: [4, 0], C: [2, 3] },
    segments: [[[0, 0], [4, 3]]],
    polygons: ['ABC'],
  });
  assert.equal((svg.match(/<line /g) || []).length, 1);
  assert.equal((svg.match(/<polygon /g) || []).length, 1);
});

test('плохие входные данные не роняют рендер', () => {
  assert.equal(figureSvg('не json'), null);
  assert.equal(figureSvg('{'), null);
  assert.equal(figureSvg({}), null, 'нет точек — нечего рисовать');
  assert.equal(figureSvg(null), null);
  assert.equal(figureSvg({ points: { A: ['x', 1] }, segments: ['AB'] }), null, 'нечисловые координаты отброшены');
});

test('подписи экранируются (защита от HTML-инъекции)', () => {
  const svg = figureSvg({
    points: { A: [0, 0] },
    texts: [{ at: [0, 0], text: '<script>alert(1)</script>' }],
  });
  assert.ok(!svg.includes('<script>'), 'в выводе не должно быть сырого <script>');
  assert.ok(svg.includes('&lt;script&gt;'));
});
