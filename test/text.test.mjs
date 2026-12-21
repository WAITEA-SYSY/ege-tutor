// Тесты текстовых парсеров клиента (public/text.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserScript } from './helpers.mjs';

const { looksCut, splitForTts, cleanSpeechText, latexToSpeech } = loadBrowserScript('../public/text.js');

test('looksCut: реальные обрывы из Gemini ловятся', () => {
  assert.equal(looksCut('Ой, подумаешь,'), true, 'обрыв на запятой');
  assert.equal(looksCut('Давай-ка разберём классику из №13 профиля. Реши вот такое уравнение:\n$$'), true, 'открытая формула');
  assert.equal(looksCut('Подробно объясняю: сначала найдём производную функции и приравняем её'), true, 'длинная фраза без точки');
  assert.equal(looksCut('Начнём с ОДЗ: подкоренное выражение должно быть неотрицательным, то есть x больше или равен'), true);
  assert.equal(looksCut('Пример кода:\n```js\nconst x = 1;'), true, 'незакрытый блок кода');
});

test('looksCut: целые ответы не трогаем', () => {
  assert.equal(looksCut('Ответ: 5.'), false);
  assert.equal(looksCut('Ответ: $x=5$.'), false);
  assert.equal(looksCut('Сколько будет?'), false);
  assert.equal(looksCut('Хорошо'), false, 'короткая реплика');
  assert.equal(looksCut('Лови задачу: найдите все значения $a$, при которых уравнение $$\\sqrt{x-2}(2x-a)=0$$ имеет один корень.'), false);
  assert.equal(looksCut('Жду твой ответ!'), false);
  assert.equal(looksCut('```\nкод\n```'), false, 'закрытый блок');
  assert.equal(looksCut(''), false);
});

test('splitForTts: короткий текст не режется, длинный — по границе слов', () => {
  const short = 'Короткая фраза.';
  // из vm прилетает массив другого realm — сравниваем через JSON
  assert.equal(JSON.stringify(splitForTts(short, 260)), JSON.stringify([short]));

  const long = Array.from({ length: 80 }, (_, i) => `слово${i}`).join(' ');
  const parts = splitForTts(long, 260);
  assert.ok(parts.length > 1, 'длинный текст должен разбиться');
  for (const p of parts) {
    assert.ok(p.length <= 260, `кусок длиннее лимита: ${p.length}`);
    assert.ok(!p.startsWith(' '), 'кусок не начинается с пробела');
  }
  assert.equal(parts.join(' '), long, 'слова не потеряны и не продублированы');
});

test('cleanSpeechText: блоки кода и чертежей не читаются вслух', () => {
  const withFigure = 'Смотри чертёж:\n```figure\n{"points":{"A":[0,0]}}\n```\nДальше ищем радиус.';
  const cleaned = cleanSpeechText(withFigure);
  assert.ok(!cleaned.includes('points'), 'JSON чертежа не попадёт в речь');
  assert.ok(cleaned.includes('Смотри чертёж'));
  assert.ok(cleaned.includes('Дальше ищем радиус'));

  // незакрытый блок (ещё стримится) — режем целиком до конца
  const streaming = 'Начинаем:\n```figure\n{"points":{"A":[0,0';
  assert.equal(cleanSpeechText(streaming).trim(), 'Начинаем:');
});

test('latexToSpeech: формулы превращаются в произносимый русский', () => {
  assert.equal(latexToSpeech('$\\frac{1}{2}$'), '1 делить на 2');
  assert.equal(latexToSpeech('$\\sqrt{9}$'), 'корень из 9');
  assert.equal(latexToSpeech('$\\log_{5} x$'), 'логарифм по основанию 5 x');
  assert.equal(latexToSpeech('$2\\cdot3$'), '2 умножить на 3');
  assert.equal(latexToSpeech('$x \\le 5$'), 'x меньше или равно 5');
  assert.equal(latexToSpeech('$x \\in \\mathbb{N}$'), 'x принадлежит натуральных чисел');
  // разметка и формулы не должны попадать в речь как символы
  const s = latexToSpeech('**Ответ:** $x^2 = 4$, см. `код`');
  assert.ok(!/[\\^_{}$*`#|]/.test(s), `в речи остались спецсимволы: ${s}`);
});

test('looksCut: обрыв внутри \\(...\\) и \\[...\\] ловится', () => {
  assert.equal(looksCut('Решим уравнение \\(\\mathrm{tg}\\,\\dfrac{\\pi x}{8} = 1'), true, 'открытая \\( без \\)');
  assert.equal(looksCut('Решим уравнение \\(\\mathrm{tg}\\,\\dfrac{\\pi x}{8} = 1\\).'), false, 'закрытая формула');
  assert.equal(looksCut('Ответ: \\[x = 5\\].'), false, 'закрытая \\[...\\]');
  assert.equal(looksCut('Ответ: \\[x = 5'), true, 'открытая \\[ без \\]');
});

test('latexToSpeech: формулы в \\(...\\), \\[...\\], \\dfrac, \\mathrm{tg}', () => {
  const s = latexToSpeech('Уравнение \\(\\mathrm{tg}\\,\\dfrac{\\pi x}{8} = 1\\) и \\(x=8\\).');
  assert.ok(!/[\\{}$]/.test(s), `в речи остались спецсимволы: ${s}`);
  assert.ok(s.includes('тангенс'), `нет «тангенс»: ${s}`);
  assert.ok(s.includes('пи x делить на 8'), `нет дроби: ${s}`);
  assert.equal(latexToSpeech('\\[x^2 \\le 9\\]'), 'x 2 меньше или равно 9');
});
