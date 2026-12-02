import { backPreview } from './phone.js';
// Raycast-style Global Command Palette (⌘K): instant 7,800+ lexicon search + quick actions.

import { iosShell, rpc, isImeComposing, playCardAudio, stopAudio } from './bridge.js';
import { ICON_SEARCH, escapeHtml } from './japanese.js';
import { phonetics } from './language.js';
import { closeWithMotion, cancelCloseMotion } from './chrome.js';

export class CommandPalette {
  constructor({ getActions, getDeckTitle, onInspectCard }) {
    this.getActions = getActions;
    this.getDeckTitle = getDeckTitle;
    this.onInspectCard = onInspectCard;
    this.isOpen = false;
    this.items = [];
    this.selectedIndex = 0;
    this.searchSeq = 0;
    this.debounceTimer = null;
    this.mount();
  }

  mount() {
    const el = document.createElement('div');
    el.id = 'cmd-palette';
    el.inert = true;
    el.className = 'modal-backdrop hidden';
    el.innerHTML = `
      <div class="palette-box" role="dialog" aria-modal="true" aria-label="全局命令与查词面板">
        <div class="palette-input-wrap">
          <span class="palette-icon">${ICON_SEARCH}</span>
          <input id="palette-input" type="text" ${iosShell ? 'enterkeyhint="search" aria-label="搜索词库或操作" placeholder="搜索词库或操作"' : 'placeholder="搜索词库或命令…"'} autocomplete="off" spellcheck="false" />
          ${iosShell ? '<button class="phone-back" id="palette-close">取消</button>' : '<kbd class="kbd-hint">Esc</kbd>'}
        </div>
        <div class="palette-list" id="palette-list"></div>
        <div class="palette-foot">
          <span><kbd>↑↓</kbd> 选择</span>
          <span><kbd>↵</kbd> 执行 / 查看词条</span>
          <span><kbd>Alt+Space</kbd> 试听发音</span>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.el = el;
    this.input = el.querySelector('#palette-input');
    this.listEl = el.querySelector('#palette-list');

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close(e);
    });

    el.querySelector('#palette-close')?.addEventListener('click', () => this.close());
    this.input.addEventListener('input', () => {
      this.invalidateResults();
      this.debounceTimer = setTimeout(() => this.refreshResults(), 70);
    });

    this.input.addEventListener('keydown', async (e) => {
      clearTimeout(this.hoverTimer);
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(e);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.items.length) {
          this.selectedIndex = (this.selectedIndex + 1) % this.items.length;
          this.updateActiveRow();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.items.length) {
          this.selectedIndex = (this.selectedIndex - 1 + this.items.length) % this.items.length;
          this.updateActiveRow();
        }
      } else if (!iosShell && e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'Space' || e.key === ' ') && this.items[this.selectedIndex]?.type === 'card') {
        e.preventDefault();
        this.previewing = true;
        playCardAudio(this.items[this.selectedIndex].card);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(this.debounceTimer);
        const text = this.input.value;
        const results = this.refreshResults();
        const seq = this.searchSeq;
        await results;
        if (this.isOpen && this.searchSeq === seq && this.input.value === text) await this.activate(this.selectedIndex);
      }
    });
  }

  toggle(event) {
    if (this.isOpen) this.close(event);
    else this.open();
  }

  open(initialQuery = '') {
    cancelCloseMotion(this.el);
    this.invalidateResults();
    if (!this.isOpen && !this.previousFocus) this.previousFocus = document.activeElement;
    this.isOpen = true;
    this.syncSearchKeyboard();
    this.el.inert = false;
    this.el.classList.remove('hidden');
    const appEl = document.getElementById('app');
    if (appEl) appEl.inert = true;
    this.input.value = initialQuery;
    this.selectedIndex = 0;
    this.refreshResults();
    this.input.focus({preventScroll:true});
    this.input.select();
  }

  close(event) {
    if (!this.isOpen && !this.el.classList.contains('is-closing')) return;
    this.isOpen = false;
    if (this.previewing) stopAudio();
    this.previewing = false;
    clearTimeout(this.hoverTimer);
    clearTimeout(this.debounceTimer);
    this.searchSeq++;
    this.syncSearchKeyboard();
    closeWithMotion(this.el, event, () => {
      this.el.classList.add('hidden');
      const app = document.getElementById('app');
      const shortcuts = document.getElementById('shortcuts-modal');
      if (!shortcuts || shortcuts.classList.contains('hidden')) {
        if (app) app.inert = false;
        this.previousFocus?.focus({preventScroll:true});
      }
      this.previousFocus = null;
    });
  }

  syncSearchKeyboard() {
    if (iosShell && !window.__KOTOBA_IOS_NATIVE_CHROME__) {
      void rpc('searchKeyboard', {active:this.isOpen}).catch(() => {});
    }
  }

  invalidateResults() {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.debounceTimer);
    this.searchSeq++;
    this.results = null;
    this.items = [];
    this.selectedIndex = 0;
    this.listEl.replaceChildren();
  }

  refreshResults() {
    const text = this.input.value;
    if (this.results && this.resultsText !== text) this.invalidateResults();
    this.resultsText = text;
    this.results ??= this.loadResults(text, this.searchSeq);
    return this.results;
  }

  async loadResults(text, seq) {
    const q = text.trim();
    const allActions = iosShell && !q ? [] : this.getActions() || [];
    const matchedActions = q
      ? allActions.filter((a) => `${a.title} ${a.keywords || ''}`.toLowerCase().includes(q.toLowerCase()))
      : allActions;

    let cardItems = [];
    if (q.length > 0) {
      try {
        const res = await rpc('searchCards', { query: q, limit: 18, offset: 0 });
        cardItems = (res?.cards || []).map((card) => ({
          type: 'card',
          card,
        }));
      } catch (_) {}
    }

    if (!this.isOpen || seq !== this.searchSeq || text !== this.input.value) return;
    this.items = [
      ...cardItems,
      ...matchedActions.map((action) => ({ type: 'action', action })),
    ];
    this.selectedIndex = 0;
    this.renderList();
  }

  renderList() {
    if (!this.items.length) {
      this.listEl.innerHTML = iosShell && !this.input.value.trim() ? '' : `<div class="empty-inline">没有匹配的词条或命令</div>`;
      return;
    }
    const rowTag = iosShell ? 'button' : 'div';
    this.listEl.innerHTML = this.items.map((item, idx) => {
      const active = idx === this.selectedIndex ? 'active' : '';
      if (item.type === 'card') {
        const c = item.card;
        return `
          <${rowTag} class="palette-item ${active}" data-idx="${idx}">
            <div class="palette-item-main">
              <span class="palette-word">${escapeHtml(c.word)}</span>
              ${phonetics(c)}
              ${c.pos ? `<span class="tag-subtle">${escapeHtml(c.pos)}</span>` : ''}
            </div>
            <div class="palette-item-right">
              <span class="palette-meaning">${escapeHtml(c.meaning)}</span>
              <span class="tag-deck">${escapeHtml(this.getDeckTitle?.(c.deckId) || '未知词书')}</span>
            </div>
          </${rowTag}>
        `;
      }
      const a = item.action;
      return `
        <${rowTag} class="palette-item ${active}" data-idx="${idx}">
          <div class="palette-item-main">
            <span class="palette-cmd-badge">${escapeHtml(a.badge || '命令')}</span>
            <span>${escapeHtml(a.title)}</span>
          </div>
          <div class="palette-item-right">
            ${a.shortcut ? `<kbd class="kbd-hint">${escapeHtml(a.shortcut)}</kbd>` : ''}
          </div>
        </${rowTag}>
      `;
    }).join('');

    this.listEl.querySelectorAll('.palette-item').forEach((row) => {
      row.addEventListener('pointermove', () => {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = setTimeout(() => {
          this.selectedIndex = Number(row.dataset.idx);
          this.updateActiveRow(false);
        }, 80);
      });
      row.addEventListener('pointerleave', () => clearTimeout(this.hoverTimer));
      row.addEventListener('click', () => this.activate(Number(row.dataset.idx)));
    });

    const activeRow = this.listEl.querySelector('.palette-item.active');
    activeRow?.scrollIntoView({ block: 'nearest' });
  }

  updateActiveRow(scroll = true) {
    let activeRow = null;
    this.listEl.querySelectorAll('.palette-item').forEach((r, i) => {
      const isAct = i === this.selectedIndex;
      r.classList.toggle('active', isAct);
      if (isAct) activeRow = r;
    });
    if (scroll) activeRow?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  async activate(idx) {
    const item = this.items[idx];
    if (!this.isOpen || !item) return;
    if (item.type === 'action') {
      this.close();
      item.action.run?.();
    } else if (item.type === 'card') {
      const origin = iosShell ? {query:this.input.value, preview:backPreview(this.el)} : null;
      this.close();
      const seq = this.searchSeq;
      const inspected = await this.onInspectCard?.(item.card, origin);
      if (inspected !== false && this.searchSeq === seq) playCardAudio(item.card);
    }
  }
}
