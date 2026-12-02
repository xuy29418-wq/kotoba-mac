import { phoneSpring, releaseTracker } from './phone.js';
import { practiceItem, roundId } from './sessions.js';
import { phonetics, lengthHint, gradeEnglish, exampleText } from './language.js';
// ⌘1 High-Speed FSRS-5 Study Stage — Editorial clarity, guided flow, and inline IME dictation mode.

import { icon, publishToolbar, floatingDock, exampleIndicator, queueControl, prefersReducedMotion } from './chrome.js';
import { modifierLabel, dictationKeys, isReplayKey, rpc, iosShell, haptic, isImeComposing, stopAudio, playCardAudio, playExampleAudio, showToast } from './bridge.js';
import {
  ICON_SPEAKER,
  escapeHtml,
  renderFurigana,
  renderPitchDiagram,
  splitMorae,
  normalizeKanaForCompare,
  extractClozeTarget,
} from './japanese.js';

export const MODES = [
  { id: 'meaning', label: '看词记义' },
  { id: 'choice', label: '四选一速测' },
  { id: 'listening', label: '听音辨词' },
  { id: 'cloze', label: '语境练习' },
];

function bindCardSwipe(stage, rate) {
  const card = stage.querySelector('.flashcard');
  let origin, dragging = false, committing = false, suppressClick = false;
  const spring = phoneSpring({x:0,opacity:1}, ({x,opacity}) => {
    if (prefersReducedMotion()) return;
    card.style.transform = `translate3d(${x}px,0,0) rotate(${x/30}deg)`;
    card.style.opacity = opacity;
  });
  function settled() {
    card.classList.remove('is-dragging','swipe-settling');
    card.style.removeProperty('transform');
    card.style.removeProperty('opacity');
  }
  function release() {
    if (dragging) card.classList.replace('is-dragging','swipe-settling');
    origin = null;
    dragging = false;
    delete stage.dataset.swipe;
  }
  stage.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.pointerType !== 'touch' || committing || event.clientX < 36 ||
        event.target.closest('button,a,input,textarea,select,[contenteditable=true]')) return;
    suppressClick = false;
    origin = {x:event.clientX,y:event.clientY,id:event.pointerId,
      speed:releaseTracker(event.clientX,event.clientY,event.timeStamp)};
  });
  stage.addEventListener('pointermove', event => {
    if (origin?.id !== event.pointerId) return;
    const dx = event.clientX-origin.x, dy = event.clientY-origin.y;
    origin.speed(event.clientX,event.clientY,event.timeStamp);
    if (!dragging) {
      if (Math.abs(dy)>12 && Math.abs(dx)<=Math.abs(dy)*1.4) return release();
      if (Math.abs(dx)<=16 || Math.abs(dx)<=Math.abs(dy)*1.4) return;
      dragging = true;
      origin.offset = spring.value.x;
      card.classList.add('is-dragging');
      if (event.isTrusted) stage.setPointerCapture(event.pointerId);
    }
    spring.track({x:origin.offset+dx*.45,opacity:1});
    stage.dataset.swipe = dx>72 ? 'good' : dx < -72 ? 'again' : '';
  }, {passive:true});
  stage.addEventListener('pointerup', async event => {
    if (origin?.id !== event.pointerId) return;
    const dx = event.clientX-origin.x;
    const {vx} = origin.speed(event.clientX,event.clientY,event.timeStamp);
    suppressClick = dragging;
    release();
    if (!suppressClick) return;
    if (Math.abs(dx)<=72) return spring.to({x:0,opacity:1},{x:vx*.45},settled);
    committing = true;
    const sign = Math.sign(dx);
    const exit = new Promise(resolve => spring.to({x:sign*stage.clientWidth,opacity:0},{x:vx*.45},resolve));
    try { await rate(sign>0 ? 3 : 1, sign>0 ? 'success' : 'warn', exit); }
    finally {
      committing = false;
      // A rejected storage write keeps this card visible and available for retry.
      spring.track({x:0,opacity:1});
      settled();
    }
  });
  stage.addEventListener('pointercancel', () => {
    const rebound = dragging;
    release();
    if (rebound) spring.to({x:0,opacity:1},{},settled);
  });
  stage.addEventListener('click', event => {
    if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); suppressClick = false; }
  }, true);
}

export class StudyView {
  constructor({ container, getState, savePreference, onStatsUpdated, onCardsChanged, onGoDictation, onSelectDeck, onArchive, aiDrawer }) {
    this.container = container;
    this.getState = getState;
    this.savePreference = savePreference;
    this.onStatsUpdated = onStatsUpdated;
    this.roundItems = [];
    this.onArchive = onArchive;
    this.onSelectDeck = onSelectDeck;
    window.addEventListener('kotoba-playback-change', () => this.syncPlayback());
    this.onGoDictation = onGoDictation;
    this.aiDrawer = aiDrawer;

    this.queue = [];
    this.queueIndex = 0;
    this.completed = [];
    this.requestId = 0;
    this.onCardsChanged = onCardsChanged;
    this.counts = { intraday: 0, due: 0, newAvailable: 0, completedToday: 0 };
    this.revealed = false;
    this.cardShownAt = 0;
    this.extraNew = 0;
    this.cramMode = false;
    this.editingNote = false;
    this.recallResult = null; // { typed, status: 'perfect'|'kana_only'|'miss' }
    this.choiceResult = null; // { correct, picked, answer, kind: 'meaning'|'word' }
    this.clozeStyle = 'select'; // 'select' | 'type'
    this.choiceCache = null; // { key, options }
    this.distractorPool = [];
    this.poolDeckId = null;
    this.poolRequestId = 0;
    this.busyRating = false;
  }

  get mode() {
    const m = this.getState().settings.reviewMode || 'meaning';
    return MODES.some((x) => x.id === m) ? m : 'meaning';
  }

  get currentCard() {
    return this.queue[this.queueIndex] || null;
  }

  clozeDataFor(card) {
    const ex0 = card?.examples?.find(ex => !['関', '変'].includes(ex.type));
    if (!ex0) return { ex0: null, maskedHtml: '', hasBlank: false, removedText: '', removedReading: '' };
    const masked = extractClozeTarget(exampleText(card, ex0, { hideRt: true }), card.word, card.reading);
    const withRt = extractClozeTarget(exampleText(card, ex0, { hideRt: false }), card.word, card.reading);
    return {
      ex0,
      maskedHtml: masked.maskedHtml,
      hasBlank: masked.hasBlank,
      removedText: masked.removedText,
      removedReading: withRt.removedReading || masked.removedReading,
    };
  }

