// MOJiTest-inspired Listen-Study (听学) audio loop player — card & list views, masking, and timer.
import { iosShell, rpc, stopAudio, playCardAudio, showToast } from './bridge.js';
import { icon, prefersReducedMotion } from './chrome.js';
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

function captureFocusSelector(dialog) {
  const el = document.activeElement;
  if (!el || !dialog.contains(el)) return null;
  if (el.id) return `#${el.id}`;
  for (const attr of ['data-view', 'data-interval', 'data-repeat', 'data-timer', 'data-track-play']) {
    if (el.hasAttribute(attr)) return `[${attr}="${el.getAttribute(attr)}"]`;
  }
  return null;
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

  function cleanup() {
    clearClock();
    stopPlayback({ quiet: true });
    if (activeCleanup === cleanup) activeCleanup = null;
    if (dialog.open) dialog.close();
    dialog.remove();
  }
  activeCleanup = cleanup;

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
        render({ preserveScroll: true });
      } else if (state.loop) {
        if (state.shuffled) state.order = shuffleIndices(state.cards.length, -1);
        state.pos = 0;
        state.peekRevealed = false;
        render({ preserveScroll: true });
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
          ${iosShell ? '' : `<div class="listen-card-tools">
            <button type="button" class="btn btn-ghost btn-xs rim-mask-btn ${state.masked ? 'is-on' : ''}" id="listen-eye-btn" title="切换遮眼自测 (H)">
              <img class="rim-chibi-ico" src="assets/${state.masked ? 'rim-cover.png' : 'rim-open.png'}" alt="" />
              <span>${state.masked ? '遮罩中' : '遮眼自测'}</span>
            </button>
            <button type="button" class="btn btn-ghost btn-xs" id="listen-star-btn" title="收藏星标">
              ${card.starred ? '★ 已星标' : '☆ 星标'}
            </button>
          </div>`}
        </div>

        <div class="listen-hero-block">
          <h2 class="listen-word ${card.lang !== 'en' ? 'jp-serif' : ''}" lang="${escapeHtml(card.lang || 'ja')}">
            ${!hideAnswer && card.furigana?.includes('[') ? renderFurigana(card.furigana) : escapeHtml(card.word)}
          </h2>
          <div class="listen-phonetics-row">
            <div class="listen-phonetics ${hideAnswer ? 'is-masked' : ''}" ${hideAnswer ? 'aria-hidden="true"' : ''}>
              ${phonetics(card)}
            </div>
            <button type="button" class="listen-replay-btn" id="listen-replay-word" title="重播发音 (R)" aria-label="重播发音">
              ${ICON_SPEAKER}
            </button>
          </div>
        </div>

        <div class="listen-cutline" aria-hidden="true"></div>

        <div class="listen-answer-zone ${hideAnswer ? 'is-masked' : ''}" id="listen-answer-zone"
          ${state.masked ? `role="button" tabindex="0" aria-label="${hideAnswer ? '显露当前词条释义' : '重新遮住当前词条释义'}"` : ''}
          title="${hideAnswer ? '点击显露当前释义' : ''}">
          <div class="listen-meaning" ${hideAnswer ? 'aria-hidden="true"' : ''}>${escapeHtml(card.meaning || '暂无释义')}</div>
          ${ex ? `
            <div class="listen-example" ${hideAnswer ? 'aria-hidden="true"' : ''}>
              <div class="listen-example-jp">${exampleText(card, ex)}</div>
              ${ex.meaning ? `<div class="listen-example-zh">${escapeHtml(ex.meaning)}</div>` : ''}
            </div>
          ` : ''}
          ${hideAnswer ? '<span class="listen-peek-hint"><img class="rim-peek-sticker" src="assets/rim-cover.png" alt="" /><span>' + (iosShell ? '轻点显露当前释义' : '点击此处或按 H 显露当前释义') + '</span></span>' : ''}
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
          const hideAnswer = state.masked && !(active && state.peekRevealed);
          return `
            <div class="listen-track ${active ? 'active' : ''}" data-pos="${pos}">
              <div class="listen-track-main">
                <span class="listen-track-num">${active && state.playing ? '<span class="wave-bars"><i></i><i></i><i></i></span>' : pos + 1}</span>
                <div class="listen-track-text">
                  <div class="listen-track-head">
                    <strong class="${c.lang !== 'en' ? 'jp-serif' : ''}">${escapeHtml(c.word)}</strong>
                    ${c.reading ? `<span class="lex-pipe" aria-hidden="true">|</span><span class="listen-track-reading ${hideAnswer ? 'is-masked' : ''}" ${hideAnswer ? 'aria-hidden="true"' : ''}>${escapeHtml(c.reading)}</span>` : ''}
                    ${c.pitch ? `<span class="pitch-mini">${escapeHtml(c.pitch)}</span>` : ''}
                  </div>
                  <div class="listen-track-meaning ${hideAnswer ? 'is-masked' : ''}" ${hideAnswer ? 'aria-hidden="true"' : ''}>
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
    if (!iosShell && !state.showSettings) return '';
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

  function render({ scrollActive = false, preserveScroll = !scrollActive } = {}) {
    const focusSel = captureFocusSelector(dialog);
    const prevBody = dialog.querySelector('.listen-body');
    const prevScroll = prevBody ? prevBody.scrollTop : 0;

    const card = current();
    const remain = state.timerEndsAt ? Math.max(0, state.timerEndsAt - Date.now()) : 0;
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
          ${remain > 0 ? `<span class="listen-timer-badge" id="listen-timer-badge">${formatClock(remain)}</span>` : ''}
        </div>
        ${iosShell ? `<div class="listen-head-tools">
          <button type="button" id="listen-eye-btn" aria-label="遮眼自测" aria-pressed="${state.masked}">${icon('eye')}</button>
          <button type="button" id="listen-star-btn" aria-label="重点星标" aria-pressed="${Boolean(card.starred)}">${icon('star')}</button>
        </div>` : `<div class="listen-view-seg" role="group" aria-label="听学视图">
          <button type="button" data-view="card" aria-pressed="${state.view === 'card'}">卡片</button>
          <button type="button" data-view="list" aria-pressed="${state.view === 'list'}">列表</button>
        </div>`}
        ${iosShell ? '' : '<button type="button" class="btn btn-ghost btn-xs" id="listen-close-btn" title="关闭 (Esc)" aria-label="关闭">✕</button>'}
      </header>

      ${iosShell ? '<div class="listen-content">' : ''}
      <div class="listen-body" data-view-mode="${state.view}">
        ${iosShell && state.view === 'list' ? `<div class="listen-queue-head"><h4>队列</h4>${orderControls}</div>` : ''}
        ${state.view === 'card' ? renderCardBody(card) : renderListBody()}
      </div>

      ${renderSettingsBar()}
      ${iosShell ? '</div>' : ''}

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

    dialog.querySelector('#listen-close-btn').onclick = () => dialog.close();
    for (const btn of dialog.querySelectorAll('[data-view]')) {
      btn.onclick = () => {
        const switchingToList = btn.dataset.view === 'list' && state.view !== 'list';
        state.view = btn.dataset.view;
        render({ scrollActive: switchingToList });
      };
    }
    dialog.querySelector('#listen-queue-btn')?.addEventListener('click', () => {
      state.view = state.view === 'card' ? 'list' : 'card';
      render({scrollActive:state.view === 'list'});
    });
    dialog.querySelector('#listen-play-btn').onclick = togglePlay;
    dialog.querySelector('#listen-prev-btn').onclick = () => jumpTo(state.pos - 1);
    dialog.querySelector('#listen-next-btn').onclick = () => jumpTo(state.pos + 1);
    dialog.querySelector('#listen-order-btn')?.addEventListener('click', () => {
      const curIdx = state.order[state.pos];
      state.shuffled = !state.shuffled;
      if (state.shuffled) {
        state.order = shuffleIndices(state.cards.length, curIdx);
        state.pos = 0;
      } else {
        state.order = state.cards.map((_, i) => i);
        state.pos = curIdx;
      }
      render({ scrollActive: state.view === 'list' });
    });
    dialog.querySelector('#listen-loop-btn')?.addEventListener('click', () => { state.loop = !state.loop; render({ preserveScroll: true }); });
    dialog.querySelector('#listen-settings-btn').onclick = event => {
      state.showSettings = !state.showSettings;
      if (!iosShell) return render({preserveScroll:true});
      event.currentTarget.setAttribute('aria-expanded', String(state.showSettings));
      dialog.querySelector('.listen-settings-drawer').inert = !state.showSettings;
    };

    const eyeBtn = dialog.querySelector('#listen-eye-btn');
    if (eyeBtn) eyeBtn.onclick = () => { state.masked = !state.masked; state.peekRevealed = false; render({ preserveScroll: true }); };
    const answerZone = dialog.querySelector('#listen-answer-zone');
    if (answerZone) {
      const togglePeek = () => {
        if (state.masked) { state.peekRevealed = !state.peekRevealed; render({ preserveScroll: true }); }
      };
      answerZone.onclick = togglePeek;
      answerZone.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); togglePeek(); }
      };
    }
    const replayBtn = dialog.querySelector('#listen-replay-word');
    if (replayBtn) replayBtn.onclick = replayCurrent;
    const starBtn = dialog.querySelector('#listen-star-btn');
    if (starBtn) starBtn.onclick = async () => {
      const c = current();
      const prev = c.starred;
      c.starred = prev ? 0 : 1;
      try {
        await rpc('updateCardMeta', { cardId: c.id, starred: Boolean(c.starred) });
        onCardUpdated?.(c);
      } catch (err) {
        c.starred = prev;
        showToast(`星标更新失败：${err.message || err}`, 'error');
      }
      if (dialog.isConnected) render({ preserveScroll: true });
    };

    for (const row of dialog.querySelectorAll('.listen-track[data-pos]')) {
      row.onclick = (e) => {
        if (e.target.closest('[data-track-play]')) return;
        const pos = Number(row.dataset.pos);
        if (pos === state.pos && state.masked) {
          state.peekRevealed = !state.peekRevealed;
          render({ preserveScroll: true });
          return;
        }
        jumpTo(pos, state.playing);
      };
    }
    for (const btn of dialog.querySelectorAll('[data-track-play]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        const pos = Number(btn.dataset.trackPlay);
        state.pos = pos;
        state.peekRevealed = false;
        if (state.playing) {
          void runLoop();
        } else {
          render({ preserveScroll: true });
          void playCardAudio(current());
        }
      };
    }
    for (const btn of dialog.querySelectorAll('[data-interval]')) {
      btn.onclick = () => { state.intervalMs = Number(btn.dataset.interval); render({ preserveScroll: true }); };
    }
    for (const btn of dialog.querySelectorAll('[data-repeat]')) {
      btn.onclick = () => { state.repeats = Number(btn.dataset.repeat); render({ preserveScroll: true }); };
    }
    const exBtn = dialog.querySelector('#listen-toggle-ex');
    if (exBtn) exBtn.onclick = () => { state.withExample = !state.withExample; render({ preserveScroll: true }); };
    for (const btn of dialog.querySelectorAll('[data-timer]')) {
      btn.onclick = () => setTimer(Number(btn.dataset.timer));
    }

    const nextBody = dialog.querySelector('.listen-body');
    if (nextBody && preserveScroll) {
      nextBody.scrollTop = prevScroll;
    } else if (state.view === 'list' && scrollActive) {
      dialog.querySelector('.listen-track.active')?.scrollIntoView({ block: 'nearest' });
    }
    if (iosShell && prevBody && prevBody.dataset.viewMode !== state.view && !prefersReducedMotion()) {
      prevBody.inert = true;
      prevBody.setAttribute('aria-hidden', 'true');
      prevBody.classList.add('listen-outgoing');
      for (const node of prevBody.querySelectorAll('[id]')) node.removeAttribute('id');
      nextBody.after(prevBody);
      prevBody.scrollTop = prevScroll;
      nextBody.classList.add('listen-incoming');
      // Re-rendering also removes the outgoing copy immediately on another tap.
      const remove = () => prevBody.remove();
      prevBody.addEventListener('animationend', remove, {once:true});
      prevBody.addEventListener('animationcancel', remove, {once:true});
    }
    if (focusSel) {
      dialog.querySelector(focusSel)?.focus({ preventScroll: true });
    }
  }

  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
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
      render({ preserveScroll: true });
    }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); replayCurrent(); }
  });
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  dialog.addEventListener('close', cleanup, { once: true });

  document.body.append(dialog);
  render({ scrollActive: true });
  dialog.showModal();
  if (iosShell) presentSheet(dialog);
  return dialog;
}
