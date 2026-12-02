import { iosShell, playCardAudio, rpc, showToast } from './bridge.js';
import { deckDeletionMessage, openImporter, phoneDeckEditor, sheet } from './decks.js';
import { animateSegThumb, deckCoverStyle, icon, snapshotSegThumb } from './chrome.js';
import { ICON_SEARCH, ICON_SPEAKER, escapeHtml as esc } from './japanese.js';
import { deckZoom, nativeChrome, syncPhoneChrome } from './phone.js';
import { sessionList } from './sessions.js';
import { openListenPlayer, fetchListenCards } from './listen.js';

const lang = d => d.lang === 'en' ? 'EN' : 'JP';
const cover = d => iosShell
  ? `<span aria-hidden="true" class="deck-cover shelf-cover" style="${deckCoverStyle(d.id)}">${lang(d)}</span>`
  : `<span aria-hidden="true" style="${deckCoverStyle(d.id)}" class="book-cover ${d.lang === 'en' ? 'en' : 'ja'}"><i>${d.lang === 'en' ? 'Aa' : 'あ'}</i></span>`;
const percentMastered = d => Math.round(100 * d.masteredCount / Math.max(1, d.total));

function phoneCoverCard(d, active) {
  return `<article class="shelf-card"><button class="shelf-main shelf-tile" data-open="${esc(d.id)}">
    <span class="deck-cover shelf-art shelf-tile-art" style="${deckCoverStyle(d.id)}">
      ${active ? '<small class="cover-active">在学</small>' : ''}<b>${lang(d)}</b>
    </span>
    <span class="cover-title">${esc(d.title)}</span>
    <small class="cover-caption">${d.total} 词 · 已掌握 ${percentMastered(d)}%</small>
    </button></article>`;
}

const shelfScopes = [
  ['all', 'deck', '全部词条'], ['starred', 'star', '重点星标'],
  ['mistakes-today', 'mistakes', '今日错词']
];

function mastery(d) {
  const percent = n => d.total ? n * 100 / d.total : 0;
  return `<div class="mastery-line"><span>掌握进度</span><b>${Math.round(percent(d.masteredCount))}%</b></div>
    <div class="mastery-track" aria-label="已掌握 ${d.masteredCount}，学习中 ${d.learningCount}，未学 ${d.newCount}">
      <i style="width:${percent(d.masteredCount)}%"></i><i style="width:${percent(d.learningCount)}%"></i></div>
    <div class="mastery-legend"><span>已掌握 ${d.masteredCount}</span><span>学习中 ${d.learningCount}</span><span>未学 ${d.newCount}</span></div>`;
}
const filters = {all:'全部',new:'未学',learning:'学习中',mastered:'已掌握',starred:'星标',mistakes:'错词',archive:'学习存档'};

function homePoster(action, glyph, title, caption) {
  return `<button type="button" class="home-poster" data-practice="${action}">
    <span class="poster-art" aria-hidden="true">${glyph ? icon(glyph) : ''}</span>
    <strong>${title}</strong><span class="poster-caption">${caption}</span></button>`;
}

