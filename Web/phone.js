import { haptic } from './bridge.js';

// Keep edge navigation separate from rating. Native scrolling and pinch zoom retain priority.
function bindEdgeBack(app) {
  let start;
  document.addEventListener('touchstart', event => {
    start = null;
    if (event.touches.length !== 1 || app.queueOpen || app.sidebarOpen || app.aiDrawer.isOpen ||
        event.target.closest('dialog,input,textarea,select,.status-filters') || document.querySelector('dialog[open]')) return;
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

function bindKeyboard() {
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
    root.classList.toggle('ios-kb-open', Boolean(open));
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
  bindKeyboard();
  document.addEventListener('click', event => {
    const button = event.target.closest('button,summary');
    // Reveal and grade already emit feedback for their result.
    if (event.isTrusted && button && !button.matches(':disabled,#btn-reveal-main,.rate-btn,#dict-submit-btn,#dict-giveup-btn')) haptic();
  }, true);
}
