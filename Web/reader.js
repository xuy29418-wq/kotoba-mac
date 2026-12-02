import { nativeChrome } from './phone.js';
import { sheet } from './decks.js';
import { phonetics } from './language.js';
// ⌘3 Immersion Reader & Bookshelf — EPUB/PDF/DOCX/MD/OCR + Instant JLPT/macOS Lookup + AI Companion.

import { closeWithMotion, icon, publishToolbar } from './chrome.js';
import { iosShell, windowsShell, rpc, playCardAudio, showToast } from './bridge.js';
import { ICON_SPEAKER, escapeHtml, renderPitchDiagram } from './japanese.js';

export class ReaderView {
  constructor({ container, getState, savePreference, aiDrawer, onCardsChanged }) {
    this.container = container;
    this.getState = getState;
    this.savePreference = savePreference;
    this.aiDrawer = aiDrawer;
    this.onCardsChanged = onCardsChanged;

    this.books = [];
    this.activeBook = null;
    this.chapterIdx = 0;
    this.shelfCollapsed = true;
    this.bookRequestId = 0;
    this.lookupState = null;
    this.lookupSeq = 0;
    this.pasteModalOpen = false;
    if (nativeChrome) window.addEventListener('scroll', () => {
      if (!this.container.classList.contains('hidden-pane')) this.rememberScroll(window.scrollY);
    }, {passive:true});
  }

  get fontSize() { return Number(this.getState().settings.readerFontSize || 18); }
  get useSerif() { return this.getState().settings.readerSerif !== 'false'; }

  syncTypography() {
    const paper = this.container.querySelector('#reader-paper');
    if (!paper) return;
    paper.style.setProperty('--reader-fs', this.fontSize + 'px');
    paper.classList.toggle('jp-serif', this.useSerif);
    paper.classList.toggle('jp-sans', !this.useSerif);
    const button = document.getElementById('btn-font-style');
    if (button) button.textContent = this.useSerif ? '明朝体' : '黑体';
  }

  async loadBooks(selectId = null) {
    const request = this.listRequest = (this.listRequest || 0) + 1;
    try {
      const res = await rpc('listBooks', {});
      if (request !== this.listRequest) return;
      this.books = Array.isArray(res?.books) ? res.books : [];
      const targetId = selectId || this.books.find(b => b.id === this.activeBook?.id)?.id || this.books[0]?.id;
      if (targetId) {
        await this.openBook(targetId, false);
      } else {
        this.activeBook = null;
        this.closeLookup();
      }
      if (request === this.listRequest) this.render();
    } catch (err) {
      if (request !== this.listRequest) return;
      this.container.innerHTML = `<div class="empty-stage">加载书架失败：${escapeHtml(err.message || err)}</div>`;
    }
  }

  async openBook(bookId, doRender = true) {
    const request = ++this.bookRequestId;
    this.closeLookup();
    try {
      await this.flushScroll();
      const res = await rpc('getBook', { bookId });
      if (request !== this.bookRequestId) return;
      if (res?.book) {
        this.activeBook = res.book;
        this.chapterIdx = Math.min(
          Math.max(0, Number(res.book.readingChapter || 0)),
          Math.max(0, (res.book.chapters?.length || 1) - 1),
        );
        this.readingScroll = Number(res.book.readingScroll || 0);
        this.closeLookup();
        if (doRender) this.render();
      }
    } catch (err) {
      if (request !== this.bookRequestId) return;
      showToast(`打开文档失败：${err.message || err}`, 'error');
    }
  }

  async setChapter(idx) {
    if (!this.activeBook) return;
    const total = this.activeBook.chapters?.length || 0;
    if (idx < 0 || idx >= total) return;
    if (this.pendingScroll && this.pendingScroll.bookId !== this.activeBook.id) this.flushScroll();
    this.chapterIdx = idx;
    this.activeBook.readingChapter = idx;
    this.readingScroll = 0;
    this.closeLookup();
    this.render();
    this.pendingScroll = {bookId:this.activeBook.id, chapter:idx, scroll:0};
    await this.flushScroll();
  }

  flushScroll() {
    clearTimeout(this.scrollTimer);
    const progress = this.pendingScroll;
    this.pendingScroll = null;
    if (progress) {
      this.scrollWrite = (this.scrollWrite || Promise.resolve())
        .then(() => rpc('saveBookProgress', progress)).catch(() => {});
    }
    return this.scrollWrite;
  }

