// MOJiTest-inspired Listen-Study (听学) audio loop player — card & list views, masking, and timer.
import { iosShell, rpc, stopAudio, playCardAudio, showToast } from './bridge.js';
import { icon, closeWithMotion, snapshotSegThumb, animateSegThumb } from './chrome.js';
import { ICON_SPEAKER, escapeHtml, renderFurigana } from './japanese.js';
import { phonetics, exampleText } from './language.js';
import { presentSheet } from './phone.js';

const INTERVALS = [
  { ms: 800, label: '0.8s' },
  { ms: 1500, label: '1.5s' },
  { ms: 2500, label: '2.5s' },
  { ms: 4000, label: '4.0s' },
];
const TIMERS = [
  { min: 0, label: '不定时' },
  { min: 10, label: '10 分钟' },
  { min: 20, label: '20 分钟' },
  { min: 30, label: '30 分钟' },
];

function shuffleIndices(n, keepFirst) {
  const arr = Array.from({ length: n }, (_, i) => i).filter(i => i !== keepFirst);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return keepFirst >= 0 && keepFirst < n ? [keepFirst, ...arr] : arr;
}

function firstExample(card) {
  return (card?.examples || []).find(ex => ex.type !== '変' && ex.type !== '関' && (ex.kanji || ex.reading));
}