function featuredDeck(d, dailyNewLimit) {
  const newToday = d.newAvailable ?? (iosShell ? d.newCount : Math.min(Number(dailyNewLimit), d.newCount));
  if (!iosShell) return `<article class="home-hero" style="${deckCoverStyle(d.id)}">
    <div class="hero-head"><div><small class="book-kicker">${lang(d)} <i></i> 当前在学</small><h2>${esc(d.title)}</h2></div>${cover(d)}</div>
    ${mastery(d)}
    <div class="home-tiles"><div><strong>${d.reviewAvailable ?? d.dueCount}</strong><span>今日待复习</span></div><div><strong>${newToday}</strong><span>今日新词</span></div></div>
    <div class="home-completed">今日已完成 <b>${d.completedToday} 词</b></div></article>
    <div class="home-actions"><button class="book-primary" id="home-study">${icon('study')} 开始刷词</button>
    <button class="book-secondary" id="home-dictation">${icon('dictation')} <span>开始听写</span></button></div>`;
  const hero = `<article class="home-hero" style="${deckCoverStyle(d.id)}">
    <div class="hero-head"><h2>${esc(d.title)}</h2><button class="hero-cover-button" aria-label="查看当前词书">${cover(d)}</button></div>
    <p class="hero-status">待复习 ${d.reviewAvailable ?? d.dueCount} · 新词 ${newToday}</p>
    <div class="home-actions"><button class="book-primary" id="home-study">${icon('play')} 开始刷词</button></div></article>`;
  return `<h2 class="phone-section-title" id="home-featured-title">今日学习</h2>
    <section class="home-carousel" aria-labelledby="home-featured-title">
      ${hero}
      ${homePoster('dictation', 'dictation', '双语听写', `当前词书 · ${d.total} 词`)}
      ${homePoster('listen', '', '词库听学', '闭眼循环磨耳朵')}
      ${homePoster('review', 'star', '错词与星标', `今日错词 <b data-mistakes-count>${d.mistakesCount ? '…' : 0}</b> · 重点星标 <b data-starred-count>${d.starredCount}</b>`)}
    </section>`;
}

export class Bookshelf {
  constructor(app) {
    this.app = app;
    this.language = 'all';
    this.filter = 'all';
    this.query = '';
    this.request = 0;
  }
  get deck() { return this.app.state.decks.find(d => d.id === this.detailId); }

  async home() {
    const host = document.querySelector('#pane-home');
    const d = this.app.state.decks.find(x => !x.archived && x.id === this.app.state.settings.activeDeckId);
    const date = new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'});
    host.innerHTML = `<div class="book-page">${iosShell ? '' : `<div class="book-heading"><h1>学习</h1><span>${date}</span></div>`}
      ${d ? `${featuredDeck(d, this.app.state.settings.dailyNewLimit)}
        <section class="recent-block"><h2>最近学习存档</h2><div class="session-list"></div></section>` :
        '<p class="archive-empty">书架上还没有在学词书。</p><button id="choose-book" class="book-primary">前往词书</button>'}</div>`;
    const featured = host.querySelector('.hero-cover-button');
    if (featured) featured.onclick = () => {
      const origin = this.origin(featured.firstElementChild);
      this.app.switchTab('bookshelf', {id:d.id, origin});
    };
    if (!d) { host.querySelector('#choose-book').onclick = () => this.app.switchTab('bookshelf'); return; }
    host.querySelector('#home-study').onclick = () => this.app.switchTab('study');
    const startDictation = () => this.app.switchTab('dictation', {resumeLatest:true});
    host.querySelector('#home-dictation')?.addEventListener('click', startDictation);
    const rail = host.querySelector('.home-carousel');
    if (rail) {
      rail.querySelector('[data-practice=dictation]').onclick = startDictation;
      for (const tile of rail.querySelectorAll('[data-practice=listen],[data-practice=review]')) {
        tile.onclick = () => this.quickPractice(tile, d);
      }
      if (d.mistakesCount) {
        const count = rail.querySelector('[data-mistakes-count]');
        rpc('searchCards', {deckId:d.id, stateFilter:'mistakes-today', limit:1})
          .then(result => { count.textContent = result.total; })
          .catch(() => { count.textContent = '—'; });
      }
    }
    const list = host.querySelector('.session-list');
    const button = host.querySelector('#home-dictation span');
    const [progress] = await Promise.all([
      Promise.all(['word','conjugation','mock'].map(drillType =>
        rpc('getDictationProgress', {deckId:d.id,drillType}).then(r => r.progress))),
      sessionList(list, this.app, {deckId:d.id, recent:true})
    ]);
    const last = progress.filter(Boolean).sort((a,b) => b.updatedAt-a.updatedAt)[0];
    if (last) {
      const resume = `继续第 ${(last.currentIndex || 0)+1} 题`;
      if (button) button.innerHTML = `开始听写<small>${resume}</small>`;
      if (rail) rail.querySelector('[data-practice=dictation] .poster-caption').textContent = resume;
    }
  }

