import { haptic } from './bridge.js';
import { deckCoverStyle } from './chrome.js';

export function updateStudyAccessory(page, deck) {
  const bar = document.getElementById('phone-mini-study');
  bar.hidden = !deck || deck.archived || !['bookshelf', 'reader', 'analytics'].includes(page);
  if (bar.hidden) return;
  const cover = bar.querySelector('.deck-cover');
  cover.style.cssText = deckCoverStyle(deck.id);
  cover.textContent = deck.lang === 'en' ? 'EN' : 'JP';
  const progress = `待学 ${deck.newCount + deck.dueCount} · 今日已学 ${deck.completedToday}`;
  bar.querySelector('strong').textContent = deck.title;
  bar.querySelector('small').textContent = progress;
  bar.setAttribute('aria-label', `继续学习，${deck.title}，${progress}`);
}

function bindDockScroll(app) {
  const root = document.getElementById('app');
  const stage = document.getElementById('view-stage');
  const offsets = new WeakMap();
  let scroller, anchor = 0;
  function expand() {
    root.classList.remove('phone-nav-compact');
    anchor = scroller?.scrollTop || 0;
  }
  // Scroll does not bubble. Capture it on the stage so replaced reader/list panes work too.
  stage.addEventListener('scroll', ({target}) => {
    if (!['home', 'bookshelf', 'reader', 'analytics', 'lexicon'].includes(app.activeTab) ||
        stage.inert || target.closest('.hidden-pane,dialog,.modal-backdrop,textarea')) return;
    const limit = target.scrollHeight - target.clientHeight;
    if (limit <= 0) return;
    const top = Math.max(0, Math.min(limit, target.scrollTop));
    if (scroller !== target) {
      scroller = target;
      anchor = offsets.get(target) || 0;
    }
    offsets.set(target, top);
    if (top < 24) expand();
    else if (root.classList.contains('phone-nav-compact')) {
      anchor = Math.max(anchor, top);
      if (anchor - top > 14) expand();
    } else {
      anchor = Math.min(anchor, top);
      if (top > 48 && top - anchor >= 24) {
        root.classList.add('phone-nav-compact');
        anchor = top;
      }
    }
  }, {capture:true, passive:true});
  return expand;
}

function bindTabLens(app, expand) {
  const root = document.getElementById('app');
  const tabs = document.getElementById('phone-tabs');
  const buttons = [...tabs.querySelectorAll('[data-tab]')];
  const lens = tabs.querySelector('.ios-tab-indicator');
  let press, frame, position, consumed = false;
  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    press = null;
    tabs.classList.remove('lens-pressed');
    lens.style.removeProperty('--lens-position');
  }
  function track() {
    frame = 0;
    const bound = Math.max(0, Math.min(buttons.length - 1, position));
    const overflow = position - bound;
    const resisted = bound + .14 * overflow / (1 + Math.abs(overflow));
    lens.style.setProperty('--lens-position', resisted * 100 + '%');
  }
  tabs.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || tabs.inert) return;
    consumed = false;
    if (root.classList.contains('phone-nav-compact')) return;
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    const first = buttons[0].getBoundingClientRect();
    press = {id:event.pointerId, start:event.clientX, firstCenter:first.left + first.width / 2, width:first.width, dragged:false};
    position = buttons.indexOf(button);
    tabs.classList.add('lens-pressed');
    track();
    if (event.isTrusted) button.setPointerCapture(event.pointerId);
  });
  tabs.addEventListener('pointermove', event => {
    if (press?.id !== event.pointerId) return;
    press.dragged ||= Math.abs(event.clientX - press.start) > 5;
    if (!press.dragged) return;
    position = (event.clientX - press.firstCenter) / press.width;
    if (!frame) frame = requestAnimationFrame(track);
  }, {passive:true});
  tabs.addEventListener('pointerup', event => {
    if (press?.id !== event.pointerId) return;
    const index = Math.round((event.clientX - press.firstCenter) / press.width);
    consumed = press.dragged;
    reset();
    if (consumed && !tabs.inert) {
      haptic('light');
      app.switchTab(buttons[Math.max(0, Math.min(buttons.length - 1, index))].dataset.tab);
    }
  });
  for (const type of ['lostpointercapture', 'pointercancel']) {
    tabs.addEventListener(type, event => { if (press?.id === event.pointerId) reset(); });
  }
  tabs.addEventListener('click', event => {
    if (tabs.inert || (consumed && event.detail)) return;
    if (event.isTrusted) haptic('light');
    if (root.classList.contains('phone-nav-compact')) return expand();
    const button = event.target.closest('[data-tab]');
    if (button) app.switchTab(button.dataset.tab);
  });
  return reset;
}

