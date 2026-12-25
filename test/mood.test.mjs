// Тесты настроения чиби-аватара (public/mood.js) и наличия спрайтов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadBrowserScript } from './helpers.mjs';

const mood = loadBrowserScript('../public/mood.js');
const {
  AVATAR_EMOTIONS, AVATAR_PERSONAS, SENSEI_READY, SENSEI_FALLBACK,
  detectUserEmotion, detectAssistantEmotion,
  pickReplyMood, moodForScore, avatarPath, emotionLabel,
  VOICE_AVATAR, avatarPersonaForVoice,
} = mood;

test('mood: эмоции ученика распознаются', () => {
  assert.equal(detectUserEmotion('Мне страшно, завтра ЕГЭ'), 'fear');
  assert.equal(detectUserEmotion('Ты классная, спасибо!'), 'embarrassment');
  assert.equal(detectUserEmotion('Ахаха, это смешно 😂'), 'laugh');
  assert.equal(detectUserEmotion('Меня бесит эта задача'), 'anger');
  assert.equal(detectUserEmotion('Я списал ответ, честно'), 'suspicious');
  assert.equal(detectUserEmotion('Мне лень, потом сделаю'), 'pout');
  assert.equal(detectUserEmotion('Я устал и не получается'), 'caring');
  assert.equal(detectUserEmotion('Давай решать, я готов'), 'determined');
  assert.equal(detectUserEmotion('У меня получилось, решил!'), 'joy');
  assert.equal(detectUserEmotion('Ой, блин, забыл'), 'flustered');
  assert.equal(detectUserEmotion('Мне страшно'), 'fear');
  assert.equal(detectUserEmotion('Завтра экзамен, я не сдам'), null, 'дедлайн — не страх, без слов страха');
  assert.equal(detectUserEmotion('Что? Как?'), null, 'переспрос — не растерянность');
  assert.equal(detectUserEmotion('Я угадал ответ'), null, 'угадал — не подозрение');
  assert.equal(detectUserEmotion('Реши уравнение'), null, 'обычная просьба без эмоции');
  assert.equal(detectUserEmotion(''), null);
});

test('mood: приоритеты ученика не ломают смысл', () => {
  assert.equal(detectUserEmotion('Я боюсь, что не сдам'), 'fear', 'страх важнее волнения');
  assert.equal(detectUserEmotion('Не переживай, я не понял'), 'caring', 'не понял — забота');
  assert.equal(detectUserEmotion('Я решил, но устал'), 'caring', 'усталость важнее радости');
  assert.equal(detectUserEmotion('Ты молодец, помогла'), 'embarrassment');
  assert.equal(detectUserEmotion('Мне не плохо, всё нормально'), null, 'неплохо — не плохо');
  assert.equal(detectUserEmotion('Олень в лесу'), null, 'лень внутри слова не ловится');
});

test('mood: эмоции репетитора распознаются', () => {
  assert.equal(detectAssistantEmotion('Молодец! Всё верно!'), 'joy');
  assert.equal(detectAssistantEmotion('Не переживай, всё получится'), 'caring');
  assert.equal(detectAssistantEmotion('Я же говорила, что так получится'), 'pride');
  assert.equal(detectAssistantEmotion('Ой, я ошиблась в вычислении'), 'embarrassment');
  assert.equal(detectAssistantEmotion('Ахаха, смешная задача попалась'), 'laugh');
  assert.equal(detectAssistantEmotion('Признавайся, ты списал?'), 'suspicious');
  assert.equal(detectAssistantEmotion('Давай разберёмся по шагам'), null, 'обычное объяснение — без эмоции');
  assert.equal(detectAssistantEmotion('Молодец, что пришёл!'), null, 'приветствие — не похвала за решение');
  assert.equal(detectAssistantEmotion('Не получилось, но это нормально'), null, 'отрицание не радость');
});

test('mood: pickReplyMood сочетает реплику ученика и ответ', () => {
  assert.equal(pickReplyMood('Мне страшно', 'Не переживай, разберёмся'), 'caring');
  assert.equal(pickReplyMood('Мне страшно', 'Начнём с условия'), 'fear');
  assert.equal(pickReplyMood('Ахаха, смешно', 'Тогда решим по-другому'), 'laugh');
  assert.equal(pickReplyMood('Спасибо, ты классная', 'Пожалуйста, продолжаем'), 'embarrassment');
  assert.equal(pickReplyMood('Я решил', 'Молодец! Всё верно!'), 'joy');
  assert.equal(pickReplyMood('Реши задачу', 'Я же говорила, ответ 5'), 'pride');
  assert.equal(pickReplyMood('Реши задачу', 'Ой, я ошиблась'), 'embarrassment');
  assert.equal(pickReplyMood('Реши задачу', 'Давай разберёмся'), 'neutral');
  assert.equal(pickReplyMood('Давай решать', 'Давай разберёмся'), 'determined', 'настрой ученика сохраняется');
  assert.equal(pickReplyMood('Реши задачу', 'Вот условие задачи'), 'neutral');
});

