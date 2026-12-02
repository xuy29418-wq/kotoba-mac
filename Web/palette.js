// Raycast-style Global Command Palette (⌘K): instant 7,800+ lexicon search + quick actions.

import { iosShell, rpc, isImeComposing, playCardAudio } from './bridge.js';
import { ICON_SEARCH, escapeHtml } from './japanese.js';
import { phonetics } from './language.js';
import { prefersReducedMotion } from './chrome.js';

export class CommandPalette {
  constructor({ getActions, onInspectCard }) {
    this.getActions = getActions;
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
    el.className = 'modal-backdrop hidden';
    el.innerHTML = `
      <div class="palette-box" role="dialog" aria-modal="true" aria-label="全局命令与查词面板">
        <div class="palette-input-wrap">
          <span class="palette-icon">${ICON_SEARCH}</span>
          <input id="palette-input" type="text" placeholder="搜索词库或命令…" autocomplete="off" spellcheck="false" />
          ${iosShell ? '<button class="phone-back" id="palette-close">取消</button>' : '<kbd class="kbd-hint">Esc</kbd>'}
        </div>
        <div class="palette-list" id="palette-list"></div>
        <div class="palette-foot">
          <span><kbd>↑↓</kbd> 选择</span>
          <span><kbd>↵</kbd> 执行 / 查看词条</span>
          <span><kbd>Space</kbd> 试听发音</span>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.el = el;
    this.input = el.querySelector('#palette-input');
    this.listEl = el.querySelector('#palette-list');

    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });

    el.querySelector('#palette-close')?.addEventListener('click', () => this.close());
    this.input.addEventListener('input', () => {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => this.refreshResults(), 70);
    });

    this.input.addEventListener('keydown', (e) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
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
      } else if (!iosShell && e.key === ' ' && this.items[this.selectedIndex]?.type === 'card') {
        e.preventDefault();
        playCardAudio(this.items[this.selectedIndex].card);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.activate(this.selectedIndex);
      }
    });
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(initialQuery = '') {
    this.previousFocus = document.activeElement;
    this.isOpen = true;
    this.el.classList.remove('hidden');
    const appEl = document.getElementById('app');
    if (appEl) appEl.inert = true;
    this.input.value = initialQuery;
    this.selectedIndex = 0;
    this.refreshResults();
    setTimeout(() => {
      if (!this.isOpen) return;
      this.input.focus();
      this.input.select();
    }, 20);
  }

  close() {
    this.isOpen = false;
    this.el.classList.add('hidden');
    const appEl = document.getElementById('app');
    const sm = document.getElementById('shortcuts-modal');
    if (appEl && (!sm || sm.classList.contains('hidden'))) appEl.inert = false;
    this.previousFocus?.focus({ preventScroll: true });
  }

  async refreshResults() {
    const q = this.input.value.trim();
    const seq = ++this.searchSeq;
    const allActions = this.getActions() || [];
    const matchedActions = q
      ? allActions.filter((a) => `${a.title} ${a.keywords || ''}`.toLowerCase().includes(q.toLowerCase()))
      : allActions;

    let cardItems = [];
    if (q.length > 0) {
      try {
        const res = await rpc('searchCards', { query: q, limit: 18, offset: 0 });
        if (seq !== this.searchSeq) return;
        cardItems = (res?.cards || []).map((card) => ({
          type: 'card',
          card,
        }));
      } catch (_) {}
    }

    this.items = [
      ...cardItems,
      ...matchedActions.map((action) => ({ type: 'action', action })),
    ];
    this.selectedIndex = 0;
    this.renderList();
  }

  renderList() {
    if (!this.items.length) {
      this.listEl.innerHTML = `<div class="empty-inline">没有匹配的词条或命令</div>`;
      return;
    }
    this.listEl.innerHTML = this.items.map((item, idx) => {
      const active = idx === this.selectedIndex ? 'active' : '';
      if (item.type === 'card') {
        const c = item.card;
        return `
          <div class="palette-item ${active}" data-idx="${idx}">
            <div class="palette-item-main">
              <span class="palette-word">${escapeHtml(c.word)}</span>
              ${phonetics(c)}
              ${c.pos ? `<span class="tag-subtle">${escapeHtml(c.pos)}</span>` : ''}
            </div>
            <div class="palette-item-right">
              <span class="palette-meaning">${escapeHtml(c.meaning)}</span>
              <span class="tag-deck">${escapeHtml(c.deckId)}</span>
            </div>
          </div>
        `;
      }
      const a = item.action;
      return `
        <div class="palette-item ${active}" data-idx="${idx}">
          <div class="palette-item-main">
            <span class="palette-cmd-badge">${escapeHtml(a.badge || '命令')}</span>
            <span>${escapeHtml(a.title)}</span>
          </div>
          <div class="palette-item-right">
            ${a.shortcut ? `<kbd class="kbd-hint">${escapeHtml(a.shortcut)}</kbd>` : ''}
          </div>
        </div>
      `;
    }).join('');

    this.listEl.querySelectorAll('.palette-item').forEach((row) => {
      row.addEventListener('mouseenter', () => {
        this.selectedIndex = Number(row.dataset.idx);
        this.listEl.querySelectorAll('.palette-item').forEach((r, i) => r.classList.toggle('active', i === this.selectedIndex));
      });
      row.addEventListener('click', () => this.activate(Number(row.dataset.idx)));
    });

    const activeRow = this.listEl.querySelector('.palette-item.active');
    activeRow?.scrollIntoView({ block: 'nearest' });
  }

  updateActiveRow() {
    let activeRow = null;
    this.listEl.querySelectorAll('.palette-item').forEach((r, i) => {
      const isAct = i === this.selectedIndex;
      r.classList.toggle('active', isAct);
      if (isAct) activeRow = r;
    });
    activeRow?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  activate(idx) {
    const item = this.items[idx];
    if (!item) return;
    if (item.type === 'action') {
      this.close();
      item.action.run?.();
    } else if (item.type === 'card') {
      playCardAudio(item.card);
      this.close();
      this.onInspectCard?.(item.card);
    }
  }
}
