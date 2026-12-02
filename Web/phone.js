import { haptic, rpc, showToast } from './bridge.js';
import { deckCoverColors, deckCoverStyle, prefersReducedMotion } from './chrome.js';

export const nativeChrome = window.__KOTOBA_IOS_NATIVE_CHROME__ === true;
const browseTabs = ['home', 'bookshelf', 'reader', 'analytics'];
const subtitle = deck => `待学 ${(deck.newAvailable ?? deck.newCount) + (deck.reviewAvailable ?? deck.dueCount)} · 今日已学 ${deck.completedToday}`;

// Integrate in seconds at up to 1/120s per step. A ProMotion display can paint
// every step; on slower displays all axes still advance on the same clock.
export function phoneSpring(initial, draw, response = .38, damping = .86) {
  const value = {...initial}, velocity = {}, travel = {}, keys = Object.keys(initial);
  const omega = 2 * Math.PI / response;
  let frame = 0, last, target, complete;
  function stop() { cancelAnimationFrame(frame); frame = 0; complete = null; }
  function tick(now) {
    let remaining = Math.min(.064, Math.max(0, (now - last) / 1000));
    last = now;
    while (remaining > 0) {
      const dt = Math.min(remaining, 1 / 120);
      for (const key of keys) {
        velocity[key] += ((target[key] - value[key]) * omega * omega - 2 * damping * omega * velocity[key]) * dt;
        value[key] += velocity[key] * dt;
      }
      remaining -= dt;
    }
    if (prefersReducedMotion() || keys.every(k => Math.abs(target[k] - value[k]) < .0008 * travel[k] && Math.abs(velocity[k]) < .018 * travel[k])) {
      Object.assign(value, target);
      frame = 0;
      draw(value);
      const done = complete;
      complete = null;
      keys.forEach(k => velocity[k] = 0);
      done?.();
    } else {
      draw(value);
      frame = requestAnimationFrame(tick);
    }
  }
  function to(destination, speed = {}, done) {
    cancelAnimationFrame(frame);
    target = destination;
    complete = done;
    for (const key of keys) {
      velocity[key] = speed[key] ?? velocity[key] ?? 0;
      travel[key] = Math.max(1, Math.abs(target[key] - value[key]));
    }
    if (prefersReducedMotion()) {
      stop();
      Object.assign(value, destination);
      draw(value);
      done?.();
    } else {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function track(next) {
    stop();
    Object.assign(value, next);
    for (const key of keys) velocity[key] = 0;
    draw(value);
  }
  return {value, velocity, to, stop, track};
}

export function releaseTracker(x, y, time) {
  let vx = 0, vy = 0;
  return (nx, ny, now) => {
    const elapsed = Math.max(1, now - time);
    const weight = 1 - Math.exp(-elapsed / 32);
    vx += ((nx - x) * 1000 / elapsed - vx) * weight;
    vy += ((ny - y) * 1000 / elapsed - vy) * weight;
    x = nx; y = ny; time = now;
    return {vx, vy};
  };
}

const unit = n => Math.max(0, Math.min(1, n));

// WWDC18 Designing Fluid Interfaces: rubber-banding, derivative velocity handoff, and deceleration projection.
function rubberBand(offset, dimension) {
  if (!offset) return 0;
  const c = 0.55, abs = Math.abs(offset);
  return Math.sign(offset) * (abs * c * dimension) / (dimension + c * abs);
}
function rubberBandDerivative(offset, dimension) {
  const c = 0.55, denom = dimension + c * Math.abs(offset);
  return (c * dimension * dimension) / (denom * denom);
}
function project(velocity, deceleration = 0.996) {
  return (velocity / 1000) * deceleration / (1 - deceleration);
}

const sheetControllers = new WeakMap();
const SHEET_SELECTOR = 'dialog.deck-sheet[open],dialog.listen-sheet[open],#app-queue:not(.collapsed)';

function sheetState(el) {
  let state = sheetControllers.get(el);
  if (state) return state;
  const draw = ({ y }) => {
    const h = Math.max(220, el.offsetHeight || 360);
    const alpha = unit(1 - Math.max(0, y) / h);
    el.style.transform = Math.abs(y) > 0.05 ? `translate3d(0,${y.toFixed(2)}px,0)` : '';
    el.style.setProperty('--sheet-backdrop-alpha', alpha.toFixed(3));
    if (el.id === 'app-queue') {
      const scrim = document.getElementById('phone-scrim');
      if (scrim) scrim.style.opacity = Math.abs(y) > 0.05 ? String(alpha) : '';
    }
  };
  state = {
    spring: phoneSpring({ y: 0 }, draw, 0.34, 0.88),
    closing: false,
    reset() {
      this.spring.track({y:0});
      this.closing = false;
      el.classList.remove('sheet-dragging');
      el.style.removeProperty('transform');
      el.style.removeProperty('--sheet-backdrop-alpha');
      if (el.id === 'app-queue') {
        document.getElementById('phone-scrim')?.style.removeProperty('opacity');
      }
    }
  };
  sheetControllers.set(el, state);
  return state;
}

export function presentSheet(el) {
  if (!el) return;
  const state = sheetState(el);
  state.reset();
  if (prefersReducedMotion()) return;
  const h = Math.max(220, el.offsetHeight || 360);
  el.classList.add('sheet-dragging');
  state.spring.track({ y: h });
  state.spring.to({ y: 0 }, {}, () => el.classList.remove('sheet-dragging'));
}

export function dismissSheet(el, onClose, velocity = 0) {
  if (!el) return onClose?.();
  const state = sheetState(el);
  if (state.closing) return;
  state.closing = true;
  el.classList.add('sheet-dragging');
  const height = Math.max(220, el.offsetHeight || 360);
  state.spring.to({y:height + 32}, {y:Math.max(velocity, 0)}, () => {
    onClose?.();
    state.reset();
  });
}

// Keep document scrolling in WKWebView while settled so UIKit's tab bar still
// follows it. During a flight the same page is pinned at its measured offset.
export function deckZoom({layer, underlay, source, sourceRect, cover, scroller, onClose, animateOpen}) {
  const page = layer.firstElementChild;
  const spacer = document.createElement('div');
  spacer.setAttribute('aria-hidden','true');
  const ghost = document.createElement('div');
  ghost.className = 'shared-cover-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  const base = sourceRect;
  const style = getComputedStyle(source);
  Object.assign(ghost.style, {width:sourceRect.width + 'px', height:sourceRect.height + 'px',
    backgroundImage:style.backgroundImage, backgroundColor:style.backgroundColor,
    borderRadius:style.borderRadius, fontSize:style.fontSize, letterSpacing:style.letterSpacing});
  ghost.textContent = cover.textContent;
  const closed = () => ({p:0, x:sourceRect.left, y:sourceRect.top, sx:sourceRect.width / innerWidth,
    sy:sourceRect.height / innerHeight, gx:sourceRect.left, gy:sourceRect.top, gw:sourceRect.width, gh:sourceRect.height});
  let opened, flying = false, closing = false, drag, observer;
  const spring = phoneSpring(closed(), v => {
    if (!flying) return;
    const p = unit(v.p);
    layer.style.transform = `translate3d(${v.x}px,${v.y}px,0) scale(${v.sx},${v.sy})`;
    layer.style.opacity = String(Math.min(1, p * 3.5));
    underlay.style.transform = `scale(${1 - .06*p})`;
    underlay.style.opacity = String(1 - .58*p);
    ghost.style.transform = `translate3d(${v.gx}px,${v.gy}px,0) scale(${v.gw/base.width},${v.gh/base.height})`;
  }, .34, .92);
  function pin() {
    if (flying) return;
    const rect = cover.getBoundingClientRect();
    opened = {p:1,x:0,y:0,sx:1,sy:1,gx:rect.left,gy:rect.top,gw:rect.width,gh:rect.height};
    const top = page.getBoundingClientRect().top;
    // Reserve live content height as async word rows arrive during the flight.
    const reserveHeight = () => {
      spacer.style.height = Math.max(innerHeight, page.offsetHeight) + 'px';
    };
    reserveHeight();
    observer = new ResizeObserver(reserveHeight);
    observer.observe(page);
    layer.classList.add('flying');
    layer.before(spacer);
    page.style.marginTop = top + 'px';
    source.style.visibility = cover.style.visibility = 'hidden';
    document.body.append(ghost);
    flying = true;
  }
  function unpin() {
    flying = false;
    observer?.disconnect();
    const scroll = scroller.scrollTop;
    spacer.remove();
    layer.classList.remove('flying');
    for (const key of ['transform','opacity']) layer.style.removeProperty(key);
    page.style.removeProperty('margin-top');
    scroller.scrollTop = scroll;
    ghost.remove();
    source.style.removeProperty('visibility');
    cover.style.removeProperty('visibility');
  }
  function measureSource() {
    // Read the real square without its underlay recession or transient press scale.
    const transform = underlay.style.transform;
    underlay.style.transform = 'none';
    const rect = source.getBoundingClientRect();
    if (rect.width && rect.height) sourceRect = rect;
    underlay.style.transform = transform;
  }
  function settle(close, velocity) {
    if (close) measureSource();
    closing = close;
    if (prefersReducedMotion()) {
      spring.stop();
      if (flying) unpin();
      if (close) onClose();
      return;
    }
    if (!flying) {
      pin();
      spring.track(opened);
    }
    spring.to(close ? closed() : opened, velocity, () => {
      unpin();
      if (close) onClose();
    });
  }
  if (animateOpen && !prefersReducedMotion()) {
    pin();
    spring.track(closed());
    settle(false);
  } else {
    underlay.style.transform = 'scale(.94)';
    underlay.style.opacity = '.42';
  }
  function moved(start, dx, dy) {
    const distance = unit(Math.max(dx / innerWidth, dy / innerHeight));
    const scale = 1 - .28 * distance;
    return {p:start.p * (1-distance), x:start.x + dx, y:start.y + dy,
      sx:start.sx * scale, sy:start.sy * scale,
      gx:start.x + dx + (start.gx-start.x)*scale, gy:start.y + dy + (start.gy-start.y)*scale,
      gw:start.gw*scale, gh:start.gh*scale};
  }
  return {
    close:() => settle(true),
    begin() {
      if (prefersReducedMotion()) return;
      if (!flying) { pin(); spring.track(opened); }
      spring.stop();
      closing = false;
      drag = {...spring.value};
    },
    move(dx,dy) { if (drag) spring.track(moved(drag,dx,dy)); },
    end(dx,dy,vx,vy,commit) {
      if (!drag) return settle(commit);
      const now = moved(drag,dx,dy), next = moved(drag,dx+vx*.001,dy+vy*.001);
      const velocity = Object.fromEntries(Object.keys(now).map(k => [k,(next[k]-now[k])*1000]));
      drag = null;
      spring.track(now);
      settle(commit, velocity);
    },
    resize() {
      if (flying) { spring.stop(); unpin(); }
      drag = null;
      measureSource();
      underlay.style.transform = 'scale(.94)';
      if (closing) onClose();
    },
    dispose() {
      spring.stop();
      if (flying) unpin();
      underlay.style.removeProperty('transform');
      underlay.style.removeProperty('opacity');
    }
  };
}

export function syncPhoneChrome(app) {
  if (!nativeChrome) return;
  const deck = app.state.decks.find(d => d.id === app.state.settings.activeDeckId && !d.archived);
  const page = app.activeTab;
  const readerPanel = page === 'reader' && (!app.views.reader.shelfCollapsed || Boolean(app.views.reader.lookupState));
  const color = deckCoverColors(deck?.id || '')[0];
  const data = {
    page, tab: app.lastBrowseTab, theme: app.state.settings.theme,
    drawerOpen: app.sidebarOpen, detail: page === 'lexicon'
      ? app.views.lexicon.container.classList.contains('phone-detail') : page === 'bookshelf' && Boolean(app.shelf.deck),
    detailPinned: Boolean(app.shelf.deck?.pinned), detailArchived: Boolean(app.shelf.deck?.archived),
    canListen: page === 'lexicon' && Boolean(app.views.lexicon.cards.length),
    readerShelfOnly: readerPanel && !app.aiDrawer.isOpen,
    activeDeck: app.state.settings.activeDeckId,
    deckRows: app.sidebarOpen ? app.state.decks.filter(d => !d.archived).map(d => ({
      id:d.id, title:d.title, group:d.groupName || '我的词书', count:d.total,
      badge:d.lang === 'en' ? 'EN' : 'JP', colors:deckCoverColors(d.id)
    })) : [],
    scopeCounts: ['all','starred','mistakes-today'].map(id => app.deckTotals?.[id] || 0),
    focusMode: app.hasQueue, panelOpen: app.sidebarOpen || app.queueOpen || app.aiDrawer.isOpen || readerPanel,
    paletteOpen: app.palette.isOpen,
    modalOpen: Boolean(document.querySelector('dialog[open], .modal-backdrop:not(.hidden):not([hidden]):not(.hidden-pane *)')),
    keyboardOpen: document.documentElement.classList.contains('ios-kb-open'),
    hasActiveDeck: Boolean(deck), deckTitle: deck?.title || '', deckSubtitle: deck ? subtitle(deck) : '',
    deckBadge: deck?.lang === 'en' ? 'EN' : 'JP',
    deckColorRGB: [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255)
  };
  app.views.reader.setScrollLocked(page === 'reader' && (data.modalOpen || data.panelOpen));
  const serialized = JSON.stringify(data);
  if (app.sentChrome === serialized) return;
  app.sentChrome = serialized;
  rpc('syncPhoneChrome', data).catch(() => {
    if (app.sentChrome === serialized) app.sentChrome = null;
  });
}

export function updateStudyAccessory(page, deck) {
  const bar = document.getElementById('phone-mini-study');
  bar.hidden = !deck || deck.archived || !browseTabs.includes(page);
  if (bar.hidden) return;
  const cover = bar.querySelector('.deck-cover');
  cover.style.cssText = deckCoverStyle(deck.id);
  cover.textContent = deck.lang === 'en' ? 'EN' : 'JP';
  const progress = subtitle(deck);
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

// Share the already-loaded app styles across inert snapshots. Keeping copied
// IDs in a shadow tree also keeps them out of navigation and QA selectors.
let snapshotSheets;
function styleSnapshot(root) {
  if (!snapshotSheets) {
    snapshotSheets = Array.from(document.styleSheets, source => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(Array.from(source.cssRules, rule => rule.cssText).join('\n'));
      return sheet;
    });
    const still = new CSSStyleSheet();
    still.replaceSync('* { animation: none !important; transition: none !important; }');
    snapshotSheets.push(still);
  }
  root.adoptedStyleSheets = snapshotSheets;
}

export function backPreview(pane) {
  if (!pane?.firstElementChild || prefersReducedMotion()) return null;
  const layer = document.createElement('div');
  layer.className = 'phone-backdrop-page';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  const root = layer.attachShadow({mode:'closed'});
  // Preserve the ancestors that supply layout, theme and safe-area rules.
  const ancestors = [];
  for (let el = pane.parentElement; el; el = el.parentElement) ancestors.unshift(el);
  let parent = root;
  for (const el of ancestors) {
    const copy = el.cloneNode(false);
    parent.append(copy);
    parent = copy;
    if (el.id === 'workspace') copy.append(el.querySelector('.topbar').cloneNode(true));
  }
  const copy = pane.cloneNode(true);
  copy.classList.remove('phone-tab-enter');
  parent.append(copy);
  const offsets = [];
  const scrollers = '.lex-list,.lexicon-right,.pref-scroll,.reader-paper,.analytics-scroll,.study-stage-center,.home-carousel,.palette-list';
  const copies = [copy, ...copy.querySelectorAll(scrollers)];
  [pane, ...pane.querySelectorAll(scrollers)].forEach((el, i) => {
    if (el.scrollTop || el.scrollLeft) offsets.push([copies[i], el.scrollLeft, el.scrollTop]);
  });
  copy.querySelector('.book-grid-layer.frozen')?.remove();
  if (window.scrollY && pane.id !== 'cmd-palette') {
    root.querySelector('html').style.transform = `translate3d(0,${-window.scrollY}px,0)`;
  }
  return before => {
    // Navigation must also work when a host restricts stylesheet CSSOM access.
    try { styleSnapshot(root); }
    catch {
      if (!root.querySelector('link')) {
        for (const link of document.querySelectorAll('head link[rel=stylesheet]')) root.append(link.cloneNode());
      }
    }
    before.before(layer);
    for (const [el, x, y] of offsets) el.scrollTo(x, y);
    return layer;
  };
}

function bindEdgeBack(app) {
  const workspace = document.getElementById('workspace');
  const body = workspace.querySelector('.workspace-body');
  let drag, preview, pageSpring, flight, destination, direction;
  function clear() {
    const interrupted = flight && {direction, progress:flight.value.progress, speed:flight.velocity.progress};
    direction = null;
    drag = null;
    flight?.stop();
    flight = null;
    body.style.removeProperty('transform');
    body.style.removeProperty('opacity');
    pageSpring?.stop();
    pageSpring = null;
    if (destination) {
      destination.style.removeProperty('transform');
      destination.style.removeProperty('opacity');
      destination = null;
    }
    preview?.style.removeProperty('transform');
    preview?.style.removeProperty('opacity');
    preview?.remove();
    preview = null;
    workspace.classList.remove('phone-drag-page');
    for (const key of ['transform','opacity','overflow','transform-origin']) workspace.style.removeProperty(key);
    return interrupted;
  }
  function animate(draw, kind, interrupted) {
    direction = kind;
    const reversing = interrupted && ((kind === 'push' && interrupted.direction === 'pop') ||
      (kind === 'pop' && interrupted.direction === 'push'));
    const progress = reversing ? 1-unit(interrupted.progress) : 0;
    flight = phoneSpring({progress}, ({progress}) => draw(unit(progress)), .34, .92);
    flight.track({progress});
    flight.to({progress:1}, {progress:reversing ? -interrupted.speed : 0}, () => {
      const pendingTouch = drag;
      clear();
      drag = pendingTouch;
    });
  }
  function parallax(el, distance) {
    el.style.transform = `translate3d(${-26 * distance}%,0,0)`;
    el.style.opacity = String(1 - .48 * distance);
  }
  function pushTransition(previewFactory, interrupted) {
    if (prefersReducedMotion() || !previewFactory) return;
    preview = previewFactory(workspace);
    workspace.classList.add('phone-drag-page');
    animate(p => {
      workspace.style.transform = `translate3d(${innerWidth * (1-p)}px,0,0)`;
      parallax(preview, p);
    }, 'push', interrupted);
  }
  function popTransition(outgoingFactory, focus = false, surface = workspace, interrupted) {
    if (prefersReducedMotion() || !outgoingFactory) return;
    destination = surface;
    preview = outgoingFactory(surface);
    preview.classList.add('phone-outgoing-page');
    animate(p => {
      if (focus) {
        preview.style.transform = `translate3d(0,${innerHeight*.28*p}px,0) scale(${1-.06*p})`;
        preview.style.opacity = String(1-p);
        workspace.style.transform = `scale(${.96+.04*p})`;
      } else {
        preview.style.transform = `translate3d(${innerWidth*p}px,0,0)`;
        parallax(destination, 1-p);
      }
    }, focus ? 'dismiss' : 'pop', interrupted);
  }
  function prepare(location, initial = {x:0,y:0,p:0}) {
    if (pageSpring) return;
    if (!prefersReducedMotion()) {
      preview = location?.preview?.(workspace);
      workspace.classList.add('phone-drag-page');
      workspace.style.transformOrigin = '50% 0';
      workspace.style.overflow = 'clip';
    }
    pageSpring = phoneSpring(initial, v => {
      if (prefersReducedMotion()) return;
      const p = unit(v.p);
      workspace.style.transform = `translate3d(${v.x}px,${v.y}px,0) scale(${app.hasQueue ? 1-.12*p : 1})`;
      if (preview && !app.hasQueue) parallax(preview, 1-p);
    });
  }
  function enterFocus() {
    if (prefersReducedMotion()) return;
    animate(p => {
      body.style.transform = `translate3d(0,${44*(1-p)}px,0) scale(${.975+.025*p})`;
      body.style.opacity = String(.65+.35*p);
    });
  }
  function route() {
    if (app.hasQueue) return {back:() => app.dismissFocus(), location:app.focusReturn};
    if (app.activeTab === 'bookshelf' && app.shelf.deck) return {zoom:app.shelf.zoom, back:() => app.shelf.back()};
    if (app.activeTab === 'settings') return {back:() => app.popTo(app.settingsReturn), location:app.settingsReturn};
    if (app.activeTab === 'lexicon' && app.views.lexicon.container.classList.contains('phone-detail')) {
      return {back:() => document.getElementById('lex-back')?.click(), location:app.lexReturn};
    }
    if (app.activeTab === 'lexicon') return {back:() => app.backFromPhonePage(), location:app.lexListReturn};
  }
  function rebound() {
    if (!drag?.locked) { drag = null; return; }
    if (drag.zoom) drag.zoom.end(drag.dx,drag.dy,0,0,false);
    else pageSpring?.to({x:0,y:0,p:0},{},clear);
    drag = null;
  }
  document.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) return rebound();
    if (app.sidebarOpen || app.queueOpen || app.aiDrawer.isOpen || app.palette.isOpen ||
        document.querySelector('dialog[open],.modal-backdrop:not(.hidden):not([hidden]):not(.hidden-pane *)') ||
        event.target.closest('input,textarea,select,.status-filters,.home-carousel,#phone-nav-dock')) return;
    const touch = event.touches[0], target = route();
    if (!target) {
      if (direction === 'pop' && touch.clientX < 36) clear();
      return;
    }
    const scroller = nativeChrome ? document.scrollingElement : app.shelf.host;
    const down = app.hasQueue && event.target.closest('.topbar') && !event.target.closest('button:not(#focus-handle,#focus-count)') ||
      target.zoom && scroller.scrollTop <= 0 && event.target.closest('.detail-head') && !event.target.closest('button');
    if (!down && touch.clientX >= 36) return;
    drag = {...target, down, chooseAxis:Boolean(down && target.zoom && touch.clientX < 36), x:touch.clientX, y:touch.clientY, id:touch.identifier, dx:0, dy:0,
      speed:releaseTracker(touch.clientX,touch.clientY,event.timeStamp)};
  }, {passive:true});
  function update(event,touch) {
    const d = drag;
    const rawX = touch.clientX-d.x, rawY = touch.clientY-d.y;
    if (!d.locked && Math.max(Math.abs(rawX), Math.abs(rawY)) <= 5) return;
    if (!d.locked && d.chooseAxis) d.down = Math.abs(rawY) > Math.abs(rawX);
    const rawAlong = d.down ? rawY : rawX, rawCross = d.down ? rawX : rawY;
    if (!d.locked && (rawAlong <= Math.abs(rawCross) || !event.cancelable)) { drag = null; return; }
    // Track forward travel 1:1. Resist overshoot and perpendicular zoom travel.
    const size = d.down ? innerHeight : innerWidth;
    const bounded = Math.max(0, Math.min(size, rawAlong));
    const offset = rawAlong - bounded;
    const mapped = bounded + rubberBand(offset, size);
    const crossSize = d.down ? innerWidth : innerHeight;
    const crossOffset = rubberBand(rawCross, crossSize);
    const dx = d.down ? crossOffset : mapped, dy = d.down ? mapped : crossOffset;
    const speed = d.speed(touch.clientX,touch.clientY,event.timeStamp);
    if (!d.locked) {
      d.locked = true;
      if (d.zoom) {
        if (flight) { clear(); drag = d; }
        d.zoom.begin();
      } else {
        let start;
        if (flight) {
          // A finger catching an incoming page takes over at its displayed x.
          const x = workspace.classList.contains('phone-drag-page') ? workspace.getBoundingClientRect().left : 0;
          clear();
          drag = d;
          start = {x, y:0, p:unit(x / innerWidth)};
        }
        prepare(d.location, start);
        pageSpring.stop();
        d.start = {...pageSpring.value};
      }
    }
    if (event.cancelable) event.preventDefault();
    d.dx = dx; d.dy = dy;
    if (d.zoom) d.zoom.move(dx,dy);
    else pageSpring.track({x:d.start.x+(d.down ? 0 : dx),y:d.start.y+(d.down ? dy : 0),
      p:unit(d.start.p + mapped/size)});
    const primaryGain = offset ? rubberBandDerivative(offset, size) : 1;
    const crossGain = rubberBandDerivative(rawCross, crossSize);
    return {vx:speed.vx * (d.down ? crossGain : primaryGain), vy:speed.vy * (d.down ? primaryGain : crossGain)};
  }
  document.addEventListener('touchmove', event => {
    if (!drag) return;
    if (event.touches.length !== 1) return rebound();
    update(event,event.touches[0]);
  }, {passive:false});
  document.addEventListener('touchend', event => {
    const d = drag;
    if (!d) return;
    const touch = [...event.changedTouches].find(t => t.identifier === d.id);
    if (!touch) return;
    const speed = update(event,touch);
    drag = null;
    if (!speed || !d.locked) return;
    const size = d.down ? innerHeight : innerWidth;
    const distance = d.down ? d.dy : d.dx, velocity = d.down ? speed.vy : speed.vx;
    const commit = distance > 5 && distance + (d.start?.p || 0)*size + project(velocity) > .26*size;
    if (d.zoom) return d.zoom.end(d.dx,d.dy,speed.vx,speed.vy,commit);
    pageSpring.to({x:commit && !d.down ? size : 0,y:commit && d.down ? size : 0,p:commit ? 1 : 0},
      {x:d.down ? 0 : speed.vx,y:d.down ? speed.vy : 0,p:velocity/size}, () => {
        if (!commit) return clear();
        haptic('light');
        app.interactiveBack = true;
        try { Promise.resolve(d.back()).catch(error => showToast(error.message,'error')); }
        finally { app.interactiveBack = false; clear(); }
      });
  }, {passive:false});
  document.addEventListener('touchcancel', rebound, {passive:true});
  window.addEventListener('resize', () => {
    rebound();
    if (app.activeTab === 'bookshelf') app.shelf.zoom?.resize();
  });
  return {clear, enterFocus, pushTransition, popTransition};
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

