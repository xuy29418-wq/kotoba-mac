// Compact line symbols share the same inline SVG convention as the audio and search controls.
const paths = {
  settings: '<path d="m8.1 2.1.5-1h2.8l.5 1 .4 1.3 1.3.6 1.5-.4 1-.1 1.5 2.5-.6.9-1 1.1.1 1.6 1 1.1.5.9-1.5 2.5-1-.1-1.5-.4-1.3.7-.4 1.4-.5.9H8.6l-.5-.9-.4-1.4-1.3-.7-1.5.4-1 .1-1.5-2.5.5-.9 1-1.1V8.1l-1-1.1-.5-.9 1.5-2.5 1 .1 1.5.4 1.3-.6Z" transform="translate(0 1)"/><circle cx="10" cy="10" r="2.8"/>',
  profile: '<circle cx="10" cy="6.4" r="3.2"/><path d="M3 17c.5-6.6 13.5-6.6 14 0Z"/>',
  sidebar: '<rect x="2" y="3.5" width="16" height="13" rx="2.6"/><path d="M7.2 4v12M4.4 7h.6m-.6 3h.6"/>',
  queue: '<path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h9"/>',
  search: '<circle cx="9.2" cy="9.2" r="5.6"/><path d="m13.5 13.5 3.6 3.6"/>',
  undo: '<path d="M4.2 8.2H12a4.3 4.3 0 1 1 0 8.6H9.2"/><path d="M7.2 5 3.8 8.2l3.4 3.2"/>',
  close: '<path d="m6 6 8 8m0-8-8 8"/>',
  play: '<path d="m6 3.8 10 6.2-10 6.2z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M5 4h3.5v12H5zm6.5 0H15v12h-3.5z" fill="currentColor" stroke="none"/>',
  previousTrack: '<path d="M3 4h2.5v12H3zm13 0L6 10l10 6z" fill="currentColor" stroke="none"/>',
  nextTrack: '<path d="M14.5 4H17v12h-2.5zM4 4v12l10-6z" fill="currentColor" stroke="none"/>',
  add: '<path d="M10 4v12M4 10h12"/>',
  study: '<path d="M3.5 9.2 10 3.6l6.5 5.6v6.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M8 17.2v-4.6h4v4.6"/>',
  dictation: '<path d="M2.5 8.5v3m3-5.5v8m3.4-10.5v13m3.5-10v7m3.3-9v10m2.3-6.5v3"/>',
  reader: '<path d="M10 5.2Q6 2.6 2 4.2v11.5q4-1.4 8 1 4-2.4 8-1V4.2q-4-1.6-8 1Zm0 0v11.2"/>',
  bookshelf: '<path d="M3 4h5.5l1.8 2H17v9.5H3zM5.5 9h9m-9 3h6"/>',
  lexicon: '<rect x="2.5" y="3.5" width="3.8" height="13" rx="1.1"/><rect x="7.4" y="3.5" width="3.8" height="13" rx="1.1"/><path d="m12.4 5.2 3.3-.9 2.7 11.4-3.3.9z"/>',
  analytics: '<path d="M3 16.5h14"/><rect x="3.2" y="10" width="2.8" height="4.5" rx=".7"/><rect x="8.6" y="6.5" width="2.8" height="8" rx=".7"/><rect x="14" y="3.2" width="2.8" height="11.3" rx=".7"/>',
  deck: '<rect x="3.2" y="3.2" width="5.5" height="5.5" rx="1.2"/><rect x="11.3" y="3.2" width="5.5" height="5.5" rx="1.2"/><rect x="3.2" y="11.3" width="5.5" height="5.5" rx="1.2"/><rect x="11.3" y="11.3" width="5.5" height="5.5" rx="1.2"/>',
  exam: '<rect x="4" y="3.5" width="12" height="14" rx="2"/><path d="M7.5 2.5h5V5h-5zM7 8h6m-6 3h6m-6 3h3"/>',
  inbox: '<path d="m2.5 11.5 3-7h9l3 7v4.2a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Zm0 0H7l1.2 2h3.6l1.2-2h4.5"/>',
  eye: '<path d="M1.5 10s3-6 8.5-6 8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6Z"/><circle cx="10" cy="10" r="2.5"/>',
  star: '<path d="m10 2.3 2.4 4.8 5.3.8-3.9 3.8.9 5.4-4.7-2.5-4.7 2.5.9-5.4-3.9-3.8 5.3-.8Z"/>',
  mistakes: '<path d="M3 9a7 7 0 1 1 1.8 6M2.5 4.5v5h5M10 6v4.2l2.8 1.6"/>',
  chevron: '<path d="m5 8 5 5 5-5"/>',
  theme: '<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 1 0 14Z" fill="currentColor" stroke="none"/>',
  help: '<circle cx="10" cy="10" r="7.5"/><path d="M8 7.4a2.2 2.2 0 0 1 4.3.5c0 1.6-2.4 1.8-2.4 3.6m0 2.5h.1"/>',
  tutor: '<path d="m8.4 3 1.5 4.8 4.6 1.7-4.6 1.6-1.5 4.8-1.5-4.8-4.6-1.6 4.6-1.7Zm6.8-1.2.7 2.2 2.2.8-2.2.8-.7 2.2-.8-2.2-2.1-.8 2.1-.8Z"/>',
};

