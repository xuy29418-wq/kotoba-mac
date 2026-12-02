import { sheet } from './decks.js';
import { backPreview, nativeChrome, syncPhoneChrome } from './phone.js';
import { phonetics, exampleText } from './language.js';
// ⌘4 Lexicon & Deck Workbench — MOJiTest-inspired three-state list, masking, audio playback & inspector.

import { animateSegThumb, snapshotSegThumb, exampleIndicator, icon, publishToolbar, prefersReducedMotion } from './chrome.js';
import { iosShell, modifierLabel, rpc, isImeComposing, playCardAudio, playExampleAudio, showToast } from './bridge.js';
import { ICON_SPEAKER, ICON_SEARCH, escapeHtml, renderFurigana } from './japanese.js';
import { openListenPlayer, fetchListenCards } from './listen.js';

export class LexiconView {
  constructor({ container, getState, onCardsChanged, aiDrawer }) {
    this.container = container;
    this.getState = getState;
    this.onCardsChanged = onCardsChanged;
    this.aiDrawer = aiDrawer;

    this.query = '';
    this.deckFilter = 'all';
    this.stateFilter = 'all'; // 'all' | 'new' | 'learning' | 'mastered' | 'starred'
    this.hideMeaning = false;
    this.hideReading = false;
    this.peekId = null;
    this.cards = [];
    this.total = 0;
    this.selectedCard = null;
    this.editing = false;
    this.creatingNew = false;
    this.debounceTimer = null;
    this.requestId = 0;
    this.listenRequest = 0;
    window.addEventListener('kotoba-playback-change', () => this.syncPlayback());
  }

  syncPlayback() {
    const examples = (this.selectedCard?.examples || []).filter(ex => ex.type !== '変');
    for (const row of this.container.querySelectorAll('.lex-ex-item')) {
      row.classList.toggle('is-playing-ex', !!window.KotobaSetup?.isPlaying(examples[Number(row.dataset.idx)]));
    }
  }

  hasActiveDraft() {
    return (this.editing || this.creatingNew) && Boolean(this.container.querySelector('#ed-word'));
  }

  currentSearchFilters() {
    return {
      query: this.query,
      deckId: this.deckFilter,
      stateFilter: this.stateFilter === 'starred' || this.stateFilter === 'all' ? '' : this.stateFilter,
      starredOnly: this.stateFilter === 'starred',
    };
  }

  async loadAndSelect(cardToSelect = null) {
    clearTimeout(this.debounceTimer);
    if (cardToSelect) {
      this.selectedCard = cardToSelect;
      this.query = cardToSelect.word || '';
      const archived = this.getState().decks.some(d => d.id === cardToSelect.deckId && d.archived);
      this.deckFilter = iosShell || archived ? cardToSelect.deckId : 'all';
      this.stateFilter = 'all';
      this.creatingNew = false;
      this.editing = false;
    }
    this.ensureShell();
    if (iosShell) {
      this.setPhoneDetail(Boolean(cardToSelect));
      if (cardToSelect) this.updateInspector();
    }
    const input = this.container.querySelector('#lex-search-input');
    if (input && input.value !== this.query) input.value = this.query;
    this.container.querySelector('#lex-search-clear')?.classList.toggle('hidden', !this.query);
    await this.search({targetId:cardToSelect?.id});
  }

  async search({append = false, targetId, listOnly = false} = {}) {
    const requestId = ++this.requestId;
    const more = this.container.querySelector('#lex-load-more');
    if (more) more.disabled = true;
    const filters = { ...this.currentSearchFilters(), limit: 120 };
    try {
      const cards = append ? this.cards.slice() : [];
      let total;
      do {
        const page = await rpc('searchCards', {...filters, offset:cards.length});
        if (requestId !== this.requestId) return;
        total = page.total;
        cards.push(...page.cards);
        if (!targetId || !page.cards.length || page.cards.some(c => c.id === targetId)) break;
      } while (cards.length < total);
      this.cards = cards;
      this.total = total;
      const preserveDraft = this.hasActiveDraft();
      if (!listOnly && !preserveDraft) {
        const selected = cards.find(c => c.id === (targetId || this.selectedCard?.id));
        this.selectedCard = selected || (targetId ? null : cards[0]) || null;
      }
      this.render(listOnly || preserveDraft);
      if (iosShell && window.__kotobaApp) syncPhoneChrome(window.__kotobaApp);
      if (targetId) this.container.querySelector('.lex-row.active')?.scrollIntoView({block:'nearest'});
    } catch (err) {
      if (requestId !== this.requestId) return;
      if (listOnly) {
        showToast('刷新词条列表失败：' + err.message, 'error');
      } else if (append) {
        if (more) more.disabled = false;
        showToast('加载更多失败：' + err.message, 'error');
      } else {
        this.container.innerHTML = `<div class="empty-stage">检索词库失败：${escapeHtml(err.message || err)}</div>`;
      }
    }
  }

