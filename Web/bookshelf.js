import { iosShell, playCardAudio, rpc, showToast } from './bridge.js';
import { openImporter, sheet } from './decks.js';
import { deckCoverStyle, icon } from './chrome.js';
import { ICON_SEARCH, ICON_SPEAKER, escapeHtml as esc } from './japanese.js';
import { sessionList } from './sessions.js';
import { openListenPlayer, fetchListenCards } from './listen.js';

const lang = d => d.lang === 'en' ? 'EN' : 'JP';
const cover = d => iosShell
  ? `<span aria-hidden="true" class="deck-cover shelf-cover" style="${deckCoverStyle(d.id)}">${lang(d)}</span>`
  : `<span aria-hidden="true" class="book-cover ${d.lang === 'en' ? 'en' : 'ja'}"><i>${d.lang === 'en' ? 'Aa' : 'あ'}</i></span>`;
function mastery(d, legend = false) {
  const percent = n => d.total ? n * 100 / d.total : 0;
  return `<div class="mastery-line"><span>掌握进度</span><b>${Math.round(percent(d.masteredCount))}%</b></div>
    <div class="mastery-track" aria-label="已掌握 ${d.masteredCount}，学习中 ${d.learningCount}，未学 ${d.newCount}">
      <i style="width:${percent(d.masteredCount)}%"></i><i style="width:${percent(d.learningCount)}%"></i></div>
    ${legend ? `<div class="mastery-legend"><span>已掌握 ${d.masteredCount}</span><span>学习中 ${d.learningCount}</span><span>未学 ${d.newCount}</span></div>` :
      `<p class="book-caption">已掌握 ${d.masteredCount} / 总 ${d.total} · 待复习 ${d.dueCount}</p>`}`;
}
const filters = {all:'全部',new:'未学',learning:'学习中',mastered:'已掌握',starred:'星标',mistakes:'错词',archive:'学习存档'};

