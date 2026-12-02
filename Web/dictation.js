import { practiceCardsById, practiceItem, roundId, summaryMarkup } from './sessions.js';
import { phonetics, lengthHint, gradeEnglish, exampleText } from './language.js';
// ⌘2 Japanese IME Dictation & Final-Exam Conjugation Drill — Crafted for macOS Japanese IME.

import { icon, publishToolbar, floatingDock, exampleIndicator, queueControl } from './chrome.js';
import { modifierLabel, formatShortcut, dictationKeys, isReplayKey, iosShell, haptic, stopAudio, commandKey, rpc, isImeComposing, playCardAudio, playExampleAudio, showToast } from './bridge.js';
import {
  ICON_SPEAKER,
  escapeHtml,
  renderFurigana,
  renderPitchDiagram,
  splitMorae,
  normalizeKanaForCompare,
  maskTargetInSentence,
} from './japanese.js';

function hasKanji(text) {
  return /[一-龯々ヶ〆〇]/.test(String(text || ''));
}

export class DictationView {
  constructor({ container, getState, savePreference, onStatsUpdated, onGoStudy, onArchive, aiDrawer }) {
    this.container = container;
    this.getState = getState;
    this.savePreference = savePreference;
    this.onStatsUpdated = onStatsUpdated;
    this.onArchive = onArchive;
    this.writes = Promise.resolve();
    this.progress = {};
    this.onGoStudy = onGoStudy;
    this.aiDrawer = aiDrawer;

    this.requestId = 0;
    this.drillType = 'word'; // 'word' (原形听写) | 'conjugation' (变形听写) | 'mock' (10词模拟考)
    this.allFetched = [];
    this.items = [];
    this.completed = [];
    this.index = 0;
    this.conjIndex = 0;
    this.hintLevel = 0;
    this.checked = null;
    this.mockItems = [];
    this.mockAnswers = [];
    this.mockFocusIdx = 0;
    this.mockResults = null;
    this.mockOffset = 0;
    this.shownAt = 0;
    this.isPlaying = false;
    window.addEventListener('kotoba-playback-change', () => this.syncPlayback());
    this.imeActive = false;
  }

  get alwaysShowMeaning() { return this.getState().settings.dictationAlwaysMeaning === 'true'; }
  get syncFsrs() { return this.getState().settings.dictationSyncFsrs === 'true'; }

  syncPreferences() {
    const meaning = this.container.querySelector('#dict-always-meaning');
    const sync = this.container.querySelector('#dict-sync-fsrs');
    if (meaning) meaning.checked = this.alwaysShowMeaning;
    if (sync) sync.checked = this.syncFsrs;
    const hints = this.container.querySelector('.dict-live-hints');
    if (hints && this.currentCard) hints.innerHTML = this.renderProgressiveHints(this.currentCard);
    this.container.querySelectorAll('.mock-input').forEach(input => {
      const card = this.mockItems[Number(input.dataset.midx)];
      input.placeholder = this.alwaysShowMeaning ? card.meaning : card.lang === 'en' ? '输入听到的英语' : '输入听到的日语';
    });
  }

  get currentCard() {
    return this.items[this.index] || null;
  }

  getCardConjugations(card) {
    return (card?.examples || []).filter((e) => e.type === '変');
  }

  getCardRegularExamples(card) {
    return (card?.examples || []).filter((e) => e.type !== '変' && e.type !== '関');
  }

  get currentTargetConj() {
    if (this.drillType !== 'conjugation') return null;
    const list = this.getCardConjugations(this.currentCard);
    if (!list.length) return null;
    return list[this.conjIndex % list.length];
  }

  pickNextConjIndex(card) {
    const list = this.getCardConjugations(card);
    if (!list.length) return 0;
    return Math.floor(Math.random() * list.length);
  }

  async loadItems({resumeLatest = false, retry = null} = {}) {
    const settings = this.getState().settings;
    const deckId = settings.activeDeckId || 'all';
    const requestId = ++this.requestId;
    try {
      await this.writes;
      const drills = ['word','conjugation','mock'];
      const [res,...saved] = await Promise.all([
        rpc('getStudyQueue',{deckId,mode:'dictation',extraNew:40}),
        ...drills.map(drillType => rpc('getDictationProgress',{deckId,drillType}))
      ]);
      if (requestId !== this.requestId) return;
      this.progress = Object.fromEntries(drills.map((type,i) => [type,saved[i].progress]));
      if (resumeLatest || this.deckId === undefined || this.deckId !== deckId) {
        this.drillType = saved.map(r=>r.progress).filter(Boolean).sort((a,b)=>b.updatedAt-a.updatedAt)[0]?.drillType || 'word';
      }
      this.completed = res.completed || [];
      this.deckId = deckId;
      this.allFetched = (res.cards || []).filter(c => c.word && !c.suspended);
      // Scheduling changes can move saved questions outside the current batch.
      const fetched = new Set(this.allFetched.map(c=>c.id));
      const missing = [...new Set(saved.flatMap(r=>r.progress?.order || []).filter(id=>!fetched.has(id)))];
      if (missing.length) {
        const cards = await practiceCardsById(deckId, missing);
        if (requestId !== this.requestId) return;
        this.allFetched.push(...cards.filter(c => !c.suspended));
      }
      if (retry) {
        this.drillType = retry.session.kind === 'mock' ? 'mock' : retry.session.items[0]?.drillType || 'word';
        const prior = this.progress[this.drillType];
        const available = retry.cards.filter(c => !c.suspended);
        const ids = available.map(c=>c.id);
        const known = new Set(this.allFetched.map(c=>c.id));
        this.allFetched.push(...available.filter(c=>!known.has(c.id)));
        this.progress[this.drillType] = {roundId:roundId(),order:ids,mockIds:ids,currentIndex:0,
          forms:Object.fromEntries(retry.session.items.map(i=>[i.cardId,i.conjIndex || 0])),
          restore:prior?.restore || prior || null};
      }
      this.applyDrillFilter();
      if (retry) { this.resume = false; await this.persist(); this.render(); }
    } catch (err) {
      this.container.innerHTML = `<div class="empty-stage">加载听写词单失败：${escapeHtml(err.message || err)}</div>`;
    }
  }