  selectQueueCard(index) {
    if (!Number.isInteger(index) || !this.queue[index] || index === this.queueIndex || this.busyRating || this.archiving) return;
    stopAudio();
    this.cardMotion = index < this.queueIndex ? 'undo' : 'next';
    this.queueIndex = index;
    this.revealed = false;
    this.recallResult = null;
    this.choiceResult = null;
    this.choiceCache = null;
    this.editingNote = false;
    this.render();
    this.onCardPresented();
  }

  async ensureDistractorPool() {
    const deckId = this.roundDeck || this.getState().settings.activeDeckId || 'all';
    if (this.poolDeckId === deckId && this.distractorPool.length >= 4) return;
    const reqId = ++this.poolRequestId;
    try {
      const res = await rpc('searchCards', { deckId, limit: 80, offset: 0 });
      const activeDeck = this.roundDeck || this.getState().settings.activeDeckId || 'all';
      if (reqId !== this.poolRequestId || deckId !== activeDeck) return;
      this.poolDeckId = deckId;
      this.distractorPool = res?.cards || [];
      const showingChoices = (this.mode === 'choice' || (this.mode === 'cloze' && this.clozeStyle === 'select')) && !this.revealed;
      const alreadyVisible = this.choiceCache && this.choiceCache.options.length > 1;
      if (!alreadyVisible) {
        this.choiceCache = null;
        if (showingChoices) this.render();
      }
    } catch (_) {}
  }

