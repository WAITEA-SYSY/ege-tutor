// lib/generator.mjs — генератор однотипных вариаций заданий ЕГЭ.
// Каждая вариация считается тут же по формулам, поэтому ответ всегда точный.
// Используется для бесконечных тренировок и добора заданий в «Пробник».

const rndInt = (rnd, a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (rnd, arr) => arr[Math.min(arr.length - 1, Math.floor(rnd() * arr.length))];
const rid = (rnd, n = 4) => Math.floor(rnd() * 36 ** n).toString(36).padStart(n, '0');
const fmtNum = (n) => (n < 0 ? `−${Math.abs(n)}` : String(n));
const decComma = (x) => String(Number(x.toFixed(6))).replace('.', ',');

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// ---------- математика ----------

// №1: прямоугольный треугольник, радиус вписанной окружности
function genMathInradius(rnd, suffix) {
  const triples = [
    [3, 4, 5], [5, 12, 13], [8, 15, 17], [9, 12, 15],
    [6, 8, 10], [7, 24, 25], [12, 16, 20], [15, 20, 25],
  ];
  const [a0, b0, c0] = pick(rnd, triples);
  const k = rndInt(rnd, 1, 2);
  const a = a0 * k, b = b0 * k, c = c0 * k;
  const r = (a + b - c) / 2;
  return {
    id: `gen-math-1-${suffix}`,
    number: 1,
    topic: 'Планиметрия',
    generated: true,
    statement: `В треугольнике ABC угол C равен 90°, AC = ${a}, BC = ${b}. Найдите радиус вписанной в треугольник окружности.`,
    answer: String(r),
    solution: `Гипотенуза AB = √(${a}² + ${b}²) = ${c}. Для прямоугольного треугольника r = (a + b − c)/2 = (${a} + ${b} − ${c})/2 = ${r}.`,
    figure: {
      points: { C: [0, 0], A: [0, a], B: [b, 0] },
      segments: ['CA', 'CB', 'AB'],
      right: [{ at: 'C', a: 'A', b: 'B' }],
      circles: [{ center: [r, r], r }],
      texts: [{ at: [-0.8, a / 2], text: String(a) }, { at: [b / 2, -1.2], text: String(b) }],
    },
  };
}

function comb(n, k) {
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - k + i)) / i;
  return Math.round(res);
}

// №3: вероятность (монета)
function genMathCoin(rnd, suffix) {
  const n = pick(rnd, [2, 3, 4]);
  const k = rndInt(rnd, 1, n - 1);
  const c = comb(n, k);
  const total = 2 ** n;
  const prob = decComma(c / total);
  return {
    id: `gen-math-3-${suffix}`,
    number: 3,
    topic: 'Вероятность',
    generated: true,
    statement: `Монету бросают ${n} ${plural(n, 'раза', 'раз', 'раз')}. Найдите вероятность того, что орёл выпадет ровно ${k} ${plural(k, 'раз', 'раза', 'раз')}.`,
    answer: prob,
    solution: `Всего равновозможных исходов 2^${n} = ${total}. Благоприятных исходов — C(${n}, ${k}) = ${c}. Вероятность: ${c}/${total} = ${prob}.`,
  };
}

// №5: линейное уравнение
function genMathLinear(rnd, suffix) {
  const x0 = rndInt(rnd, 2, 24);
  const a = rndInt(rnd, 2, 9);
  let b = rndInt(rnd, -12, 12);
  if (b === 0) b = 3;
  const c = a * x0 + b;
  const sign = b > 0 ? `+ ${b}` : `− ${-b}`;
  return {
    id: `gen-math-5-${suffix}`,
    number: 5,
    topic: 'Уравнения',
    generated: true,
    statement: `Найдите корень уравнения ${a}x ${sign} = ${fmtNum(c)}.`,
    answer: String(x0),
    solution: `${a}x = ${fmtNum(c)} ${b > 0 ? '−' : '+'} ${Math.abs(b)} = ${a * x0}. x = ${a * x0}/${a} = ${x0}.`,
  };
}