  applyDrillFilter() {
    const p = this.progress[this.drillType];
    this.items = this.drillType === 'conjugation' ? this.allFetched.filter(c => this.getCardConjugations(c).length) : [...this.allFetched];
    const all = new Map(this.items.map(c=>[c.id,c]));
    if (p?.order) this.items = p.order.map(id=>all.get(id)).filter(Boolean);
    const previousIndex = p?.currentIndex || 0;
    const cursor = p?.order?.[previousIndex];
    // If the cursor was suspended, continue with the next available question.
    const nextId = p?.order?.slice(previousIndex).find(id => all.has(id));
    this.index = nextId ? this.items.findIndex(c => c.id === nextId) : p?.order ? Math.max(0,this.items.length-1) : 0;
    const sameQuestion = Boolean(cursor && cursor === this.currentCard?.id);
    this.forms = p?.forms || {};
    this.restore = p?.restore || null;
    this.conjIndex = (sameQuestion ? p?.conjIndex : null) ?? this.forms[this.currentCard?.id] ?? this.pickNextConjIndex(this.currentCard);
    this.hintLevel = sameQuestion ? p?.hintLevel || 0 : 0;
    this.leftFinalCheck = Boolean(p?.finished);
    this.checked = p?.checked && sameQuestion ? {...p.checked} : null;
    if (this.checked) this.checked.diffHtml = this.buildCharDiff(this.checked.typed || '',this.checked.expected || '');
    this.entries = p?.entries || [];
    this.roundId = p?.roundId || roundId();
    this.elapsedMs = p?.durationMs || 0;
    this.startedAt = performance.now();
    this.resume = Boolean(p);
    this.draft = sameQuestion ? p?.draft || '' : '';
    this.saved = null;
    this.mockResults = null;
    this.mockOffset = p?.mockOffset || 0;
    if (this.drillType === 'mock') {
      this.mockItems = p?.mockIds?.map(id=>all.get(id)).filter(Boolean) || this.items.slice(this.mockOffset,this.mockOffset+10);
      this.mockAnswers = this.mockItems.map(c=>p?.mockAnswers?.[p.mockIds?.indexOf(c.id)] || '');
      const focused = p?.mockIds?.slice(previousIndex).find(id => all.has(id));
      this.mockFocusIdx = focused ? this.mockItems.findIndex(c => c.id === focused) : Math.max(0,Math.min(this.mockItems.length-1,previousIndex));
    }
    this.render();
    if (p?.finished) { this.archive(); return; }
    if (p && this.drillType === 'mock') {
      this.container.querySelector('.mock-sheet-row.is-active')?.scrollIntoView({block:'nearest'});
    }
    if (this.drillType !== 'mock' && !this.checked) this.presentCurrent();
  }

  duration() { return this.elapsedMs + Math.max(0,Math.round(performance.now()-this.startedAt)); }

  persist(rating) {
    if (this.saved || !this.deckId || !this.items.length) return Promise.resolve();
    const {diffHtml, ...checked} = this.checked || {};
    const p = {deckId:this.deckId,drillType:this.drillType,roundId:this.roundId,order:this.items.map(c=>c.id),
      currentIndex:this.drillType === 'mock' ? this.mockFocusIdx : this.index, conjIndex:this.conjIndex,
      completedCardIds:this.entries.map(i=>i.cardId),missedCardIds:this.entries.filter(i=>i.status !== 'perfect').map(i=>i.cardId),
      entries:[...this.entries],checked:this.checked ? checked : null, hintLevel:this.hintLevel,draft:this.draft,
      mockOffset:this.mockOffset,
      mockIds:this.drillType === 'mock' ? this.mockItems.map(c=>c.id) : [],
      mockAnswers:this.drillType === 'mock' ? [...this.mockAnswers] : [],
      forms:this.forms,restore:this.restore,durationMs:this.duration(),updatedAt:Date.now(),finished:this.isFinished()};
    this.progress[this.drillType] = p;
    const write = this.writes.then(()=>rpc('saveDictationProgress',rating ? {...p,rating} : p));
    this.writes = write.catch(err=>showToast('听写进度保存失败 · ' + err.message,'error'));
    return write;
  }

  flush() { return Promise.all([this.writes, this.savingGrade, this.archiving]); }

  isFinished() {
    return this.entries.length > 0 && (this.drillType === 'mock' ? this.entries.length === this.mockItems.length
      : this.leftFinalCheck);
  }

  archive(progressWrite = this.writes) {
    if (this.saved || !this.entries.length) return;
    if (this.archiving) return this.archiving;
    const items = this.entries.map(item => ({...item}));
    const score = Math.round(items.reduce((n,i) => n + (i.status === 'perfect' ? 1 : i.status === 'kana_only' ? 0.6 : 0),0)*100/items.length);
    const payload = {id:this.roundId, deckId:this.deckId, drillType:this.drillType,
      kind:this.drillType === 'mock' ? 'mock' : 'dictation', durationMs:this.duration(), score, items};
    const previousProgress = this.restore;
    this.archiving = progressWrite.then(() => rpc('saveStudySession', payload)).then(({session}) => {
      if (this.roundId !== payload.id) return;
      this.saved = session;
      this.progress[payload.drillType] = previousProgress;
      if (iosShell && !this.container.classList.contains('hidden-pane')) this.onArchive(session);
    }).catch(err => showToast('存档失败 · ' + err.message,'error')).finally(() => {
      this.archiving = null;
      if (this.roundId === payload.id) this.render();
    });
    this.render();
    return this.archiving;
  }

  async restart() {
    if (this.savingGrade || this.archiving) return;
    await this.flush();
    await rpc('resetDictationProgress',{deckId:this.deckId,drillType:this.drillType});
    delete this.progress[this.drillType];
    this.applyDrillFilter();
  }

  startMockQuiz(subset) {
    if (this.archiving || !this.saved) return;
    this.roundId = roundId();
    this.saved = null;
    this.entries = [];
    this.elapsedMs = 0;
    this.startedAt = performance.now();
    this.resume = false;
    this.mockItems = subset.slice(0,10);
    this.mockAnswers = this.mockItems.map(()=>'');
    this.mockFocusIdx = 0;
    this.mockResults = null;
    this.persist();
    this.render();
  }

  async gradeMockQuiz() {
    if (this.savingGrade || this.archiving || this.mockResults || !this.mockItems.length) return;
    try {
      const results = this.mockItems.map((card, i) => {
        const typed = (this.mockAnswers[i] || '').trim();
        if (!typed) return { card, typed: '', status: 'miss', expected: card.word, diffHtml: '<span class="diff-miss">未填</span>' };
        const { status, expected } = this.evaluateInput(typed, card);
        return {
          card,
          typed,
          status,
          expected,
          diffHtml: this.buildCharDiff(typed.normalize('NFKC'), expected),
        };
      });
      this.entries = results.map(r=>practiceItem(r.card,r.status,r.typed));
      this.mockResults = results;
      this.savingGrade = this.archive(this.persist());
      await this.savingGrade;
    } finally {
      this.savingGrade = null;
    }
  }

  async triggerWordAudio() {
    const card = this.currentCard;
    if (!card) return;
    await playCardAudio(card);
  }

  async triggerSentenceAudio(card = this.currentCard) {
    const ex0 = this.getCardRegularExamples(card)[0];
    if (!ex0) {
      showToast('当前词条暂无例句音频', 'info', 1200);
      return;
    }
    await playExampleAudio(ex0);
  }