  optionsFor(card, kind) {
    if (!card) return [];
    const key = `${card.id}|${kind}`;
    if (this.choiceCache?.key === key) return this.choiceCache.options;
    const norm = s => String(s || '').normalize('NFKC').trim().toLowerCase();
    const labelOf = c => kind === 'meaning' ? String(c.meaning || '').trim() : String(c.word || '').trim();
    const subOf = c => kind === 'word' && c.reading && c.reading !== c.word ? String(c.reading).trim() : '';
    const answerLabel = labelOf(card);
    const answerWordNorm = norm(card.word);
    const answerMeaningNorm = norm(card.meaning);
    const seen = new Set([norm(answerLabel)]);
    const candidates = [...this.distractorPool, ...this.queue].filter(c => {
      if (!c || c.id === card.id) return false;
      if (card.lang && c.lang && c.lang !== card.lang) return false;
      if (kind === 'meaning' && answerWordNorm && norm(c.word) === answerWordNorm) return false;
      if (kind === 'word' && answerMeaningNorm && norm(c.meaning) === answerMeaningNorm) return false;
      const lbl = labelOf(c);
      const lblNorm = norm(lbl);
      if (!lblNorm || seen.has(lblNorm)) return false;
      seen.add(lblNorm);
      return true;
    });
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const picked = candidates.slice(0, 3).map(c => ({
      id: c.id,
      label: labelOf(c),
      sub: subOf(c),
      correct: false,
    }));
    const options = [{ id: card.id, label: answerLabel, sub: subOf(card), correct: true }, ...picked];
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }
    this.choiceCache = { key, options };
    return options;
  }

  pickOption(idx) {
    const card = this.currentCard;
    if (!card || this.revealed) return;
    const kind = this.mode === 'choice' ? 'meaning' : 'word';
    const options = this.optionsFor(card, kind);
    if (options.length < 2) return;
    const chosen = options[idx];
    if (!chosen) return;
    const answer = options.find(o => o.correct);
    this.choiceResult = {
      correct: chosen.correct,
      picked: chosen.label,
      answer: answer?.label || (kind === 'meaning' ? card.meaning : card.word),
      kind,
    };
    this.reveal();
  }

  async loadQueue({ resetExtra = false, cram = false, overrideDeckId = null, cards = null, resumeId = null } = {}) {
    const requestId = ++this.requestId;
    if (resetExtra) this.extraNew = 0;
    this.cramMode = cram;
    const st = this.getState();
    const deckId = overrideDeckId || st.settings.activeDeckId || 'all';
    try {
      const res = await rpc('getStudyQueue', {
        deckId,
        mode: cram ? 'cram' : 'srs',
        extraNew: this.extraNew,
      });
      if (requestId !== this.requestId) return;
      this.completed = res.completed || [];
      this.queue = cards || res.cards || [];
      if (!cards) this.queue = this.queue.slice(0,20);
      this.cardMotion = 'enter';
      this.queueIndex = Math.max(0, this.queue.findIndex(c => c.id === resumeId));
      this.roundTotal = this.queue.length;
      this.roundDeck = deckId;
      this.poolRequestId += 1;
      if (this.poolDeckId !== deckId) {
        this.poolDeckId = null;
        this.distractorPool = [];
      }
      this.roundId = roundId();
      this.roundItems = [];
      this.durationMs = 0;
      this.saved = null;
      this.counts = res?.counts || { intraday: 0, due: 0, newAvailable: 0, completedToday: 0 };
      this.revealed = false;
      this.recallResult = null;
      this.choiceResult = null;
      this.choiceCache = null;
      this.editingNote = false;
      this.cardShownAt = performance.now();
      this.render();
      this.onCardPresented();
    } catch (err) {
      this.container.innerHTML = `<div class="empty-stage">加载学习队列失败：${escapeHtml(err.message || err)}</div>`;
    }
  }

  onCardPresented() {
    const card = this.currentCard;
    if (!card || this.container?.classList?.contains('hidden-pane')) return;
    this.cardShownAt = performance.now();
    if (this.mode === 'choice' || (this.mode === 'cloze' && this.clozeStyle === 'select')) {
      void this.ensureDistractorPool();
    }
    if (this.mode === 'listening' || this.mode === 'recall') {
      playCardAudio(card);
    }
    if (this.mode === 'recall' || (this.mode === 'cloze' && this.clozeStyle === 'type')) {
      setTimeout(() => {
        this.container.querySelector('#study-recall-input')?.focus();
      }, 25);
    }
  }

  setMode(modeId) {
    return this.savePreference('reviewMode', modeId);
  }

  modeChanged() {
    this.cardMotion = 'mode';
    stopAudio();
    this.revealed = false;
    this.recallResult = null;
    this.choiceResult = null;
    this.choiceCache = null;
    this.render();
    this.onCardPresented();
  }

  cycleMode() {
    const idx = MODES.findIndex((m) => m.id === this.mode);
    const next = MODES[(idx + 1) % MODES.length];
    this.setMode(next.id);
    showToast(`刷词模式：${next.label}`, 'info', 1200);
  }

  reveal() {
    const card = this.currentCard;
    if (!card || this.revealed) return;
    haptic();
    const scrollTop = this.container.querySelector('.study-stage-center')?.scrollTop || 0;
    this.revealed = true;
    this.animateReveal = true;
    this.render();
    this.animateReveal = false;
    if (scrollTop) this.container.querySelector('.study-stage-center').scrollTop = scrollTop;
    const settings = this.getState().settings;
    const items = [];
    if (settings.autoPlayWord !== 'false') items.push(card);
    if (settings.autoPlaySentence === 'true') {
      const example = card.examples?.find(ex => ex.type !== '変' && ex.type !== '関');
      if (example) items.push(example);
    }
    if (items.length && !this.container.classList.contains('hidden-pane')) void window.KotobaSetup.playSequence(items, {lang: card.lang});
  }

  submitRecallInput() {
    const card = this.currentCard;
    if (!card) return;
    const input = this.container.querySelector('#study-recall-input');
    const typed = (input?.value || '').trim();
    if (!typed) {
      this.reveal();
      return;
    }
    const normInput = typed.normalize('NFKC');
    const normWord = String(card.word || '').normalize('NFKC').trim();
    const cleanWord = normWord.replace(/^[〜～]|(\([^)]*\))|（[^）]*）$/g, '').trim();
    const variants = String(card.variants || '')
      .split(/[,，;；/／・\s]+/)
      .map((s) => s.normalize('NFKC').trim())
      .filter(Boolean);
    const cloze = this.mode === 'cloze' ? this.clozeDataFor(card) : null;
    const removedText = cloze?.hasBlank ? String(cloze.removedText || '').normalize('NFKC').trim() : '';
    const removedKana = cloze?.hasBlank ? normalizeKanaForCompare(cloze.removedReading || removedText) : '';
    const normTypedKana = normalizeKanaForCompare(normInput);
    const targetKana = normalizeKanaForCompare(card.reading || cleanWord);

    let status = 'miss';
    if (card.lang === 'en') {
      const enVariants = removedText ? [card.variants, removedText].filter(Boolean).join(', ') : card.variants;
      status = gradeEnglish(typed, card.word, enVariants);
    } else if (
      normInput === normWord ||
      normInput === cleanWord ||
      variants.includes(normInput) ||
      (removedText && normInput === removedText)
    ) {
      status = 'perfect';
    } else if (normTypedKana && (normTypedKana === targetKana || (removedKana && normTypedKana === removedKana))) {
      const expectedSurface = removedText || cleanWord;
      status = /[一-龯々ヶ〆〇]/.test(expectedSurface) ? 'kana_only' : 'perfect';
    }
    this.recallResult = { typed, status };
    this.reveal();
  }

  async rate(rating, feedback = 'light', exit) {
    const card = this.currentCard;
    if (!card || !this.revealed || this.busyRating || this.archiving) return;
    stopAudio();
    this.busyRating = this.commitRating(card, rating, feedback, exit);
    try { await this.busyRating; } finally { this.busyRating = false; }
  }

  async commitRating(card, rating, feedback, exit) {
    const durationMs = Math.min(60000, Math.max(200, Math.round(performance.now() - this.cardShownAt)));
    try {
      const typed = this.recallResult?.typed || '';
      const grade = {cardId:card.id, rating, durationMs, mode:this.cramMode ? 'cram' : 'srs', roundId:this.roundId, typed};
      const previous = this.roundItems.find(i => i.cardId === card.id);
      const item = {...practiceItem(card,rating >= 3 ? 'perfect' : 'miss',typed), durationMs:(previous?.durationMs || 0) + durationMs};
      const items = [...this.roundItems.filter(i => i.cardId !== card.id), item];
      // Again always stays in learning. Hard also stays there until the card graduates.
      const last = this.queue.length === 1 && (rating >= 3 || (rating === 2 && card.state === 2));
      const res = last ? await rpc('saveStudySession',{...this.sessionPayload(items,this.durationMs+durationMs),finalRating:grade})
        : await rpc('rateCard',grade);
      haptic(feedback);
      if (exit) await exit;
      this.completed.unshift({id:res.reviewId, cardId:card.id, word:card.word, rating});
      this.cardMotion = 'next';
      this.queue.splice(this.queueIndex, 1);
      if (this.queueIndex >= this.queue.length) this.queueIndex = 0;
      if (res.requeueIntraday && res.card && !res.session) {
        // Count from the next pending card, wrapping when the user jumped near the end.
        const count = this.queue.length;
        const after = this.queueIndex + Math.min(3, count);
        const insertAt = after > count ? after - count : after;
        this.queue.splice(insertAt, 0, res.card);
        if (count && insertAt <= this.queueIndex) this.queueIndex++;
      }
      this.roundItems = items;
      this.durationMs += durationMs;
      if (res?.todayStats) {
        this.onStatsUpdated?.(res.todayStats, res.decks);
      }
      this.revealed = false;
      this.recallResult = null;
      this.choiceResult = null;
      this.choiceCache = null;
      this.editingNote = false;
      if (res.session) {
        this.saved = res.session;
        this.roundItems = [];
      }
      this.render();
      if (res.session) this.onArchive(res.session);
      else this.onCardPresented();
    } catch (err) {
      showToast(`评分保存失败：${err.message || err}`, 'error');
    }
  }

  get roundPosition() {
    const untested = this.currentCard && !this.roundItems.some(item => item.cardId === this.currentCard.id);
    return Math.min(this.roundTotal, this.roundItems.length + (untested ? 1 : 0));
  }

  sessionPayload(items,durationMs) {
    const titles = {all:'全部词书',starred:'重点星标','mistakes-today':'今日错词'};
    return {id:this.roundId, deckId:this.roundDeck, deckTitle:titles[this.roundDeck] || '',
      deckLang:this.currentCard?.lang || 'ja', kind:'study',items,durationMs};
  }

  async finish(show = true) {
    if (this.busyRating) await this.busyRating;
    if (!this.roundItems.length) return;
    if (this.archiving) return this.archiving;
    const items = this.roundItems.slice();
    this.archiving = rpc('saveStudySession',this.sessionPayload(items,this.durationMs)).then(({session}) => {
        this.saved = session;
        this.roundItems = [];
        this.queue = [];
        this.render();
        if (show) this.onArchive(session);
      }).catch(err => { showToast('存档失败 · ' + err.message,'error'); throw err; })
      .finally(() => { this.archiving = null; });
    return this.archiving;
  }

  async undo() {
    if (this.busyRating || this.archiving) return;
    stopAudio();
    this.busyRating = this.undoLatest();
    try { await this.busyRating; } finally { this.busyRating = false; }
  }

  async undoLatest() {
    try {
      const res = await rpc('undoReview', {deckId:this.roundDeck || this.getState().settings.activeDeckId, mode:'study',
        reopenSessionId:this.saved?.id || ''});
      if (!res?.restoredCard) {
        showToast('没有可撤销的今日记录', 'info', 1400);
        return;
      }
      const restored = res.restoredCard;
      if (this.saved) {
        this.roundItems = res.reopenedItems || [];
        this.durationMs = this.roundItems.reduce((ms,i) => ms + i.durationMs, 0);
        this.roundId = res.reopenedItems ? this.saved.id : roundId();
        this.saved = null;
      } else if (res.roundId === this.roundId) {
        const item = this.roundItems.find(i => i.cardId === restored.id);
        if (item) {
          this.durationMs -= res.durationMs;
          if (res.previousRating) Object.assign(item, {status:res.previousRating >= 3 ? 'perfect' : 'miss',
            typed:res.previousTyped, durationMs:item.durationMs - res.durationMs});
          else this.roundItems = this.roundItems.filter(i => i !== item);
        }
      }
      const logIndex = this.completed.findIndex(c => c.id === res.reviewId);
      if (logIndex >= 0) this.completed.splice(logIndex, 1);
      this.queue = this.queue.filter((c) => c.id !== restored.id);
      this.cardMotion = 'undo';
      this.queue.unshift(restored);
      this.queueIndex = 0;
      this.roundTotal = new Set([...this.queue.map(c => c.id), ...this.roundItems.map(i => i.cardId)]).size;
      this.revealed = false;
      this.recallResult = null;
      this.choiceResult = null;
      this.choiceCache = null;
      if (res.todayStats) this.onStatsUpdated?.(res.todayStats, res.decks);
      this.editingNote = false;
      this.render();
      this.onCardPresented();
      showToast(`已撤销：${restored.word}`, 'info', 1400);
    } catch (err) {
      showToast(`无法撤销：${err.message || err}`, 'warn');
    }
  }

  async toggleStar() {
    const card = this.currentCard;
    if (!card) return;
    const next = card.starred ? 0 : 1;
    try {
      await rpc('updateCardMeta', { cardId: card.id, starred: Boolean(next) });
      card.starred = next;
      this.render();
      await this.onCardsChanged();
    } catch (err) {
      showToast(`星标更新失败：${err.message || err}`, 'error');
    }
  }

  async saveNote(text) {
    const card = this.currentCard;
    if (!card) return;
    card.note = text.trim();
    this.editingNote = false;
    this.render();
    try {
      await rpc('updateCardMeta', { cardId: card.id, note: card.note });
      showToast('助记笔记已保存', 'success', 1200);
    } catch (err) {
      showToast(`保存笔记失败：${err.message || err}`, 'error');
    }
  }

  handleKeydown(e) {
    if (isImeComposing(e) || e.repeat) return false;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (this.mode === 'recall' && isReplayKey(e) && this.currentCard) {
        e.preventDefault();
        const example = this.currentCard.examples?.find(ex => !['変','関'].includes(ex.type));
        if (e.shiftKey && example) {
          playExampleAudio(example);
        } else {
          playCardAudio(this.currentCard);
        }
        return true;
      }
      return false;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return false;

    if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      this.undo();
      return true;
    }
    const card = this.currentCard;
    if (!card) {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        this.extraNew += 20;
        this.loadQueue({ cram: false });
        return true;
      }
      return false;
    }

    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      this.cycleMode();
      return true;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      playCardAudio(card);
      return true;
    }
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      const example = card.examples?.find(ex => !['変','関'].includes(ex.type));
      if (example) playExampleAudio(example);
      return true;
    }
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      this.toggleStar();
      return true;
    }
    if (e.key === 'a' || e.key === 'A') {
      e.preventDefault();
      this.aiDrawer.openForCard(card);
      return true;
    }
    if (e.key === 'n' || e.key === 'N') {
      if (this.revealed) {
        e.preventDefault();
        this.editingNote = true;
        this.render();
        setTimeout(() => this.container.querySelector('#card-note-textarea')?.focus(), 20);
        return true;
      }
    }

    if (!this.revealed) {
      if ((this.mode === 'choice' || (this.mode === 'cloze' && this.clozeStyle === 'select')) && ['1', '2', '3', '4'].includes(e.key)) {
        const kind = this.mode === 'choice' ? 'meaning' : 'word';
        const options = this.optionsFor(card, kind);
        if (options.length > 1) {
          e.preventDefault();
          this.pickOption(Number(e.key) - 1);
          return true;
        }
      }
      if (e.key === ' ' || e.key === 'Enter') {
        const activeBtn = document.activeElement?.closest?.('button, a');
        if (activeBtn && activeBtn.closest('.flashcard') && (e.key === 'Enter' || activeBtn.matches(':focus-visible'))) {
          return false;
        }
        e.preventDefault();
        this.reveal();
        return true;
      }
      return false;
    }

    if (e.key === '1' || e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      this.rate(1);
      return true;
    }
    if (e.key === '2' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      this.rate(2);
      return true;
    }
    if (e.key === '3' || e.key === 'l' || e.key === 'L' || e.key === ' ') {
      e.preventDefault();
      this.rate(3);
      return true;
    }
    if (e.key === '4' || e.key === ';') {
      e.preventDefault();
      this.rate(4);
      return true;
    }
    return false;
  }

  renderFront(card) {
    const ex0 = card.examples?.find(ex => !['関', '変'].includes(ex.type));
    const mode = this.mode;

    if (mode === 'listening') {
      const morae = card.lang === 'en' ? [] : splitMorae(card.reading || card.word);
      return `
        <div class="card-front-stage card-front-listen" id="card-flip-zone">
          <button class="wave-audio-btn is-playing" id="front-replay-btn" title="重播发音 (R)">
            ${ICON_SPEAKER}
            <span class="wave-bars"><i></i><i></i><i></i><i></i></span>
            <span>${iosShell ? '重听原声' : '点击或按 R 重听原声'}</span>
          </button>
          ${card.lang === 'en' ? lengthHint(card) : morae.length ? `<div class="mora-rhythm"><span class="mora-dots">${morae.map(() => '<span class="mora-dot"></span>').join('')}</span><span class="mora-count">${morae.length} 拍</span></div>` : ''}
          <div class="front-sub-hint">${iosShell ? '听音回想词形与含义，再点「显示答案」。' : '先靠听觉辨认词形与含义，准备好了按 <kbd>Space</kbd>'}</div>
        </div>
      `;
    }

    if (mode === 'choice') {
      const options = this.optionsFor(card, 'meaning');
      const letters = ['A', 'B', 'C', 'D'];
      return `
        <div class="card-front-stage card-front-choice">
          <div class="hero-line">
            <h1 class="word-hero ${card.lang !== 'en' ? 'jp-serif' : ''}" lang="${card.lang}">${escapeHtml(card.word)}</h1>
            <button class="round glass" id="front-replay-btn" title="朗读单词 R">${ICON_SPEAKER}</button>
          </div>
          <div class="front-meta-pills">
            ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
            ${card.pitch ? `<span class="tag-subtle">${card.lang === 'en' ? '级别' : '声调'} ${escapeHtml(card.pitch)}</span>` : ''}
          </div>
          ${options.length > 1 ? `
            <div class="choice-grid" role="group" aria-label="选择正确释义">
              ${options.map((opt, idx) => `
                <button type="button" class="choice-opt" data-choice-idx="${idx}">
                  <span class="choice-key">${letters[idx] || idx + 1}</span>
                  <span class="choice-text">${escapeHtml(opt.label)}</span>
                  <kbd class="choice-kbd">${idx + 1}</kbd>
                </button>
              `).join('')}
            </div>
            <div class="front-sub-hint">${iosShell ? '轻点正确释义，或点下方查看答案。' : `点击或按 <kbd>1</kbd>–<kbd>${options.length}</kbd> 选出正确释义，直接按 <kbd>Space</kbd> 查看答案。`}</div>
          ` : `
            <div class="front-sub-hint">${iosShell ? '轻点「显示答案」查看释义。' : '词书词条较少，按 <kbd>Space</kbd> 直接查看释义。'}</div>
          `}
        </div>
      `;
    }

    if (mode === 'cloze') {
      const cloze = this.clozeDataFor(card);
      const masked = cloze.maskedHtml;
      const hasBlank = cloze.hasBlank;
      const cleanWord = String(card.word || '').normalize('NFKC').replace(/^[〜～]|(\([^)]*\))|（[^）]*）$/g, '').trim();
      const isInflectedBlank = Boolean(hasBlank && cloze.removedText && cloze.removedText.normalize('NFKC') !== cleanWord);
      const options = this.clozeStyle === 'select' ? this.optionsFor(card, 'word') : [];
      const letters = ['A', 'B', 'C', 'D'];
      return `
        <div class="card-front-stage card-front-context">
          <div class="context-bar">
            <div class="context-style-seg" role="group" aria-label="语境练习方式">
              <button type="button" data-cloze-style="select" aria-pressed="${this.clozeStyle === 'select'}">语境选词</button>
              <button type="button" data-cloze-style="type" aria-pressed="${this.clozeStyle === 'type'}">语境拼写</button>
            </div>
            <div class="context-bar-actions">
              ${ex0 ? `<button type="button" class="ghost-action-btn" id="front-sent-btn" title="听语境例句 (S)">▶ 听语境例句</button>` : `<button type="button" class="ghost-action-btn" id="btn-ai-context">✦ AI 生成语境</button>`}
            </div>
          </div>
          <div class="cloze-sentence ${card.lang !== 'en' ? 'jp-serif' : ''}">${hasBlank ? masked : escapeHtml(card.meaning || '请根据释义完成语境练习')}</div>
          ${hasBlank && ex0?.meaning ? `<div class="cloze-translation">${escapeHtml(ex0.meaning)}</div>` : ''}
          <div class="front-meta-pills">
            ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
            ${hasBlank && !ex0?.meaning && card.meaning ? `<span class="tag-subtle">目标义：${escapeHtml(card.meaning.slice(0, 22))}${card.meaning.length > 22 ? '…' : ''}</span>` : ''}
          </div>
          ${this.clozeStyle === 'type' ? `
            <div class="ime-typing-zone ime-typing-compact">
              <input id="study-recall-input" class="ime-underline-input" type="text"
                placeholder="${isInflectedBlank ? '输入空缺处词形或词条原形' : '输入填入空缺处的单词'}${iosShell ? '' : '（Enter 核对，空按 Space 看答案）'}"
                autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" enterkeyhint="done" lang="${card.lang}" />
            </div>
          ` : options.length > 1 ? `
            <div class="choice-grid choice-grid-words" role="group" aria-label="选择填入语境的词">
              ${options.map((opt, idx) => `
                <button type="button" class="choice-opt" data-choice-idx="${idx}">
                  <span class="choice-key">${letters[idx] || idx + 1}</span>
                  <span class="choice-text">
                    <strong class="${card.lang !== 'en' ? 'jp-serif' : ''}">${escapeHtml(opt.label)}</strong>
                    ${opt.sub ? `<small>${escapeHtml(opt.sub)}</small>` : ''}
                  </span>
                  <kbd class="choice-kbd">${idx + 1}</kbd>
                </button>
              `).join('')}
            </div>
            <div class="front-sub-hint">${iosShell ? (isInflectedBlank ? '轻点划线词对应的原形。' : '轻点合适的词填空。') : isInflectedBlank ? `根据句子语境按 <kbd>1</kbd>–<kbd>${options.length}</kbd> 选出划线处对应的词条原形，或切换到「语境拼写」。` : `根据句子语境按 <kbd>1</kbd>–<kbd>${options.length}</kbd> 选词填空，或切换到「语境拼写」。`}</div>
          ` : `
            <div class="front-sub-hint">${hasBlank ? (iosShell ? '补全句中的词，再轻点「显示答案」核对。' : '补全句中的词，回想它的读音，按 <kbd>Space</kbd> 核对。') : '根据释义，回想对应的词。'}</div>
          `}
        </div>
      `;
    }

    if (mode === 'recall') {
      const morae = card.lang === 'en' ? [] : splitMorae(card.reading || card.word);
      return `
        <div class="card-front-stage">
          <div class="wave-row">
            <button class="wave-audio-btn" id="front-replay-btn" title="重听发音 (${dictationKeys.word})">
              ${ICON_SPEAKER}
              <span>重听单词</span>
              <kbd>${dictationKeys.word}</kbd>
            </button>
            ${ex0 ? `<button class="ghost-action-btn" id="front-sent-btn" title="听例句 (${dictationKeys.sentence})">▶ 例句 <kbd>${dictationKeys.sentence}</kbd></button>` : ''}
          </div>
          <div class="front-meta-pills">
            ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
            <span class="muted-hint">${escapeHtml(card.meaning)}</span>
          </div>
          ${card.lang === 'en' ? lengthHint(card) : morae.length ? `<div class="mora-rhythm"><span class="mora-dots">${morae.map(() => '<span class="mora-dot"></span>').join('')}</span><span class="mora-count">${morae.length} 拍</span></div>` : ''}
          <div class="ime-typing-zone ime-typing-compact">
            <input id="study-recall-input" class="ime-underline-input" type="text"
              placeholder="输入单词${iosShell ? '' : '（Enter 核对，空按 Space 跳过）'}"
              autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" enterkeyhint="done" lang="${card.lang}" />
          </div>
        </div>
      `;
    }

    return `
      <div class="card-front-stage" id="card-flip-zone">
        <div class="hero-line"><h1 class="word-hero" lang="${card.lang}">${escapeHtml(card.word)}</h1>
          <button class="round glass" id="front-replay-btn" title="朗读单词 R">${ICON_SPEAKER}</button></div>
        <div class="front-meta-pills">
          ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
          ${card.pitch ? `<span class="tag-subtle">${card.lang === "en" ? "级别" : "声调"} ${escapeHtml(card.pitch)}</span>` : ''}
          ${card.cardType === 'grammar' ? `<span class="tag-accent">语法</span>` : ''}
        </div>
        <div class="front-sub-hint">试着读出这个词，回想它的中文释义。</div>
      </div>
    `;
  }

  renderBack(card) {
    const exList = Array.isArray(card.examples) ? card.examples : [];
    const regularExamples = exList.filter((e) => e.type !== '関' && e.type !== '変');
    const relatedExamples = exList.filter((e) => e.type === '関');
    const conjugations = exList.filter((e) => e.type === '変');
    const originList = Array.isArray(card.origins) ? card.origins : [];

    return `
      <div class="card-back-stage ${this.animateReveal ? 'anim-reveal' : ''}">
        ${iosShell ? '<section class="back-summary" aria-label="词条释义">' : ''}
        <div class="back-top-row">
          <div class="back-word-block">
            <div class="word-hero-back">
              ${card.furigana && card.furigana.includes('[')
                ? renderFurigana(card.furigana)
                : escapeHtml(card.word)}
            </div>
            <div class="back-phonetics">
              ${phonetics(card)}
              ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
              ${card.variants ? `<span class="tag-subtle" title="异体/别写">${card.lang === "en" ? "拼写变体" : "別表記"}：${escapeHtml(card.variants)}</span>` : ''}
            </div>
          </div>

        </div>

        ${this.recallResult ? `
          <div class="recall-feedback ${this.recallResult.status === 'perfect' ? 'ok' : this.recallResult.status === 'kana_only' ? 'soft' : 'miss'}">
            <span>
              ${this.recallResult.status === 'perfect'
                ? '✓ 听写完全命中：'
                : this.recallResult.status === 'kana_only'
                  ? '◐ 读音准确（未转汉字）：'
                  : '✕ 你的输入：'}
              <strong>${escapeHtml(this.recallResult.typed)}</strong>
            </span>
            ${this.recallResult.status !== 'perfect' ? `<span>标准词形：<strong>${escapeHtml(card.word)}（${escapeHtml(card.reading)}）</strong></span>` : ''}
          </div>
        ` : ''}

        ${this.choiceResult ? `
          <div class="recall-feedback ${this.choiceResult.correct ? 'ok' : 'miss'}">
            <span>
              ${this.choiceResult.correct ? '✓ 选词命中：' : '✕ 你选择了：'}
              <strong>${escapeHtml(this.choiceResult.picked)}</strong>
            </span>
            ${!this.choiceResult.correct ? `<span>正确答案：<strong>${escapeHtml(this.choiceResult.answer)}</strong></span>` : ''}
          </div>
        ` : ''}

        <div class="listen-cutline" aria-hidden="true"></div>

        <div class="meaning-editorial">${escapeHtml(card.meaning)}</div>

        ${iosShell ? '</section><section class="back-details" aria-label="词条详解">' : ''}
        ${conjugations.length ? `
          <div class="conj-section">
            <div class="conj-head">${card.lang === "en" ? "词形与派生" : "活用变形"}</div>
            <div class="conj-grid">
              ${conjugations.map((cf) => `
                <div class="conj-pill">
                  <span class="conj-label">${escapeHtml(cf.label || '')}</span>
                  <strong class="conj-form">${escapeHtml(cf.kanji)}</strong>
                  ${cf.reading && cf.reading !== cf.kanji ? `<span class="conj-kana">${escapeHtml(cf.reading)}</span>` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${regularExamples.length ? `
          <div class="examples-list"><h3 class="section-label">例句</h3>
            ${regularExamples.map((ex, idx) => `
              <div class="example-item" data-ex-idx="${idx}" title="点击朗读此例句${idx === 0 ? ' (S)' : ''}">
                <div class="example-jp">
                  ${exampleIndicator}
                  <span>${exampleText(card, ex)}</span>
                </div>
                ${ex.meaning ? `<div class="example-zh">${escapeHtml(ex.meaning)}</div>` : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${relatedExamples.length ? `
          <div class="related-strip">
            <span class="related-badge">关联词</span>
            ${relatedExamples.map((rel, rIdx) => `
              <button class="related-chip" data-rel-idx="${rIdx}">
                <span class="related-jp">${exampleText(card, rel)}</span>
                <span class="related-zh">${escapeHtml(rel.meaning)}</span>
                ${rel.audioUrl ? `<span class="ex-play-dot">${ICON_SPEAKER}</span>` : ''}
              </button>
            `).join('')}
          </div>
        ` : ''}

        <div class="note-section">
          ${this.editingNote ? `
            <div class="note-editor">
              <textarea id="card-note-textarea" rows="2" placeholder="写下你的谐音助记、易混词对比或语法要点${iosShell ? '' : '（Enter 保存，Esc 取消）'}…">${escapeHtml(card.note || '')}</textarea>
            </div>
          ` : card.note ? `
            <div class="note-display" id="note-click-edit" title="点击或按 N 编辑笔记">
              <span class="note-label">笔记</span>
              <span>${escapeHtml(card.note)}</span>
            </div>
          ` : `
            <button class="btn-subtle-note" id="note-add-btn">＋ 添加个人助记笔记 <kbd>N</kbd></button>
          `}
        </div>

        ${originList.length ? `
          <div class="origins-foot">
            来源：${originList.slice(0, 2).map((o) => escapeHtml(o.source || o.bookTitle || '收藏')).join(' · ')}
          </div>
        ` : ''}
        ${iosShell ? '</section>' : ''}
      </div>
    `;
  }

  renderEmptyStage(undo = '') {
    const st = this.getState();
    if (this.saved) return `<div class="study-done-card"><img class="rim-done-sticker" src="assets/rim-listen.png" alt="" /><h2>本轮学习已存档</h2>
      <p>${this.saved.totalCount} 词 · 记住 ${this.saved.correctCount} 词 · 響く言葉，稳稳收下了</p><button class="btn" id="study-record">查看本轮存档</button>${undo}</div>`;
    const todayDone = st.todayStats?.reviewedCount || 0;
    return `
      <div class="study-done-card">
        <img class="rim-done-sticker" src="assets/rim-listen.png" alt="" />
        <h2>${this.completed.length ? '今日队列已完成' : '当前词书暂无待学词条'}</h2>
        <p class="muted-hint">今天已复习 <strong>${todayDone}</strong> 次。${this.completed.length ? '戴上耳机休息一下，或继续加练。' : '可以切换词书，或继续加练。'}</p>
        <div class="done-actions">${undo}
          <button class="btn btn-primary" id="btn-go-dictation">开始听写 <kbd>${modifierLabel}2</kbd></button>
          <button class="btn btn-secondary" id="btn-extra-new">＋ 加练 20 个新词 <kbd>+</kbd></button>
          <button class="btn btn-ghost" id="btn-mistakes-today">只刷今日错词</button>
        </div>
      </div>
    `;
  }

  render() {
    const card = this.currentCard;
    const st = this.getState();
    const canUndo = Boolean(st.todayStats?.canUndo);

    const phoneUndo = iosShell && canUndo ? '<button class="dock-undo" id="study-undo-btn" aria-label="撤销上一张评分">撤销</button>' : '';
    const stateLabels = ['新词', '巩固中', '复习', '重学'];
    const stateClasses = ['st-new', 'st-learn', 'st-rev', 'st-relearn'];

    const motion = iosShell ? 'anim-card-enter' : this.cardMotion ? 'anim-card-' + this.cardMotion : '';
    this.cardMotion = null;
    const content = `
        <div class="mode-seg" data-toolbar="modes" aria-label="刷词模式">
          ${MODES.map(m => `<button class="seg-btn ${this.mode === m.id ? 'active' : ''}" aria-pressed="${this.mode === m.id}" data-mode="${m.id}">${m.label}</button>`).join('')}
        </div>
        ${card ? `<div class="action-group" data-toolbar="actions">
          ${phoneUndo}
          ${iosShell && (this.revealed || this.mode === 'cloze') ? `<button id="btn-play-word" title="朗读单词 R">${ICON_SPEAKER}</button>` : ''}
          <button id="btn-star-card" aria-pressed="${!!card.starred}" title="重点星标 F">${icon('star')}</button>
          ${iosShell ? `<button id="btn-ai-card" title="AI 助教 A">${icon('tutor')}<span>AI 助教</span></button>` : ''}
        </div>` : ''}
        ${!iosShell && (card || this.roundItems.length) ? `<div class="round-head"><span>第 ${this.roundPosition} / ${this.roundTotal} 词</span>
          <progress max="${this.roundTotal}" value="${this.roundPosition}"></progress>
          <button id="finish-round" ${this.roundItems.length ? '' : 'disabled'}>结束本轮</button></div>` : ''}
        <div class="study-stage-center">
          ${!card ? this.renderEmptyStage(phoneUndo) : `
            <article lang="${card.lang}" class="flashcard ${this.revealed ? 'is-revealed' : 'is-front ' + motion}">
              <div class="card-top-quiet">
                <span class="card-state-dot ${stateClasses[card.state] || 'st-new'}">${stateLabels[card.state] || '新词'}</span>

                <span class="card-order-meta">${card.freqOrder && card.freqOrder < 900000 ? `词序 ${card.freqOrder}` : escapeHtml(card.deckId)}</span>
              </div>
              ${this.revealed ? this.renderBack(card) : this.renderFront(card)}
            </article>
          `}
        </div>

        ${iosShell && this.revealed ? '<div class="swipe-hints" aria-hidden="true"><span class="swipe-good">良好 · 记住</span><span class="swipe-again">重来 · 再记</span></div>' : ''}
    `;
    let shell = this.container.querySelector('.study-shell');
    if (!shell) {
      shell = document.createElement('div');
      shell.className = 'study-shell';
      this.container.replaceChildren(shell);
    }
    // Leave the desktop capsule mounted while replacing card content and the center controls.
    for (const child of [...shell.children]) {
      if (iosShell || !card || !child.matches('.study-dock')) child.remove();
    }
    shell.insertAdjacentHTML('afterbegin', content);
    if (card) this.renderDock(shell, canUndo);
    this.syncPlayback();
    this.bindEvents();
    publishToolbar(this.container);
  }

  renderDock(shell, canUndo) {
    const card = this.currentCard;
    const content = !this.revealed ? `
      <button class="btn-reveal-wide" id="btn-reveal-main">
        <span>${this.mode === 'recall' || (this.mode === 'cloze' && this.clozeStyle === 'type') ? '跳过输入，查看答案' : '显示答案'}</span>
        <span class="key-whisper">Space</span>
      </button>
    ` : `
      <div class="rating-grid">
        <button class="rate-btn rate-again ${this.choiceResult && !this.choiceResult.correct ? 'is-primary-choice' : ''}" data-rate="1">
          <span class="rate-top"><span class="sem-dot dot-again"></span>重来</span>
          <span class="rate-ivl">${escapeHtml(card.intervals?.['1'] || '1m')}<small class="rate-key"> · 1</small></span>
        </button>
        <button class="rate-btn rate-hard" data-rate="2">
          <span class="rate-top"><span class="sem-dot dot-hard"></span>困难</span>
          <span class="rate-ivl">${escapeHtml(card.intervals?.['2'] || '6m')}<small class="rate-key"> · 2</small></span>
        </button>
        <button class="rate-btn rate-good ${!this.choiceResult || this.choiceResult.correct ? 'is-primary-choice' : ''}" data-rate="3">
          <span class="rate-top"><span class="sem-dot dot-good"></span>良好</span>
          <span class="rate-ivl">${escapeHtml(card.intervals?.['3'] || '1d')}<small class="rate-key"> · 3</small></span>
        </button>
        <button class="rate-btn rate-easy" data-rate="4">
          <span class="rate-top"><span class="sem-dot dot-easy"></span>简单</span>
          <span class="rate-ivl">${escapeHtml(card.intervals?.['4'] || '4d')}<small class="rate-key"> · 4</small></span>
        </button>
      </div>
    `;
    if (iosShell) {
      shell.insertAdjacentHTML('beforeend', `<div class="study-dock">${content}</div>`);
      return;
    }
    if (!shell.querySelector('.liquid-dock')) {
      shell.insertAdjacentHTML('beforeend', floatingDock(
        `<button class="dock-icon-btn" id="dock-play-btn" title="朗读单词 R">${icon('play')}</button>
         <button class="dock-icon-btn" id="study-undo-btn" title="撤销上一张评分 Z">${icon('undo')}</button>`,
        '',
        `<button class="dock-icon-btn" id="dock-ai-btn" title="AI 助教 A">${icon('tutor')}</button>${queueControl(modifierLabel)}`
      ));
      shell.querySelector('#dock-play-btn').onclick = () => playCardAudio(this.currentCard);
      shell.querySelector('#dock-ai-btn').onclick = e => this.aiDrawer.openForCard(this.currentCard, e.currentTarget);
    }
    const center = shell.querySelector('.dock-center');
    center.innerHTML = content;
    if (this.animateReveal || this.dockRevealed !== this.revealed) center.firstElementChild.classList.add('dock-swap');
    this.dockRevealed = this.revealed;
    shell.querySelector('#study-undo-btn').disabled = !canUndo;
  }

  syncPlayback() {
    const playing = window.KotobaSetup?.getPlayingItem?.();
    this.container.querySelector('#front-replay-btn')?.classList.toggle('is-playing', !!playing && playing === this.currentCard);
    const examples = this.currentCard?.examples?.filter(ex => !['関', '変'].includes(ex.type)) || [];
    this.container.querySelectorAll('.example-item[data-ex-idx]').forEach(row => {
      row.classList.toggle('is-playing-ex', !!playing && examples[Number(row.dataset.exIdx)] === playing);
    });
  }

  bindEvents() {
    this.container.querySelector('#finish-round')?.addEventListener('click', () => { if (!this.busyRating) this.finish(); });
    this.container.querySelector('#study-record')?.addEventListener('click', () => this.onArchive(this.saved));
    this.container.querySelectorAll('.seg-btn[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => this.setMode(btn.dataset.mode));
    });
    const undo = this.container.querySelector('#study-undo-btn');
    if (undo) undo.onclick = () => this.undo();

    const card = this.currentCard;
    if (!card) {
      this.container.querySelector('#btn-go-dictation')?.addEventListener('click', () => this.onGoDictation?.());
      this.container.querySelector('#btn-extra-new')?.addEventListener('click', () => {
        this.extraNew += 20;
        this.loadQueue({ cram: false });
      });
      this.container.querySelector('#btn-mistakes-today')?.addEventListener('click', () => {
        this.onSelectDeck?.('mistakes-today');
      });
      return;
    }

    this.container.querySelector('#btn-reveal-main')?.addEventListener('click', () => this.reveal());
    if (iosShell && this.revealed) bindCardSwipe(this.container.querySelector('.study-stage-center'), (...args) => this.rate(...args));
    const flip = iosShell ? '.flashcard.is-front' : '#card-flip-zone';
    this.container.querySelector(flip)?.addEventListener('click', (e) => {
      if (this.mode === 'recall' || e.target.closest('button,a,input,textarea,select,[contenteditable=true]') || !window.getSelection().isCollapsed) return;
      this.reveal();
    });
    this.container.querySelector('#front-replay-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      playCardAudio(card);
      this.container.querySelector('#study-recall-input')?.focus();
    });
    this.container.querySelector('#front-sent-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const ex0 = card.examples?.find(ex => !['関', '変'].includes(ex.type));
      if (ex0) playExampleAudio(ex0, { fallbackTts: true });
      this.container.querySelector('#study-recall-input')?.focus();
    });
    this.container.querySelector('#btn-ai-context')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.aiDrawer.openForCard(card, e.currentTarget, `请为「${card.word}」造 2 个自然地道的语境例句，附带中文翻译和用法提示。`);
    });
    this.container.querySelectorAll('[data-choice-idx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pickOption(Number(btn.dataset.choiceIdx));
      });
    });
    this.container.querySelectorAll('[data-cloze-style]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = btn.dataset.clozeStyle;
        if (next === this.clozeStyle) return;
        this.clozeStyle = next;
        this.choiceCache = null;
        this.render();
        if (next === 'select') void this.ensureDistractorPool();
        else setTimeout(() => this.container.querySelector('#study-recall-input')?.focus(), 20);
      });
    });

    const recallInput = this.container.querySelector('#study-recall-input');
    if (recallInput) {
      recallInput.addEventListener('keydown', (e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this.submitRecallInput();
        } else if (e.key === ' ' && !recallInput.value.trim()) {
          e.preventDefault();
          e.stopPropagation();
          this.reveal();
        }
      });
    }

    this.container.querySelectorAll('.rate-btn[data-rate]').forEach((btn) => {
      btn.addEventListener('click', () => this.rate(Number(btn.dataset.rate)));
    });

    this.container.querySelector('#btn-play-word')?.addEventListener('click', () => playCardAudio(card));
    this.container.querySelector('#btn-star-card')?.addEventListener('click', () => this.toggleStar());
    this.container.querySelector('#btn-ai-card')?.addEventListener('click', e => this.aiDrawer.openForCard(card, e.currentTarget));

    const exList = Array.isArray(card.examples) ? card.examples : [];
    const regularExamples = exList.filter((e) => e.type !== '関' && e.type !== '変');
    const relatedExamples = exList.filter((e) => e.type === '関');

    this.container.querySelectorAll('.example-item[data-ex-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const ex = regularExamples[Number(el.dataset.exIdx)];
        if (ex) playExampleAudio(ex);
      });
    });

    this.container.querySelectorAll('.related-chip[data-rel-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const rel = relatedExamples[Number(el.dataset.relIdx)];
        if (rel) playExampleAudio(rel, { fallbackTts: true });
      });
    });

    this.container.querySelector('#note-add-btn')?.addEventListener('click', () => {
      this.editingNote = true;
      this.render();
      setTimeout(() => this.container.querySelector('#card-note-textarea')?.focus(), 20);
    });
    this.container.querySelector('#note-click-edit')?.addEventListener('click', () => {
      this.editingNote = true;
      this.render();
      setTimeout(() => this.container.querySelector('#card-note-textarea')?.focus(), 20);
    });

    const noteTa = this.container.querySelector('#card-note-textarea');
    if (noteTa) {
      noteTa.addEventListener('keydown', (e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.editingNote = false;
          this.render();
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          this.saveNote(noteTa.value);
        }
      });
      noteTa.addEventListener('blur', () => {
        if (this.editingNote) this.saveNote(noteTa.value);
      });
    }
  }
}
