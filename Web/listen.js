// MOJiTest-inspired Listen-Study (听学) audio loop player — card & list views, masking, and timer.
import { rpc, stopAudio, playCardAudio, showToast } from './bridge.js';
import { ICON_SPEAKER, escapeHtml, renderFurigana } from './japanese.js';
import { phonetics, exampleText } from './language.js';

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

export function openListenPlayer({ cards = [], title = '听学连播', startId = null, onCardUpdated = null } = {}) {
  if (!cards.length) {
    showToast('当前列表没有可听学的词条', 'info');
    return null;
  }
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

  function wait(ms, token) {
    return new Promise(resolve => {
      clearWait();
      state.pauseTimer = setTimeout(() => {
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

    const started = performance.now();
    const ok = await window.KotobaSetup.playSequence(items, { waitEnded: true });
    if (!ok || token !== state.runToken || !state.playing || !dialog.open) return false;

    // On macOS system AVSpeechSynthesizer, playSequence resolves on enqueue; pad by natural reading time.
    const elapsed = performance.now() - started;
    const totalChars = items.reduce((sum, it) => sum + String(it.word || it.kanji || it.reading || '').length, 0);
    const estimatedMs = Math.min(9000, Math.max(900, totalChars * 155));
    const padMs = elapsed < 450 ? estimatedMs : 0;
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
      if (!cont) return;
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
        if (!dialog.open) return clearClock();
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

  function renderCardBody(card) {
    const ex = firstExample(card);
    const hideAnswer = state.masked && !state.peekRevealed;
    return `
      <article class="listen-card ${state.playing ? 'is-playing' : ''}" id="listen-card-surface">
        <div class="listen-card-top">
          <div class="listen-card-badges">
            ${card.pos ? `<span class="tag-subtle">${escapeHtml(card.pos)}</span>` : ''}
            <span class="listen-index-pill">${state.pos + 1} / ${state.order.length}</span>
          </div>
          <div class="listen-card-tools">
            <button type="button" class="btn btn-ghost btn-xs rim-mask-btn ${state.masked ? 'is-on' : ''}" id="listen-eye-btn" title="遮眼自测 (H)">
              <img class="rim-chibi-ico" src="assets/${state.masked ? 'rim-cover.png' : 'rim-open.png'}" alt="" />
              <span>${state.masked ? '遮罩中' : '遮眼自测'}</span>
            </button>
            <button type="button" class="btn btn-ghost btn-xs" id="listen-star-btn" title="收藏星标">
              ${card.starred ? '★ 已星标' : '☆ 星标'}
            </button>
          </div>
        </div>

        <div class="listen-hero-block">
          <h2 class="listen-word ${card.lang !== 'en' ? 'jp-serif' : ''}" lang="${escapeHtml(card.lang || 'ja')}">
            ${!hideAnswer && card.furigana?.includes('[') ? renderFurigana(card.furigana) : escapeHtml(card.word)}
          </h2>
          <div class="listen-phonetics-row">
            <div class="listen-phonetics ${hideAnswer ? 'is-masked' : ''}">
              ${phonetics(card)}
            </div>
            <button type="button" class="listen-replay-btn" id="listen-replay-word" title="重播发音 (R)">
              ${ICON_SPEAKER}
            </button>
          </div>
        </div>

        <div class="listen-cutline" aria-hidden="true"></div>

        <div class="listen-answer-zone ${hideAnswer ? 'is-masked' : ''}" id="listen-answer-zone" title="${hideAnswer ? '点击显露释义与例句' : ''}">
          <div class="listen-meaning">${escapeHtml(card.meaning || '暂无释义')}</div>
          ${ex ? `
            <div class="listen-example">
              <div class="listen-example-jp">${exampleText(card, ex)}</div>
              ${ex.meaning ? `<div class="listen-example-zh">${escapeHtml(ex.meaning)}</div>` : ''}
            </div>
          ` : ''}
          ${hideAnswer ? '<span class="listen-peek-hint"><img class="rim-peek-sticker" src="assets/rim-cover.png" alt="" /><span>点击此处或按 H 显露释义</span></span>' : ''}
        </div>
      </article>
    `;
  }

  function renderListBody() {
    return `
      <div class="listen-playlist" id="listen-playlist">
        ${state.order.map((cardIdx, pos) => {
          const c = state.cards[cardIdx];
          const active = pos === state.pos;
          const hideAnswer = state.masked && !active;
          return `
            <div class="listen-track ${active ? 'active' : ''}" data-pos="${pos}">
              <div class="listen-track-main">
                <span class="listen-track-num">${active && state.playing ? '<span class="wave-bars"><i></i><i></i><i></i></span>' : pos + 1}</span>
                <div class="listen-track-text">
                  <div class="listen-track-head">
                    <strong class="${c.lang !== 'en' ? 'jp-serif' : ''}">${escapeHtml(c.word)}</strong>
                    ${c.reading ? `<span class="lex-pipe" aria-hidden="true">|</span><span class="listen-track-reading ${hideAnswer ? 'is-masked' : ''}">${escapeHtml(c.reading)}</span>` : ''}
                    ${c.pitch ? `<span class="pitch-mini">${escapeHtml(c.pitch)}</span>` : ''}
                  </div>
                  <div class="listen-track-meaning ${hideAnswer ? 'is-masked' : ''}">
                    ${c.pos ? `<span class="lex-pos">[${escapeHtml(c.pos)}]</span> ` : ''}${escapeHtml(c.meaning)}
                  </div>
                </div>
              </div>
              <button type="button" class="lex-row-audio" data-track-play="${pos}" aria-label="播放 ${escapeHtml(c.word)}">${ICON_SPEAKER}</button>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderSettingsBar() {
    if (!state.showSettings) return '';
    return `
      <div class="listen-settings-drawer">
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

  function render() {
    const card = current();
    const remain = state.timerEndsAt ? Math.max(0, state.timerEndsAt - Date.now()) : 0;
    dialog.innerHTML = `
      <header class="listen-head">
        <div class="listen-head-title">
          <img class="rim-head-avatar ${state.playing ? 'is-playing' : ''}" src="assets/rim-listen.png" alt="" />
          <h3>${escapeHtml(title)}</h3>
          ${remain > 0 ? `<span class="listen-timer-badge" id="listen-timer-badge">${formatClock(remain)}</span>` : ''}
        </div>
        <div class="listen-view-seg" role="group" aria-label="听学视图">
          <button type="button" data-view="card" aria-pressed="${state.view === 'card'}">卡片</button>
          <button type="button" data-view="list" aria-pressed="${state.view === 'list'}">列表</button>
        </div>
        <button type="button" class="btn btn-ghost btn-xs" id="listen-close-btn" title="关闭 (Esc)">✕</button>
      </header>

      <div class="listen-body">
        ${state.view === 'card' ? renderCardBody(card) : renderListBody()}
      </div>

      ${renderSettingsBar()}

      <footer class="listen-controls">
        <button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.shuffled ? 'is-on' : ''}" id="listen-order-btn" title="切换顺序/乱序">
          ${state.shuffled ? '乱序' : '顺序'}
        </button>
        <button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.loop ? 'is-on' : ''}" id="listen-loop-btn" title="切换列表循环">
          ${state.loop ? '循环' : '单轮'}
        </button>

        <div class="listen-transport">
          <button type="button" class="listen-icon-ctl" id="listen-prev-btn" title="上一个 (←)">⏮</button>
          <button type="button" class="listen-play-main ${state.playing ? 'is-playing' : ''}" id="listen-play-btn" title="播放 / 暂停 (Space)">
            ${state.playing ? '⏸' : '▶'}
          </button>
          <button type="button" class="listen-icon-ctl" id="listen-next-btn" title="下一个 (→)">⏭</button>
        </div>

        <button type="button" class="btn btn-ghost btn-xs listen-ctl-pill ${state.showSettings ? 'is-on' : ''}" id="listen-settings-btn" title="听学设置">
          设置 · ${state.intervalMs / 1000}s
        </button>
      </footer>
    `;

    dialog.querySelector('#listen-close-btn').onclick = () => dialog.close();
    for (const btn of dialog.querySelectorAll('[data-view]')) {
      btn.onclick = () => { state.view = btn.dataset.view; render(); };
    }
    dialog.querySelector('#listen-play-btn').onclick = togglePlay;
    dialog.querySelector('#listen-prev-btn').onclick = () => jumpTo(state.pos - 1);
    dialog.querySelector('#listen-next-btn').onclick = () => jumpTo(state.pos + 1);
    dialog.querySelector('#listen-order-btn').onclick = () => {
      const curIdx = state.order[state.pos];
      state.shuffled = !state.shuffled;
      if (state.shuffled) {
        state.order = shuffleIndices(state.cards.length, curIdx);
        state.pos = 0;
      } else {
        state.order = state.cards.map((_, i) => i);
        state.pos = curIdx;
      }
      render();
    };
    dialog.querySelector('#listen-loop-btn').onclick = () => { state.loop = !state.loop; render(); };
    dialog.querySelector('#listen-settings-btn').onclick = () => { state.showSettings = !state.showSettings; render(); };

    const eyeBtn = dialog.querySelector('#listen-eye-btn');
    if (eyeBtn) eyeBtn.onclick = () => { state.masked = !state.masked; state.peekRevealed = false; render(); };
    const answerZone = dialog.querySelector('#listen-answer-zone');
    if (answerZone) answerZone.onclick = () => {
      if (state.masked) { state.peekRevealed = !state.peekRevealed; render(); }
    };
    const replayBtn = dialog.querySelector('#listen-replay-word');
    if (replayBtn) replayBtn.onclick = () => { void playCardAudio(current()); };
    const starBtn = dialog.querySelector('#listen-star-btn');
    if (starBtn) starBtn.onclick = async () => {
      const c = current();
      c.starred = c.starred ? 0 : 1;
      await rpc('updateCardMeta', { cardId: c.id, starred: Boolean(c.starred) });
      onCardUpdated?.(c);
      render();
    };

    for (const row of dialog.querySelectorAll('.listen-track[data-pos]')) {
      row.onclick = (e) => {
        if (e.target.closest('[data-track-play]')) return;
        jumpTo(Number(row.dataset.pos), state.playing);
      };
    }
    for (const btn of dialog.querySelectorAll('[data-track-play]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        const pos = Number(btn.dataset.trackPlay);
        state.pos = pos;
        render();
        void playCardAudio(current());
      };
    }
    for (const btn of dialog.querySelectorAll('[data-interval]')) {
      btn.onclick = () => { state.intervalMs = Number(btn.dataset.interval); render(); };
    }
    for (const btn of dialog.querySelectorAll('[data-repeat]')) {
      btn.onclick = () => { state.repeats = Number(btn.dataset.repeat); render(); };
    }
    const exBtn = dialog.querySelector('#listen-toggle-ex');
    if (exBtn) exBtn.onclick = () => { state.withExample = !state.withExample; render(); };
    for (const btn of dialog.querySelectorAll('[data-timer]')) {
      btn.onclick = () => setTimer(Number(btn.dataset.timer));
    }

    if (state.view === 'list') {
      dialog.querySelector('.listen-track.active')?.scrollIntoView({ block: 'nearest' });
    }
  }

  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); jumpTo(state.pos + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpTo(state.pos - 1); }
    else if (e.key === 'h' || e.key === 'H') { e.preventDefault(); state.masked = !state.masked; state.peekRevealed = false; render(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); void playCardAudio(current()); }
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    clearClock();
    stopPlayback({ quiet: true });
    dialog.remove();
  }, { once: true });

  document.body.append(dialog);
  render();
  dialog.showModal();
  return dialog;
}