function formatClock(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

let activeCleanup = null;

export async function fetchListenCards(filters = {}, { maxCards = 5000 } = {}) {
  const cards = [];
  let total = Infinity;
  while (cards.length < total && cards.length < maxCards) {
    const page = await rpc('searchCards', { ...filters, limit: 250, offset: cards.length });
    const batch = Array.isArray(page?.cards) ? page.cards : [];
    total = Number.isFinite(page?.total) ? page.total : cards.length + batch.length;
    if (!batch.length) break;
    cards.push(...batch);
  }
  return cards.slice(0, maxCards);
}

function estimateQueuedSpeechMs(segments) {
  if (!segments.length) return 0;
  let total = 0;
  for (const seg of segments) {
    const text = String(seg?.text || '').trim();
    if (!text) continue;
    const rate = Math.max(0.5, Number(seg?.rate) || 1);
    const isEn = seg.lang === 'en' || (/^[A-Za-z0-9\s.,!?'"-]+$/.test(text));
    const perChar = isEn ? 88 : 215;
    total += Math.max(700, (text.length * perChar) / rate);
  }
  if (segments.length > 1) total += (segments.length - 1) * 260;
  return Math.min(35000, Math.round(total));
}

export function openListenPlayer({ cards = [], title = '听学连播', startId = null, onCardUpdated = null } = {}) {
  if (!cards.length) {
    showToast('当前列表没有可听学的词条', 'info');
    return null;
  }
  activeCleanup?.();
  activeCleanup = null;
  document.querySelector('#kotoba-listen-dialog')?.remove();
  stopAudio();

  const state = {
    cards: cards.slice(),
    order: cards.map((_, i) => i),
    pos: Math.max(0, cards.findIndex(c => c.id === startId)),
    playing: false,
    view: 'card', // 'card' | 'list'
    masked: false,
    peekRevealed: false,
    shuffled: false,
    loop: true,
    repeats: 1, // 1 | 2
    withExample: true,
    intervalMs: 1500,
    timerMin: 0,
    timerEndsAt: 0,
    showSettings: false,
    runToken: 0,
    pauseTimer: null,
    clockTimer: null,
  };

  const current = () => state.cards[state.order[state.pos]] || state.cards[0];

  const dialog = document.createElement('dialog');
  dialog.id = 'kotoba-listen-dialog';
  dialog.className = 'listen-sheet';
  dialog.setAttribute('aria-label', '听学连播');

  function clearWait() {
    clearTimeout(state.pauseTimer);
    state.resolveWait?.(false);
    state.resolveWait = null;
    state.pauseTimer = null;
  }

  function clearClock() {
    clearInterval(state.clockTimer);
    state.clockTimer = null;
    state.timerEndsAt = 0;
  }

  function stopPlayback({ quiet = false } = {}) {
    state.runToken += 1;
    state.playing = false;
    clearWait();
    stopAudio();
    if (!quiet && dialog.isConnected) render();
  }

  function releaseAudio() {
    if (activeCleanup !== cleanup) return;
    window.removeEventListener('kotoba-playback-change', syncWave);
    clearClock();
    stopPlayback({quiet:true});
    activeCleanup = null;
  }

  function dismiss(event) {
    releaseAudio();
    closeWithMotion(dialog, event, cleanup);
  }

  function cleanup() {
    releaseAudio();
    if (dialog.open) dialog.close();
    dialog.remove();
  }
  activeCleanup = cleanup;

  function wait(ms, token) {
    return new Promise(resolve => {
      clearWait();
      state.resolveWait = resolve;
      state.pauseTimer = setTimeout(() => {
        state.resolveWait = null;
        state.pauseTimer = null;
        resolve(token === state.runToken && state.playing && dialog.open);
      }, ms);
    });
  }

  async function speakCurrentOnce(token) {
    const card = current();
    if (!card || token !== state.runToken) return false;
    const items = [];
    for (let r = 0; r < state.repeats; r++) items.push(card);
    const ex = state.withExample ? firstExample(card) : null;
    if (ex) items.push({ ...ex, lang: card.lang });

    speakingCard = card;
    speakingItems = items;
    const queuedSegments = [];
    const ok = await window.KotobaSetup.playSequence(items, {
      waitEnded: true,
      onQueuedSpeech: (seg) => queuedSegments.push(seg),
    });
    if (!ok || token !== state.runToken || !state.playing || !dialog.open) return false;

    // Apple AVSpeechSynthesizer returns on enqueue; wait for the exact enqueued segments to finish.
    const padMs = estimateQueuedSpeechMs(queuedSegments);
    return wait(padMs + state.intervalMs, token);
  }

  async function runLoop() {
    const token = ++state.runToken;
    state.playing = true;
    render();
    while (token === state.runToken && state.playing && dialog.open) {
      if (state.timerEndsAt && Date.now() >= state.timerEndsAt) {
        clearClock();
        state.timerMin = 0;
        stopPlayback();
        showToast('定时听学已结束', 'info');
        return;
      }
      const cont = await speakCurrentOnce(token);
      if (!cont) {
        if (token === state.runToken && state.playing) stopPlayback();
        return;
      }
      if (state.pos + 1 < state.order.length) {
        state.pos += 1;
        state.peekRevealed = false;
        render();
      } else if (state.loop) {
        if (state.shuffled) state.order = shuffleIndices(state.cards.length, -1);
        state.pos = 0;
        state.peekRevealed = false;
        render();
      } else {
        stopPlayback();
        showToast('本组词条已听学完毕', 'success');
        return;
      }
    }
  }

  function jumpTo(newPos, autoplay = state.playing) {
    if (!state.order.length) return;
    const n = state.order.length;
    state.pos = ((newPos % n) + n) % n;
    state.peekRevealed = false;
    if (autoplay) {
      void runLoop();
    } else {
      stopPlayback();
    }
  }

  function replayCurrent() {
    if (state.playing) {
      void runLoop();
    } else {
      void playCardAudio(current());
    }
  }

  function togglePlay() {
    if (state.playing) stopPlayback();
    else void runLoop();
  }

  function setTimer(min) {
    clearClock();
    state.timerMin = min;
    if (min > 0) {
      state.timerEndsAt = Date.now() + min * 60 * 1000;
      state.clockTimer = setInterval(() => {
        if (!dialog.open || !dialog.isConnected) return clearClock();
        const badge = dialog.querySelector('#listen-timer-badge');
        const remain = state.timerEndsAt - Date.now();
        if (remain <= 0) {
          clearClock();
          state.timerMin = 0;
          stopPlayback();
          showToast('定时听学已结束', 'info');
        } else if (badge) {
          badge.textContent = formatClock(remain);
        }
      }, 1000);
    }
    render();
  }

  function cardSurface() {
    return `
      <article class="listen-card" id="listen-card-surface">
        <div class="listen-card-top">
          <div class="listen-card-badges"><span class="tag-subtle"></span><span class="listen-index-pill"></span></div>
          ${iosShell ? '' : `<div class="listen-card-tools">
            <button type="button" class="btn btn-ghost btn-xs rim-mask-btn" id="listen-eye-btn" title="切换遮眼自测 (H)">
              <img class="rim-chibi-ico" alt="" /><span></span>
            </button>
            <button type="button" class="btn btn-ghost btn-xs" id="listen-star-btn" title="收藏星标"></button>
          </div>`}
        </div>
        <div class="listen-hero-block">
          <h2 class="listen-word"></h2>
          <div class="listen-phonetics-row">
            <div class="listen-phonetics"></div>
            <button type="button" class="listen-replay-btn" id="listen-replay-word" title="重播发音 (R)" aria-label="重播发音">${ICON_SPEAKER}</button>
          </div>
        </div>
        ${iosShell ? '<div class="listen-cutline" aria-hidden="true"></div>' : ''}
        <div class="listen-answer-zone" id="listen-answer-zone">
          <div class="listen-meaning"></div><div class="listen-example"></div>
          <span class="listen-peek-hint" hidden><img class="rim-peek-sticker" src="assets/rim-cover.png" alt="" />
            <span>${iosShell ? '轻点显露当前释义' : '点击此处或按 H 显露当前释义'}</span>
          </span>
        </div>
      </article>`;
  }

  // Shell controls live for the session, including the lazily mounted queue.
  const elements = new Map();
  function find(selector) {
    if (!elements.has(selector)) {
      const node = dialog.querySelector(selector);
      if (node) elements.set(selector, node);
      return node;
    }
    return elements.get(selector);
  }
  const masked = () => state.masked && !state.peekRevealed;

  function updateCard(card) {
    const hidden = masked();
    const word = find('.listen-word');
    word.classList.toggle('jp-serif', card.lang !== 'en');
    word.lang = card.lang || 'ja';
    word.innerHTML = !hidden && card.furigana?.includes('[') ? renderFurigana(card.furigana) : escapeHtml(card.word);
    find('.listen-phonetics').innerHTML = phonetics(card);
    find('.listen-card-badges .tag-subtle').hidden = !card.pos;
    find('.listen-card-badges .tag-subtle').textContent = card.pos || '';
    find('.listen-index-pill').textContent = `${state.pos + 1} / ${state.order.length}`;
    find('.listen-meaning').textContent = card.meaning || '暂无释义';
    const ex = firstExample(card);
    const example = find('.listen-example');
    example.hidden = !ex;
    example.innerHTML = ex ? `<div class="listen-example-jp">${exampleText(card, ex)}</div>
      ${ex.meaning ? `<div class="listen-example-zh">${escapeHtml(ex.meaning)}</div>` : ''}` : '';
    const answer = find('#listen-answer-zone');
    answer.classList.toggle('is-masked', hidden);
    if (state.masked) {
      answer.setAttribute('role', 'button');
      answer.tabIndex = 0;
      answer.setAttribute('aria-label', hidden ? '显露当前词条释义' : '重新遮住当前词条释义');
    } else {
      for (const attr of ['role', 'tabindex', 'aria-label']) answer.removeAttribute(attr);
    }
    find('.listen-peek-hint').hidden = !hidden;
    find('.listen-phonetics').classList.toggle('is-masked', hidden);
    for (const el of [find('.listen-phonetics'), find('.listen-meaning'), example]) el.setAttribute('aria-hidden', String(hidden));
  }

  function trackMarkup(cardIdx, pos) {
    const c = state.cards[cardIdx];
    return `<div class="listen-track" data-pos="${pos}">
      <div class="listen-track-main">
        <span class="listen-track-num">${pos + 1}</span>
        <div class="listen-track-text">
          <div class="listen-track-head">
            <strong class="${c.lang !== 'en' ? 'jp-serif' : ''}">${escapeHtml(c.word)}</strong>
            ${c.reading ? `<span class="lex-pipe" aria-hidden="true">|</span><span class="listen-track-reading">${escapeHtml(c.reading)}</span>` : ''}
            ${c.pitch ? `<span class="pitch-mini">${escapeHtml(c.pitch)}</span>` : ''}
          </div>
          <div class="listen-track-meaning">${c.pos ? `<span class="lex-pos">[${escapeHtml(c.pos)}]</span> ` : ''}${escapeHtml(c.meaning)}</div>
        </div>
      </div>
      <button type="button" class="lex-row-audio" data-track-play="${pos}" aria-label="播放 ${escapeHtml(c.word)}">${ICON_SPEAKER}</button>
    </div>`;
  }

  function renderSettingsBar() {
    return `
      <div class="listen-settings-drawer" ${state.showSettings ? '' : 'inert'}>
        <div class="listen-set-row">
          <span>词间停顿</span>
          <div class="listen-pills">
            ${INTERVALS.map(it => `<button type="button" data-interval="${it.ms}" aria-pressed="${state.intervalMs === it.ms}">${it.label}</button>`).join('')}
          </div>
        </div>
        <div class="listen-set-row">
          <span>单词连读</span>
          <div class="listen-pills">
            <button type="button" data-repeat="1" aria-pressed="${state.repeats === 1}">1 遍</button>
            <button type="button" data-repeat="2" aria-pressed="${state.repeats === 2}">2 遍</button>
            <button type="button" id="listen-toggle-ex" aria-pressed="${state.withExample}">${state.withExample ? '✓ 连读例句' : '仅读单词'}</button>
          </div>
        </div>
        <div class="listen-set-row">
          <span>定时停止</span>
          <div class="listen-pills">
            ${TIMERS.map(t => `<button type="button" data-timer="${t.min}" aria-pressed="${state.timerMin === t.min}">${t.label}</button>`).join('')}
          </div>
        </div>
      </div>
    `;
  }

  const orderControls = `<button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.shuffled ? 'is-on' : ''}" aria-pressed="${state.shuffled}" id="listen-order-btn" title="切换顺序/乱序">
          ${state.shuffled ? '乱序' : '顺序'}
        </button>
        <button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.loop ? 'is-on' : ''}" aria-pressed="${state.loop}" id="listen-loop-btn" title="切换列表循环">
          ${state.loop ? '循环' : '单轮'}
        </button>`;
  dialog.innerHTML = `
      ${iosShell ? '<button type="button" class="sheet-grabber" id="listen-close-btn" aria-label="关闭"><i></i></button>' : ''}
      <header class="listen-head">
        <div class="listen-head-title">
          <img class="rim-head-avatar ${state.playing ? 'is-playing' : ''}" src="assets/rim-listen.png" alt="" />
          <h3 id="listen-heading"${iosShell ? ' tabindex="-1" autofocus' : ''}>${escapeHtml(title)}</h3>
          <span class="listen-timer-badge" id="listen-timer-badge" hidden></span>
        </div>
        ${iosShell ? `<div class="listen-head-tools">
          <button type="button" id="listen-eye-btn" aria-label="遮眼自测" aria-pressed="${state.masked}">${icon('eye')}</button>
          <button type="button" id="listen-star-btn" aria-label="重点星标" aria-pressed="false">${icon('star')}</button>
        </div>` : `<div class="listen-view-seg" id="listen-view-seg" data-segment role="group" aria-label="听学视图">
          <button type="button" data-view="card" aria-pressed="${state.view === 'card'}">卡片</button>
          <button type="button" data-view="list" aria-pressed="${state.view === 'list'}">列表</button>
        </div>`}
        ${iosShell ? '' : '<button type="button" class="btn btn-ghost btn-xs" id="listen-close-btn" title="关闭 (Esc)" aria-label="关闭">✕</button>'}
      </header>

      <div class="listen-content">
        <div class="listen-body" data-view-mode="card">${cardSurface()}</div>
        <div class="listen-body" data-view-mode="list" inert aria-hidden="true"></div>
        ${renderSettingsBar()}
      </div>

      <footer class="listen-controls">
        ${iosShell ? '' : orderControls}

        <div class="listen-transport">
          <button type="button" class="btn btn-xs listen-icon-ctl" id="listen-prev-btn" title="上一个 (←)" aria-label="上一个">${icon('previousTrack')}</button>
          <button type="button" class="btn btn-xs listen-play-main ${state.playing ? 'is-playing' : ''}" id="listen-play-btn" title="播放 / 暂停 (Space)" aria-label="${state.playing ? '暂停' : '播放'}">
            ${icon(state.playing ? 'pause' : 'play')}
          </button>
          <button type="button" class="btn btn-xs listen-icon-ctl" id="listen-next-btn" title="下一个 (→)" aria-label="下一个">${icon('nextTrack')}</button>
        </div>

        ${iosShell ? `<button type="button" class="listen-utility" id="listen-queue-btn" aria-pressed="${state.view === 'list'}">${icon('queue')}队列</button>
          <button type="button" class="listen-utility" id="listen-settings-btn" aria-expanded="${state.showSettings}">${icon('settings')}选项</button>` : `<button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.showSettings ? 'is-on' : ''}" id="listen-settings-btn" title="听学设置">
          设置 · ${state.intervalMs / 1000}s
        </button>`}
      </footer>
    `;

  const cardBody = find('[data-view-mode="card"]');
  const listBody = find('[data-view-mode="list"]');
  let list, renderedOrder, renderedPos, renderedMask, renderedCard, renderedPeek;
  let renderedPlaying;
  let speakingCard;
  let speakingItems = [];

  function syncWave() {
    const num = list?.children[state.pos]?.querySelector('.listen-track-num');
    if (!num) return;
    const playing = window.KotobaSetup.getPlayingItem();
    const speaking = playing && (playing === current() || speakingCard === current() && speakingItems.includes(playing));
    if (Boolean(num.firstElementChild) === Boolean(speaking)) return;
    if (speaking) num.innerHTML = '<span class="wave-bars"><i></i><i></i><i></i></span>';
    else num.textContent = state.pos + 1;
  }

  function updateRow(pos) {
    const row = list.children[pos];
    if (!row) return;
    const active = pos === state.pos;
    row.classList.toggle('active', active);
    const hidden = state.masked && !(active && state.peekRevealed);
    for (const el of row.querySelectorAll('.listen-track-reading, .listen-track-meaning')) {
      el.classList.toggle('is-masked', hidden);
      el.setAttribute('aria-hidden', String(hidden));
    }
    if (!active && row.querySelector('.wave-bars')) row.querySelector('.listen-track-num').textContent = pos + 1;
  }

  function render({scrollActive = false} = {}) {
    const card = current();
    const cardChanged = card !== renderedCard || state.pos !== renderedPos || state.masked !== renderedMask || state.peekRevealed !== renderedPeek;
    if (cardChanged) updateCard(card);

    if (!list && state.view === 'list') {
      listBody.innerHTML = (iosShell ? `<div class="listen-queue-head"><h4>队列</h4>${orderControls}</div>` : '') +
        '<div class="listen-playlist" id="listen-playlist"></div>';
      list = find('#listen-playlist');
    }
    if (list) {
      const newOrder = renderedOrder !== state.order;
      if (newOrder) list.innerHTML = state.order.map(trackMarkup).join('');
      if (state.masked !== renderedMask || newOrder && state.masked) {
        for (let i = 0; i < list.childElementCount; i++) updateRow(i);
      } else if (renderedPos !== undefined && renderedPos !== state.pos) updateRow(renderedPos);
      updateRow(state.pos);
      renderedOrder = state.order;
      syncWave();
    }
    renderedCard = card;
    renderedPos = state.pos;
    renderedMask = state.masked;
    renderedPeek = state.peekRevealed;
    for (const body of [cardBody, listBody]) {
      body.inert = body.dataset.viewMode !== state.view;
      body.setAttribute('aria-hidden', String(body.inert));
    }
    if (scrollActive) list?.children[state.pos]?.scrollIntoView({block:'nearest'});

    for (const btn of find('.listen-head').querySelectorAll('[data-view]')) btn.setAttribute('aria-pressed', String(btn.dataset.view === state.view));
    find('#listen-queue-btn')?.setAttribute('aria-pressed', String(state.view === 'list'));
    const play = find('#listen-play-btn');
    if (renderedPlaying !== state.playing) {
      play.innerHTML = icon(state.playing ? 'pause' : 'play');
      play.classList.toggle('is-playing', state.playing);
      play.setAttribute('aria-label', state.playing ? '暂停' : '播放');
      find('.rim-head-avatar').classList.toggle('is-playing', state.playing);
      find('#listen-card-surface').classList.toggle('is-playing', state.playing);
      renderedPlaying = state.playing;
    }
    const eye = find('#listen-eye-btn'), star = find('#listen-star-btn');
    eye.setAttribute('aria-pressed', String(state.masked));
    star.setAttribute('aria-pressed', String(Boolean(card.starred)));
    if (!iosShell) {
      eye.classList.toggle('is-on', state.masked);
      const image = eye.querySelector('img');
      const src = `assets/${state.masked ? 'rim-cover.png' : 'rim-open.png'}`;
      if (image.getAttribute('src') !== src) image.setAttribute('src', src);
      eye.querySelector('span').textContent = state.masked ? '遮罩中' : '遮眼自测';
      star.textContent = card.starred ? '★ 已星标' : '☆ 星标';
    }
    for (const [selector, value, label] of [
      ['#listen-order-btn', state.shuffled, state.shuffled ? '乱序' : '顺序'],
      ['#listen-loop-btn', state.loop, state.loop ? '循环' : '单轮'],
      ['#listen-toggle-ex', state.withExample, state.withExample ? '✓ 连读例句' : '仅读单词'],
    ]) {
      const button = find(selector);
      if (!button) continue;
      button.setAttribute('aria-pressed', String(value));
      button.classList.toggle('is-on', value);
      button.textContent = label;
    }
    const settings = find('#listen-settings-btn');
    settings.setAttribute('aria-expanded', String(state.showSettings));
    if (!iosShell) settings.textContent = `设置 · ${state.intervalMs / 1000}s`;
    find('.listen-settings-drawer').inert = !state.showSettings;
    for (const [attr, value] of [['interval', state.intervalMs], ['repeat', state.repeats], ['timer', state.timerMin]]) {
      for (const btn of find('.listen-settings-drawer').querySelectorAll(`[data-${attr}]`)) btn.setAttribute('aria-pressed', String(Number(btn.dataset[attr]) === value));
    }
    const badge = find('#listen-timer-badge');
    badge.hidden = !state.timerEndsAt;
    if (state.timerEndsAt) badge.textContent = formatClock(state.timerEndsAt - Date.now());
  }

  function changeView(view) {
    if (view === state.view) return;
    const seg = find('.listen-view-seg');
    const thumb = snapshotSegThumb(seg);
    state.view = view;
    render({scrollActive:view === 'list'});
    animateSegThumb(seg, thumb);
  }

  async function toggleStar() {
    const card = current();
    const previous = card.starred;
    card.starred = previous ? 0 : 1;
    try {
      await rpc('updateCardMeta', {cardId:card.id, starred:Boolean(card.starred)});
      onCardUpdated?.(card);
    } catch (err) {
      card.starred = previous;
      showToast(`星标更新失败：${err.message || err}`, 'error');
    }
    if (dialog.open && !dialog.inert) render();
  }

  listBody.addEventListener('click', e => {
    const row = e.target.closest('[data-pos]');
    if (!row || listBody.inert || dialog.inert) return;
    const pos = Number(row.dataset.pos);
    if (e.target.closest('[data-track-play]')) {
      if (state.playing) jumpTo(pos);
      else { jumpTo(pos); replayCurrent(); }
    } else if (pos === state.pos && state.masked) {
      state.peekRevealed = !state.peekRevealed;
      render();
    } else jumpTo(pos);
  });
  dialog.addEventListener('click', e => {
    if (dialog.inert) return;
    const button = e.target.closest('button, #listen-answer-zone');
    if (!button) return;
    const {view, interval, repeat, timer} = button.dataset;
    if (view) return changeView(view);
    if (interval) state.intervalMs = Number(interval);
    else if (repeat) state.repeats = Number(repeat);
    else if (timer) return setTimer(Number(timer));
    else switch (button.id) {
      case 'listen-close-btn': return dismiss(e);
      case 'listen-queue-btn': return changeView(state.view === 'card' ? 'list' : 'card');
      case 'listen-play-btn': return togglePlay();
      case 'listen-prev-btn': return jumpTo(state.pos - 1);
      case 'listen-next-btn': return jumpTo(state.pos + 1);
      case 'listen-replay-word': return replayCurrent();
      case 'listen-star-btn': return void toggleStar();
      case 'listen-eye-btn': state.masked = !state.masked; state.peekRevealed = false; break;
      case 'listen-answer-zone':
        if (!state.masked) return;
        state.peekRevealed = !state.peekRevealed;
        break;
      case 'listen-settings-btn': state.showSettings = !state.showSettings; break;
      case 'listen-loop-btn': state.loop = !state.loop; break;
      case 'listen-toggle-ex': state.withExample = !state.withExample; break;
      case 'listen-order-btn': {
        const index = state.order[state.pos];
        state.shuffled = !state.shuffled;
        state.order = state.shuffled ? shuffleIndices(state.cards.length, index) : state.cards.map((_, i) => i);
        state.pos = state.shuffled ? 0 : index;
        return render({scrollActive:state.view === 'list'});
      }
      default: return;
    }
    render();
  });
  window.addEventListener('kotoba-playback-change', syncWave);
  if (!iosShell) dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss(e); });

  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (dialog.inert) return;
    if (e.target.id === 'listen-answer-zone' && ['Enter', ' '].includes(e.key)) {
      e.preventDefault();
      e.target.click();
      return;
    }
    const activeTag = document.activeElement?.tagName;
    if (e.key === ' ') {
      if (activeTag === 'BUTTON' || document.activeElement?.id === 'listen-answer-zone') return;
      e.preventDefault();
      togglePlay();
    }
    else if (e.key === 'ArrowRight') { e.preventDefault(); jumpTo(state.pos + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpTo(state.pos - 1); }
    else if (e.key === 'h' || e.key === 'H') {
      e.preventDefault();
      if (state.masked) state.peekRevealed = !state.peekRevealed;
      else { state.masked = true; state.peekRevealed = false; }
      render();
    }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); replayCurrent(); }
  });
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss(e);
  });
  dialog.addEventListener('close', cleanup, { once: true });

  document.body.append(dialog);
  render({ scrollActive: true });
  dialog.showModal();
  if (iosShell) presentSheet(dialog);
  return dialog;
}