  syncPlayback() {
    const example = this.getCardRegularExamples(this.currentCard)[0];
    this.container.querySelector('#dict-res-ex')?.classList.toggle('is-playing-ex', !!window.KotobaSetup?.isPlaying(example));
    this.isPlaying = !!window.KotobaSetup?.isPlaying(this.currentCard);
    this.container.querySelector('#dict-wave-btn, #dock-dict-play')?.classList.toggle('is-playing', this.isPlaying);
  }

  presentCurrent() {
    const card = this.currentCard;
    if (!card || this.container?.classList?.contains('hidden-pane')) return;
    this.shownAt = performance.now();
    this.imeActive = false;
    this.triggerWordAudio();
    if (!iosShell) setTimeout(() => this.container.querySelector('#dict-input')?.focus(), 30);
  }

  advanceHint() {
    if (this.checked) return;
    const maxLevel = this.drillType === 'conjugation' && this.currentCard?.lang !== 'en' ? 2 : 3;
    if (this.hintLevel < maxLevel) {
      this.hintLevel += 1;
      if (this.alwaysShowMeaning && this.drillType === 'word') {
        if (this.currentCard.lang === 'en' && this.hintLevel === 2) this.hintLevel = 3;
        if (this.currentCard.lang !== 'en' && this.hintLevel === 1) this.hintLevel = 2;
      }
      this.persist();
      if (iosShell) {
        this.container.querySelector('.dict-live-hints').innerHTML = this.renderProgressiveHints(this.currentCard);
        const hint = this.container.querySelector('#dict-hint-btn');
        hint.textContent = `提示 (${this.hintLevel}/${maxLevel})`;
        hint.disabled = this.hintLevel >= maxLevel;
        return;
      }
      const val = this.container.querySelector('#dict-input')?.value || '';
      this.render();
      const input = this.container.querySelector('#dict-input');
      if (input) {
        input.value = val;
        input.focus();
      }
    } else {
      showToast(`已展示全部提示，按 ${modifierLabel}Enter 可直接看答案`, 'info', 1400);
    }
  }

  buildCharDiff(typed, expected) {
    const expChars = Array.from(expected);
    const typChars = Array.from(typed);
    const maxLen = Math.max(expChars.length, typChars.length);
    let html = '';
    for (let i = 0; i < maxLen; i += 1) {
      const t = typChars[i] ?? '';
      const e = expChars[i] ?? '';
      if (t === e) html += `<span class="diff-ok">${escapeHtml(t)}</span>`;
      else if (t) html += `<span class="diff-bad">${escapeHtml(t)}</span>`;
      else html += `<span class="diff-miss">·</span>`;
    }
    return html;
  }

  parseVariants(card) {
    return String(card.variants || '')
      .split(/[,，;；/／・\s]+/)
      .map((s) => s.normalize('NFKC').trim())
      .filter(Boolean);
  }