  async handleImportFiles(folder = false) {
    try {
      const res = await rpc('importFiles', { folder });
      if (res?.cancelled) return;
      const imported = res?.books || [];
      if (res?.errors?.length) {
        showToast(`部分导入提示：${res.errors[0]}`, 'warn', 3500);
      }
      if (imported.length) {
        showToast(`已导入 ${imported.length} 份阅读材料`, 'success');
        await this.loadBooks(imported[0].id);
      }
    } catch (err) {
      showToast(`导入失败：${err.message || err}`, 'error', 3200);
    }
  }

  async handlePasteOcr() {
    try {
      showToast(windowsShell ? '正在用 Windows OCR 识别剪贴板图片文字…' : '正在用 Vision 识别剪贴板图片文字…', 'info', 2500);
      const res = await rpc('pasteImage', {});
      const book = res?.book || res;
      if (book?.id) {
        showToast('截图 OCR 导入成功', 'success');
        await this.loadBooks(book.id);
      }
    } catch (err) {
      showToast(`${err.message || err}`, 'warn', 3000);
    }
  }

  closeLookup() {
    ++this.lookupSeq;
    clearTimeout(this.selectionTimer);
    this.lookupKey = null;
    this.lookupState = null;
    this.renderLookupDock();
  }

  lookupCurrent({seq, bookId, chapter}) {
    return seq === this.lookupSeq && bookId === this.activeBook?.id && chapter === this.chapterIdx;
  }

  async lookupSelection(rawText, sentenceContext = '') {
    const clean = String(rawText || '').trim().slice(0, 80);
    if (!clean || !this.activeBook) return;
    const {id:bookId, title:bookTitle, chapters} = this.activeBook;
    const chapter = this.chapterIdx;
    const key = JSON.stringify([bookId, chapter, clean, sentenceContext]);
    if (key === this.lookupKey) return;
    this.lookupKey = key;
    const snapshot = {seq:++this.lookupSeq, bookId, bookTitle, chapter, chapterTitle:chapters?.[chapter]?.title || ''};
    if (iosShell) this.setShelfCollapsed(true);
    this.lookupState = {...snapshot, text:clean, loading:true};
    this.renderLookupDock();
    try {
      const res = await rpc('lookup', { text: clean });
      if (!this.lookupCurrent(snapshot)) return;
      this.lookupState = {
        ...snapshot,
        text: clean,
        sentence: sentenceContext || clean,
        localMatches: res?.localMatches || [],
        systemDefinition: res?.systemDefinition || res?.definition || '',
        hasSystemDefinition: res?.hasSystemDefinition,
        lemmas: res?.lemmas || [],
      };
      this.renderLookupDock();
    } catch (err) {
      if (!this.lookupCurrent(snapshot)) return;
      this.closeLookup();
      showToast(`查词失败：${err.message || err}`, 'error');
    }
  }

