// Настроение чиби-аватара Цундере: какие эмоции есть, как их узнать по тексту
// и какие спрайты показывать. Работает и в браузере, и в Node-тестах (vm).
(function (root) {
  const EMOTIONS = [
    'neutral', 'focused', 'determined', 'suspicious', 'pride', 'joy', 'laugh',
    'embarrassment', 'flustered', 'fear', 'pout', 'anger', 'caring',
  ];
  const LABELS = {
    neutral: 'спокойна',
    focused: 'думает',
    determined: 'боевой настрой',
    suspicious: 'подозревает подвох',
    pride: 'гордится',
    joy: 'радуется',
    laugh: 'смеётся',
    embarrassment: 'смущается',
    flustered: 'растерялась',
    fear: 'испугалась',
    pout: 'ворчит',
    anger: 'злится',
    caring: 'заботится',
  };
  const LABELS_SENSEI = {
    neutral: 'спокоен',
    focused: 'думает',
    determined: 'боевой настрой',
    suspicious: 'подозревает подвох',
    pride: 'гордится',
    joy: 'радуется',
    laugh: 'смеётся',
    embarrassment: 'смущается',
    flustered: 'растерялся',
    fear: 'испугался',
    pout: 'ворчит',
    anger: 'злится',
    caring: 'заботится',
  };
  // Аватары есть у Цундере и Сенсея; у Обычного — нет.
  const AVATAR_PERSONAS = ['tsundere', 'sensei'];
  // Аватар привязан к голосу: у каждого голоса TTS — свой персонаж.
  // (tsundere-персона говорит голосом synth/anime/tsundere, сенсей — sensei,
  //  обычная — narrator; для narrator аватара нет.)
  const VOICE_AVATAR = {
    synth: 'tsundere',
    anime: 'tsundere',
    tsundere: 'tsundere',
    sensei: 'sensei',
  };
  function avatarPersonaForVoice(voiceId) {
    const id = String(voiceId || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(VOICE_AVATAR, id) ? VOICE_AVATAR[id] : null;
  }
  // Пока для Сенсея готовы не все эмоции: недостающие временно показывают ближайший спрайт.
  // Когда будут готовы pout/anger/caring, просто добавим их в SENSEI_READY.
  const SENSEI_READY = [
    'neutral', 'focused', 'determined', 'suspicious', 'pride', 'joy', 'laugh',
    'embarrassment', 'flustered', 'fear',
  ];
  const SENSEI_FALLBACK = { pout: 'suspicious', anger: 'determined', caring: 'joy' };

  function norm(text) {
    return String(text == null ? '' : text).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }

  // --- ключевые слова для реплик ученика ---
  const USER_RX = {
    fear: /(страшн|страх|боюсь|боязн|ужас|кошмар|жутк|пугает|испуг|страшилк|монстр|призрак|катастроф|конец света)/,
    praise: /(ты|вы)\s+(?:самая\s+|такая\s+|такой\s+|очень\s+)?(?:классн|крут|мил|красив|умн|лучш|супер|замечательн|прекрасн|очаровательн|хорошеньк|няшн|обалденн|потрясающ|молодец|умница)|(?:ты|вы)\s+(?:мне\s+)?нравишься|обожаю\s+тебя|люблю\s+тебя|восхищаюсь|красавица|прелесть|молодец,\s*ты|спасибо\s+тебе|тебе\s+спасибо|спс\s+тебе|какая\s+же\s+ты|как\s+же\s+ты\s+хороша|хорошо\s+(?:объясняешь|объяснила|рассказываешь)/,
    laugh: /(ахах|хаха|ха-ха|хех|хихи|лол|рофл|ржак|ржу|угар|смешн|смех|прикол|анекдот|шутк|😂|🤣|😆|😹)/,
    anger: /(бесит|бешу|ненавижу|достал|задолбал|надоел|издевательств|несправедлив|тупая задача|дурацкая задача|отвратительн)/,
    suspicious: /(списал|списала|спиши|подсказк|готовое решение|дай ответ|скажи ответ|просто ответ|подсмотрел|читер|без решения|только ответ|решебник|гдз|из интернета)/,
    pout: /(?<![а-яa-z])лень(?![а-яa-z])|не хочу|не буду|скучно|неохота|потом сделаю|потом решу|пропущу|не сегодня|давай потом|не сейчас/,
    caring: /(устал|устала|не получается|не выходит|не могу|(?<!не)(?<!не )плохо|грустно|тяжело|нет сил|выгорел|переживаю|волнуюсь|тревожно|расстроен|расстроилась|обидно|плачу|не понимаю|не понял|не поняла|сложно|запутался|запуталась|туплю|не выспался|не выспалась)/,
    determined: /(давай решать|погнали|я готов|я готова|хочу разобраться|боевой настрой|попробую|давай попробуем|покажем|справимся)/,
    joy: /(получилось|решил(?![а-яa-z])|решила(?![а-яa-z])|понял(?![а-яa-z])|поняла(?![а-яa-z])|сходится|готово|(?<![а-яa-z])ура(?![а-яa-z])|(?<![а-яa-z])класс(?![а-яa-z])|кайф|супер|отлично|дошло|осознал|осознала|разобрал(ся|ась)|люблю (математику|информатику|русский))/,
    flustered: /(?:^|[^а-яa-z])(блин)(?![а-яa-z])|неожиданно|внезапно|сюрприз|угадай|сейчас контрольная|забыл|опоздал|дедлайн|срочно/,
  };

  // --- ключевые слова для реплик репетитора ---
  const BOT_RX = {
    selfErr: /(ой,?\s+я\s+ошиб|прости,?\s+я|извини,?\s+я|я\s+перепутал|я\s+ошиблас|ошиблась|моя ошибка|я\s+неправильно\s+понял)/,
    pride: /(я же говор|я знала|как я и говор|видишь,?\s*я|я была права|я права|не зря я|я предупреждала|я ведь говор|конечно,?\s*я всегда права)/,
    laugh: /(ахах|хаха|ха-ха|хех|хихи|смешн|умора|ору|😂|🤣|😆)/,
    suspicious: /(ты списал|ты списала|а не списал|признавайся|что-то тут нечисто|не сам решил|не сама решила|подозрительно)/,
    joy: /(молодец(?!,?\s*что\s+приш)|умниц|ты справил|ты решил|ты решила|все верно|верно!|правильно!|именно так|хвалю|горжусь|ты на верном пути|блестяще)/,
    caring: /(не переживай|не волнуйся|я рядом|успокой|отдохн|ты стараешься|я верю в тебя|не расстраивайся|ты не один|дыши|не бойся|давай спокойно|не торопись|ничего страшного)/,
  };
  const NEG_JOY = /(не получилось|не верно|неверно|неправильно|не правильно|не совсем|ошибк|не молодец|не вышло|не сходится)/;

  function detectUserEmotion(text) {
    const t = norm(text);
    if (!t) return null;
    if (USER_RX.fear.test(t)) return 'fear';
    if (USER_RX.praise.test(t)) return 'embarrassment';
    if (USER_RX.laugh.test(t)) return 'laugh';
    if (USER_RX.anger.test(t)) return 'anger';
    if (USER_RX.suspicious.test(t)) return 'suspicious';
    if (USER_RX.pout.test(t)) return 'pout';
    if (USER_RX.caring.test(t)) return 'caring';
    if (USER_RX.determined.test(t)) return 'determined';
    if (USER_RX.joy.test(t)) return 'joy';
    if (USER_RX.flustered.test(t)) return 'flustered';
    return null;
  }

  function detectAssistantEmotion(text) {
    const t = norm(text);
    if (!t) return null;
    if (BOT_RX.selfErr.test(t)) return 'embarrassment';
    if (BOT_RX.pride.test(t)) return 'pride';
    if (BOT_RX.laugh.test(t)) return 'laugh';
    if (BOT_RX.suspicious.test(t)) return 'suspicious';
    if (BOT_RX.caring.test(t) && !BOT_RX.joy.test(t)) return 'caring';
    if (BOT_RX.joy.test(t) && !NEG_JOY.test(t)) return 'joy';
    if (BOT_RX.caring.test(t)) return 'caring';
    return null;
  }

  // Итоговое настроение после ответа репетитора.
  function pickReplyMood(userText, replyText) {
    const u = detectUserEmotion(userText);
    const a = detectAssistantEmotion(replyText);
    if (a === 'embarrassment' || a === 'pride' || a === 'laugh' || a === 'suspicious') return a;
    if (u) {
      if (a === 'caring' && (u === 'caring' || u === 'fear' || u === 'flustered')) return 'caring';
      return u;
    }
    if (a) return a;
    return 'neutral';
  }

  function moodForScore(score) {
    const n = Number(score);
    if (!Number.isFinite(n)) return 'caring';
    if (n >= 0.75) return 'joy';
    if (n >= 0.5) return 'determined';
    return 'caring';
  }

  function avatarPath(emotion, variant, persona) {
    const p = persona === 'sensei' ? 'sensei' : 'tsundere';
    let emo = EMOTIONS.includes(emotion) ? emotion : 'neutral';
    if (p === 'sensei' && !SENSEI_READY.includes(emo)) emo = SENSEI_FALLBACK[emo] || 'neutral';
    let v = Math.trunc(Number(variant));
    if (!Number.isFinite(v) || v < 1 || v > 3) v = 1;
    return `/avatars/${p}/${emo}-${v}.webp`;
  }

  function emotionLabel(emotion, persona) {
    if (persona === 'sensei') return LABELS_SENSEI[emotion] || LABELS_SENSEI.neutral;
    return LABELS[emotion] || LABELS.neutral;
  }

  root.AVATAR_EMOTIONS = EMOTIONS;
  root.AVATAR_PERSONAS = AVATAR_PERSONAS;
  root.VOICE_AVATAR = VOICE_AVATAR;
  root.avatarPersonaForVoice = avatarPersonaForVoice;
  root.SENSEI_READY = SENSEI_READY;
  root.SENSEI_FALLBACK = SENSEI_FALLBACK;
  root.detectUserEmotion = detectUserEmotion;
  root.detectAssistantEmotion = detectAssistantEmotion;
  root.pickReplyMood = pickReplyMood;
  root.moodForScore = moodForScore;
  root.avatarPath = avatarPath;
  root.emotionLabel = emotionLabel;
})(typeof globalThis !== 'undefined' ? globalThis : window);