// Keep edge navigation separate from rating. Native scrolling and pinch zoom retain priority.
function bindEdgeBack(app) {
  let start;
  document.addEventListener('touchstart', event => {
    start = null;
    if (event.touches.length !== 1 || app.queueOpen || app.sidebarOpen || app.aiDrawer.isOpen ||
        event.target.closest('dialog,input,textarea,select,.status-filters,#phone-nav-dock') || document.querySelector('dialog[open]')) return;
    const detail = app.activeTab === 'bookshelf' && app.shelf.deck;
    const touch = event.touches[0];
    if ((detail || app.hasQueue) && touch.clientX < 28) {
      start = {x:touch.clientX, y:touch.clientY, id:touch.identifier, page:app.activeTab};
    }
  }, {passive:true});
  document.addEventListener('touchmove', event => {
    if (start && Math.abs(event.touches[0].clientY - start.y) >= 48) start = null;
  }, {passive:true});
  document.addEventListener('touchcancel', () => { start = null; }, {passive:true});
  document.addEventListener('touchend', event => {
    const origin = start;
    start = null;
    const touch = event.changedTouches[0];
    if (!origin || origin.id !== touch.identifier || origin.page !== app.activeTab ||
        touch.clientX - origin.x <= 72 || Math.abs(touch.clientY - origin.y) >= 48) return;
    if (event.cancelable) event.preventDefault(); // Avoid activating the row underneath on release.
    haptic();
    if (app.activeTab === 'bookshelf') app.shelf.open();
    else app.switchTab('home');
  }, {passive:false});
}

function bindKeyboard(app) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let frame, centered, centerFrame;
  const behavior = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(centerFrame);
    centerFrame = requestAnimationFrame(() => {
      const stage = centered?.closest('.study-stage-center');
      if (!stage || centered !== document.activeElement) return;
      const field = centered.getBoundingClientRect();
      const distance = field.top + field.height / 2 - stage.getBoundingClientRect().top - stage.clientHeight / 2;
      stage.scrollBy({top:distance, behavior:behavior()});
    });
  });
  function update() {
    frame = 0;
    const input = document.activeElement;
    const editing = input?.matches('input:not([type=checkbox],[type=radio],[type=range]),textarea,[contenteditable=true]');
    // WKWebView already adjusts innerHeight when it pans to the focused field.
    // Subtracting offsetTop again would put the accessory behind the keyboard.
    const obscured = Math.max(0, Math.round(innerHeight - viewport.height));
    const open = editing && Math.abs(viewport.scale - 1) < 0.02 && obscured > 100;
    root.style.setProperty('--kb-offset', (open ? obscured : 0) + 'px');
    if (root.classList.contains('ios-kb-open') !== Boolean(open)) {
      root.classList.toggle('ios-kb-open', Boolean(open));
      app.updateLayout();
    }
    if (!open) { resize.disconnect(); centered = null; return; }
    if (centered !== input && input.closest('#pane-dictation,#pane-study')) {
      centered = input;
      input.scrollIntoView({block:'center', container:'nearest', behavior:behavior()});
      resize.disconnect();
      // The keyboard can finish resizing after focus. Hints can also move the same field.
      const stage = input.closest('.study-stage-center');
      if (stage) resize.observe(stage);
      const article = input.closest('article');
      if (article) resize.observe(article);
    }
    // The shell's pages scroll internally. Keep its header inside the safe area.
    if (window.scrollY && input.closest('#pane-dictation,#pane-study')) window.scrollTo({top:0,behavior:'instant'});
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  document.addEventListener('focusin', schedule);
  document.addEventListener('focusout', schedule);
}

export function bindPhoneShell(app) {
  bindEdgeBack(app);
  bindKeyboard(app);
  const expand = bindDockScroll(app);
  const resetLens = bindTabLens(app, expand);
  const stage = document.getElementById('view-stage');
  const finishFade = event => {
    if (event.animationName === 'phoneTabOut') event.target.classList.remove('phone-tab-leave');
  };
  stage.addEventListener('animationend', finishFade);
  stage.addEventListener('animationcancel', finishFade);
  document.addEventListener('click', event => {
    const button = event.target.closest('button,summary');
    // Reveal and grade already emit feedback for their result.
    if (event.isTrusted && button && !button.closest('#phone-tabs') && !button.matches(':disabled,#btn-reveal-main,.rate-btn,#dict-submit-btn,#dict-giveup-btn')) haptic();
  }, true);
  return () => { expand(); resetLens(); };
}