  handleKeydown(e) {
    if (isImeComposing(e)) return false;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
    if (!this.cards.length) return false;
    const idx = this.cards.findIndex((c) => c.id === this.selectedCard?.id);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = this.cards[Math.min(this.cards.length - 1, idx + 1)] || this.cards[0];
      this.selectCard(next, {scroll: true});
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = this.cards[Math.max(0, idx - 1)] || this.cards[0];
      this.selectCard(prev, {scroll: true});
      return true;
    }
    if (e.key === ' ' && this.selectedCard) {
      if (tag === 'BUTTON' || tag === 'A') return false;
      e.preventDefault();
      playCardAudio(this.selectedCard);
      return true;
    }
    return false;
  }

  selectCard(card, {scroll = false} = {}) {
    if (!card) return;
    const previous = this.peekId;
    this.selectedCard = card;
    this.peekId = this.hideReading || this.hideMeaning ? card.id : null;
    this.editing = this.creatingNew = false;
    const rowFor = id => this.container.querySelector(`.lex-row[data-cid="${CSS.escape(id)}"]`);
    this.container.querySelector('.lex-row.active')?.classList.remove('active');
    const row = rowFor(card.id);
    row?.classList.add('active');
    for (const id of new Set([previous, this.peekId].filter(Boolean))) {
      const target = rowFor(id);
      for (const [selector, mask] of [['.lex-reading', this.hideReading], ['.lex-row-meaning', this.hideMeaning]]) {
        const field = target?.querySelector(selector);
        const hidden = mask && id !== this.peekId;
        field?.classList.toggle('is-masked', hidden);
        if (hidden) field?.setAttribute('aria-hidden', 'true');
        else field?.removeAttribute('aria-hidden');
      }
    }
    if (scroll) row?.scrollIntoView({block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth'});
    this.updateInspector(true);
  }

  renderInspector(animate = false) {
    if (this.editing && !this.selectedCard) this.editing = false;
    if (this.creatingNew || this.editing) {
      const c = this.creatingNew
        ? { deckId: 'inbox', word: '', reading: '', furigana: '', pitch: '', pos: '', meaning: '', note: '', examples: [] }
        : this.selectedCard;
      const ex0 = c.examples?.find(e => !['変','関'].includes(e.type)) || { kanji: '', meaning: '' };
      return `
        <div class="inspector-panel${animate ? ' anim-inspector' : ''}">
          <div class="row-between">
            <h3>${this.creatingNew ? '新建自定义词条' : '编辑词条'}</h3>
            <button class="btn btn-ghost btn-xs" id="lex-cancel-edit">取消</button>
          </div>
          <div class="form-stack">
            <label>语言<select id="ed-lang" class="select-sm"><option value="auto">自动识别</option><option value="ja" ${c.lang === 'ja' ? 'selected' : ''}>日语</option><option value="en" ${c.lang === 'en' ? 'selected' : ''}>英语</option></select></label>
            <label>所属词书
              <select id="ed-deck" class="select-sm">
                ${(this.getState().decks || []).map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === c.deckId ? 'selected' : ''}>${escapeHtml(d.title)}</option>`).join('')}
              </select>
            </label>
            <div class="row-gap-sm">
              <label class="flex-1">单词原形
                <input id="ed-word" class="input-sm" value="${escapeHtml(c.word || '')}" placeholder="如：近づく" />
              </label>
              <label class="flex-1">读音 / IPA
                <input id="ed-reading" class="input-sm" value="${escapeHtml(c.reading || '')}" placeholder="如：ちかづく" />
              </label>
            </div>
            <div class="row-gap-sm">
              <label class="flex-1">振假名格式 (可选)
                <input id="ed-furigana" class="input-sm" value="${escapeHtml(c.furigana || '')}" placeholder="如：近[ちか]づく" />
              </label>
              <label style="width:92px">声调 / 级别
                <input id="ed-pitch" class="input-sm" value="${escapeHtml(c.pitch || '')}" placeholder="③ / ⓪" />
              </label>
              <label style="width:120px">词性
                <input id="ed-pos" class="input-sm" value="${escapeHtml(c.pos || '')}" placeholder="自動1 / 名" />
              </label>
            </div>
            <label>中文释义
              <input id="ed-meaning" class="input-sm" value="${escapeHtml(c.meaning || '')}" placeholder="核心中文释义" />
            </label>
            <label>代表例句
              <input id="ed-ex-jp" class="input-sm" value="${escapeHtml(ex0.kanji || '')}" placeholder="例：目的地に近づいた" />
            </label>
            <label>例句翻译 (中文)
              <input id="ed-ex-zh" class="input-sm" value="${escapeHtml(ex0.meaning || '')}" placeholder="例：接近目的地了" />
            </label>
            <label>词形变化（每行「标签 = 词形」）<textarea id="ed-forms" rows="3">${escapeHtml((c.examples || []).filter(e => e.type === '変').map(e => (e.label || e.meaning) + ' = ' + e.kanji).join('\n'))}</textarea></label>
            <label>拼写变体<input id="ed-variants" class="input-sm" value="${escapeHtml(c.variants || '')}"></label>
            <label>个人助记笔记
              <textarea id="ed-note" rows="2" placeholder="助记、辨析或语法备注">${escapeHtml(c.note || '')}</textarea>
            </label>
            <div class="row-between">
              ${!this.creatingNew && String(c.id).startsWith('usr-') ? `<button class="btn btn-ghost text-danger btn-sm" id="ed-delete-btn">删除词条</button>` : '<span></span>'}
              <button class="btn btn-primary btn-sm" id="ed-save-btn">保存更改</button>
            </div>
          </div>
        </div>
      `;
    }

    const c = this.selectedCard;
    if (!c) {
      return `<div class="empty-inline">选择左侧词条查看完整声调、例句与 FSRS 记忆参数</div>`;
    }
    const stateNames = ['未学新词', '学习中', '复习巩固', '重学中'];
    const exList = Array.isArray(c.examples) ? c.examples : [];
    const regularExamples = exList.filter((e) => e.type !== '変');
    const conjugations = exList.filter((e) => e.type === '変');

    return `
      <div class="inspector-panel${animate ? ' anim-inspector' : ''}">
        <div class="row-between">
          <span class="tag-deck">${escapeHtml(this.getState().decks.find(d => d.id === c.deckId)?.title || c.deckId)}</span>
          <div class="row-gap-xs">
            <button class="btn btn-ghost btn-xs" id="lex-star-btn">${c.starred ? '★ 已星标' : '☆ 星标'}</button>
            <button class="btn btn-ghost btn-xs" id="lex-ai-btn">✦ AI 解析</button>
            <button class="btn btn-secondary btn-xs" id="lex-edit-btn">编辑</button>
          </div>
        </div>

        <div class="inspector-hero">
          <div class="word-hero-back ${c.lang !== 'en' ? 'jp-serif' : ''}">${c.furigana?.includes('[') ? renderFurigana(c.furigana) : escapeHtml(c.word)}</div>
          <div class="row-gap-sm wrap-row">
            ${phonetics(c)}
            ${c.pos ? `<span class="tag-subtle">${escapeHtml(c.pos)}</span>` : ''}
            <button class="icon-btn" id="lex-play-word">${ICON_SPEAKER} 朗读</button>
          </div>
        </div>

        <div class="listen-cutline" aria-hidden="true"></div>

        <div class="meaning-banner">${escapeHtml(c.meaning)}</div>

        ${conjugations.length ? `
          <div class="conj-section">
            <div class="conj-head">${c.lang === "en" ? "词形与派生" : "活用变形"}</div>
            <div class="conj-grid">
              ${conjugations.map((cf) => `
                <div class="conj-pill">
                  <span class="conj-label">${escapeHtml(cf.label || '')}</span>
                  <strong class="conj-form">${escapeHtml(cf.kanji)}</strong>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${regularExamples.length ? `
          <div class="examples-list">
            ${regularExamples.map((ex, i) => `
              <div class="example-item lex-ex-item" data-idx="${i}">
                <div class="example-jp">
                  ${exampleIndicator}
                  ${ex.type ? `<span class="tag-subtle">${escapeHtml(ex.type)}</span>` : ''}
                  <span>${exampleText(c, ex)}</span>
                </div>
                ${ex.meaning ? `<div class="example-zh">${escapeHtml(ex.meaning)}</div>` : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${c.note ? `<div class="note-display"><span class="note-label">笔记</span><span>${escapeHtml(c.note)}</span></div>` : ''}

        <div class="fsrs-meta-card">
          <div class="lookup-sec-label">FSRS-5 记忆状态</div>
          <div class="fsrs-kv-grid">
            <div><span>状态</span><strong>${stateNames[c.state] || '未学'}${c.suspended ? ' (已挂起)' : ''}</strong></div>
            <div><span>稳定性 S</span><strong>${c.stability ? `${Number(c.stability).toFixed(1)}d` : '—'}</strong></div>
            <div><span>难度 D</span><strong>${c.difficulty ? Number(c.difficulty).toFixed(1) : '—'}</strong></div>
            <div><span>复习 / 遗忘</span><strong>${c.reps || 0} 次 / ${c.lapses || 0} 次</strong></div>
          </div>
          <div class="row-gap-sm" style="margin-top:8px">
            <button class="btn btn-ghost btn-xs" id="lex-suspend-btn">${c.suspended ? '恢复学习' : '挂起跳过'}</button>
            <button class="btn btn-ghost btn-xs" id="lex-reset-fsrs">重置为新词</button>
          </div>
        </div>
      </div>
    `;
  }

  ensureShell() {
    if (this.container.querySelector('.lexicon-layout')) return;
    const filterBar = '<div class="lex-filter-bar" id="lex-filter-bar"></div>';
    const deckPicker = '<select id="lex-deck-select" class="select-sm" aria-label="筛选词书"></select>';
    const meta = '<div class="lex-meta-strip" id="lex-meta-strip"></div>';
    this.container.innerHTML = `
      <div class="lexicon-layout">
        <div class="lexicon-left">${iosShell ? '<h1 class="document-title">词库管理</h1>' : '<h2 class="list-heading">词条列表</h2>'}
          <div class="lex-toolbar">
            <div class="apple-search-wrap flex-1">
              <span class="apple-search-ico">${ICON_SEARCH}</span>
              <input id="lex-search-input" class="apple-search-input" type="text" value="${escapeHtml(this.query)}" placeholder="搜索词条" autocomplete="off" />
              <button class="apple-search-clear ${this.query ? '' : 'hidden'}" id="lex-search-clear" title="清空">✕</button>
            </div>
            ${iosShell ? `${filterBar}<div class="lex-options">${deckPicker}${meta}</div>` : deckPicker}
          </div>
          ${iosShell ? '' : filterBar + meta}
          <div class="lex-list" id="lex-list"></div>
          ${nativeChrome ? '' : `<div class="lex-listen-dock">
            <button type="button" class="lex-listen-fab" id="lex-listen-btn" title="进入听学连播">
              <img class="rim-fab-avatar" src="assets/rim-listen.png" alt="" />
              <span class="lex-listen-label"><span class="lex-listen-tri" aria-hidden="true">▷</span> 听学</span>
            </button>
          </div>`}
        </div>
        <aside class="lexicon-right" id="lex-inspector"></aside>
      </div>
    `;
    const searchInput = this.container.querySelector('#lex-search-input');
    const clearBtn = this.container.querySelector('#lex-search-clear');
    searchInput?.addEventListener('input', () => {
      this.query = searchInput.value;
      this.requestId++;
      const more = this.container.querySelector('#lex-load-more');
      if (more) more.disabled = true;
      clearBtn?.classList.toggle('hidden', !this.query);
      clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => this.search(), 120);
    });
    clearBtn?.addEventListener('click', () => {
      this.query = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      clearBtn.classList.add('hidden');
      this.search();
    });
    this.container.querySelector('#lex-deck-select')?.addEventListener('change', (e) => {
      this.deckFilter = e.target.value;
      this.search();
    });
  }

  setPhoneDetail(detail) {
    this.container.classList.toggle('phone-detail', detail);
    this.container.querySelector('.lexicon-left').inert = detail;
    this.container.querySelector('.lexicon-right').inert = !detail;
  }

  openPhoneInspector() {
    window.__kotobaApp.phoneMotion.clear();
    window.__kotobaApp.lexReturn = {tab:'lexicon', preview:backPreview(this.container)};
    this.setPhoneDetail(true);
  }

  newWord() {
    if (iosShell) this.openPhoneInspector();
    this.creatingNew = true;
    this.editing = false;
    this.render();
    this.container.querySelector('#ed-word')?.focus();
  }

  render(preserveDraft = false) {
    this.ensureShell();
    const decks = this.getState().decks || [];
    const states = [
      { id: 'all', label: '全部' },
      { id: 'new', label: '未学习' },
      { id: 'learning', label: '复习中' },
      { id: 'mastered', label: '已掌握' },
      { id: 'starred', label: '★ 星标' },
    ];

    const deckSelect = this.container.querySelector('#lex-deck-select');
    if (deckSelect) {
      const extraScopes = { starred: '重点星标', 'mistakes-today': '今日错词' };
      const currentScope = extraScopes[this.deckFilter];
      deckSelect.innerHTML = `
        <option value="all" ${this.deckFilter === 'all' ? 'selected' : ''}>全部词书</option>
        ${currentScope ? `<option selected value="${escapeHtml(this.deckFilter)}">${currentScope}</option>` : ''}
        ${decks.map((d) => `<option value="${escapeHtml(d.id)}" ${this.deckFilter === d.id ? 'selected' : ''}>${escapeHtml(d.title)} (${d.total})</option>`).join('')}
      `;
    }

    const filterBar = this.container.querySelector('#lex-filter-bar');
    if (filterBar) {
      const thumb = iosShell && snapshotSegThumb(filterBar);
      filterBar.innerHTML = `
        <div class="mode-seg" ${iosShell ? '' : 'data-toolbar="modes"'}>
          ${states.map((s) => `<button class="seg-btn ${this.stateFilter === s.id ? 'active' : ''}" data-st="${s.id}">${s.label}</button>`).join('')}
        </div>
        ${nativeChrome ? '' : `<div class="action-group" data-toolbar="actions">
          <button id="lex-new-btn" title="新建词条 ${modifierLabel}N">${icon('add')} 新建</button>
          <button id="lex-export-tsv">导出 TSV</button>
        </div>`}
      `;
      animateSegThumb(filterBar, thumb);
    }

    const metaStrip = this.container.querySelector('#lex-meta-strip');
    if (metaStrip) {
      metaStrip.innerHTML = `
        <span class="lex-count-tag">${iosShell ? `${this.total} 词` : `词汇数：<b>${this.total}</b>`}</span>
        <div class="lex-mask-pills" role="group" aria-label="遮眼自测">
          <button type="button" id="lex-mask-reading" aria-pressed="${this.hideReading}">
            <img class="rim-chibi-mini" src="assets/${this.hideReading ? 'rim-cover.png' : 'rim-open.png'}" alt="" />遮假名
          </button>
          <button type="button" id="lex-mask-meaning" aria-pressed="${this.hideMeaning}">
            <img class="rim-chibi-mini" src="assets/${this.hideMeaning ? 'rim-cover.png' : 'rim-open.png'}" alt="" />遮释义
          </button>
        </div>
      `;
    }

    const listenBtn = this.container.querySelector('#lex-listen-btn');
    if (listenBtn) listenBtn.disabled = !this.cards.length;

    const listEl = this.container.querySelector('#lex-list');
    if (listEl) {
      listEl.innerHTML = !this.cards.length
        ? `<div class="empty-inline">没有符合筛选条件的词条</div>`
        : this.cards.map((c) => {
          const isActive = this.selectedCard?.id === c.id && !this.creatingNew;
          const peeked = this.peekId === c.id;
          const maskR = this.hideReading && !peeked;
          const maskM = this.hideMeaning && !peeked;
          const dotCls = c.state === 0 ? 'dot-easy' : (c.state === 2 && Number(c.stability) >= 14) ? 'dot-good' : 'dot-hard';
          return `
          <div class="lex-row ${isActive ? 'active' : ''}" data-cid="${escapeHtml(c.id)}">
            <div class="lex-row-body">
              <div class="lex-row-main">
                <span class="sem-dot ${dotCls}" title="${c.state === 0 ? '未学习' : (c.state === 2 && Number(c.stability) >= 14) ? '已掌握' : '复习中'}"></span>
                <span class="lex-word ${c.lang !== 'en' ? 'jp-serif' : ''}">${escapeHtml(c.word)}</span>
                ${c.reading && c.reading !== c.word ? `<span class="lex-pipe" aria-hidden="true">|</span><span class="lex-reading ${maskR ? 'is-masked' : ''}" ${maskR ? 'aria-hidden="true"' : ''}>${escapeHtml(c.reading)}</span>` : ''}
                ${c.pitch ? `<span class="pitch-mini">${escapeHtml(c.pitch)}</span>` : ''}
                ${c.starred ? '<span class="star-mark">★</span>' : ''}
              </div>
              <div class="lex-row-meaning ${maskM ? 'is-masked' : ''}" ${maskM ? 'aria-hidden="true"' : ''}>
                ${c.pos ? `<span class="lex-pos">[${escapeHtml(c.pos)}]</span> ` : ''}${escapeHtml(c.meaning)}
              </div>
            </div>
            <button type="button" class="lex-row-audio" data-play-cid="${escapeHtml(c.id)}" title="朗读 ${escapeHtml(c.word)}" aria-label="朗读 ${escapeHtml(c.word)}">${ICON_SPEAKER}</button>
          </div>
        `;
        }).join('');
      if (this.cards.length < this.total) {
        const more = document.createElement('button');
        more.id = 'lex-load-more';
        more.className = 'btn btn-secondary';
        more.textContent = `加载更多（已显示 ${this.cards.length} / 共 ${this.total} 条）`;
        more.onclick = () => this.search({append:true});
        listEl.append(more);
      }
    }

    if (!preserveDraft) this.updateInspector();
    this.bindEvents();
    publishToolbar(this.container);
  }

  updateInspector(animate = false) {
    const inspectorEl = this.container.querySelector('#lex-inspector');
    if (inspectorEl) {
      inspectorEl.innerHTML = (iosShell ? '<button class="phone-back" id="lex-back">‹ 词条列表</button>' : '') + this.renderInspector(animate);
      inspectorEl.querySelector('#lex-back')?.addEventListener('click', () => {
        const app = window.__kotobaApp;
        if (this.hasActiveDraft() && this.editorSnapshot() !== this.initialEditor &&
            !window.confirm('放弃尚未保存的词条修改？')) return;
        this.editing = this.creatingNew = false;
        if (app.lexReturn && (app.lexReturn.tab !== 'lexicon' || app.lexReturn.searchQuery != null)) {
          app.popTo(app.lexReturn);
        } else {
          this.setPhoneDetail(false);
          this.render();
        }
      });
      if (this.hasActiveDraft()) this.initialEditor = this.editorSnapshot();
      this.bindInspectorEvents();
    }

  }

  bindEvents() {
    this.container.querySelector('#lex-new-btn')?.addEventListener('click', () => this.newWord());
    this.container.querySelectorAll('.seg-btn[data-st]').forEach((b) => {
      b.addEventListener('click', () => {
        this.stateFilter = b.dataset.st;
        this.peekId = null;
        this.search();
      });
    });

    const maskReadingBtn = this.container.querySelector('#lex-mask-reading');
    if (maskReadingBtn) maskReadingBtn.onclick = () => {
      this.hideReading = !this.hideReading;
      this.peekId = null;
      this.render(this.hasActiveDraft());
    };
    const maskMeaningBtn = this.container.querySelector('#lex-mask-meaning');
    if (maskMeaningBtn) maskMeaningBtn.onclick = () => {
      this.hideMeaning = !this.hideMeaning;
      this.peekId = null;
      this.render(this.hasActiveDraft());
    };
    const listenBtn = this.container.querySelector('#lex-listen-btn');
    if (listenBtn) listenBtn.onclick = () => this.listen(listenBtn);

    this.container.querySelectorAll('.lex-row-audio[data-play-cid]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const found = this.cards.find((c) => c.id === btn.dataset.playCid);
        if (found) playCardAudio(found);
      });
    });

    this.container.querySelectorAll('.lex-row[data-cid]').forEach((row) => {
      row.addEventListener('click', () => {
        const found = this.cards.find((c) => c.id === row.dataset.cid);
        if (found) {
          if (iosShell) this.openPhoneInspector();
          this.selectCard(found);
        }
      });
      row.addEventListener('dblclick', () => {
        const found = this.cards.find((c) => c.id === row.dataset.cid);
        if (found) playCardAudio(found);
      });
    });

    this.container.querySelector('#lex-export-tsv')?.addEventListener('click', () => this.exportTSV());
  }

  async listen(listenBtn) {
    const navigation = window.__kotobaApp?.navigation;
    const token = ++this.listenRequest;
    const filters = this.currentSearchFilters();
    const isCurrent = () => {
      const current = this.currentSearchFilters();
      return token === this.listenRequest && navigation === window.__kotobaApp?.navigation &&
        window.__kotobaApp?.activeTab === 'lexicon' && Object.keys(filters).every(key => filters[key] === current[key]);
    };
    const deckTitle = this.getState().decks.find(d => d.id === this.deckFilter)?.title || '词库听学';
    const startId = this.selectedCard?.id || null;
    if (listenBtn) listenBtn.disabled = true;
    try {
      const allCards = await fetchListenCards(filters);
      if (!isCurrent()) return;
      openListenPlayer({
        cards: allCards,
        title: deckTitle,
        startId,
        onCardUpdated: (updated) => {
          const idx = this.cards.findIndex(x => x.id === updated.id);
          if (idx >= 0) {
            Object.assign(this.cards[idx], updated);
            if (this.stateFilter === 'starred' && !updated.starred) {
              this.cards.splice(idx, 1);
              this.total = Math.max(0, this.total - 1);
              if (this.selectedCard?.id === updated.id && !this.hasActiveDraft()) {
                this.selectedCard = this.cards[Math.min(idx, this.cards.length - 1)] || null;
              }
            }
          }
          this.onCardsChanged?.();
          this.render(this.hasActiveDraft());
        },
      });
    } catch (err) {
      if (isCurrent()) showToast(`加载听学列表失败：${err.message || err}`, 'error');
    } finally {
      if (token === this.listenRequest && listenBtn?.isConnected) listenBtn.disabled = !this.cards.length;
    }
  }

  async exportTSV() {
    try {
      const res = await rpc('exportBackup', { format: 'tsv' });
      if (res?.saved) showToast('TSV 词表已导出', 'success');
    } catch (err) {
      showToast(`导出失败：${err.message || err}`, 'error');
    }
  }

  editorSnapshot() {
    return JSON.stringify(Array.from(this.container.querySelectorAll('#lex-inspector .form-stack :is(input,select,textarea)'), field => field.value));
  }

  bindInspectorEvents() {
    const c = this.selectedCard;
    this.container.querySelector('#lex-play-word')?.addEventListener('click', () => playCardAudio(c));
    this.container.querySelector('#lex-ai-btn')?.addEventListener('click', e => this.aiDrawer.openForCard(c, e.currentTarget));
    this.container.querySelector('#lex-edit-btn')?.addEventListener('click', () => {
      this.editing = true;
      this.render();
    });
    this.container.querySelector('#lex-star-btn')?.addEventListener('click', async () => {
      if (!c) return;
      const next = c.starred ? 0 : 1;
      try {
        await rpc('updateCardMeta', { cardId: c.id, starred: Boolean(next) });
        c.starred = next;
        this.onCardsChanged?.();
        if (this.stateFilter === 'starred' && !next) await this.search();
        else this.render();
      } catch (err) {
        showToast(`星标更新失败：${err.message || err}`, 'error');
      }
    });
    this.container.querySelector('#lex-suspend-btn')?.addEventListener('click', async () => {
      if (!c) return;
      const next = c.suspended ? 0 : 1;
      try {
        await rpc('updateCardMeta', { cardId: c.id, suspended: Boolean(next) });
        c.suspended = next;
        showToast(c.suspended ? '已挂起该词' : '已恢复学习', 'info');
        this.onCardsChanged?.();
        this.render();
      } catch (err) {
        showToast(`状态更新失败：${err.message || err}`, 'error');
      }
    });
    this.container.querySelector('#lex-reset-fsrs')?.addEventListener('click', async () => {
      if (!c) return;
      try {
        await rpc('updateCardMeta', { cardId: c.id, resetFsrs: true });
        showToast('已重置为新词状态', 'success');
        this.onCardsChanged?.();
        await this.search();
      } catch (err) {
        showToast(`重置失败：${err.message || err}`, 'error');
      }
    });

    this.syncPlayback();
    const regularEx = (c?.examples || []).filter((e) => e.type !== '変');
    this.container.querySelectorAll('.lex-ex-item[data-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const ex = regularEx[Number(el.dataset.idx)];
        if (ex) playExampleAudio(ex, { fallbackTts: true });
      });
    });

    // Edit/Create form
    this.container.querySelector('#lex-cancel-edit')?.addEventListener('click', () => {
      this.selectedCard = this.cards.find(card => card.id === c?.id) || c || this.cards[0] || null;
      this.editing = false;
      this.creatingNew = false;
      this.render();
    });

    this.container.querySelector('#ed-save-btn')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      const deckId = this.container.querySelector('#ed-deck').value;
      const word = this.container.querySelector('#ed-word').value.trim();
      const reading = this.container.querySelector('#ed-reading').value.trim();
      const furigana = this.container.querySelector('#ed-furigana').value.trim();
      const pitch = this.container.querySelector('#ed-pitch').value.trim();
      const pos = this.container.querySelector('#ed-pos').value.trim();
      const meaning = this.container.querySelector('#ed-meaning').value.trim();
      const exJp = this.container.querySelector('#ed-ex-jp').value.trim();
      const exZh = this.container.querySelector('#ed-ex-zh').value.trim();
      const note = this.container.querySelector('#ed-note').value.trim();

      if (!word || !meaning) {
        showToast('请填写单词原形与中文释义', 'warn');
        return;
      }

      const original = !this.creatingNew ? c?.examples || [] : [];
      const existingExamples = original.filter(e => e.type !== '変');
      const i = existingExamples.findIndex(e => e.type !== '関');
      if (exJp) {
        const prev = existingExamples[i] || {};
        const ex = { ...prev, type:prev.type || '', kanji:exJp, meaning:exZh, furigana:prev.kanji === exJp ? prev.furigana || '' : '' };
        if (prev.kanji !== exJp) {
          ex.audio = '';
          delete ex.audioUrl;
        }
        if (i < 0) existingExamples.push(ex); else existingExamples[i] = ex;
      } else if (i >= 0) existingExamples.splice(i, 1);
      for (const line of this.container.querySelector('#ed-forms').value.split('\n').filter(s => s.trim())) {
        const [label, ...rest] = line.split('=');
        const kanji = rest.join('=').trim();
        if (!label.trim() || !kanji) return showToast('词形请按「标签 = 词形」填写', 'warn');
        const old = original.find(e => e.type === '変' && (e.label || e.meaning) === label.trim() && e.kanji === kanji);
        existingExamples.push(old || { type:'変', label:label.trim(), kanji, meaning:label.trim() });
      }

      button.disabled = true;
      try {
        const res = await rpc('saveCard', {
          card: {
            id: this.creatingNew ? undefined : c.id,
            deckId,
            lang:this.container.querySelector("#ed-lang").value,
            variants:this.container.querySelector("#ed-variants").value,
            word,
            reading,
            furigana: furigana || (reading && word !== reading ? `${word}[${reading}]` : word),
            pitch,
            pos,
            meaning,
            note,
            examples: existingExamples,
          },
        });
        this.creatingNew = false;
        this.editing = false;
        this.selectedCard = res.card;
        this.updateInspector();
        showToast('词条已保存', 'success');
        this.onCardsChanged?.();
        await this.search({listOnly:true});
      } catch (err) {
        button.disabled = false;
        showToast(`保存失败：${err.message || err}`, 'error');
      }
    });

    this.container.querySelector('#ed-delete-btn')?.addEventListener('click', () => {
      if (!c) return;
      const {d, body, action} = sheet('删除「' + c.word + '」？');
      body.innerHTML = '<p>这个词条、它的复习记录和 AI 对话将永久删除。</p><div class="deck-buttons"><button class="btn btn-secondary" data-cancel>取消</button><button class="btn text-danger" id="lex-confirm-delete">确认删除</button></div>';
      action('[data-cancel]', () => d.close());
      action('#lex-confirm-delete', async () => {
        await rpc('deleteCard', { cardId: c.id });
        d.close();
        this.selectedCard = null;
        this.editing = false;
        showToast('词条已删除', 'info');
        this.onCardsChanged?.();
        await this.search();
      });
    });
  }
}