  handleKeydown(e) {
    if (this.pasteModalOpen) {
      if (e.key !== 'Escape') return false;
      e.preventDefault();
      this.closePaste(e);
      return true;
    }
    if (e.key === 'Escape') {
      const menu = !iosShell && document.querySelector('.reader-disclosure[open]');
      if (menu) {
        menu.open = false;
        menu.querySelector('summary').focus();
      } else if (this.lookupState) {
        this.closeLookup();
        this.container.querySelector('#reader-paper')?.focus({preventScroll:true});
      } else if (!this.shelfCollapsed) {
        this.setShelfCollapsed(true);
        this.shelfToggle?.focus({preventScroll:true});
      } else return false;
      e.preventDefault();
      return true;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return false;
    if (e.key === '[') {
      e.preventDefault();
      this.setChapter(this.chapterIdx - 1);
      return true;
    }
    if (e.key === ']') {
      e.preventDefault();
      this.setChapter(this.chapterIdx + 1);
      return true;
    }
    return false;
  }

  setShelfCollapsed(collapsed) {
    if (iosShell && !collapsed) this.closeLookup();
    this.shelfCollapsed = collapsed;
    this.container.querySelector('.reader-layout')?.classList.toggle('shelf-collapsed', collapsed);
    const shelf = this.container.querySelector('.reader-shelf');
    if (shelf) shelf.inert = collapsed;
    const scrim = this.container.querySelector('.reader-shelf-scrim');
    if (scrim) scrim.inert = collapsed;
    this.shelfToggle?.setAttribute('aria-expanded', String(!collapsed));
  }

  closePaste(event) {
    const modal = this.container.querySelector('#paste-text-modal');
    this.pasteModalOpen = false;
    if (iosShell) {
      modal.inert = true;
      modal.classList.add('hidden');
    } else closeWithMotion(modal, event, () => modal.remove());
    this.container.querySelector('.reader-add summary')?.focus({preventScroll:true});
  }

  renderLookupDock() {
    const dock = this.container.querySelector('#reader-lookup-dock');
    if (!dock) return;
    const st = this.lookupState;
    dock.hidden = !st;
    dock.inert = !st;
    if (!st) {
      if (!iosShell) dock.replaceChildren();
      return;
    }

    if (st.loading) {
      dock.innerHTML = `<div class="lookup-panel"><div class="lookup-head"><span role="status">正在查询「${escapeHtml(st.text)}」…</span>
        <button class="btn btn-ghost btn-xs" id="lookup-close-btn" aria-label="关闭查词">✕</button></div></div>`;
      dock.querySelector('#lookup-close-btn').onclick = () => this.closeLookup();
      return;
    }
    const topMatch = st.localMatches[0];
    const defaultWord = topMatch?.word || st.lemmas[0] || st.text;
    const defaultReading = topMatch?.reading || '';
    const defaultMeaning = topMatch?.meaning || (st.systemDefinition ? st.systemDefinition.split('\n')[0].slice(0, 80) : '');

    dock.innerHTML = `
      <div class="lookup-panel">
        <div class="lookup-head">
          <div>
            <span class="lookup-term">${escapeHtml(st.text)}</span>
            ${st.lemmas.length && st.lemmas[0] !== st.text ? `<span class="tag-subtle">原形 ${escapeHtml(st.lemmas.join(' / '))}</span>` : ''}
          </div>
          <button class="btn btn-ghost btn-xs" id="lookup-close-btn" aria-label="关闭查词">✕</button>
        </div>

        <div class="lookup-actions-row">
          <button class="btn btn-secondary btn-xs" id="lookup-speak-btn">${ICON_SPEAKER} 朗读</button>
          ${st.hasSystemDefinition ? '<button class="btn btn-secondary btn-xs" id="lookup-system">系统词典</button>' : ''}
          <button class="btn btn-secondary btn-xs" id="lookup-ask-ai-btn">✦ AI 解释本句</button>
        </div>

        ${st.localMatches.length ? `
          <div class="lookup-section">
            <div class="lookup-sec-label">本机 词库命中</div>
            ${st.localMatches.slice(0, 3).map((m, i) => `
              <div class="local-hit-card" data-hit="${i}">
                <div class="row-between">
                  <strong>${escapeHtml(m.word)}</strong>
                  <span class="tag-deck">${escapeHtml(this.getState().decks.find(deck => deck.id === m.deckId)?.title || '未知词书')}</span>
                </div>
                <div class="hit-pitch-row">
                  ${phonetics(m)}
                  ${m.pos ? `<span class="tag-subtle">${escapeHtml(m.pos)}</span>` : ''}
                  <button class="btn-link hit-audio-btn" data-hit="${i}">${ICON_SPEAKER}</button>
                </div>
                <div class="hit-meaning">${escapeHtml(m.meaning)}</div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div class="lookup-section">
          <div class="lookup-sec-label">阅读生词</div>
          <div class="quick-collect-form">
            <div class="row-gap-xs">
              <input id="qc-word" class="input-sm" value="${escapeHtml(defaultWord)}" placeholder="单词原形" />
              <input id="qc-reading" class="input-sm" value="${escapeHtml(defaultReading)}" placeholder="假名 / IPA" />
            </div>
            <input id="qc-meaning" class="input-sm" value="${escapeHtml(defaultMeaning)}" placeholder="中文释义" />
            <button class="btn btn-primary btn-sm" id="qc-save-btn">收藏到阅读生词</button>
          </div>
        </div>

        <div class="lookup-section" ${windowsShell || iosShell ? 'hidden' : ''}>
          <div class="lookup-sec-label">macOS 系统词典</div>
          <div class="sys-dict-box">${st.systemDefinition ? escapeHtml(st.systemDefinition) : '<span class="muted-hint">系统词典无直接词条，可点上方「AI 解释本句」拆解活用。</span>'}</div>
        </div>
      </div>
    `;

    dock.querySelector('#lookup-system')?.addEventListener('click', () =>
      rpc('showDictionary', { text: st.text }).catch(err => showToast(err.message, 'warn')));
    dock.querySelector('#lookup-close-btn')?.addEventListener('click', () => {
      this.closeLookup();
    });
    dock.querySelector('#lookup-speak-btn')?.addEventListener('click', () => {
      if (topMatch) playCardAudio(topMatch);
      else playCardAudio({ word: st.text, reading: st.text });
    });
    dock.querySelectorAll('.hit-audio-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hit = st.localMatches[Number(btn.dataset.hit)];
        if (hit) playCardAudio(hit);
      });
    });
    dock.querySelector('#lookup-ask-ai-btn')?.addEventListener('click', e => {
      this.aiDrawer.openForReading({
        book: this.activeBook,
        chapterIndex: this.chapterIdx,
        selectedText: st.text,
        paragraphText: st.sentence,
        autoPrompt: `请解释「${st.text}」在这句话（${st.sentence}）中的原形、读音和本句含义；英语请讲词根、搭配与近义辨析。`,
      }, e.currentTarget);
    });
    dock.querySelector('#qc-save-btn')?.addEventListener('click', async () => {
      const word = dock.querySelector('#qc-word').value.trim();
      const reading = dock.querySelector('#qc-reading').value.trim();
      const meaning = dock.querySelector('#qc-meaning').value.trim();
      if (!word || !meaning) {
        showToast('请填写单词原形与中文释义', 'warn');
        return;
      }
      try {
        if (!this.lookupCurrent(st)) return;
        await rpc('saveCard', {
          card: {
            deckId: 'inbox',
            word,
            reading,
            furigana: reading && word !== reading ? `${word}[${reading}]` : word,
            pitch: topMatch?.pitch || '',
            pos: topMatch?.pos || '',
            meaning,
            audioFile: topMatch?.audioFile || '',
            examples: st.sentence ? [{ type: '源', kanji: st.sentence, furigana: '', meaning: '', audio: '' }] : [],
            origin: {
              bookId: st.bookId,
              bookTitle: st.bookTitle || '阅读收藏',
              chapter: st.chapter,
              chapterTitle: st.chapterTitle,
              sentence: st.sentence,
              source: st.bookTitle ? `${st.bookTitle} · ${st.chapterTitle}` : '阅读收藏',
              at: new Date().toISOString(),
            },
          },
        });
        showToast(`已收藏「${word}」并加入复习队列`, 'success');
        this.onCardsChanged?.();
      } catch (err) {
        showToast(`收藏失败：${err.message || err}`, 'error');
      }
    });
  }

