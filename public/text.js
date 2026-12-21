// public/text.js — чистые текстовые парсеры клиента (проверка обрыва ответа,
// подготовка текста к озвучке, разбиение на куски). Используется в браузере и в тестах.
(function (global) {
  'use strict';

  // Ответ оборвался на полуслове? (провайдер иногда режет стрим и ставит finish=stop)
  function looksCut(t) {
    const s = String(t || '').trimEnd();
    if (!s) return false;
    if (((s.match(/\$\$/g) || []).length) % 2) return true;              // открыт $$ без закрытия
    if (((s.replace(/\$\$/g, '').match(/\$/g) || []).length) % 2) return true; // незакрытая $...$
    if ((s.match(/\\\(/g) || []).length > (s.match(/\\\)/g) || []).length) return true; // открыт \( без \)
    if ((s.match(/\\\[/g) || []).length > (s.match(/\\\]/g) || []).length) return true; // открыт \[ без \]
    if ((s.match(/```/g) || []).length % 2) return true;                 // незакрытый блок кода
    if (/[,:;—–\-(\[«"']$/.test(s)) return true;                         // висячий знак
    if (s.length >= 60 && /[а-яёa-z]$/i.test(s)) return true;            // длинная фраза без точки
    return false;
  }

  function cleanSpeechText(s) {
    let t = String(s);
    // незакрытый блок режем целиком, закрытые (код/чертежи) не произносим
    if ((t.match(/```/g) || []).length % 2) t = t.slice(0, t.lastIndexOf('```'));
    return t.replace(/```[\s\S]*?```/g, ' ');
  }

  // длинное предложение -> куски по ~260 символов на границе слова
  function splitForTts(s, limit = 260) {
    if (s.length <= limit) return [s];
    const out = [];
    let rest = s;
    while (rest.length > limit) {
      let cut = rest.lastIndexOf(' ', limit);
      if (cut < 80) cut = limit;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  function latexToSpeech(s) {
    const trig = (m, f) => ({ sin: ' синус ', cos: ' косинус ', tg: ' тангенс ', tan: ' тангенс ', ctg: ' котангенс ' }[f]);
    return String(s)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/```[\s\S]*$/g, ' ')
      .replace(/\\\(([\s\S]*?)\\\)/g, ' $1 ')
      .replace(/\\\[([\s\S]*?)\\\]/g, ' $1 ')
      .replace(/\$\$?([\s\S]*?)\$\$?/g, ' $1 ')
      .replace(/\\(?:mathrm|operatorname)\{(sin|cos|tg|tan|ctg)\}/g, trig)
      .replace(/\\[dt]?frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1 делить на $2')
      .replace(/\\sqrt\{([^{}]+)\}/g, 'корень из $1')
      .replace(/\\log_\{?(\d+)\}?/g, 'логарифм по основанию $1')
      .replace(/\\log/g, 'логарифм')
      .replace(/\\ln/g, 'натуральный логарифм')
      .replace(/\\(sin|cos|tg|tan|ctg)(?![a-zA-Z])/g, trig)
      .replace(/\\pi(?![a-zA-Z])/g, ' пи ')
      .replace(/\\cdot|\\times/g, ' умножить на ')
      .replace(/\\leq?|\\leqslant/g, ' меньше или равно ')
      .replace(/\\geq?|\\geqslant/g, ' больше или равно ')
      .replace(/\\neq/g, ' не равно ')
      .replace(/\\in/g, ' принадлежит ')
      .replace(/\\mathbb\{N\}/g, ' натуральных чисел ')
      .replace(/\\[,;:!]/g, ' ')
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[\^_{}]/g, ' ')
      .replace(/[*_`#>|\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  global.looksCut = looksCut;
  global.cleanSpeechText = cleanSpeechText;
  global.splitForTts = splitForTts;
  global.latexToSpeech = latexToSpeech;
})(typeof globalThis !== 'undefined' ? globalThis : window);
