// Тесты renderMD из public/index.html: формулы в разных LaTeX-делимитерах.
// Модели иногда пишут \(...\) и \[...\], хотя в промпте просят $...$ и $$...$$.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const katex = require('katex');

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const escSrc = html.match(/function esc\(s\) \{[\s\S]*?\n\}/)?.[0];
const renderSrc = html.match(/function renderMD\(raw\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(escSrc, 'в index.html не найдена функция esc');
assert.ok(renderSrc, 'в index.html не найдена функция renderMD');

const makeRenderMD = new Function(
  'window',
  'katex',
  'taskCard',
  'bankLookup',
  'figureSvg',
  `${escSrc}\n${renderSrc}\nreturn renderMD;`
);
const renderMD = makeRenderMD(
  { katex },
  katex,
  () => '<div class="taskcard"></div>',
  () => null,
  () => ''
);

test('renderMD: формулы в \\(...\\) рендерятся KaTeX, а не сырыми символами', () => {
  const src = 'Уравнение \\(\\mathrm{tg}\\,\\dfrac{\\pi x}{8} = 1\\) и \\(x=8\\). Нужен **наибольший отрицательный** корень.';
  const out = renderMD(src);
  assert.ok(!out.includes('\\(') && !out.includes('\\)'), 'в выводе остались сырые \\( или \\)');
  assert.ok((out.match(/class="katex"/g) || []).length >= 2, 'обе формулы должны отрендериться');
  assert.ok(out.includes('<strong>наибольший отрицательный</strong>'), 'markdown-разметка вокруг формул не должна ломаться');
});

test('renderMD: \\[...\\] рендерится как выключная формула', () => {
  const out = renderMD('Смотри: \\[x^2 = 9\\]');
  assert.ok(!out.includes('\\[') && !out.includes('\\]'), 'в выводе остались сырые \\[ или \\]');
  assert.ok(out.includes('katex-display'), 'формула должна быть display-режима');
});

test('renderMD: $...$ и $$...$$ по-прежнему работают', () => {
  const out = renderMD('Было: $\\frac{1}{2}$ и $$x^2=4$$');
  assert.ok((out.match(/class="katex"/g) || []).length >= 2);
  assert.ok(out.includes('katex-display'));
});

test('renderMD: в инлайн-коде \\(...\\) не считается формулой', () => {
  const out = renderMD('Код: `\\(x\\)`');
  assert.ok(out.includes('<code>'));
  assert.ok(!out.includes('class="katex"'));
});