  async quickPractice(tile, deck) {
    const navigation = this.app.navigation;
    const request = this.practiceRequest = Symbol();
    const current = () => request === this.practiceRequest && navigation === this.app.navigation && tile.isConnected &&
      this.app.activeTab === 'home' && this.app.state.settings.activeDeckId === deck.id;
    tile.disabled = true;
    try {
      if (tile.dataset.practice === 'listen') {
        const cards = await fetchListenCards({deckId:deck.id});
        if (current()) openListenPlayer({cards, title:deck.title, onCardUpdated:async () => {
          await this.app.refreshSummary();
          const updated = this.app.state.decks.find(d => d.id === deck.id);
          if (current() && updated) tile.parentElement.querySelector('[data-starred-count]').textContent = updated.starredCount;
        }});
      } else {
        const search = filter => rpc('searchCards', {deckId:deck.id, excludeSuspended:true, limit:20, ...filter});
        const [mistakes, stars] = await Promise.all([search({stateFilter:'mistakes-today'}), search({starredOnly:true})]);
        if (!current()) return;
        const queue = new Map();
        for (let i = 0; i < Math.max(mistakes.cards.length, stars.cards.length); i++) {
          for (const card of [mistakes.cards[i], stars.cards[i]]) {
            if (card) queue.set(card.id, card);
          }
        }
        if (!queue.size) return showToast('当前词书暂无可速刷的错词或星标词', 'info');
        await this.app.switchTab('study', {cards:[...queue.values()].slice(0,20)});
      }
    } catch (error) {
      if (current()) showToast(error.message || String(error), 'error');
    } finally {
      tile.disabled = false;
    }
  }

  origin(source) {
    this.app.phoneMotion?.clear();
    source.closest('.view-pane')?.classList.remove('phone-tab-enter');
    const page = source.closest('.book-page');
    const parent = page.parentElement;
    return {source, rect:source.getBoundingClientRect(), page, parent, top:page.getBoundingClientRect().top,
      scroll:(nativeChrome ? document.scrollingElement : parent).scrollTop, home:parent.id === 'pane-home'};
  }

  releaseLayers() {
    this.zoom?.dispose();
    this.zoom = null;
    const stack = this.stack;
    if (!stack) return;
    stack.page.style.removeProperty('margin-top');
    stack.parent.append(stack.page);
    stack.grid.remove();
    stack.layer.remove();
    this.stack = null;
  }

  async back() {
    this.app.phoneMotion?.clear();
    if (this.zoom) return this.zoom.close();
    const location = this.desktopReturn?.id === this.detailId ? this.desktopReturn : null;
    this.desktopReturn = null;
    await this.open();
    if (!iosShell && location && this.app.activeTab === 'bookshelf') {
      this.host.scrollTop = location.scroll;
      const trigger = this.host.querySelector(`[data-open="${CSS.escape(location.id)}"]`);
      (trigger || this.host.querySelector('h1')).focus({preventScroll:true});
      this.host.querySelector('.book-page').classList.add('desktop-shelf-return');
    }
  }

  async finishZoom() {
    const stack = this.stack;
    this.request++;
    this.releaseLayers();
    this.detailId = '';
    if (stack.home) {
      await this.app.switchTab('home', null, {coverReturn:true});
      if (this.app.activeTab !== 'home') return;
    } else if (stack.decks !== this.app.state.decks) {
      await this.open();
    }
    (nativeChrome ? document.scrollingElement : stack.parent).scrollTop = stack.scroll;
    const button = stack.source.closest('button');
    if (button?.isConnected) button.focus({preventScroll:true});
    syncPhoneChrome(this.app);
  }