test('mood: moodForScore и avatarPath', () => {
  assert.equal(moodForScore(0.9), 'joy');
  assert.equal(moodForScore(0.75), 'joy');
  assert.equal(moodForScore(0.6), 'determined');
  assert.equal(moodForScore(0.2), 'caring');
  assert.equal(moodForScore(NaN), 'caring');
  assert.equal(avatarPath('laugh', 2), '/avatars/tsundere/laugh-2.webp');
  assert.equal(avatarPath('unknown', 1), '/avatars/tsundere/neutral-1.webp');
  assert.equal(avatarPath('joy', 9), '/avatars/tsundere/joy-1.webp');
  assert.equal(emotionLabel('anger'), 'злится');
  assert.equal(emotionLabel('nope'), 'спокойна');
});

test('mood: все 13 эмоций по 3 спрайта на месте', () => {
  assert.equal(AVATAR_EMOTIONS.length, 13);
  for (const emo of AVATAR_EMOTIONS) {
    for (const v of [1, 2, 3]) {
      const rel = `../public${avatarPath(emo, v)}`;
      const file = fileURLToPath(new URL(rel, import.meta.url));
      assert.ok(existsSync(file), `нет спрайта ${emo}-${v}.webp`);
      assert.ok(statSync(file).size > 5000, `спрайт ${emo}-${v}.webp слишком маленький`);
    }
  }
});

test('mood: аватар Сенсея — свой путь, подписи и запасные спрайты', () => {
  assert.deepEqual([...AVATAR_PERSONAS], ['tsundere', 'sensei']);
  assert.equal(avatarPath('laugh', 2, 'sensei'), '/avatars/sensei/laugh-2.webp');
  assert.equal(avatarPath('unknown', 1, 'sensei'), '/avatars/sensei/neutral-1.webp');
  assert.equal(avatarPath('joy', 9, 'sensei'), '/avatars/sensei/joy-1.webp');
  assert.equal(avatarPath('laugh', 2, 'default'), '/avatars/tsundere/laugh-2.webp', 'обычная персона — без аватара, путь как у Цундере');
  assert.equal(emotionLabel('neutral', 'sensei'), 'спокоен');
  assert.equal(emotionLabel('flustered', 'sensei'), 'растерялся');
  assert.equal(emotionLabel('neutral'), 'спокойна');
  for (const [emo, fb] of Object.entries(SENSEI_FALLBACK)) {
    if (!SENSEI_READY.includes(emo)) assert.equal(avatarPath(emo, 2, 'sensei'), `/avatars/sensei/${fb}-2.webp`);
  }
});

test('mood: аватар привязан к голосу (голос → персонаж)', () => {
  assert.equal(avatarPersonaForVoice('synth'), 'tsundere');
  assert.equal(avatarPersonaForVoice('anime'), 'tsundere');
  assert.equal(avatarPersonaForVoice('tsundere'), 'tsundere');
  assert.equal(avatarPersonaForVoice('sensei'), 'sensei');
  assert.equal(avatarPersonaForVoice('narrator'), null, 'у обычного голоса своего аватара нет');
  assert.equal(avatarPersonaForVoice(''), null);
  assert.equal(avatarPersonaForVoice(undefined), null);
  assert.equal(avatarPersonaForVoice('toString'), null, 'не ловим свойства прототипа');
  assert.deepEqual(Object.keys(VOICE_AVATAR).sort(), ['anime', 'sensei', 'synth', 'tsundere']);
});

test('mood: спрайты Сенсея на месте (готовые эмоции и запасные)', () => {
  for (const emo of SENSEI_READY) {
    for (const v of [1, 2, 3]) {
      const file = fileURLToPath(new URL(`../public/avatars/sensei/${emo}-${v}.webp`, import.meta.url));
      assert.ok(existsSync(file), `нет спрайта Сенсея ${emo}-${v}.webp`);
      assert.ok(statSync(file).size > 5000, `спрайт Сенсея ${emo}-${v}.webp слишком маленький`);
    }
  }
  for (const emo of AVATAR_EMOTIONS) {
    for (const v of [1, 2, 3]) {
      const file = fileURLToPath(new URL(`../public${avatarPath(emo, v, 'sensei')}`, import.meta.url));
      assert.ok(existsSync(file), `нет спрайта Сенсея для эмоции ${emo} (вариант ${v})`);
    }
  }
});