  render() {
    const book = this.activeBook;
    const chapters = book?.chapters || [];
    const currentChapter = chapters[this.chapterIdx] || null;

    const chapterControls = chapters.length > 1 ? `
              <button id="btn-prev-ch" title="上一章 [" ${this.chapterIdx <= 0 ? 'disabled' : ''}>‹</button>
              <select id="reader-ch-select" aria-label="当前章节">
                ${chapters.map((ch, idx) => `<option value="${idx}" ${idx === this.chapterIdx ? 'selected' : ''}>${escapeHtml(ch.title || `第 ${idx + 1} 节`)}</option>`).join('')}
              </select>
              <button id="btn-next-ch" title="下一章 ]" ${this.chapterIdx >= chapters.length - 1 ? 'disabled' : ''}>›</button>` : '';
    const fontControls = `<button id="btn-font-dec" title="缩小字号">A−</button><button id="btn-font-inc" title="放大字号">A+</button>
            <button id="btn-font-style">${this.useSerif ? '明朝体' : '黑体'}</button>`;
    const controls = iosShell ? `<header class="reader-phone-bar">
      <div><h1>阅读</h1>${book ? `<p>${escapeHtml(book.title)}</p>` : ''}</div>
      <button id="btn-toggle-shelf" aria-expanded="${!this.shelfCollapsed}">书架</button>
      <details class="reader-type"><summary aria-label="阅读排版">Aa</summary>
        <div>${fontControls}</div></details>
      <button id="btn-reader-ai" aria-label="AI 伴读">AI</button>
      </header>` : `<div class="action-group reader-controls" data-toolbar="modes">
            <button id="btn-toggle-shelf" aria-expanded="${!this.shelfCollapsed}" title="显示或收起书架">${icon('reader')} 书架</button>
            ${chapterControls}
          </div>
          <div class="action-group" data-toolbar="actions">
            <details class="reader-disclosure reader-type"><summary aria-label="阅读排版">Aa</summary>
              <div class="reader-menu">${fontControls}</div></details>
            <button id="btn-reader-ai" title="AI 伴读">${icon('tutor')}</button>
          </div>`;
    this.container.innerHTML = `
      <div class="reader-layout ${this.shelfCollapsed ? 'shelf-collapsed' : ''}">
        ${iosShell ? `<button class="reader-shelf-scrim" ${this.shelfCollapsed ? 'inert' : ''} aria-label="收起书架"></button>` : ''}
        <aside class="reader-shelf" ${this.shelfCollapsed ? 'inert' : ''}>
          <div class="shelf-head">
            <span class="sec-title">书架 (${this.books.length})</span>
            ${iosShell ? `<details class="phone-menu reader-add"><summary>＋ 添加读物</summary>
              <button id="btn-import-file">从文件导入</button><button id="btn-paste-text">粘贴文本</button>
              <button id="btn-ocr-clip">剪贴板图片 OCR</button><button id="btn-import-folder">导入 Markdown 目录</button>
            </details>` : `<details class="reader-disclosure reader-add"><summary>＋ 添加读物</summary>
              <div class="reader-menu"><button id="btn-import-file" title="EPUB / PDF / DOCX / TXT / Markdown / 图片">导入文件</button>
              <button id="btn-paste-text">粘贴文本</button><button id="btn-ocr-clip">剪贴板 OCR</button>
              <button id="btn-import-folder">导入 Markdown 目录 (Obsidian)</button></div>
            </details>`}
          </div>
          ${iosShell && chapters.length > 1 ? `<div class="reader-chapters">${chapterControls}</div>` : ''}
          <div class="shelf-list">
            ${this.books.map((b) => `
              <div class="shelf-item ${book?.id === b.id ? 'active' : ''}">
                <button type="button" class="shelf-select" data-book-id="${escapeHtml(b.id)}" ${book?.id === b.id ? 'aria-current="true"' : ''}>
                  <span class="shelf-item-title">${escapeHtml(b.title)}</span>
                  <span class="shelf-item-meta">${escapeHtml((b.format || 'txt').toUpperCase())} · ${b.chapterCount ?? b.chapters?.length ?? 1} 节</span>
                </button>
                ${b.id && !String(b.id).startsWith('seed-') ? `<button class="shelf-del-btn" data-del-book="${escapeHtml(b.id)}" title="移除书籍">✕</button>` : ''}
              </div>
            `).join('')}
          </div>
        </aside>

        <section class="reader-main">
          ${controls}
          <div class="reader-paper ${this.useSerif ? 'jp-serif' : 'jp-sans'}" id="reader-paper" tabindex="-1" style="--reader-fs:${this.fontSize}px">
            ${!currentChapter ? `
              <div class="empty-inline">${iosShell ? '轻点「书架」选择或导入读物。' : '从左侧选择读物，或导入 EPUB / PDF / TXT / 截图开始沉浸阅读。'}</div>
            ` : `
              <h2 class="chapter-heading">${escapeHtml(currentChapter.title || '')}</h2>
              <div class="chapter-paragraphs">
                ${(currentChapter.paragraphs || []).map((p, pIdx) => `
                  <p class="reader-para" data-pidx="${pIdx}">${escapeHtml(p)}</p>
                `).join('')}
              </div>
            `}
          </div>
        </section>

        <aside class="reader-lookup-col" id="reader-lookup-dock"></aside>
      </div>

      ${iosShell || this.pasteModalOpen ? `
        <div class="modal-backdrop ${this.pasteModalOpen ? '' : 'hidden'}" ${this.pasteModalOpen ? '' : 'inert'} id="paste-text-modal">
          <div class="modal-card">
            <div class="modal-header">
              <h3>粘贴文本新建读物</h3>
              ${iosShell ? '' : '<button class="btn btn-ghost btn-xs" id="paste-close-btn">✕</button>'}
            </div>
            <div class="modal-body col-gap-sm">
              <input id="paste-title-input" class="input-sm" placeholder="标题（如：NHK 新闻 / 歌词 / 小说节选）" />
              <textarea id="paste-body-input" rows="9" placeholder="粘贴日文正文（支持用 # 标题自动分章节）…"></textarea>
            </div>
            <div class="modal-footer">
              <span></span>
              <div class="row-gap-sm">
                <button class="btn btn-ghost" id="paste-cancel-btn">取消</button>
                <button class="btn btn-primary" id="paste-save-btn">创建并打开</button>
              </div>
            </div>
          </div>
        </div>
      ` : ''}
    `;

    this.renderLookupDock();
    this.bindEvents();
    publishToolbar(this.container);
  }