  async open(id = '', preserve = false, origin = null) {
    if (!preserve) { this.filter = 'all'; this.query = ''; }
    const previous = this.detailId;
    const host = document.querySelector('#pane-bookshelf');
    this.host = host;
    if (this.stack && (!preserve || previous !== id)) this.releaseLayers();
    if (iosShell && id && !origin && !this.stack && this.app.state.decks.some(d => d.id === id)) {
      await this.open();
      const source = host.querySelector(`[data-open="${CSS.escape(id)}"] .shelf-art`);
      if (source) origin = this.origin(source);
    }
    if (this.detailId !== id) this.listenRequest = (this.listenRequest || 0) + 1;
    this.detailId = id;
    this.request++;
    syncPhoneChrome(this.app);
    if (this.deck) {
      if (origin) {
        const grid = document.createElement('div');
        grid.className = 'book-grid-layer frozen';
        grid.inert = true;
        const layer = document.createElement('div');
        layer.className = 'book-detail-layer';
        grid.append(origin.page);
        origin.page.style.marginTop = origin.top + 'px';
        host.replaceChildren(grid, layer);
        this.stack = {...origin, grid, layer, decks:this.app.state.decks};
      }
      return this.detail(previous !== id || Boolean(origin));
    }
    const decks = this.app.state.decks.filter(d => this.language === 'all' || d.lang === this.language);
    const archived = decks.filter(d => d.archived);
    const card = d => iosShell ? phoneCoverCard(d, d.id === this.app.state.settings.activeDeckId) : `<article class="shelf-card"><button class="shelf-main" data-open="${esc(d.id)}">
      <div class="shelf-title">${cover(d)}<div><h2>${esc(d.title)}</h2><small class="book-kicker">${lang(d)} · ${d.total} 词${d.pinned ? ' · 已置顶' : ''}${d.id === this.app.state.settings.activeDeckId ? ' · <b class="active-book">在学</b>' : ''}</small></div></div></button><button class="book-menu" data-menu="${esc(d.id)}" aria-label="管理词书">···</button></article>`;
    host.innerHTML = `<div class="book-page ${iosShell && previous ? 'book-pop' : ''}"><div class="book-heading"><h1 tabindex="-1">词书</h1>${iosShell ? (nativeChrome ? '' : `<details class="phone-menu"><summary aria-label="添加词书">＋</summary><button id="shelf-import">导入词书</button><button id="shelf-create">新建空词书</button></details>`) : '<button id="shelf-import" class="book-pill">＋ 导入</button>'}</div>
      <div class="book-segments mode-seg" aria-label="词书语言">${Object.entries({all:'全部',ja:'日语',en:'英语'}).map(([id,t]) => `<button class="seg-btn ${this.language === id ? 'active' : ''}" aria-pressed="${this.language === id}" data-lang="${id}">${t}</button>`).join('')}</div>
      <div class="shelf-list">${decks.filter(d => !d.archived).map(card).join('') || '<p class="archive-empty">这里还没有词书</p>'}</div>
      ${iosShell ? `<nav class="shelf-scopes" aria-label="词库分类">${shelfScopes.map(([id,glyph,title]) =>
        `<button data-scope="${id}">${icon(glyph)}<span>${title}</span>${icon('chevron')}</button>`).join('')}</nav>` : ''}
      ${archived.length ? `<details class="archived-books"><summary>已归档词书 · ${archived.length}</summary>${archived.map(d => `<div><span>${esc(d.title)}</span><button class="book-pill" data-restore="${esc(d.id)}">恢复到书架</button></div>`).join('')}</details>` : ''}</div>`;

    for (const button of host.querySelectorAll('[data-scope]')) button.onclick = async () => {
      await this.app.openCollection(button.dataset.scope);
    };
    host.querySelector('#shelf-create')?.addEventListener('click', () => phoneDeckEditor(this.app));
    host.querySelector('#shelf-import')?.addEventListener('click', () => {
      const importer = openImporter(this.app);
      importer.addEventListener('close', () => {
        if (this.app.activeTab === 'bookshelf') this.open();
      }, {once:true});
    });
    for (const b of host.querySelectorAll('[data-lang]')) b.onclick = () => {
      if (this.language === b.dataset.lang) return;
      const thumb = snapshotSegThumb(host);
      this.language = b.dataset.lang;
      this.open();
      animateSegThumb(host, thumb);
    };
    for (const b of host.querySelectorAll('[data-open]')) b.onclick = () => {
      if (!iosShell) this.desktopReturn = {id:b.dataset.open, scroll:host.scrollTop};
      return this.open(b.dataset.open, false, iosShell ? this.origin(b.querySelector('.shelf-art')) : null);
    };
    for (const b of host.querySelectorAll('[data-menu]')) b.onclick = () => this.menu(this.app.state.decks.find(d => d.id === b.dataset.menu), b);
    for (const b of host.querySelectorAll('[data-restore]')) b.onclick = () => this.patch(b.dataset.restore,{archived:false}).catch(e => showToast(String(e),'error'));
  }