function syncHeroColor(host) {
  if (!iosShell || host.classList.contains('hidden-pane')) return;
  const hero = host.querySelector('.home-hero,.detail-head');
  const canvas = document.getElementById('workspace');
  if (hero) canvas.style.setProperty('--ambient-rgb', hero.style.getPropertyValue('--cover-start'));
  else canvas.style.removeProperty('--ambient-rgb');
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

  async home(returning = false) {
    const host = document.querySelector('#pane-home');
    const d = this.app.state.decks.find(x => !x.archived && x.id === this.app.state.settings.activeDeckId);
    const date = new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'});
    host.innerHTML = `<div class="book-page ${iosShell && returning ? 'book-pop' : ''}">${iosShell ? '' : `<div class="book-heading"><h1>学习</h1><span>${date}</span></div>`}
      ${d ? `<article class="home-hero" style="${deckCoverStyle(d.id)}">
        <div class="hero-head"><div><small class="book-kicker">${lang(d)} <i></i> 当前在学</small><h2>${esc(d.title)}</h2></div>${cover(d)}</div>
        ${mastery(d,true)}
        <div class="home-tiles"><div><strong>${d.dueCount}</strong><span>今日待复习</span></div><div><strong>${Math.min(Number(this.app.state.settings.dailyNewLimit), d.newCount)}</strong><span>今日新词</span></div></div>
        <div class="home-completed">今日已完成 <b>${d.completedToday} 词</b></div></article>
        <div class="home-actions"><button class="book-primary" id="home-study">${icon('study')} 开始刷词</button>
        <button class="book-secondary" id="home-dictation">${icon('dictation')} <span>开始听写</span></button></div>
        <section class="recent-block"><h2>最近学习存档</h2><div class="session-list"></div></section>` :
        '<p class="archive-empty">书架上还没有在学词书。</p><button id="choose-book" class="book-primary">前往词书</button>'}</div>`;
    syncHeroColor(host);
    if (!d) { host.querySelector('#choose-book').onclick = () => this.app.switchTab('bookshelf'); return; }
    host.querySelector('#home-study').onclick = () => this.app.switchTab('study');
    host.querySelector('#home-dictation').onclick = () => this.app.switchTab('dictation', {resumeLatest:true});
    const button = host.querySelector('#home-dictation span');
    const progress = await Promise.all(['word','conjugation','mock'].map(drillType =>
      rpc('getDictationProgress',{deckId:d.id,drillType}).then(r => r.progress)));
    const last = progress.filter(Boolean).sort((a,b) => b.updatedAt-a.updatedAt)[0];
    if (last) button.innerHTML = `开始听写<small>继续第 ${(last.currentIndex || 0)+1} 题</small>`;
    const list = button.closest('.book-page')?.querySelector('.session-list');
    if (list) await sessionList(list,this.app,{deckId:d.id,recent:true});
  }

  async open(id = '', preserve = false) {
    if (!preserve) { this.filter = 'all'; this.query = ''; }
    const previous = this.detailId;
    this.detailId = id;
    this.request++;
    const host = document.querySelector('#pane-bookshelf');
    this.host = host;
    if (this.deck) {
      if (!previous) this.shelfScroll = host.scrollTop;
      return this.detail(previous !== id);
    }
    const decks = this.app.state.decks.filter(d => this.language === 'all' || d.lang === this.language);
    const archived = decks.filter(d => d.archived);
    const card = d => `<article class="shelf-card"><button class="shelf-main" data-open="${esc(d.id)}">
      <div class="shelf-title">${cover(d)}<div><small class="book-kicker">${lang(d)}${d.pinned ? ' · 已置顶' : ''}${d.id === this.app.state.settings.activeDeckId ? ' · 在学' : ''}</small>
      <h2>${esc(d.title)}</h2></div></div>${mastery(d)}</button><button class="book-menu" data-menu="${esc(d.id)}" aria-label="管理词书">···</button></article>`;
    host.innerHTML = `<div class="book-page ${iosShell && previous ? 'book-pop' : ''}"><div class="book-heading"><h1>词书</h1><button id="shelf-import" class="book-pill">＋ 导入</button></div>
      <div class="book-segments">${Object.entries({all:'全部',ja:'日语',en:'英语'}).map(([id,t]) => `<button aria-pressed="${this.language === id}" data-lang="${id}">${t}</button>`).join('')}</div>
      <div class="shelf-list">${decks.filter(d => !d.archived).map(card).join('') || '<p class="archive-empty">这里还没有词书</p>'}</div>
      ${archived.length ? `<details class="archived-books"><summary>已归档词书 · ${archived.length}</summary>${archived.map(d => `<div><span>${esc(d.title)}</span><button class="book-pill" data-restore="${esc(d.id)}">恢复到书架</button></div>`).join('')}</details>` : ''}</div>`;
    syncHeroColor(host);
    if (previous) host.scrollTop = this.shelfScroll || 0;
    host.querySelector('#shelf-import').onclick = () => {
      const importer = openImporter(this.app);
      importer.addEventListener('close', () => {
        if (this.app.activeTab === 'bookshelf') this.open();
      }, {once:true});
    };
    for (const b of host.querySelectorAll('[data-lang]')) b.onclick = () => { this.language = b.dataset.lang; this.open(); };
    for (const b of host.querySelectorAll('[data-open]')) b.onclick = () => this.open(b.dataset.open);
    for (const b of host.querySelectorAll('[data-menu]')) b.onclick = () => this.menu(this.app.state.decks.find(d => d.id === b.dataset.menu));
    for (const b of host.querySelectorAll('[data-restore]')) b.onclick = () => this.patch(b.dataset.restore,{archived:false}).catch(e => showToast(String(e),'error'));
  }

  async patch(id, patch) {
    await rpc('saveDeck',{id,...patch});
    await this.app.refreshSummary();
    await this.app.ensureBook();
    await this.open(this.deck?.archived ? '' : this.detailId,true);
  }

  menu(deck) {
    const {d,body,action,find} = sheet(deck.title);
    const options = {active:'设为当前在学',pin:deck.pinned?'取消置顶':'置顶',rename:'重命名',archive:deck.archived?'恢复到书架':'归档',export:'导出 JSON',delete:'删除词书'};
    body.innerHTML = `<div class="deck-menu-list">${Object.entries(options).map(([id,t]) => `<button data-op="${id}">${t}</button>`).join('')}</div>`;
    const bind = (name,run) => action('[data-op="'+name+'"]',run);
    bind('active', async () => {
      if (iosShell) await this.app.deckHome(deck.id);
      else await this.app.selectDeck(deck.id);
      d.close();
    });
    bind('pin',async()=>{ await this.patch(deck.id,{pinned:!deck.pinned}); d.close(); });
    bind('archive',async()=>{ await this.patch(deck.id,{archived:!deck.archived}); d.close(); });
    bind('export',()=>rpc('exportDeck',{id:deck.id}));
    bind('rename',()=>{ body.innerHTML='<label>词书名称<input id="rename-title" maxlength="160"></label><button class="book-primary" id="rename-save">保存</button>';
      find('input').value=deck.title; find('input').select();
      action('#rename-save',async()=>{await this.patch(deck.id,{title:find('input').value.trim()});d.close();});
    });
    bind('delete',()=>{ body.innerHTML='<p>删除这本词书及其中所有词条？已完成的学习存档会保留。</p><button class="book-secondary" id="delete-confirm">确认删除</button>';
      action('#delete-confirm',async()=>{ await rpc('deleteDeck',{id:deck.id}); await this.app.refreshSummary(); await this.app.ensureBook(); await this.open(); d.close(); });
    });
  }

  async detail(entering) {
    const d = this.deck, host = this.host;
    host.innerHTML = `<div class="book-page ${iosShell && entering ? 'book-push' : ''}"><button class="book-back" id="shelf-back">‹ 词书</button>
      <div class="detail-head" style="${deckCoverStyle(d.id)}"><small class="book-kicker">${lang(d)} <i></i> ${esc(d.groupName)}</small><h1>${esc(d.title)}</h1>
      ${mastery(d,true)}<div class="detail-actions"><button class="book-primary" id="shelf-start">${icon('study')} 设为在学并开背</button><button class="book-pill" id="shelf-listen">▷ 听学</button><button class="book-pill" id="detail-menu" aria-label="管理词书">···</button></div></div>
      <label class="book-search">${ICON_SEARCH}<input type="search" aria-label="搜索本词书词条" placeholder="搜索本词书词条…" value="${esc(this.query)}"></label>
      <div class="status-filters">${Object.entries(filters).map(([key,t])=>`<button data-filter="${key}" aria-pressed="${this.filter===key}">${t}</button>`).join('')}</div>
      <div class="detail-results"></div></div>`;
    syncHeroColor(host);
    if (entering) host.scrollTop = 0;
    host.querySelector('#shelf-back').onclick = () => this.open();
    host.querySelector('#detail-menu').onclick = () => this.menu(d);
    host.querySelector('#shelf-start').onclick = async () => { await this.app.setBook(d.id); await this.app.switchTab('study'); };
    host.querySelector('#shelf-listen').onclick = async () => {
      const token = (this.listenRequest = (this.listenRequest || 0) + 1);
      const deckId = d.id;
      const btn = host.querySelector('#shelf-listen');
      if (btn) btn.disabled = true;
      try {
        const cards = await fetchListenCards({
          deckId,
          query: this.query,
          stateFilter: this.filter === 'archive' ? 'all' : this.filter,
          starredOnly: this.filter === 'starred',
        });
        if (token !== this.listenRequest || this.detailId !== deckId) return;
        openListenPlayer({
          cards,
          title: d.title,
          onCardUpdated: () => {
            this.app.refreshSummary();
            if (this.detailId === deckId && this.filter === 'starred') void this.words();
          },
        });
      } catch (err) {
        if (token === this.listenRequest) showToast(err.message || String(err), 'error');
      } finally {
        if (token === this.listenRequest && btn?.isConnected) btn.disabled = false;
      }
    };
    host.querySelector('input').oninput = e => {this.query=e.target.value; this.words();};
    for (const b of host.querySelectorAll('[data-filter]')) b.onclick = () => {
      this.filter = b.dataset.filter;
      for (const tab of b.parentNode.children) tab.setAttribute('aria-pressed',String(tab === b));
      this.words();
    };
    await this.words();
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