  setScrollLocked(locked) {
    if (Boolean(this.scrollLocked) === locked) return;
    if (locked) this.readingScroll = window.scrollY;
    this.scrollLocked = locked;
    document.documentElement.classList.toggle('reader-scroll-locked', locked);
    if (!locked && !this.container.classList.contains('hidden-pane')) window.scrollTo(0, this.readingScroll || 0);
  }

  rememberScroll(offset) {
    if (!this.activeBook || this.scrollLocked) return;
    if (this.pendingScroll && this.pendingScroll.bookId !== this.activeBook.id) this.flushScroll();
    this.readingScroll = offset;
    this.pendingScroll = {bookId:this.activeBook.id, chapter:this.chapterIdx, scroll:Math.round(offset)};
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => this.flushScroll(), 250);
  }

  bindEvents() {
    this.container.querySelector('.reader-add')?.addEventListener('click', event => {
      if (event.target.closest('button')) event.currentTarget.open = false;
    });
    this.container.querySelector('#btn-import-file')?.addEventListener('click', () => this.handleImportFiles(false));
    this.container.querySelector('#btn-import-folder')?.addEventListener('click', () => this.handleImportFiles(true));
    this.container.querySelector('#btn-ocr-clip')?.addEventListener('click', () => this.handlePasteOcr());
    this.container.querySelector('#btn-paste-text')?.addEventListener('click', () => {
      this.pasteModalOpen = true;
      if (iosShell) {
        const modal = this.container.querySelector('#paste-text-modal');
        modal.inert = false;
        modal.classList.remove('hidden');
        modal.querySelector('#paste-title-input').value = modal.querySelector('#paste-body-input').value = '';
      } else this.render();
      this.container.querySelector('#paste-title-input')?.focus();
    });
    this.container.querySelector('.reader-shelf-scrim')?.addEventListener('click', () => this.setShelfCollapsed(true));
    this.shelfToggle = this.container.querySelector('#btn-toggle-shelf');
    this.shelfToggle?.addEventListener('click', () => this.setShelfCollapsed(!this.shelfCollapsed));
    this.container.querySelector('#btn-font-dec')?.addEventListener('click', () => {
      this.savePreference('readerFontSize', Math.max(14, this.fontSize - 2));
    });
    this.container.querySelector('#btn-font-inc')?.addEventListener('click', () => {
      this.savePreference('readerFontSize', Math.min(26, this.fontSize + 2));
    });
    this.container.querySelector('#btn-font-style')?.addEventListener('click', () => {
      this.savePreference('readerSerif', !this.useSerif);
    });
    this.container.querySelector('#btn-prev-ch')?.addEventListener('click', () => this.setChapter(this.chapterIdx - 1));
    this.container.querySelector('#btn-next-ch')?.addEventListener('click', () => this.setChapter(this.chapterIdx + 1));
    this.container.querySelector('#reader-ch-select')?.addEventListener('change', (e) => {
      if (iosShell) this.shelfCollapsed = true;
      this.setChapter(Number(e.target.value));
    });

    this.container.querySelector('#btn-reader-ai')?.addEventListener('click', e => {
      const ch = this.activeBook?.chapters?.[this.chapterIdx];
      const paraText = (ch?.paragraphs || []).slice(0, 12).join('\n');
      this.aiDrawer.openForReading({
        book: this.activeBook,
        chapterIndex: this.chapterIdx,
        selectedText: '',
        paragraphText: paraText,
      }, e.currentTarget);
    });

    this.container.querySelectorAll('.shelf-select[data-book-id]').forEach((el) => {
      el.addEventListener('click', () => {
        this.setShelfCollapsed(true);
        this.openBook(el.dataset.bookId);
      });
    });
    this.container.querySelectorAll('.shelf-del-btn[data-del-book]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.delBook;
        const title = this.books.find(b => b.id === id)?.title || '该读物';
        const { body, action } = sheet('移除《' + title + '》？');
        body.innerHTML = '<p>将移除这本读物、伴读聊天记录和库内副本。已收藏的生词会保留。</p><div class="deck-buttons"><button class="btn btn-secondary" data-cancel>取消</button><button class="btn btn-primary" data-confirm>确认移除</button></div>';
        action('[data-cancel]', (dismiss) => dismiss());
        action('[data-confirm]', async (dismiss) => {
          await rpc('deleteBook', { bookId: id });
          dismiss();
          if (this.activeBook?.id === id) this.activeBook = null;
          await this.loadBooks();
          showToast('已从书架移除（已收藏单词保留）', 'info');
        });
      });
    });

    const paper = this.container.querySelector('#reader-paper');
    if (nativeChrome) {
      if (!this.scrollLocked && !this.container.classList.contains('hidden-pane')) window.scrollTo(0, this.readingScroll || 0);
    } else if (paper) {
      paper.scrollTop = this.readingScroll || 0;
      paper.addEventListener('scroll', () => this.rememberScroll(paper.scrollTop), {passive:true});
    }
    if (iosShell) {
      paper?.addEventListener('click', e => {
        const para = e.target.closest('.reader-para');
        if (!para) return;
        clearTimeout(this.selectionTimer);
        const selection = window.getSelection();
        const selected = selection?.anchorNode && para.contains(selection.anchorNode) && selection.toString().trim();
        if (selected) { this.lookupSelection(selected, para.textContent); return; }
        const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (!caret || caret.startContainer.nodeType !== Node.TEXT_NODE || !para.contains(caret.startContainer)) return;
        const words = new Intl.Segmenter('ja', { granularity: 'word' }).segment(caret.startContainer.textContent);
        const word = words.containing(caret.startOffset);
        if (word?.isWordLike) this.lookupSelection(word.segment, para.textContent);
      });
      paper?.addEventListener('touchend', () => {
        clearTimeout(this.selectionTimer);
        this.selectionTimer = setTimeout(() => {
          const sel = window.getSelection();
          const para = sel?.anchorNode?.parentElement?.closest('.reader-para');
          if (paper.isConnected && para && paper.contains(para) && sel.toString().trim()) this.lookupSelection(sel.toString(), para.textContent);
        }, 100);
      });
    }
    paper?.addEventListener('mouseup', () => {
      if (iosShell) return;
      const sel = window.getSelection();
      const text = sel?.toString()?.trim() || '';
      if (!text || text.length > 80) return;
      const anchorPara = sel?.anchorNode?.parentElement?.closest?.('.reader-para');
      const sentenceContext = anchorPara?.textContent?.trim() || text;
      this.lookupSelection(text, sentenceContext);
    });

    if (iosShell || this.pasteModalOpen) {
      const modal = this.container.querySelector('#paste-text-modal');
      modal.onclick = e => {
        if (e.target === modal && !modal.querySelector('#paste-title-input').value &&
            !modal.querySelector('#paste-body-input').value) this.closePaste(e);
      };
      this.container.querySelector('#paste-close-btn')?.addEventListener('click', e => this.closePaste(e));
      this.container.querySelector('#paste-cancel-btn').onclick = e => this.closePaste(e);
      this.container.querySelector('#paste-save-btn')?.addEventListener('click', async () => {
        const title = this.container.querySelector('#paste-title-input').value.trim() || '未命名日文笔记';
        const text = this.container.querySelector('#paste-body-input').value.trim();
        if (!text) {
          showToast('请先粘贴日文正文', 'warn');
          return;
        }
        try {
          const res = await rpc('importText', { title, text });
          this.pasteModalOpen = false;
          const book = res?.book || res;
          await this.loadBooks(book?.id);
          showToast('已创建阅读材料', 'success');
        } catch (err) {
          showToast(`创建失败：${err.message || err}`, 'error');
        }
      });
    }
  }
}