  async patch(id, patch) {
    await rpc('saveDeck',{id,...patch});
    await this.app.refreshSummary();
    await this.app.ensureBook();
    await this.open(this.deck?.archived ? '' : this.detailId,true);
  }

  phoneMenu(deck) {
    const {body, action} = sheet(deck.title);
    const options = {listen:'词库听学', dictate:'双语听写', active:'设为当前在学', pin:deck.pinned ? '取消置顶' : '置顶',
      edit:'编辑词书', export:'导出 JSON', archive:deck.archived ? '恢复' : '归档', delete:'删除词书'};
    body.innerHTML = `<div class="deck-menu-list">${Object.entries(options).map(([op, label]) =>
      `<button data-op="${op}">${label}</button>`).join('')}</div>`;
    for (const op of Object.keys(options)) action(`[data-op="${op}"]`, async (dismiss) => {
      dismiss();
      try { await this.deckAction(op, deck); } catch (error) { showToast(error.message, 'error'); }
    });
  }

  async deckAction(op, deck = this.deck) {
    if (!deck) return;
    switch (op) {
      case 'listen': return this.listen(deck);
      case 'dictate':
        await this.app.setBook(deck.id);
        return this.app.switchTab('dictation', {resumeLatest:true});
      case 'active': return this.app.deckHome(deck.id);
      case 'pin': return this.patch(deck.id, {pinned:!deck.pinned});
      case 'edit': return phoneDeckEditor(this.app, deck);
      case 'export': return rpc('exportDeck', {id:deck.id});
      case 'archive': return this.patch(deck.id, {archived:!deck.archived});
      case 'delete': {
        const {body, action} = sheet('删除词书');
        body.innerHTML = `<p>${esc(deckDeletionMessage(deck.title))}</p><button class="book-secondary" id="delete-confirm">确认删除</button>`;
        action('#delete-confirm', async (dismiss) => {
          await rpc('deleteDeck', {id:deck.id});
          await this.app.refreshSummary();
          await this.app.ensureBook();
          await this.open();
          dismiss();
        });
      }
    }
  }

  menu(deck, opener) {
    const {d:dialog, body, action, find} = sheet(deck.title);
    dialog.classList.add('deck-options-sheet');
    const options = {active:'设为当前在学',pin:deck.pinned?'取消置顶':'置顶',rename:'重命名',archive:deck.archived?'恢复到书架':'归档',export:'导出 JSON',delete:'删除词书'};
    body.innerHTML = `<div class="deck-menu-list">${Object.entries(options).map(([id,t]) => `<button data-op="${id}">${t}</button>`).join('')}</div>`;
    const anchor = opener.getBoundingClientRect();
    dialog.style.setProperty('--menu-right', Math.max(8, innerWidth - anchor.right) + 'px');
    const below = anchor.bottom + 4;
    const top = below + dialog.offsetHeight <= innerHeight - 8 ? below : anchor.top - dialog.offsetHeight - 4;
    dialog.style.setProperty('--menu-top', Math.max(8, top) + 'px');
    const bind = (name,run) => action('[data-op="'+name+'"]',run);
    bind('active', async (dismiss) => {
      await this.app.selectDeck(deck.id);
      dismiss();
    });
    bind('pin',async(dismiss)=>{ await this.patch(deck.id,{pinned:!deck.pinned}); dismiss(); });
    bind('archive',async(dismiss)=>{ await this.patch(deck.id,{archived:!deck.archived}); dismiss(); });
    bind('export',()=>rpc('exportDeck',{id:deck.id}));
    bind('rename', () => {
      dialog.classList.add('confirming');
      body.innerHTML = '<label>词书名称<input id="rename-title" maxlength="160"></label><button class="book-primary" id="rename-save">保存</button>';
      find('input').value=deck.title; find('input').select();
      action('#rename-save',async(dismiss)=>{await this.patch(deck.id,{title:find('input').value.trim()});dismiss();});
    });
    bind('delete', () => {
      dialog.classList.add('confirming');
      body.innerHTML = `<p>${esc(deckDeletionMessage(deck.title))}</p><button class="book-secondary" id="delete-confirm">确认删除</button>`;
      action('#delete-confirm',async(dismiss)=>{ await rpc('deleteDeck',{id:deck.id}); await this.app.refreshSummary(); await this.app.ensureBook(); await this.open(); dismiss(); });
    });
  }