  cleanBaseWord(word) {
    return String(word || '')
      .normalize('NFKC')
      .replace(/^[〜～]|(\([^)]*\))|（[^）]*）$/g, '')
      .trim();
  }

  evaluateInput(typed, card) {
    if (card.lang === 'en') {
      const form = this.currentTargetConj;
      const expected = form?.kanji || card.word;
      return { expected, status: gradeEnglish(typed, expected, form ? form.alt : card.variants) };
    }
    const normInput = typed.normalize('NFKC').trim();

    if (this.drillType === 'conjugation' && this.currentTargetConj) {
      const target = this.currentTargetConj;
      const expected = String(target.kanji || '').normalize('NFKC').trim();
      const alt = String(target.alt || '').normalize('NFKC').trim();
      const kanaInput = normalizeKanaForCompare(normInput);
      const kanaTarget = normalizeKanaForCompare(target.reading || expected);
      const kanaAlt = alt ? normalizeKanaForCompare(alt) : '';

      if (normInput === expected || (alt && normInput === alt)) {
        return { status: 'perfect', expected };
      }
      if (kanaInput && (kanaInput === kanaTarget || (kanaAlt && kanaInput === kanaAlt))) {
        return { status: hasKanji(expected) ? 'kana_only' : 'perfect', expected };
      }
      return { status: 'miss', expected };
    }

    const normWord = String(card.word || '').normalize('NFKC').trim();
    const cleanWord = this.cleanBaseWord(card.word);
    const variants = this.parseVariants(card);
    const kanaInput = normalizeKanaForCompare(normInput);
    const kanaTarget = normalizeKanaForCompare(card.reading || cleanWord);

    if (normInput === normWord || normInput === cleanWord || variants.includes(normInput)) {
      return { status: 'perfect', expected: cleanWord || normWord };
    }
    if (kanaInput && kanaTarget && kanaInput === kanaTarget) {
      if (!hasKanji(cleanWord || normWord)) {
        return { status: 'perfect', expected: cleanWord || normWord };
      }
      return { status: 'kana_only', expected: cleanWord || normWord };
    }
    return { status: 'miss', expected: cleanWord || normWord };
  }

  async recordGrade(card,rating) {
    this.entries.push({...practiceItem(card,this.checked.status,this.checked.typed), expected:this.checked.expected,
      drillType:this.drillType,conjIndex:this.conjIndex});
    const grade = this.syncFsrs ? {cardId:card.id,rating,mode:'dictation',
      durationMs:Math.min(60000, Math.max(300,Math.round(performance.now()-this.shownAt)))} : null;
    this.savingGrade = this.persist(grade).then(async res => {
      if (res?.todayStats) {
        this.completed.unshift({cardId:card.id,word:card.word,rating});
        this.onStatsUpdated?.(res.todayStats,res.decks);
      }
    }).catch(err => {
      this.entries.pop(); this.checked = null;
      showToast('保存作答失败 · ' + err.message,'error');
    }).finally(() => { this.savingGrade = null; this.render(); });
    await this.savingGrade;
  }

  async submitAnswer() {
    const card = this.currentCard;
    if (!card || this.savingGrade) return;
    if (this.checked) {
      this.nextCard();
      return;
    }
    const input = this.container.querySelector('#dict-input');
    const typed = (input?.value || '').trim();
    if (!typed) {
      this.triggerWordAudio();
      return;
    }

    const { status, expected } = this.evaluateInput(typed, card);
    haptic(status === 'miss' ? 'miss' : 'correct');
    this.checked = {
      status,
      typed,
      expected,
      diffHtml: this.buildCharDiff(typed.normalize('NFKC'), expected),
      retypedOk: false,
    };

    playCardAudio(card);
    await this.recordGrade(card, status === 'perfect' ? 3 : status === 'kana_only' ? 2 : 1);
    if (status !== 'perfect') {
      setTimeout(() => this.container.querySelector('#dict-retype-input')?.focus(), 30);
    }
  }

  async revealGiveUp() {
    const card = this.currentCard;
    if (!card || this.checked) return;
    const expected = this.drillType === 'conjugation' && this.currentTargetConj
      ? this.currentTargetConj.kanji
      : card.word;
    haptic('miss');
    this.checked = {
      status: 'miss',
      typed: '',
      expected,
      diffHtml: '<span class="diff-miss">已直接查看答案</span>',
      retypedOk: false,
    };
    playCardAudio(card);
    await this.recordGrade(card, 1);
    setTimeout(() => this.container.querySelector('#dict-retype-input')?.focus(), 30);
  }

  checkRetype() {
    const card = this.currentCard;
    const input = this.container.querySelector('#dict-retype-input');
    if (!card || !input || !this.checked) return;
    const typed = input.value.trim();
    if (!typed) {
      input.focus();
      return;
    }
    const { status } = this.evaluateInput(typed, card);
    if (status === 'perfect') {
      this.checked.retypedOk = true;
      showToast(`已准确打出「${this.checked.expected}」`, 'success', 1000);
      this.nextCard();
    } else {
      input.classList.add('shake');
      setTimeout(() => input.classList.remove('shake'), 320);
      showToast(`请复写：${this.checked.expected}`, 'warn', 1400);
    }
  }

  nextCard() {
    if (this.savingGrade) return;
    stopAudio();
    if (this.index + 1 < this.items.length) {
      this.index += 1;
      this.draft = '';
      this.conjIndex = this.forms[this.currentCard?.id] ?? this.pickNextConjIndex(this.currentCard);
      this.hintLevel = 0;
      this.checked = null;
      this.persist();
      this.render();
      this.presentCurrent();
    } else {
      if (this.saved) this.onArchive(this.saved);
      else if (!this.archiving) {
        this.leftFinalCheck = true;
        this.archive(this.persist());
      }
    }
  }

  handleKeydown(e) {
    if (isImeComposing(e)) return false;
    const replay = isReplayKey(e);
    if (this.drillType === 'mock') {
      if (replay && !this.mockResults) {
        e.preventDefault();
        const item = this.mockItems[this.mockFocusIdx];
        if (item && e.shiftKey) this.triggerSentenceAudio(item);
        else if (item) playCardAudio(item);
        return true;
      }
      if (commandKey(e) && e.key === 'Enter' && !this.mockResults) {
        e.preventDefault();
        this.gradeMockQuiz();
        return true;
      }
      return false;
    }
    const card = this.currentCard;
    if (!card) return false;

    if (replay) {
      e.preventDefault();
      if (e.shiftKey) this.triggerSentenceAudio();
      else this.triggerWordAudio();
      return true;
    }
    const h = e.key.toLowerCase() === 'h';
    if (!this.checked && !e.shiftKey && ((commandKey(e) && !e.altKey && (e.key === '/' || h)) ||
        (e.altKey && !e.metaKey && !e.ctrlKey && (h || e.code === 'KeyH')))) {
      e.preventDefault();
      this.advanceHint();
      return true;
    }
    if (commandKey(e) && e.key === 'Enter' && !this.checked) {
      e.preventDefault();
      this.revealGiveUp();
      return true;
    }

    const tag = document.activeElement?.tagName;
    if (this.checked && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.nextCard();
        return true;
      }
      if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        this.aiDrawer?.openForCard(card);
        return true;
      }
    }
    return false;
  }

  renderMoraRhythm(readingText) {
    const morae = splitMorae(readingText);
    if (!morae.length) return '';
    const dots = morae.map(() => '<span class="mora-dot"></span>').join('');
    return `
      <div class="mora-rhythm" title="共 ${morae.length} 拍（モーラ）">
        <span class="mora-dots">${dots}</span>
        <span class="mora-count">${morae.length} 拍</span>
      </div>
    `;
  }

  renderProgressiveHints(card) {
    if (card.lang === 'en') {
      const target = this.currentTargetConj?.kanji || card.word;
      const skeleton = target.split(/\s+/).map(w => Array.from(w).map((c,i) => i === 0 || i === w.length - 1 ? c : '_').join(' ')).join('　');
      return `<div class="hint-stack">${this.hintLevel >= 1 ? `<div class="hint-line hint-skeleton">${escapeHtml(skeleton)}</div>` : ''}
        ${this.drillType !== 'conjugation' && (this.hintLevel >= 2 || this.alwaysShowMeaning) ? `<div class="hint-line hint-meaning">${escapeHtml(card.pos)} · ${escapeHtml(card.meaning)}</div>` : ''}
        ${this.hintLevel >= 3 ? `<div class="hint-line">${escapeHtml(target[0])} … ${escapeHtml(target.at(-1))} ${phonetics(card)}</div>` : ''}</div>`;
    }
    if (this.drillType === 'conjugation') {
      const target = this.currentTargetConj;
      const blocks = [];
      if (this.hintLevel >= 1 && card.reading) {
        blocks.push(`
          <div class="hint-line">
            <span class="tag-subtle">原形读音</span>
            <span>${escapeHtml(card.reading)}</span>
            ${card.note ? `<span class="muted-hint">· ${escapeHtml(card.note)}</span>` : ''}
          </div>
        `);
      }
      if (this.hintLevel >= 2 && target?.reading) {
        blocks.push(`
          <div class="hint-line hint-reading">
            <span class="tag-accent">变形假名提示</span>
            <strong>${escapeHtml(target.reading)}</strong>
          </div>
        `);
      }
      return blocks.length ? `<div class="hint-stack">${blocks.join('')}</div>` : '';
    }

    const ex0 = this.getCardRegularExamples(card)[0];
    const blocks = [];
    if (this.hintLevel === 1 && !this.alwaysShowMeaning) blocks.push(`<div class="hint-line">${splitMorae(card.reading || card.word).map(()=>'●').join(' · ')}</div>`);
    if (this.hintLevel >= 2 || this.alwaysShowMeaning) {
      blocks.push(`
        <div class="hint-line hint-meaning">
          ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
          <span>${escapeHtml(card.meaning)}</span>
        </div>
      `);
    }
    if (this.alwaysShowMeaning && this.hintLevel >= 2 && card.reading) {
      const morae = splitMorae(card.reading);
      blocks.push(`<div class="hint-line hint-skeleton">${escapeHtml(morae.map((m,i) => i ? '＿' : m).join(' '))}</div>`);
    }
    if (this.hintLevel >= 3 && ex0?.kanji) {
      blocks.push(`
        <div class="hint-line hint-cloze">
          ${maskTargetInSentence(renderFurigana(ex0.furigana || ex0.kanji, { hideRt: true }), card.word, card.reading)}
          ${ex0.meaning ? `<span class="hint-cloze-zh">${escapeHtml(ex0.meaning)}</span>` : ''}
        </div>
      `);
    }
    if (this.hintLevel >= 3 && card.reading && !this.alwaysShowMeaning) {
      blocks.push(`
        <div class="hint-line hint-reading">
          <span class="tag-accent">假名提示</span>
          <strong>${escapeHtml(card.reading[0])}</strong>
        </div>
      `);
    }
    if (!blocks.length) return '';
    return `<div class="hint-stack">${blocks.join('')}</div>`;
  }

  renderMockQuizCard() {
    if (!this.mockItems.length) {
      return `
        <div class="study-done-card">
          <h3>当前范围内暂无可测验词条</h3>
          <p class="muted-hint">切换词书即可开始 10 词连播听写模拟考。</p>
        </div>
      `;
    }

    if (this.mockResults) {
      const total = this.mockResults.length;
      const perfect = this.mockResults.filter((r) => r.status === 'perfect').length;
      const kanaOnly = this.mockResults.filter((r) => r.status === 'kana_only').length;
      const misses = this.mockResults.filter((r) => r.status !== 'perfect');
      const score = Math.round(((perfect + kanaOnly * 0.6) / total) * 100);
      return `
        <article class="dictation-stage-card mock-quiz-card">
          <h1 class="document-title">听写成绩</h1>
          <section class="mock-score-head bento">
            <div class="score-summary">
              <div class="mock-score-num">${score} <small>/ 100</small></div>
              <div class="row-gap-sm wrap-row">
                ${misses.length ? `<button class="btn btn-secondary btn-sm" id="mock-retry-miss" ${this.saved ? '' : 'disabled'}>只重测错题 (${misses.length})</button>` : ''}
                <button class="btn btn-primary btn-sm" id="mock-next-set" ${this.saved ? '' : 'disabled'}>再来 10 词 →</button>
                ${!this.saved && !this.archiving ? '<button class="btn btn-secondary" id="mock-save-retry">重新存档</button>' : ''}
              </div>
            </div>
            <div class="score-tiles">
              <div><span>完全命中</span><strong>${perfect}</strong></div>
              <div><span>读音对</span><strong>${kanaOnly}</strong></div>
              <div><span>需强化</span><strong>${total - perfect - kanaOnly}</strong></div>
            </div>
          </section>
          <h2 class="section-label">逐题核对 · ${total} 题</h2>
          <div class="mock-result-list">
            ${this.mockResults.map((r, i) => `
              <div class="mock-res-row mock-st-${r.status}">
                <span class="mock-num">${i + 1}</span>
                <button class="apple-ghost-icon mock-play-btn" data-midx="${i}" title="听原声">${ICON_SPEAKER}</button>
                <div class="mock-res-ans">
                  <strong>${escapeHtml(r.card.word)}</strong>
                  <span class="muted-hint">${escapeHtml(r.card.reading)} ${escapeHtml(r.card.pitch || '')}</span>
                  <span class="mock-res-zh">${escapeHtml(r.card.meaning)}</span>
                </div>
                <div class="mock-res-yours">
                  ${r.status === 'perfect'
                    ? `<span class="diff-ok">✓ ${escapeHtml(r.typed)}</span>`
                    : r.status === 'kana_only'
                      ? `<span class="kana-soft-echo">◐ ${escapeHtml(r.typed)}</span>`
                      : `<span>${r.diffHtml}</span>`}
                </div>
              </div>
            `).join('')}
          </div>
        </article>
      `;
    }

    return `
      <article class="dictation-stage-card mock-quiz-card">
        <div class="exam-heading"><div>
          <h1 class="document-title">听写模拟考</h1>
          <p class="muted-hint">共 ${this.mockItems.length} 题 · ${iosShell ? '轻点扬声器可重听' : `按 Enter 切换下一题，${dictationKeys.word} 重听`}</p>
        </div><button class="btn btn-primary" id="mock-grade-btn">交卷判分 <kbd>${formatShortcut('⌘↵')}</kbd></button></div>
        <div class="mock-sheet-grid">
          ${this.mockItems.map((c, i) => `
            <div class="mock-sheet-row ${this.mockFocusIdx === i ? 'is-active' : ''}" data-mrow="${i}">
              <span class="mock-num">${i + 1}</span>
              <button class="apple-ghost-icon mock-play-btn" data-midx="${i}" title="播放第 ${i + 1} 题原声 (${dictationKeys.word})">${ICON_SPEAKER}</button>
              ${c.lang === 'en' ? lengthHint(c) : this.renderMoraRhythm(c.reading || c.word)}
              <input aria-label="第 ${i + 1} 题答案" class="mock-input" data-midx="${i}" type="text" value="${escapeHtml(this.mockAnswers[i] || '')}"
                placeholder="${this.alwaysShowMeaning ? escapeHtml(c.meaning) : c.lang === 'en' ? '输入听到的英语' : '输入听到的日语'}"
                autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" enterkeyhint="done" lang="${c.lang}" />
            </div>
          `).join('')}
        </div>
        <div class="dict-bottom-guide">
          <button class="btn btn-ghost btn-sm" id="mock-replay-cur">重听第 ${this.mockFocusIdx + 1} 题 <kbd>${dictationKeys.word}</kbd></button>

        </div>
      </article>
    `;
  }

  render() {
    const card = this.currentCard;
    const ex0 = this.getCardRegularExamples(card)[0];
    const targetConj = this.currentTargetConj;
    const conjugations = this.getCardConjugations(card);
    const isConjMode = this.drillType === 'conjugation';
    const maxHint = isConjMode && card?.lang !== 'en' ? 2 : 3;

    const content = `
        <div class="mode-seg" data-toolbar="modes" aria-label="听写模式">
          ${[['word','原形听写'], ['conjugation',iosShell || this.allFetched[0]?.lang === 'en' ? '词形变化' : '变形听写'], ['mock','10词模拟考']].map(([id, label]) =>
            `<button class="seg-btn ${this.drillType === id ? 'active' : ''}" aria-pressed="${this.drillType === id}" data-drill="${id}">${label}</button>`).join('')}
        </div>
        ${iosShell && this.saved ? (this.drillType === 'mock' ? '<button class="book-primary" id="dict-record">查看本轮存档</button>' : '') :
          this.saved ? `<div class="resume-line"><strong>✓ 本轮学习已存档</strong><button id="dict-record">查看存档</button><button id="dict-reset">重新开始</button></div>` :
          this.resume ? `<div class="resume-line"><span>已续接上次进度 · 第 ${this.drillType==='mock'?this.mockFocusIdx+1:this.index+1} / ${this.drillType==='mock'?this.mockItems.length:this.items.length} 题</span>${iosShell ? '' : '<button id="dict-reset">重新开始</button>'}</div>` : ''}
        ${card && (iosShell || (this.drillType === 'mock' ? this.mockItems.length : this.checked)) ? `<div class="action-group" data-toolbar="actions">
          ${iosShell && this.drillType === 'mock' ? `<button id="dict-toolbar-play" title="重听当前词">${ICON_SPEAKER}</button>` : ''}
          ${(this.drillType === 'mock' ? this.mockItems.length : this.checked) ? `<button id="dict-toolbar-ai" title="AI 助教">${icon('tutor')}<span>AI 助教</span></button>` : ''}
        </div>` : ''}
        ${iosShell || !this.mockResults || this.drillType !== 'mock' ? `<div class="stage-meta-bar">
          <span class="section-label">${this.drillType === 'mock' ? '' : `第 ${this.items.length ? this.index + 1 : 0} / ${this.items.length} 题`}</span>
          ${iosShell ? '<details class="dict-options"><summary>选项</summary>' : '<div class="row-gap-sm">'}
            ${!isConjMode ? `
              <label class="toggle-inline" title="默认显示中文释义，方便区分同音词">
                <input type="checkbox" id="dict-always-meaning" ${this.alwaysShowMeaning ? 'checked' : ''} />
                <span>释义消歧</span>
              </label>
            ` : ''}
            ${this.drillType !== 'mock' ? `
              <label class="toggle-inline" title="将听写结果同步写入 FSRS 记忆调度">
                <input type="checkbox" id="dict-sync-fsrs" ${this.syncFsrs ? 'checked' : ''} />
                <span>同步 FSRS</span>
              </label>
            ` : ''}
            ${iosShell ? '<button type="button" id="dict-reset">重新开始</button></details>' : '</div>'}
        </div>` : ''}

        <div class="study-stage-center">
          ${this.drillType === 'mock' ? this.renderMockQuizCard() : this.saved ?
            `<article class="dictation-stage-card"><h1 class="document-title">本轮学习已存档</h1>${summaryMarkup(this.saved)}
              ${iosShell ? '<button class="book-primary" id="dict-summary-actions">查看本轮存档</button>' : '<button class="btn" id="dict-summary-actions">复习与返回词书首页</button>'}</article>` : !card ? `
            <div class="study-done-card">
              <h3>${isConjMode ? '当前词书暂未收录可变形词条' : '当前范围内暂无可听写词条'}</h3>
              <p class="muted-hint">${isConjMode ? '请选择包含词形变化的词书。' : '可以先在「刷词」学几个高频词，或切换词书开始听写。'}</p>
              <div class="done-actions">
                <button class="btn btn-primary" id="dict-go-study">前往高速刷词 <kbd>${modifierLabel}1</kbd></button>
              </div>
            </div>
          ` : `
            <article class="dictation-stage-card ${this.checked ? 'is-checked' : ''}">
              ${this.checked ? '<h1 class="document-title">听写核对</h1>' : ''}
              ${!this.checked ? `
                <div class="dict-listen-center">
                  ${isConjMode && targetConj ? `
                    <div class="conj-prompt-hero">
                      <div class="conj-base-row">
                        <span class="conj-base-word">${escapeHtml(card.word)}</span>
                        ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
                        <span class="muted-hint">${escapeHtml(card.meaning)}</span>
                      </div>
                      <div class="conj-target-banner">
                        <span>${card.lang === "en" ? "请输入词形" : "请用日语输入法打出"}</span>
                        <strong class="conj-target-label" role="heading" aria-level="1">「${escapeHtml(targetConj.label)}」</strong>
                        <button class="btn-link" id="dict-reroll-conj" title="切换该词的另一种变形">换一变形</button>
                      </div>
                    </div>
                  ` : ''}

                  <div class="wave-row">
                    <button class="wave-audio-btn ${this.isPlaying ? 'is-playing' : ''}" id="dict-wave-btn" title="重听单词原声 (${dictationKeys.word})">
                      ${ICON_SPEAKER}
                      <span class="wave-bars"><i></i><i></i><i></i><i></i></span>
                      <span>${isConjMode ? '听原形发音' : '重听原声'}</span>
                      <kbd>${dictationKeys.word}</kbd>
                    </button>
                    ${!isConjMode && ex0 ? `
                      <button class="ghost-action-btn" id="dict-sent-btn" title="听例句语境 (${dictationKeys.sentence})">
                        <span>▶ 听例句</span>
                        <kbd>${dictationKeys.sentence}</kbd>
                      </button>
                    ` : ''}
                  </div>

                  ${card.lang === 'en' ? lengthHint(card) : this.renderMoraRhythm(isConjMode && targetConj ? targetConj.reading : (card.reading || card.word))}
                  <div class="dict-live-hints">${this.renderProgressiveHints(card)}</div>

                  <div class="ime-typing-zone">
                    <input id="dict-input" class="ime-underline-input" type="text" value="${escapeHtml(this.draft)}"
                      placeholder="${isConjMode && targetConj ? `输入「${escapeHtml(card.word)}」的${escapeHtml(targetConj.label)}…` : card.lang === 'en' ? '输入听到的英语单词或短语…' : '用日语输入法输入听到的单词…'}"
                      autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" enterkeyhint="done" lang="${card.lang}" />
                    <div class="ime-status-row">
                      <span class="ime-indicator" id="dict-ime-indicator">${iosShell ? (card.lang === 'en' ? '英语拼写' : '日语输入') : card.lang === "en" ? "按 Enter 核对拼写" : "按 Enter 核对 · 组词时按 Enter 确认候选词"}</span>
                    </div>
                  </div>
                </div>

                <div class="dict-bottom-guide">
                  <div class="row-gap-sm">
                    <button class="btn btn-ghost btn-sm" id="dict-hint-btn" ${this.hintLevel >= maxHint ? 'disabled' : ''}>
                      提示 (${this.hintLevel}/${maxHint}) <kbd>${dictationKeys.hint}</kbd>
                    </button>
                    <button class="btn btn-ghost btn-sm" id="dict-giveup-btn">看答案 <kbd>${formatShortcut('⌘↵')}</kbd></button>
                  </div>
                  <button class="btn btn-primary btn-sm" id="dict-submit-btn">核对答案 <kbd>↵</kbd></button>
                </div>
              ` : `
                <div class="dict-review-body">
                  <div class="verdict-banner verdict-${this.checked.status}">
                    <div class="verdict-left">
                      <span class="verdict-title">
                        ${this.checked.status === 'perfect'
                          ? (isConjMode ? `✓ 变形完全正确（${escapeHtml(targetConj?.label || '')}）` : '✓ 完全命中')
                          : this.checked.status === 'kana_only'
                            ? '◐ 读音准确 · 留意汉字写法'
                            : '✕ 拼写有偏差'}
                      </span>
                      ${this.checked.status === 'kana_only'
                        ? `<span class="dict-diff-inline">你的输入：<span class="kana-soft-echo">${escapeHtml(this.checked.typed)}</span></span>`
                        : this.checked.status === 'miss' && this.checked.typed
                          ? `<span class="dict-diff-inline">你的输入：${this.checked.diffHtml}</span>`
                          : ''}
                    </div>

                  </div>

                  <div class="answer-editorial-head">
                    <div class="word-hero-back">
                      ${isConjMode && targetConj
                        ? `${escapeHtml(targetConj.kanji)} <span class="conj-ans-sub">← ${escapeHtml(card.word)}（${escapeHtml(targetConj.label)}）</span>`
                        : (card.furigana?.includes('[') ? renderFurigana(card.furigana) : escapeHtml(card.word))}
                    </div>
                    <div class="back-phonetics">
                      ${phonetics(card)}
                      ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
                      ${card.variants ? `<span class="tag-subtle">${card.lang === "en" ? "拼写变体" : "別表記"}：${escapeHtml(card.variants)}</span>` : ''}
                    </div>
                    <div class="meaning-editorial">${escapeHtml(card.meaning)}</div>
                  </div>

                  ${conjugations.length ? `
                    <div class="conj-section">
                      <div class="conj-head">${card.lang === "en" ? "词形与派生" : "活用变形"}</div>
                      <div class="conj-grid">
                        ${conjugations.map((cf) => `
                          <div class="conj-pill ${targetConj && cf.label === targetConj.label ? 'is-tested' : ''}">
                            <span class="conj-label">${escapeHtml(cf.label || '')}</span>
                            <strong class="conj-form">${escapeHtml(cf.kanji)}</strong>
                          </div>
                        `).join('')}
                      </div>
                    </div>
                  ` : ''}

                  ${ex0 ? `
                    <div class="example-item" id="dict-res-ex">
                      <div class="example-jp">
                        ${exampleIndicator}
                        <span>${exampleText(card, ex0)}</span>
                      </div>
                      ${ex0.meaning ? `<div class="example-zh">${escapeHtml(ex0.meaning)}</div>` : ''}
                    </div>
                  ` : ''}

                  <div class="dict-post-footer">
                    ${this.checked.status !== 'perfect' ? `
                      <input id="dict-retype-input" class="retype-inline-input" type="text"
                        placeholder="再写一遍「${escapeHtml(this.checked.expected)}」"
                        autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" enterkeyhint="done" lang="${card.lang}" />
                    ` : `<span class="muted-hint">输入准确流畅，继续保持节奏</span>`}
                    <button class="btn btn-primary" id="dict-next-btn">${this.index === this.items.length-1 ? '查看本轮存档' : '下一词'} <kbd>↵</kbd></button>
                  </div>
                </div>
              `}
            </article>
          `}
        </div>
    `;
    let shell = this.container.querySelector('.dictation-shell');
    if (!shell) {
      shell = document.createElement('div');
      shell.className = 'study-shell dictation-shell';
      this.container.replaceChildren(shell);
    }
    for (const child of [...shell.children]) {
      if (iosShell || !child.matches('.study-dock')) child.remove();
    }
    shell.insertAdjacentHTML('afterbegin', content);

    if (iosShell) this.mountPhoneDock();
    else this.mountDesktopDock();
    this.syncPlayback();
    this.bindEvents();
    publishToolbar(this.container);
  }

  mountDesktopDock() {
    const shell = this.container.querySelector('.dictation-shell');
    const mock = this.drillType === 'mock';
    const card = mock ? this.mockItems[this.mockFocusIdx] : this.currentCard;
    if (!card || (!mock && this.saved)) {
      shell.querySelector('.study-dock')?.remove();
      return;
    }
    const word = `<button class="dock-icon-btn" id="dock-dict-play" title="重听单词 ${dictationKeys.word}">${icon('play')}</button>`;
    const sentence = `<button class="dock-icon-btn" id="dock-dict-sent" title="播放例句 ${dictationKeys.sentence}">${ICON_SPEAKER}</button>`;
    if (!shell.querySelector('.study-dock')) {
      shell.insertAdjacentHTML('beforeend', floatingDock(word + sentence, '', queueControl(modifierLabel)));
    }
    const dock = shell.querySelector('.liquid-dock');
    const [left, right] = dock.querySelectorAll('.dock-side');
    const center = dock.querySelector('.dock-center');
    center.replaceChildren();
    for (const old of dock.querySelectorAll('.dock-text-btn')) old.remove();
    // Move the form's actual controls so grading, IME and archive retries share their bindings.
    for (const [id, slot, cls] of [
      ['dict-hint-btn', left, 'dock-text-btn'], ['dict-giveup-btn', right, 'dock-text-btn'],
      ['dict-retype-input', center], ['dict-submit-btn', center, 'dock-cta'], ['dict-next-btn', center, 'dock-cta'],
      ['mock-grade-btn', center, 'dock-cta'], ['mock-retry-miss', center, 'dock-text-btn'],
      ['mock-next-set', center, 'dock-cta'], ['mock-save-retry', center, 'dock-text-btn'],
    ]) {
      const control = shell.querySelector('#' + id);
      if (!control) continue;
      if (cls) control.className = cls;
      if (slot === right) slot.prepend(control);
      else slot.append(control);
    }
    shell.querySelectorAll('.wave-row, .dict-bottom-guide, .dict-post-footer').forEach(el => el.remove());
    const current = () => mock ? this.mockItems[this.mockFocusIdx] : this.currentCard;
    dock.querySelector('#dock-dict-play').onclick = () => playCardAudio(current());
    const playSentence = dock.querySelector('#dock-dict-sent');
    playSentence.disabled = !this.getCardRegularExamples(card).length;
    playSentence.onclick = () => this.triggerSentenceAudio(current());
  }

  mountPhoneDock() {
    const shell = this.container.querySelector('.dictation-shell');
    const guide = shell.querySelector('.dict-bottom-guide');
    const next = shell.querySelector('#dict-next-btn');
    if (!guide && !next) return;
    const dock = guide || document.createElement('div');
    dock.classList.add('dict-phone-dock');
    if (this.drillType === 'mock') {
      const grade = shell.querySelector('#mock-grade-btn');
      if (grade) dock.append(grade);
    } else {
      const replay = document.createElement('button');
      replay.className = 'btn btn-ghost dict-dock-replay';
      replay.innerHTML = `${ICON_SPEAKER} 重听`;
      replay.onclick = () => this.triggerWordAudio();
      dock.prepend(replay);
      if (next) {
        if (shell.querySelector('#dict-retype-input')) {
          const check = document.createElement('button');
          check.className = 'btn btn-ghost';
          check.textContent = '核对复写';
          check.onclick = () => this.checkRetype();
          dock.append(check);
        }
        dock.append(next);
      }
    }
    // Retain the input and its IME selection when using the accessory with the keyboard up.
    dock.addEventListener('mousedown', event => { if (shell.contains(document.activeElement)) event.preventDefault(); });
    shell.append(dock);
  }

  bindEvents() {
    this.container.querySelector('#dict-summary-actions')?.addEventListener('click',()=>this.onArchive(this.saved));
    this.container.querySelector('#dict-reset')?.addEventListener('click',()=>this.restart());
    this.container.querySelector('#dict-record')?.addEventListener('click',()=>this.onArchive(this.saved));
    this.container.querySelectorAll('.seg-btn[data-drill]').forEach((b) => {
      b.addEventListener('click', () => {
        if (this.drillType === b.dataset.drill || this.savingGrade || this.archiving) return;
        this.drillType = b.dataset.drill;
        this.applyDrillFilter();
        if (!this.saved && !this.isFinished()) this.persist();
      });
    });
    this.container.querySelector('#dict-toolbar-play')?.addEventListener('click', () => {
      if (this.drillType === 'mock') playCardAudio(this.mockItems[this.mockFocusIdx]);
      else this.triggerWordAudio();
    });
    this.container.querySelector('#dict-toolbar-ai')?.addEventListener('click', e => {
      const card = this.drillType === 'mock' ? this.mockItems[this.mockFocusIdx] : this.currentCard;
      if (card) this.aiDrawer.openForCard(card, e.currentTarget);
    });
    this.container.querySelector('#dict-always-meaning')?.addEventListener('change', e => {
      this.savePreference('dictationAlwaysMeaning', e.target.checked);
    });
    this.container.querySelector('#dict-sync-fsrs')?.addEventListener('change', e => {
      this.savePreference('dictationSyncFsrs', e.target.checked);
    });
    this.container.querySelector('#dict-go-study')?.addEventListener('click', () => this.onGoStudy?.());

    if (this.drillType === 'mock') {
      this.container.querySelectorAll('.mock-play-btn[data-midx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.midx);
          this.mockFocusIdx = idx;
          if (this.mockItems[idx]) playCardAudio(this.mockItems[idx]);
          this.container.querySelector(`.mock-input[data-midx="${idx}"]`)?.focus();
        });
      });
      this.container.querySelectorAll('.mock-input[data-midx]').forEach((inp) => {
        const idx = Number(inp.dataset.midx);
        inp.addEventListener('focus', () => {
          this.mockFocusIdx = idx;
          const sentence = this.container.querySelector('#dock-dict-sent');
          if (sentence) sentence.disabled = !this.getCardRegularExamples(this.mockItems[idx]).length;
          this.container.querySelectorAll('.mock-sheet-row').forEach((r, ri) => r.classList.toggle('is-active', ri === idx));
          this.persist();
          this.container.dispatchEvent(new Event('queue-focus', { bubbles: true }));
          const curBtn = this.container.querySelector('#mock-replay-cur');
          if (curBtn) curBtn.innerHTML = `重听第 ${idx + 1} 题 <kbd>${dictationKeys.word}</kbd>`;
        });
        inp.addEventListener('input', () => {
          this.mockFocusIdx = idx;
          this.mockAnswers[idx] = inp.value;
          this.persist();
        });
        inp.addEventListener('keydown', (e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' && !commandKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            if (idx + 1 < this.mockItems.length) {
              const nextIdx = idx + 1;
              this.mockFocusIdx = nextIdx;
              const nextInp = this.container.querySelector(`.mock-input[data-midx="${nextIdx}"]`);
              nextInp?.focus();
              if (this.mockItems[nextIdx]) playCardAudio(this.mockItems[nextIdx]);
            } else {
              this.gradeMockQuiz();
            }
          }
        });
      });
      this.container.querySelector('#mock-replay-cur')?.addEventListener('click', () => {
        if (this.mockItems[this.mockFocusIdx]) playCardAudio(this.mockItems[this.mockFocusIdx]);
        this.container.querySelector(`.mock-input[data-midx="${this.mockFocusIdx}"]`)?.focus();
      });
      this.container.querySelector('#mock-grade-btn')?.addEventListener('click', () => this.gradeMockQuiz());
      this.container.querySelector('#mock-retry-miss')?.addEventListener('click', () => {
        const missedCards = (this.mockResults || []).filter((r) => r.status !== 'perfect').map((r) => r.card);
        if (missedCards.length) this.startMockQuiz(missedCards);
      });
      this.container.querySelector('#mock-save-retry')?.addEventListener('click', () => this.archive(this.persist()));
      this.container.querySelector('#mock-next-set')?.addEventListener('click', () => {
        if (!this.saved || this.archiving || !this.items.length) return;
        this.mockOffset = (this.mockOffset + 10) % Math.max(1, this.items.length);
        const batch = Array.from({length: Math.min(10, this.items.length)},
          (_, i) => this.items[(this.mockOffset + i) % this.items.length]);
        this.startMockQuiz(batch);
      });
      return;
    }

    const card = this.currentCard;
    if (!card) return;

    this.container.querySelector('#dict-reroll-conj')?.addEventListener('click', () => {
      this.conjIndex += 1;
      this.hintLevel = 0;
      this.persist();
      this.render();
      setTimeout(() => this.container.querySelector('#dict-input')?.focus(), 20);
    });
    this.container.querySelector('#dict-wave-btn')?.addEventListener('click', () => {
      this.triggerWordAudio();
      this.container.querySelector('#dict-input')?.focus();
    });
    this.container.querySelector('#dict-sent-btn')?.addEventListener('click', () => {
      this.triggerSentenceAudio();
      this.container.querySelector('#dict-input')?.focus();
    });
    this.container.querySelector('#dict-hint-btn')?.addEventListener('click', () => this.advanceHint());
    this.container.querySelector('#dict-giveup-btn')?.addEventListener('click', () => this.revealGiveUp());
    this.container.querySelector('#dict-submit-btn')?.addEventListener('click', () => this.submitAnswer());

    const input = this.container.querySelector('#dict-input');
    const ind = this.container.querySelector('#dict-ime-indicator');
    if (input) {
      input.addEventListener('input',()=>{this.draft = input.value; this.persist();});
      input.addEventListener('compositionstart', () => {
        this.imeActive = true;
        if (ind) {
          ind.textContent = iosShell ? '选词中…' : '日语输入法选词中…（按 Enter 确认候选词）';
          ind.classList.add('is-composing');
        }
      });
      input.addEventListener('compositionend', () => {
        this.imeActive = false;
        if (ind) {
          ind.textContent = iosShell ? '点「核对答案」检查拼写' : '支持系统日语输入法 · 按 Enter 核对答案';
          ind.classList.remove('is-composing');
        }
      });
      input.addEventListener('keydown', (e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Enter' && !commandKey(e)) {
          e.preventDefault();
          e.stopPropagation();
          this.submitAnswer();
        }
      });
    }

    this.container.querySelector('#dict-res-ex')?.addEventListener('click', () => this.triggerSentenceAudio());
    this.container.querySelector('#dict-next-btn')?.addEventListener('click', () => this.nextCard());

    const retype = this.container.querySelector('#dict-retype-input');
    if (retype) {
      retype.addEventListener('keydown', (e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this.checkRetype();
        }
      });
    }
  }
}