// полином по коэффициентам [[коэф, степень], ...] от старшей степени к младшей
function polyStr(coeffs) {
  const names = ['', 'x', 'x²', 'x³', 'x⁴'];
  let out = '';
  for (const [coef, pow] of coeffs) {
    if (!coef) continue;
    const abs = Math.abs(coef);
    const body = pow === 0 ? String(abs) : (abs === 1 ? names[pow] : `${abs}${names[pow]}`);
    if (!out) out = coef < 0 ? '−' + body : body;
    else out += (coef < 0 ? ' − ' : ' + ') + body;
  }
  return out || '0';
}

// №7: производная в точке
function genMathDerivative(rnd, suffix) {
  const a = rndInt(rnd, 1, 4);
  let b = rndInt(rnd, -4, 4);
  if (b === 0) b = -2;
  let c = rndInt(rnd, -8, 8);
  if (c === 0) c = 5;
  const d = rndInt(rnd, -12, 12);
  const x0 = rndInt(rnd, -3, 4);
  const val = 3 * a * x0 * x0 + 2 * b * x0 + c;
  const t1 = 3 * a * x0 * x0;
  const t2 = 2 * b * x0;
  const part = (n) => (n < 0 ? `− ${Math.abs(n)}` : `+ ${n}`);
  return {
    id: `gen-math-7-${suffix}`,
    number: 7,
    topic: 'Производная',
    generated: true,
    statement: `Найдите значение производной функции f(x) = ${polyStr([[a, 3], [b, 2], [c, 1], [d, 0]])} в точке x₀ = ${fmtNum(x0)}.`,
    answer: String(val),
    solution: `f′(x) = ${polyStr([[3 * a, 2], [2 * b, 1], [c, 0]])}. Подставляем x₀ = ${fmtNum(x0)}: f′(${fmtNum(x0)}) = ${t1} ${part(t2)} ${part(c)} = ${val}.`,
  };
}

// ---------- информатика ----------

// №1: количество единиц в двоичной записи
function genInfBinary(rnd, suffix) {
  const n = rndInt(rnd, 50, 1023);
  const bin = n.toString(2);
  const ones = bin.split('').filter((ch) => ch === '1').length;
  return {
    id: `gen-inf-1-${suffix}`,
    number: 1,
    topic: 'Системы счисления',
    generated: true,
    statement: `Сколько единиц в двоичной записи числа ${n}?`,
    answer: String(ones),
    solution: `${n} в двоичной системе: ${bin}₂. Единиц: ${ones}.`,
  };
}

// №4: объём растрового изображения в байтах
function genInfImage(rnd, suffix) {
  const bits = pick(rnd, [2, 4, 8, 16]);
  const w = pick(rnd, [64, 128, 160, 256, 320, 400, 512, 640]);
  const h = pick(rnd, [64, 128, 160, 256, 320, 400, 480, 512]);
  const bytes = (w * h * bits) / 8;
  return {
    id: `gen-inf-4-${suffix}`,
    number: 4,
    topic: 'Кодирование изображений',
    generated: true,
    statement: `Растровое изображение имеет размер ${w}×${h} пикселей. Каждый пиксель кодируется ${bits} битами. Сколько байт занимает изображение?`,
    answer: String(bytes),
    solution: `${w} · ${h} = ${w * h} пикселей. Объём: ${w * h} · ${bits} = ${w * h * bits} бит = ${bytes} байт.`,
  };
}

const MATH_GEN = [genMathInradius, genMathCoin, genMathLinear, genMathDerivative];
const INF_GEN = [genInfBinary, genInfImage];

/** Сгенерировать count однотипных вариаций для предмета (math / inf). rnd — для тестов. */
export function generateTasks(subject, count = 5, rnd = Math.random) {
  const n = Math.max(1, Math.min(20, Math.floor(Number(count) || 5)));
  const gens = subject === 'math' ? MATH_GEN : subject === 'inf' ? INF_GEN : [];
  if (!gens.length) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const fn = gens[i % gens.length];
    out.push(fn(rnd, `${i + 1}-${rid(rnd, 4)}`));
  }
  return out;
}

export function generatorSubjects() {
  return ['math', 'inf'];
}