function bindSheetGestures(app) {
  let drag = null;
  let suppressClickUntil = 0;

  function activeSheet(target) {
    return target?.closest?.(SHEET_SELECTOR) || null;
  }
  function closeFor(el) {
    return el.id === 'app-queue' ? () => app.closePhonePanels() : () => el.close();
  }
  function pullMode(sheet, target) {
    if (target.closest('.sheet-grabber, header, .queue-head')) {
      return target.closest('button:not(.sheet-grabber),input,select,textarea') ? null : 'handle';
    }
    if (target.closest('input,textarea,select,[type=range],.listen-settings-drawer')) return null;
    let node = target;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight + 1 && node.scrollTop > 1) return null;
      if (node === sheet) break;
      node = node.parentElement;
    }
    return 'body';
  }
  function mappedY(baseY, dy, mode) {
    const raw = baseY + dy;
    if (raw >= 0) return raw;
    return mode === 'handle' ? rubberBand(raw, 40) : 0;
  }
  function cancelDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.locked) return;
    d.state.spring.to({ y: 0 }, {}, () => d.sheet.classList.remove('sheet-dragging'));
  }

  document.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) return cancelDrag();
    const sheet = activeSheet(event.target);
    if (!sheet) return;
    const mode = pullMode(sheet, event.target);
    if (!mode) return;
    const touch = event.touches[0];
    const state = sheetState(sheet);
    if (state.closing) return;
    drag = {
      sheet, state, mode, id: touch.identifier,
      x: touch.clientX, y: touch.clientY, dy: 0,
      baseY: 0,
      locked: false,
      speed: releaseTracker(touch.clientX, touch.clientY, event.timeStamp)
    };
  }, { passive: true });

  function step(event, touch) {
    const d = drag;
    const dx = touch.clientX - d.x;
    const dy = touch.clientY - d.y;
    const speed = d.speed(touch.clientX, touch.clientY, event.timeStamp);
    if (!d.locked) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return null;
      if (Math.abs(dy) <= Math.abs(dx) || dy <= 0 || !event.cancelable) {
        drag = null;
        return null;
      }
      d.locked = true;
      d.baseY = d.state.spring.value.y;
      d.sheet.classList.add('sheet-dragging');
    }
    if (event.cancelable) event.preventDefault();
    d.dy = dy;
    d.state.spring.track({ y: mappedY(d.baseY, dy, d.mode) });
    return speed;
  }

  document.addEventListener('touchmove', event => {
    if (!drag) return;
    if (event.touches.length !== 1) return cancelDrag();
    step(event, event.touches[0]);
  }, { passive: false });

  document.addEventListener('touchend', event => {
    const d = drag;
    if (!d) return;
    const touch = [...event.changedTouches].find(t => t.identifier === d.id);
    if (!touch) return;
    const speed = step(event, touch);
    drag = null;
    if (!d.locked || !speed) return;
    suppressClickUntil = performance.now() + 360;
    const h = Math.max(220, d.sheet.offsetHeight || 360);
    const raw = d.baseY + d.dy;
    const vy = raw < 0 ? rubberBandDerivative(raw, 40) * speed.vy : speed.vy;
    const projected = d.dy + project(vy);
    const commit = d.dy > 16 && (d.dy > Math.min(130, h * 0.28) || vy > 520 || projected > Math.min(180, h * 0.42));
    if (commit) {
      haptic('light');
      dismissSheet(d.sheet, closeFor(d.sheet), Math.max(vy, 280));
    } else {
      d.state.spring.to({ y: 0 }, { y: vy }, () => d.sheet.classList.remove('sheet-dragging'));
    }
  }, { passive: false });

  document.addEventListener('touchcancel', cancelDrag, { passive: true });

  document.addEventListener('click', event => {
    if (performance.now() < suppressClickUntil && activeSheet(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!event.isTrusted) return;
    const grabber = event.target.closest?.('.sheet-grabber');
    if (grabber) {
      const sheet = activeSheet(grabber);
      if (sheet) {
        event.preventDefault();
        event.stopImmediatePropagation();
        haptic('light');
        dismissSheet(sheet, closeFor(sheet));
        return;
      }
    }
    if (event.target instanceof HTMLDialogElement && event.target.matches('dialog.deck-sheet[open],dialog.listen-sheet[open]')) {
      const r = event.target.getBoundingClientRect();
      const outside = event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
      if (outside) {
        event.preventDefault();
        event.stopImmediatePropagation();
        haptic('light');
        dismissSheet(event.target, () => event.target.close());
      }
    }
  }, true);
}