export function icon(name, cls = '') {
  return `<svg class="symbol${cls ? ' ' + cls : ''}" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

const coverColors = [
  ['#2c8cff', '#5856d6'], ['#ff375f', '#ff9f0a'], ['#30d158', '#0a84ff'],
  ['#bf5af2', '#ff375f'], ['#64d2ff', '#5e5ce6'], ['#ff9f0a', '#ff453a'],
];

// Keep a deck's artwork when it is filtered, pinned, renamed or opened on the phone.
export function deckCoverColors(id) {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.codePointAt(0)) >>> 0;
  return coverColors[hash % coverColors.length];
}

export function deckCoverStyle(id) {
  const [start, end] = deckCoverColors(id);
  return `--cover-start:${start};--cover-end:${end}`;
}

// Let the shell mount the view's already-bound controls after each render.
export function publishToolbar(container) {
  container.dispatchEvent(new CustomEvent('workspace-render', { bubbles: true }));
}

const motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
export function prefersReducedMotion() {
  return Boolean(motionPreference?.matches);
}

// Only direct desktop interactions animate. Programmatic navigation can dismiss synchronously.
const closingTimers = new WeakMap();

export function cancelCloseMotion(el) {
  clearTimeout(closingTimers.get(el));
  closingTimers.delete(el);
  el.classList.remove('is-closing');
}

export function closeWithMotion(el, event, finish) {
  el.inert = true;
  if (event?.isTrusted && !document.documentElement.classList.contains('platform-ios') && !prefersReducedMotion()) {
    if (closingTimers.has(el)) return;
    el.classList.add('is-closing');
    closingTimers.set(el, setTimeout(() => {
      cancelCloseMotion(el);
      finish();
    }, 170));
  } else {
    cancelCloseMotion(el);
    finish();
  }
}

// Delegate hover entry because toolbar controls move between the pane and the titlebar.
export function bindGlassSheen(root) {
  const selector = '.liquid-dock, .topbar .mode-seg, .action-group, .omni, .glass.round';
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let surface, frame, x, y;
  function paint() {
    frame = 0;
    if (!surface?.isConnected) return leave();
    const bounds = surface.getBoundingClientRect();
    surface.style.setProperty('--gx', (x - bounds.left) + 'px');
    surface.style.setProperty('--gy', (y - bounds.top) + 'px');
    surface.classList.add('has-sheen');
  }
  function move(event) {
    x = event.clientX;
    y = event.clientY;
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function leave() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!surface) return;
    surface.removeEventListener('pointermove', move);
    surface.removeEventListener('pointerleave', leave);
    surface.classList.remove('has-sheen');
    surface.style.removeProperty('--gx');
    surface.style.removeProperty('--gy');
    surface = null;
  }
  root.addEventListener('pointerover', event => {
    if (motion.matches || event.pointerType === 'touch') return;
    const next = event.target.closest(selector);
    if (next === surface) return;
    leave();
    if (!next) return;
    surface = next;
    surface.addEventListener('pointermove', move, { passive: true });
    surface.addEventListener('pointerleave', leave);
    move(event);
  }, { passive: true });
  motion.addEventListener('change', leave);
  window.addEventListener('blur', leave);
}

export function floatingDock(left, center, right) {
  return `<div class="study-dock"><div class="liquid-dock">
    <div class="dock-side">${left}</div><div class="dock-divider" aria-hidden="true"></div>
    <div class="dock-center">${center}</div><div class="dock-divider" aria-hidden="true"></div>
    <div class="dock-side">${right}</div></div></div>`;
}

export function snapshotSegThumb(slot) {
  const seg = slot?.matches('[data-segment]') ? slot : slot?.querySelector('.mode-seg');
  const active = seg?.querySelector('button[aria-pressed=true], .seg-btn.active');
  if (!seg || !active) return null;
  const key = seg.getAttribute('aria-label') || Array.from(seg.querySelectorAll('.seg-btn')).map(b => b.textContent).join('|');
  const moving = seg.querySelector('.seg-thumb');
  const rect = moving?.getBoundingClientRect();
  return {
    key,
    left: moving ? rect.left - seg.getBoundingClientRect().left - seg.clientLeft + seg.scrollLeft : active.offsetLeft,
    top: moving ? rect.top - seg.getBoundingClientRect().top - seg.clientTop + seg.scrollTop : active.offsetTop,
    width: rect?.width || active.offsetWidth,
    height: active.offsetHeight,
  };
}

export function animateSegThumb(slot, prev) {
  if (!prev || prefersReducedMotion()) return;
  const seg = slot?.matches('[data-segment]') ? slot : slot?.querySelector('.mode-seg');
  const active = seg?.querySelector('button[aria-pressed=true], .seg-btn.active');
  if (!seg || !active) return;
  const key = seg.getAttribute('aria-label') || Array.from(seg.querySelectorAll('.seg-btn')).map(b => b.textContent).join('|');
  if (key !== prev.key) return;
  const nextLeft = active.offsetLeft;
  const nextWidth = active.offsetWidth;
  const nextHeight = active.offsetHeight;
  if (!nextWidth || !prev.width) return;
  const dy = prev.top - active.offsetTop;
  if (Math.abs(prev.left - nextLeft) < 1 && Math.abs(dy) < 1 && Math.abs(prev.width - nextWidth) < 1) return;

  seg.querySelector('.seg-thumb')?.remove();
  const thumb = document.createElement('span');
  thumb.className = 'seg-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  thumb.style.left = `${nextLeft}px`;
  thumb.style.top = `${active.offsetTop}px`;
  thumb.style.width = `${nextWidth}px`;
  thumb.style.height = `${nextHeight}px`;
  seg.classList.add('is-sliding');
  seg.prepend(thumb);

  const dx = prev.left - nextLeft;
  const anim = thumb.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scaleX(${prev.width / nextWidth})` },
      { transform: 'none' },
    ],
    { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'none' },
  );
  const stop = () => { if (prefersReducedMotion()) anim.finish(); };
  motionPreference?.addEventListener('change', stop);
  const cleanup = () => {
    motionPreference?.removeEventListener('change', stop);
    if (thumb.parentNode !== seg) return;
    thumb.remove();
    seg.classList.remove('is-sliding');
  };
  anim.addEventListener('finish', cleanup, { once: true });
  anim.addEventListener('cancel', cleanup, { once: true });
}

export const exampleIndicator = '<span class="ex-indicator" aria-hidden="true"><span class="ex-play-dot">▶</span><span class="ex-eq"><i></i><i></i><i></i></span></span>';

export function queueControl(modifier) {
  return `<button class="dock-icon-btn" data-dock-queue aria-controls="app-queue" title="今日队列 ${modifier}.">${icon('queue')}</button>`;
}
