// Slide-over AI Tutor Drawer + Batch Vocabulary Extraction Modal.

import { iosShell, rpc, isImeComposing, showToast, playCardAudio } from './bridge.js';
import './setup.js';
import { escapeHtml } from './japanese.js';

function formatAiText(raw) {
  const safe = escapeHtml(raw || '');
  return safe
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n{2,}/g, '</p><p>')
    .replace(/\n/g, '<br>');
}

export class AiDrawer {
  constructor({ onCardsSaved }) {
    this.onCardsSaved = onCardsSaved;
    this.isOpen = false;
    this.busy = false;
    this.chatId = 'global';
    this.contextText = '';
    this.contextTitle = '双语解析助手';
    this.originMeta = null;
    this.messages = [];
    this.openRequest = 0;
    this.extractRequestSeq = 0;
    this.mount();
  }

  mount() {
    const root = document.createElement('aside');
    root.id = 'ai-drawer';
    root.className = 'ai-drawer';
    root.inert = true;
    root.innerHTML = `
      <div class="ai-drawer-header">
        <div>
          <div class="ai-drawer-title" id="ai-drawer-title">AI 语境解析</div>
          <div class="ai-drawer-sub" id="ai-drawer-sub">辨析词义、变形、助记与段落拆解</div>
        </div>
        <div class="ai-drawer-actions">
          <button class="btn btn-ghost btn-xs" id="ai-clear-btn" title="清空当前对话">清空</button>
          <button class="btn btn-ghost btn-xs" id="ai-close-btn" title="${iosShell ? '关闭' : '关闭 (Esc)'}">✕</button>
        </div>
      </div>
      <div class="ai-quick-chips" id="ai-quick-chips"></div>
      <div class="ai-messages" id="ai-messages"></div>
      <div class="ai-composer">
        <textarea id="ai-input" rows="2" placeholder="${iosShell ? '输入问题…' : '输入问题（Enter 发送，Shift+Enter 换行）…'}"></textarea>
        <div class="ai-composer-bar">
          <span class="muted-hint" id="ai-status-hint">${iosShell ? '写好后轻点发送' : 'Enter 发送 · Esc 收起'}</span>
          <button class="btn btn-primary btn-sm" id="ai-send-btn">${iosShell ? '发送' : '发送 ↵'}</button>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    this.el = root;

    const modal = document.createElement('div');
    modal.id = 'extract-modal';
    modal.className = 'modal-backdrop hidden';
    modal.inert = true;
    modal.innerHTML = `
      <div class="modal-card modal-wide" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <h3>批量提取生词入库</h3>
            <p class="muted-hint">勾选并核对读音与释义，保存后直接进入 FSRS 复习队列（自动去重合并来源）</p>
          </div>
          <button class="btn btn-ghost btn-xs" id="extract-close-btn">✕</button>
        </div>
        <div class="modal-body" id="extract-body"></div>
        <div class="modal-footer">
          <span class="muted-hint" id="extract-summary"></span>
          <div class="row-gap-sm">
            <button class="btn btn-ghost" id="extract-cancel-btn">取消</button>
            <button class="btn btn-primary" id="extract-save-btn">保存入库</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    this.extractModal = modal;

    root.querySelector('#ai-close-btn').addEventListener('click', () => this.close());
    root.querySelector('#ai-clear-btn').addEventListener('click', () => this.clearHistory());
    root.querySelector('#ai-send-btn').addEventListener('click', () => this.sendFromInput());

    const input = root.querySelector('#ai-input');
    input.addEventListener('keydown', (e) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (this.isExtractModalOpen) this.closeExtractModal();
        else this.close();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendFromInput();
      }
    });

    modal.querySelector('#extract-close-btn').addEventListener('click', () => this.closeExtractModal());
    modal.querySelector('#extract-cancel-btn').addEventListener('click', () => this.closeExtractModal());
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closeExtractModal();
    });
  }

  async openForCard(card, opener, question) {
    if (!card) return;
    this.chatId = `card:${card.id}`;
    this.contextTitle = `${card.word}${card.reading ? `（${card.reading}）` : ''}`;
    const exLines = (card.examples || []).map((ex) => `${ex.kanji} — ${ex.meaning}`).join('\n');
    this.contextText = `词条：${card.word}\n读音：${card.reading}\n声调：${card.pitch || '未知'}\n词性：${card.pos || ''}\n释义：${card.meaning}\n例句：\n${exLines}`;
    this.originMeta = {
      source: `卡片解析 · ${card.word}`,
      sentence: card.examples?.[0]?.kanji || '',
    };
    this.setQuickChips([
      { label: '近义词辨析', prompt: `请简洁对比「${card.word}」最常考的 N2/N1 近义词区别与固定搭配。` },
      { label: '词源与助记', prompt: `请拆解「${card.word}（${card.reading}）」的构词逻辑或记忆窍门，并给一个地道短句。` },
      { label: '常见变形/接续', prompt: `请列出「${card.word}」在实际阅读或听力中最容易认错的活用变形与接续用法。` },
    ]);
    const request = ++this.openRequest;
    const chatId = this.chatId;
    await this.loadHistoryAndShow(request, chatId, opener);
    if (this.isCurrent(request, chatId) && !this.busy && (question || !this.messages.length)) {
      await this.ask({
        task: question ? 'chat' : 'explain_card',
        question: question || `请精炼讲解「${card.word}（${card.reading}）」的核心语感、易混近义词区别、高频搭配与助记技巧。`,
      });
    }
  }

  async openForReading({ book, chapterIndex, selectedText, paragraphText, autoPrompt }, opener) {
    const bookId = book?.id || 'reading';
    this.chatId = `book:${bookId}`;
    this.contextTitle = book?.title ? `伴读 · ${book.title}` : '阅读语境解析';
    this.contextText = paragraphText || selectedText || '';
    this.originMeta = {
      bookId: book?.id || '',
      bookTitle: book?.title || '阅读导入',
      chapter: chapterIndex ?? 0,
      sentence: selectedText || paragraphText || '',
      source: book?.title ? `阅读 · ${book.title}` : '阅读解析',
    };
    const focusTerm = (selectedText || '').trim();
    this.setQuickChips([
      focusTerm
        ? { label: `解析「${focusTerm.slice(0, 10)}」`, prompt: `请解释「${focusTerm}」在这句话里的原形、读音、词性、语法变形与具体含义。`, task: 'lookup' }
        : { label: '拆解长难句结构', prompt: '请帮我拆解这一段的句子主干、助词语法点和敬语/口语细节。' },
      { label: '提取本段重点 N2 词', prompt: '请挑出这段文字里最值得背诵的 5 个核心词汇与惯用搭配并简要说明。' },
    ]);
    const request = ++this.openRequest;
    const chatId = this.chatId;
    await this.loadHistoryAndShow(request, chatId, opener);
    if (autoPrompt && this.isCurrent(request, chatId)) {
      await this.ask({ task: focusTerm ? 'lookup' : 'chat', question: autoPrompt });
    }
  }

  setQuickChips(chips) {
    const wrap = this.el.querySelector('#ai-quick-chips');
    wrap.innerHTML = chips.map((c, idx) => (
      `<button class="chip-btn" data-idx="${idx}">${escapeHtml(c.label)}</button>`
    )).join('');
    wrap.querySelectorAll('.chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = chips[Number(btn.dataset.idx)];
        if (item) this.ask({ task: item.task || 'chat', question: item.prompt });
      });
    });
  }

  isCurrent(request, chatId) {
    return this.isOpen && this.openRequest === request && this.chatId === chatId;
  }

  async loadHistoryAndShow(request, chatId, opener) {
    if (opener || !this.isOpen) this.opener = opener || document.activeElement;
    this.el.querySelector('#ai-drawer-title').textContent = this.contextTitle;
    this.el.inert = false;
    this.el.classList.add('open');
    this.isOpen = true;
    this.busy = false;
    this.setBusyUi(false);
    this.messages = [];
    this.renderMessages();
    this.history = rpc('getChat', {chatId}).catch(() => null);
    this.el.querySelector('#ai-input').focus({preventScroll:true});
    const res = await this.history;
    if (!this.isCurrent(request, chatId)) return;
    this.history = null;
    this.messages = Array.isArray(res?.messages) ? res.messages : [];
    this.renderMessages();
  }

  close() {
    if (!this.isOpen) return;
    this.openRequest++;
    this.history = null;
    this.isOpen = false;
    this.el.inert = true;
    this.el.classList.remove('open');
    if (this.opener?.isConnected) this.opener.focus({preventScroll:true});
    this.opener = null;
  }

  async clearHistory() {
    if (this.busy) return;
    this.messages = [];
    this.renderMessages();
    try {
      await rpc('saveChat', { chatId: this.chatId, messages: [] });
    } catch (_) {}
  }

  async sendFromInput() {
    const input = this.el.querySelector('#ai-input');
    const q = input.value.trim();
    if (!q || this.busy) return;
    input.value = '';
    await this.ask({ task: 'chat', question: q });
  }

  async ask({ task = 'chat', question }) {
    if (!question || this.busy || !this.isOpen) return;
    const request = this.openRequest;
    this.busy = true;
    const reqChatId = this.chatId;
    if (this.history) await this.history;
    if (!this.isCurrent(request, reqChatId)) return;
    const reqContext = this.contextText;
    const historySnapshot = this.messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
    this.messages.push({ role: 'user', content: question, at: Date.now() });
    this.renderMessages({ animateLast: true });
    this.setBusyUi(true);
    try {
      const res = await rpc('chat', {
        chatId: reqChatId,
        task,
        question,
        context: reqContext,
        history: historySnapshot,
      });
      const reply = res?.text || '（无返回内容）';
      if (this.isCurrent(request, reqChatId)) {
        this.messages.push({ role: 'assistant', content: reply, at: Date.now() });
        this.renderMessages({ animateLast: true });
      }
    } catch (err) {
      if (this.isCurrent(request, reqChatId)) {
        this.messages.push({
          role: 'assistant',
          content: `请求未完成：${err.message || err}`,
          isError: true,
          at: Date.now(),
        });
        this.renderMessages({ animateLast: true });
      }
    } finally {
      if (this.isCurrent(request, reqChatId)) {
        this.busy = false;
        this.setBusyUi(false);
      }
    }
  }

  setBusyUi(busy) {
    const btn = this.el.querySelector('#ai-send-btn');
    const hint = this.el.querySelector('#ai-status-hint');
    this.el.querySelector('#ai-clear-btn').disabled = busy;
    btn.disabled = busy;
    btn.textContent = busy ? '思考中…' : iosShell ? '发送' : '发送 ↵';
    hint.textContent = busy ? '正在请求本地配置的 AI 模型…' : iosShell ? '写好后轻点发送' : 'Enter 发送 · Esc 收起';
  }

  renderMessages({ animateLast = false } = {}) {
    const box = this.el.querySelector('#ai-messages');
    if (!this.messages.length) {
      box.innerHTML = `<div class="empty-inline">点上方快捷标签或直接输入问题，随时拆解词义、句法与易混词。</div>`;
      return;
    }
    const lastIdx = this.messages.length - 1;
    box.innerHTML = this.messages.map((m, idx) => {
      const isAi = m.role === 'assistant';
      const anim = animateLast && idx === lastIdx ? ' anim-msg' : '';
      return `
        <div class="ai-msg ${isAi ? 'ai-msg-bot' : 'ai-msg-user'} ${m.isError ? 'ai-msg-err' : ''}${anim}">
          <div class="ai-msg-body"><p>${formatAiText(m.content)}</p></div>
          ${isAi && !m.isError ? `
            <div class="ai-msg-foot">
              <button class="btn-link extract-trigger" data-idx="${idx}">＋ 从这条回复提取生词</button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
    box.querySelectorAll('.extract-trigger').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msg = this.messages[Number(btn.dataset.idx)];
        if (msg) this.openExtractModal(msg.content);
      });
    });
    if (animateLast) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    else box.scrollTop = box.scrollHeight;
  }

  get isExtractModalOpen() {
    return Boolean(this.extractModal && !this.extractModal.classList.contains('hidden'));
  }

  async openExtractModal(sourceText) {
    const seq = ++this.extractRequestSeq;
    this.extractModal.inert = false;
    this.extractModal.classList.remove('hidden');
    const body = this.extractModal.querySelector('#extract-body');
    const summary = this.extractModal.querySelector('#extract-summary');
    const saveBtn = this.extractModal.querySelector('#extract-save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = '保存入库';
    summary.textContent = '正在用 AI 提取候选词条…';
    body.innerHTML = `<div class="loading-block">正在分析文本并提取原形、假名读音与释义…</div>`;

    try {
      const res = await rpc('chat', {
        task: 'extract',
        question: String(sourceText || '').slice(0, 10000),
        context: this.contextText || '',
      });
      if (seq !== this.extractRequestSeq) return; // cancelled or superseded
      const raw = String(res?.text || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
      let items = [];
      try {
        const start = raw.indexOf('[');
        const end = raw.lastIndexOf(']');
        items = JSON.parse(start >= 0 && end >= start ? raw.slice(start, end + 1) : raw);
      } catch (_) {
        throw new Error('AI 返回的候选词格式无法解析，请重试。');
      }
      if (!Array.isArray(items) || items.length === 0) {
        body.innerHTML = `<div class="empty-inline">这段内容里没有识别到可提取的生词。</div>`;
        summary.textContent = '0 个候选词';
        return;
      }
      this.renderCandidateRows(items, sourceText);
    } catch (err) {
      if (seq !== this.extractRequestSeq) return;
      body.innerHTML = `<div class="empty-inline text-danger">${escapeHtml(err.message || String(err))}</div>`;
      summary.textContent = '提取失败';
    }
  }

  renderCandidateRows(items, sourceText) {
    const body = this.extractModal.querySelector('#extract-body');
    const summary = this.extractModal.querySelector('#extract-summary');
    const saveBtn = this.extractModal.querySelector('#extract-save-btn');
    saveBtn.textContent = '保存入库';

    body.innerHTML = `
      <div class="extract-table">
        <div class="extract-row extract-head">
          <span>入库</span>
          <span>单词原形</span>
          <span>假名读音（必填）</span>
          <span>中文释义</span>
          <span>声调/词性</span>
        </div>
        ${items.map((it, i) => `
          <div class="extract-row" data-row="${i}">
            <input type="checkbox" class="ex-check" checked />
            <input type="text" class="input-sm ex-word" value="${escapeHtml(it.word || it.surface || '')}" placeholder="原形" />
            <input type="text" class="input-sm ex-reading" value="${escapeHtml(it.reading || '')}" placeholder="平假名" />
            <input type="text" class="input-sm ex-meaning" value="${escapeHtml(it.meaning || '')}" placeholder="中文释义" />
            <input type="text" class="input-sm ex-pos" value="${escapeHtml(it.pos || '')}" placeholder="如 他動2" />
          </div>
        `).join('')}
      </div>
    `;

    const updateCount = () => {
      const checked = body.querySelectorAll('.ex-check:checked').length;
      summary.textContent = `已勾选 ${checked} / ${items.length} 个词条（保存至「阅读与自收生词」并开启复习）`;
      saveBtn.disabled = checked === 0;
    };
    body.querySelectorAll('.ex-check').forEach((c) => c.addEventListener('change', updateCount));
    updateCount();

    saveBtn.onclick = async () => {
      const rows = Array.from(body.querySelectorAll('.extract-row[data-row]'));
      const payload = [];
      for (const r of rows) {
        if (!r.querySelector('.ex-check').checked) continue;
        const word = r.querySelector('.ex-word').value.trim();
        const reading = r.querySelector('.ex-reading').value.trim();
        const meaning = r.querySelector('.ex-meaning').value.trim();
        const pos = r.querySelector('.ex-pos').value.trim();
        if (!word || !meaning) {
          showToast('请补全所有勾选词条的「原形」与「释义」', 'warn');
          return;
        }
        if (!reading) {
          r.querySelector('.ex-reading').focus();
          showToast(`请为「${word}」补全假名读音后再加入复习`, 'warn');
          return;
        }
        payload.push({
          deckId: 'inbox',
          word,
          reading,
          furigana: word === reading ? reading : `${word}[${reading}]`,
          pos,
          meaning,
          examples: this.originMeta?.sentence
            ? [{ type: '源', kanji: this.originMeta.sentence.slice(0, 160), furigana: '', meaning: '', audio: '' }]
            : [],
        });
      }
      if (!payload.length) return;
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      try {
        const origin = {
          ...(this.originMeta || {}),
          source: this.originMeta?.source || 'AI 回复提取',
          extractedFrom: String(sourceText || '').slice(0, 500),
          at: new Date().toISOString(),
        };
        const res = await rpc('batchSaveCards', { cards: payload, origin });
        showToast(`已入库 ${res?.saved ?? payload.length} 个词条`, 'success');
        this.closeExtractModal();
        this.onCardsSaved?.();
      } catch (err) {
        showToast(`保存失败（修改已保留）：${err.message || err}`, 'error', 3500);
        saveBtn.disabled = false;
        saveBtn.textContent = '重试保存';
      }
    };
  }

  closeExtractModal() {
    this.extractRequestSeq += 1;
    this.extractModal.inert = true;
    this.extractModal.classList.add('hidden');
  }
}