export function bindPhoneShell(app) {
  // WebKit can match :focus-visible on a dialog's first control after a tap.
  // Use an explicit Tab gesture for the external-keyboard focus indicator.
  document.addEventListener('keydown', event => {
    if (['Tab','ArrowUp','ArrowDown'].includes(event.key)) document.documentElement.classList.add('phone-keyboard-nav');
  }, true);
  document.addEventListener('pointerdown', () => document.documentElement.classList.remove('phone-keyboard-nav'), true);
  const navigation = bindEdgeBack(app);
  app.phoneMotion = navigation;
  bindSheetGestures(app);
  bindKeyboard(app);
  let reset = () => {};
  if (nativeChrome) {
    const overlays = 'dialog,.modal-backdrop,.ai-drawer,.reader-layout,.reader-lookup-col,#pane-lexicon';
    new MutationObserver(changes => {
      if (changes.some(change => change.type === 'attributes'
        ? change.target.matches(overlays)
        : [...change.addedNodes, ...change.removedNodes].some(node =>
            node.nodeType === 1 && (node.matches(overlays) || node.querySelector(overlays))))) syncPhoneChrome(app);
    }).observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['class','open','hidden']});
  } else {
    const expand = bindDockScroll(app);
    const resetLens = bindTabLens(app, expand);
    reset = () => { expand(); resetLens(); };
  }
  document.addEventListener('click', event => {
    if (app.activeTab === 'reader') {
      const reader = app.views.reader;
      const type = reader.container.querySelector('.reader-type[open]');
      if (type && !type.contains(event.target)) type.open = false;
    }
    const button = event.target.closest('button,summary');
    // Reveal and grade already emit feedback for their result.
    if (event.isTrusted && button && !button.closest('#phone-tabs') && !button.matches(':disabled,#btn-reveal-main,.rate-btn,#dict-submit-btn,#dict-giveup-btn')) haptic();
  }, true);
  return () => { reset(); return navigation.clear(); };
}