  async detail(entering) {
    const d = this.deck, host = this.stack?.layer || this.host;
    this.zoom?.dispose();
    this.zoom = null;
    const heading = iosShell ? `<div class="album-toolbar">
      <button class="book-back" id="shelf-back" aria-label="返回词书">‹</button>
      ${nativeChrome ? '' : '<button class="book-pill" id="detail-menu" aria-label="更多词书操作">···</button>'}</div>
      <header class="detail-head" style="${deckCoverStyle(d.id)}">${cover(d)}
        <h1>${esc(d.title)}</h1>
        <p class="album-meta">${d.lang === 'en' ? '英语' : '日语'} · ${d.total} 词 · 已掌握 ${percentMastered(d)}%</p>
        <div class="detail-actions">
          <button class="book-primary" id="shelf-start">${icon('play')} 开始刷词</button>
        </div></header>` : `<button class="book-back" id="shelf-back">‹ 词书</button>
      <header class="detail-head">${cover(d)}<div class="detail-summary"><small class="book-kicker">${lang(d)} <i></i> ${esc(d.groupName)}</small><h1>${esc(d.title)}</h1>
      ${mastery(d)}<div class="detail-actions"><button class="book-primary" id="shelf-start">${icon('study')} 设为在学并开背</button><button class="book-pill" id="shelf-listen">▷ 听学</button><button class="book-pill" id="detail-menu" aria-label="管理词书">···</button></div></div></header>`;
    host.innerHTML = `<div class="book-page album-page ${!iosShell && entering ? 'desktop-shelf-enter' : ''}">${heading}
      <label class="book-search">${ICON_SEARCH}<input type="search" aria-label="搜索本词书词条" placeholder="搜索本词书词条…" value="${esc(this.query)}"></label>
      ${iosShell ? `<button class="book-archive-row" id="book-archives">本书学习存档 ${icon('chevron')}</button>
      <div class="book-filter-row"><label for="book-filter">词条</label><select id="book-filter">${Object.entries(filters).filter(([key]) => key !== 'archive').map(([key,title]) =>
        `<option value="${key}" ${this.filter === key ? 'selected' : ''}>${title}</option>`).join('')}</select><small id="book-result-count"></small></div>` : `<div class="status-filters" data-segment aria-label="词条状态">${Object.entries(filters).map(([key,t])=>`<button data-filter="${key}" aria-pressed="${this.filter===key}">${t}</button>`).join('')}</div>`}
      <div class="detail-results"></div></div>`;
    const scroller = nativeChrome ? document.scrollingElement : this.host;
    if (entering) {
      scroller.scrollTop = 0;
      if (!iosShell) host.querySelector('#shelf-back').focus({preventScroll:true});
    }
    if (this.stack) {
      const stack = this.stack;
      const art = host.querySelector('.detail-head .shelf-cover');
      art.classList.add('detail-cover');
      this.zoom = deckZoom({layer:host, underlay:stack.grid, source:stack.source, sourceRect:stack.rect,
        cover:art, scroller, onClose:() => this.finishZoom(), animateOpen:entering});
    }
    host.querySelector('#shelf-back').onclick = () => this.back();
    host.querySelector('#detail-menu')?.addEventListener('click', e => iosShell ? this.phoneMenu(d) : this.menu(d, e.currentTarget));
    host.querySelector('#shelf-start').onclick = async () => { await this.app.setBook(d.id); await this.app.switchTab('study'); };
    host.querySelector('#shelf-listen')?.addEventListener('click', () => this.listen(d));
    host.querySelector('#book-filter')?.addEventListener('change', e => {
      this.filter = e.target.value;
      this.words();
    });
    host.querySelector('#book-archives')?.addEventListener('click', async () => {
      const {d:dialog, body} = sheet('本书学习存档');
      dialog.classList.add('session-sheet');
      await sessionList(body, this.app, {deckId:d.id, parentDialog:dialog});
    });
    host.querySelector('input').oninput = e => {this.query=e.target.value; this.words();};
    for (const b of host.querySelectorAll('[data-filter]')) b.onclick = () => {
      const seg = b.parentNode;
      const thumb = snapshotSegThumb(seg);
      this.filter = b.dataset.filter;
      for (const tab of seg.querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab === b));
      animateSegThumb(seg, thumb);
      this.words();
    };
    await this.words();
  }

  async listen(d) {
    const token = (this.listenRequest = (this.listenRequest || 0) + 1);
    const deckId = d.id;
    const navigation = this.app.navigation;
    const {query, filter} = this;
    const isCurrent = () => token === this.listenRequest && navigation === this.app.navigation &&
      this.app.activeTab === 'bookshelf' && this.detailId === deckId &&
      this.query === query && this.filter === filter;
    const btn = this.host.querySelector('#shelf-listen');
    if (btn) btn.disabled = true;
    try {
      const cards = await fetchListenCards({
        deckId,
        query,
        stateFilter: filter === 'archive' ? 'all' : filter,
        starredOnly: filter === 'starred',
      });
      if (!isCurrent()) return;
      openListenPlayer({
        cards,
        title: d.title,
        onCardUpdated: () => {
          this.app.refreshSummary();
          if (this.detailId === deckId && this.filter === 'starred') void this.words();
        },
      });
    } catch (err) {
      if (isCurrent()) showToast(err.message || String(err), 'error');
    } finally {
      if (token === this.listenRequest && btn?.isConnected) btn.disabled = false;
    }
  }

  async words(append = false) {
    const results = this.host.querySelector('.detail-results');
    const version = ++this.request;
    const deckId = this.detailId;
    if (!append) { results.replaceChildren(); this.offset = 0; }
    this.host.querySelector('.book-search').hidden = this.filter === 'archive';
    if (this.filter === 'archive') {
      const list = document.createElement('div'); results.append(list);
      return sessionList(list,this.app,{deckId});
    }
    try {
      const {cards,total} = await rpc('searchCards',{deckId,query:this.query,stateFilter:this.filter,starredOnly:this.filter==='starred',limit:60,offset:this.offset});
      if (version !== this.request) return;
      const count = this.host.querySelector('#book-result-count');
      if (count) count.textContent = total + ' 词';
      results.querySelector('.load-words')?.remove();
      for (const c of cards) {
        const b = document.createElement('div'); b.className='book-word';
        b.innerHTML=`<button type="button" class="book-word-main"><strong>${esc(c.word)}${c.reading && c.reading !== c.word ? `<span class="lex-pipe" aria-hidden="true">|</span><small>${esc(c.reading)}</small>` : ''}${c.pitch ? `<span class="pitch-mini">${esc(c.pitch)}</span>` : ''}</strong><p>${c.pos ? `<span class="lex-pos">[${esc(c.pos)}]</span> ` : ''}${esc(c.meaning)}</p></button><button type="button" class="lex-row-audio" aria-label="朗读 ${esc(c.word)}">${ICON_SPEAKER}</button>`;
        b.querySelector('.book-word-main').onclick=()=>this.app.switchTab('lexicon',c);
        b.querySelector('.lex-row-audio').onclick=(e)=>{ e.stopPropagation(); playCardAudio(c); };
        results.append(b);
      }
      this.offset += cards.length;
      if (!total) results.innerHTML='<p class="archive-empty">没有符合条件的词条</p>';
      if (this.offset < total) {
        const b = document.createElement('button'); b.className='btn load-words'; b.textContent='查看更多词条';
        b.onclick=()=>this.words(true); results.append(b);
      }
    } catch (err) { showToast(err.message,'error'); }
  }
}
