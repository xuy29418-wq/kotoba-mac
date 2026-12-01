import { openImporter, manageDecks } from './decks.js';
import { lengthHint } from './language.js';
// Kotoba · Mac — Apple-Native Unified Window Shell, Segmented Toolbar & Global Router.

import { modifierLabel, windowsShell, iosShell, haptic, commandKey, rpc, isImeComposing, showToast } from './bridge.js';
import { ICON_SEARCH, escapeHtml } from './japanese.js';
import { icon } from './chrome.js';
import { AiDrawer } from './ai.js';
import { CommandPalette } from './palette.js';
import { StudyView } from './study.js';
import { DictationView } from './dictation.js';
import { ReaderView } from './reader.js';
import { LexiconView } from './lexicon.js';
import { settingsContent, bindSettings } from './settings.js';
import { AnalyticsView } from './analytics.js';

const TABS = [
  { id: 'study', label: '高速刷词', key: '1' },
  { id: 'dictation', label: '双语听写', key: '2' },
  { id: 'reader', label: '沉浸阅读', key: '3' },
  { id: 'lexicon', label: '词库管理', key: '4' },
  { id: 'analytics', label: windowsShell ? '学习统计' : '统计与设置', key: '5' },
  ...(windowsShell ? [{ id: 'settings', label: '设置', key: '6' }] : []),
];

const COLLECTIONS = { all:'全部词书', starred:'重点星标', 'mistakes-today':'今日错词' };
const $ = (id) => document.getElementById(id);

class KotobaApp {
  constructor() {
    this.state = {
      decks: [],
      settings: {
        activeDeckId: 'all',
        dailyNewLimit: '25',
        dailyReviewLimit: '200',
        theme: 'dark',
        autoPlayWord: 'true',
        autoPlaySentence: 'false',
        reviewMode: 'meaning',
      },
      todayStats: { reviewedCount: 0, newLearnedCount: 0, streakDays: 0, canUndo: false },
      providers: {},
      directory: '',
    };
    this.activeTab = 'study';
    this.sidebarOpen = !iosShell;
    this.queueOpen = !iosShell;
    this.windowsStudyQueueOpen = false;
  }

  async init() {
    if (windowsShell) {
      $('shortcut-dict-audio').textContent = 'Alt+R';
      $('shortcut-dict-example').textContent = 'Alt+Shift+R';
      $('shortcut-tab-range').textContent = '⌘6';
      $('shortcut-study-space').textContent = '显示答案';
      for (const label of document.querySelectorAll('#shortcuts-modal kbd, #shortcuts-modal .sc-title')) {
        label.textContent = label.textContent.replaceAll('⌘', modifierLabel);
      }
    }
    const root = document.getElementById('app');
    root.innerHTML = `
      <aside id="app-sidebar" aria-label="侧边栏">
        <div class="sidebar-bar" data-drag-region>
          ${iosShell ? '<h2>我的词书</h2>' : ''}
          <button class="glass round" id="sidebar-close" aria-controls="app-sidebar" aria-label="折叠侧边栏 ${modifierLabel}\\">${icon('sidebar')}</button>
          <button class="glass round" id="quick-add" title="新建词条 ${modifierLabel}N">${icon('add')}</button>
        </div>
        <nav class="sidebar-scroll" aria-label="学习空间与词书">
          <h2 class="group-label">学习空间</h2>
          ${TABS.map(t => `<button class="nav-tab side-row" data-tab="${t.id}" title="${t.label} ${modifierLabel}${t.key}">
            ${icon(t.id)}<span>${t.label}</span><small>${modifierLabel}${t.key}</small></button>`).join('')}
          <div class="deck-actions"><button id="open-importer" class="btn btn-primary">导入词书</button><button id="manage-decks" class="btn btn-ghost">管理</button></div>
          <div id="dynamic-decks"></div>
        </nav>
        <footer class="sidebar-footer">
          <button id="header-today-pill" title="查看学习进度 ${modifierLabel}5">
            <svg width="17" height="17" viewBox="0 0 20 20" class="goal-ring-svg" aria-hidden="true">
              <circle class="ring-bg" cx="10" cy="10" r="7.5"/><circle class="ring-fg" id="header-ring-fg" cx="10" cy="10" r="7.5" stroke-dasharray="47.12"/>
            </svg>今日 <span id="header-today-num">0</span>
          </button>
          ${windowsShell ? '<button id="open-guide">使用指南</button>' : ''}
          <button id="btn-theme-toggle" title="切换外观 ${modifierLabel}⇧L">${icon('theme')}</button>
          <button id="btn-shortcuts" title="键盘快捷键 ?">${icon('help')}</button>
        </footer>
      </aside>
      ${iosShell ? `<button id="phone-scrim" aria-label="关闭面板" hidden></button>
        <nav id="phone-tabs" aria-label="学习空间">${TABS.map((tab, i) =>
          `<button class="nav-tab" data-tab="${tab.id}">${icon(tab.id)}<span>${['刷词','听写','阅读','词库','统计'][i]}</span></button>`).join('')}</nav>` : ''}
      <div id="workspace">
        <header class="topbar" data-drag-region>
          <div class="topbar-left">
            <button class="glass round" id="sidebar-expand" aria-label="展开侧边栏 ${modifierLabel}\\"
              aria-controls="app-sidebar" hidden>${icon('sidebar')}</button>
            <button class="glass round" id="queue-toggle" aria-label="折叠队列 ${modifierLabel}." aria-controls="app-queue">${icon('queue')}${windowsShell ? '<span>队列</span>' : ''}</button>
            <div class="window-title"><strong id="window-title"></strong><span id="window-subtitle"></span></div>
          </div>
          <div class="toolbar-slot" id="toolbar-modes"></div>
          <div class="topbar-right">
            <div class="toolbar-slot" id="toolbar-actions"></div>
            ${iosShell ? `<button class="glass round" id="phone-theme" aria-label="切换外观">${icon('theme')}</button>` : ''}
            <button class="glass omni" id="btn-cmd-palette" title="搜索词库 ${modifierLabel}K">${ICON_SEARCH}<span>搜索词库</span><kbd>${modifierLabel}K</kbd></button>
          </div>
        </header>
        <div class="workspace-body">
          <aside id="app-queue" aria-label="今日队列">
            <div class="queue-head"><h2>今日队列</h2><span id="queue-count"></span>${iosShell ? '<button class="glass round" id="queue-dismiss" aria-label="关闭队列">×</button>' : ''}</div>
            <div class="queue-scroll" id="queue-list"></div>
          </aside>
          <main id="view-stage" class="view-stage" tabindex="-1">
            ${TABS.map(t => `<section id="pane-${t.id}" aria-label="${t.label}" class="view-pane hidden-pane"></section>`).join('')}
          </main>
        </div>
      </div>

    `;

    const onStatsAndDecks = (stats, decks) => {
      if (stats) this.state.todayStats = { ...this.state.todayStats, ...stats };
      if (Array.isArray(decks)) {
        this.state.decks = decks;
      }
      this.renderDeckSelector();
      this.renderHeaderMeta();
    };

    this.aiDrawer = new AiDrawer({
      onCardsSaved: () => this.refreshSummary(),
    });

    this.palette = new CommandPalette({
      getActions: () => this.buildPaletteActions(),
      onInspectCard: (card) => {
        this.switchTab('lexicon', card);
      },
    });

    this.views = {
      study: new StudyView({
        container: document.getElementById('pane-study'),
        getState: () => this.state,
        onStatsUpdated: onStatsAndDecks,
        onCardsChanged: () => this.refreshSummary(),
        onGoDictation: () => this.switchTab('dictation'),
        aiDrawer: this.aiDrawer,
      }),
      dictation: new DictationView({
        container: document.getElementById('pane-dictation'),
        getState: () => this.state,
        onStatsUpdated: onStatsAndDecks,
        onGoStudy: () => this.switchTab('study'),
        aiDrawer: this.aiDrawer,
      }),
      reader: new ReaderView({
        container: document.getElementById('pane-reader'),
        aiDrawer: this.aiDrawer,
        onCardsChanged: () => this.refreshSummary(),
      }),
      lexicon: new LexiconView({
        container: document.getElementById('pane-lexicon'),
        getState: () => this.state,
        onCardsChanged: () => this.refreshSummary(),
        aiDrawer: this.aiDrawer,
      }),
      analytics: new AnalyticsView({
        container: document.getElementById('pane-analytics'),
        getState: () => this.state,
        saveKey: (key, value) => this.savePreference(key, value),
      }),
    };
    if (windowsShell) {
      let category = 'learning';
      const pane = $('pane-settings');
      $('open-guide').onclick = () => { category = 'guide'; this.switchTab('settings'); };
      pane.addEventListener('click', e => {
        const action = e.target.closest('[data-guide-action]')?.dataset.guideAction;
        if (action === 'provider') return window.KotobaSetup.open();
        if (action === 'import') return openImporter(this);
        if (action === 'dictation') return this.switchTab('dictation');
        const group = e.target.closest('[data-pref-group]');
        if (!group || group.dataset.prefGroup === category) return;
        category = group.dataset.prefGroup;
        this.views.settings.render();
        pane.querySelector('[aria-current="page"]').focus({ preventScroll: true });
      });
      this.views.settings = { render: () => {
        pane.innerHTML = settingsContent(this.state, true, category);
        bindSettings(pane, (key, value) => this.savePreference(key, value));
      } };
    }

    $('open-importer').onclick = () => { this.closePhonePanels(); openImporter(this); };
    $('manage-decks').onclick = () => { this.closePhonePanels(); manageDecks(this); };
    window.addEventListener('kotoba-providers-changed', e => {
      this.state.providers = e.detail;
      if (this.activeTab === 'settings' || (!windowsShell && this.activeTab === 'analytics')) this.views[this.activeTab].render();
    });
    this.bindShellEvents();
    await this.bootstrapData();
    window.__kotobaApp = this;
  }

  async bootstrapData() {
    try {
      const data = await rpc('bootstrap', {});
      this.state.decks = data?.decks || [];
      this.state.settings = { ...this.state.settings, ...(data?.settings || {}) };
      this.state.todayStats = { ...this.state.todayStats, ...(data?.todayStats || {}) };
      this.state.providers = data?.providers || {};
      this.state.directory = data?.directory || '';
      if (data?.importWarning) {
        showToast(`Anki 自动同步提示：${data.importWarning}`, 'warn', 4000);
      }
      this.applyTheme();
      this.renderDeckSelector();
      this.renderHeaderMeta();

      await this.switchTab(this.activeTab);
      await window.KotobaSetup.maybeOpen(data.wasEmpty, this.state.providers);
    } catch (err) {
      document.getElementById('pane-study').innerHTML = `<div class="empty-stage">初始化失败：${escapeHtml(err.message || err)}</div>`;
    }
  }

  async refreshSummary() {
    try {
      const data = await rpc('bootstrap', {});
      this.state.decks = data?.decks || this.state.decks;
      this.state.todayStats = { ...this.state.todayStats, ...(data?.todayStats || {}) };
      this.renderDeckSelector();
      this.renderHeaderMeta();
    } catch (_) {}
  }

  toggleShortcuts(force) {
    const m = document.getElementById('shortcuts-modal');
    if (!m) return;
    const show = typeof force === 'boolean' ? force : m.classList.contains('hidden');
    if (show) this.shortcutFocus = document.activeElement;
    m.classList.toggle('hidden', !show);
    $('app').inert = show;
    if (show) $('shortcuts-close-btn').focus();
    else this.shortcutFocus?.focus({ preventScroll: true });
  }

  applyTheme() {
    const theme = this.state.settings.theme === 'paper' ? 'paper' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    rpc('setAppearance', { theme }).catch(() => {});
  }

  async savePreference(key, value) {
    const stored = String(value);
    try {
      await rpc('saveSettings', { settings: { [key]: stored } });
      this.state.settings[key] = stored;
      if (key === 'theme') this.applyTheme();
      if (key === 'activeDeckId') {
        this.renderDeckSelector();
        await this.switchTab('study');
      }
      showToast('设置已更新', 'info', 1100);
    } catch (err) {
      if (this.activeTab === 'settings' || this.activeTab === 'analytics') this.views[this.activeTab].render();
      showToast(`保存设置失败：${err.message || err}`, 'error');
    }
  }

  async toggleTheme() {
    const next = this.state.settings.theme === 'paper' ? 'dark' : 'paper';
    this.state.settings.theme = next;
    if (this.activeTab === 'settings') this.views.settings.render();
    this.applyTheme();
    try {
      await rpc('saveSettings', { settings: { theme: next } });
    } catch (_) {}
  }

  renderDeckSelector() {
    const { decks, settings, todayStats } = this.state;
    const totals = Object.fromEntries(decks.map(d => [d.id, d.total]));
    totals.starred = todayStats.starredCount;
    totals['mistakes-today'] = todayStats.mistakesCount;
    totals.all = decks.reduce((sum, d) => sum + d.total, 0);
    this.deckTotals = totals;
    const groups = new Map();
    for (const d of decks) {
      if (!groups.has(d.groupName)) groups.set(d.groupName, []);
      groups.get(d.groupName).push(d);
    }
    const sections = [...groups, ['学习范围', Object.entries(COLLECTIONS).map(([id,title]) => ({id,title}))]];
    $('dynamic-decks').innerHTML = sections.map(([group, items]) => `<details open class="deck-group">
      <summary class="group-label">${escapeHtml(group)}${icon('chevron')}</summary>${items.map(d => `
      <button class="side-row deck-row ${d.id === settings.activeDeckId ? 'selected' : ''}" data-deck="${escapeHtml(d.id)}" aria-pressed="${d.id === settings.activeDeckId}">
        ${d.lang ? `<b class="lang-badge">${d.lang === 'en' ? 'EN' : 'JP'}</b>` : icon('deck')}
        <span>${escapeHtml(d.title)}</span><small>${totals[d.id] || 0}</small></button>`).join('')}</details>`).join('');
  }

  get hasQueue() {
    return this.activeTab === 'study' || this.activeTab === 'dictation';
  }

  closePhonePanels() {
    if (!iosShell) return;
    this.sidebarOpen = this.queueOpen = false;
    this.updateLayout();
  }

  updateLayout() {
    const queueVisible = this.hasQueue && (windowsShell && this.activeTab === 'study' ? this.windowsStudyQueueOpen : this.queueOpen);
    $('app').classList.toggle('sidebar-closed', !this.sidebarOpen);
    $('app-sidebar').inert = !this.sidebarOpen;
    $('sidebar-close').hidden = !this.sidebarOpen;
    $('sidebar-expand').hidden = this.sidebarOpen;
    for (const id of ['sidebar-close', 'sidebar-expand']) {
      $(id).setAttribute('aria-expanded', String(this.sidebarOpen));
      $(id).title = $(id).getAttribute('aria-label');
    }
    if (iosShell) {
      $('phone-scrim').hidden = !this.sidebarOpen && !queueVisible;
      $('phone-tabs').inert = this.sidebarOpen || queueVisible;
      $('view-stage').inert = this.sidebarOpen || queueVisible;
      document.querySelector('.topbar').inert = this.sidebarOpen || queueVisible;
    }
    $('app-queue').classList.toggle('collapsed', !queueVisible);
    $('app-queue').inert = !queueVisible;
    $('queue-toggle').hidden = !this.hasQueue;
    $('queue-toggle').setAttribute('aria-expanded', String(queueVisible));
    $('queue-toggle').title = (queueVisible ? '折叠' : '展开') + '队列 ' + modifierLabel + '.';
    $('queue-toggle').setAttribute('aria-label', $('queue-toggle').title);
  }

  renderQueue() {
    if (!this.hasQueue) return;
    const study = this.activeTab === 'study';
    const v = this.views[this.activeTab];
    const mock = !study && v.drillType === 'mock';
    const items = study ? v.queue : mock ? v.mockItems : v.items;
    const active = study ? v.queueIndex : mock ? v.mockFocusIdx : v.index;
    const row = (title, sub, marker, selected = false, index = null) => {
      const tag = index === null ? 'div' : 'button';
      const action = index === null ? '' : ` type="button" data-study-index="${index}"`;
      return `<${tag}${action} class="queue-row ${selected ? 'active' : ''}" ${selected ? 'aria-current="step"' : ''}>
        <span class="queue-marker">${marker}</span><span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(sub)}</small></span></${tag}>`;
    };
    const pending = new Set();
    const rows = items.map((c, i) => {
      const answered = !study && (mock ? !!v.mockResults : i < active || (i === active && !!v.checked));
      const hidden = study ? (windowsShell || v.mode !== 'meaning') && !(i === active && v.revealed) : !answered;
      if (hidden) pending.add(c.word);
      if (study && windowsShell && hidden) {
        const title = v.mode === 'meaning' ? c.word : `第 ${i + 1} 个词`;
        return row(title, i === active ? '当前' : '待学习', i === active ? '●' : '·', i === active, i);
      }
      return row(hidden ? `第 ${i + 1} 题 · ${lengthHint(c)}` : c.word,
        hidden ? (v.drillType === 'conjugation' ? '变形听写' : study ? '待揭晓' : '待听写') : c.meaning || c.pos || '已核对',
        answered ? '✓' : i === active ? '●' : '·', i === active, study && windowsShell ? i : null);
    });
    // A card may be both reviewed today and due again. Its history must not give away the pending answer.
    const history = v.completed;
    $('queue-count').textContent = `${items.length} 词`;
    if (iosShell) {
      const counter = this.views.study.container.querySelector('#phone-progress');
      if (study && counter) {
        const total = history.length + items.length;
        counter.textContent = `${Math.min(history.length + 1, total)} / ${total}`;
      }
    }
    $('queue-list').innerHTML = rows.join('') +
      (history.length ? '<h3>今日已完成</h3>' + history.map(c => row(pending.has(c.word) ? '本轮待测词' : c.word, ['重来', '困难', '良好', '简单'][c.rating - 1] || '', '✓')).join('') : '') +
      (!rows.length && !history.length ? '<p class="empty-inline">当前词书暂无待学词条</p>' : '');
  }

  async selectDeck(id) {
    this.closePhonePanels();
    this.state.settings.activeDeckId = id;
    this.views.study.extraNew = 0;
    this.views.lexicon.deckFilter = id;
    this.views.lexicon.stateFilter = 'all';
    this.views.lexicon.query = '';
    this.views.lexicon.editing = this.views.lexicon.creatingNew = false;
    this.renderDeckSelector();
    const saving = rpc('saveSettings', { settings: { activeDeckId: id } });
    await Promise.all([saving, this.switchTab(this.hasQueue || this.activeTab === 'lexicon' ? this.activeTab : 'study')]);
  }

  async newWord() {
    if (this.activeTab !== 'lexicon') await this.switchTab('lexicon');
    this.views.lexicon.newWord();
  }

  renderHeaderMeta() {
    const id = this.state.settings.activeDeckId;
    const deck = this.state.decks.find(d => d.id === id);
    const view = this.views?.[this.activeTab];
    const title = deck?.title || COLLECTIONS[id] || id;
    $('window-title').textContent = this.hasQueue ? title : TABS.find(t => t.id === this.activeTab).label;
    let subtitle = '学习记录与偏好';
    if (this.hasQueue) subtitle = `${this.deckTotals?.[id] || 0} 词 · 今日已学 ${this.state.todayStats.reviewedCount || 0}`;
    if (windowsShell && this.activeTab === 'study') subtitle = `今日已学 ${this.state.todayStats.reviewedCount || 0} · 队列剩余 ${view?.queue.length || 0} 词`;
    if (this.activeTab === 'reader') subtitle = view?.activeBook?.title || '我的书架';
    if (this.activeTab === 'lexicon') subtitle = `${view?.total || 0} 个词条`;
    if (windowsShell && this.activeTab === 'analytics') subtitle = '学习记录';
    if (this.activeTab === 'settings') subtitle = '';
    $('window-subtitle').textContent = subtitle;
    const numEl = document.getElementById('header-today-num');
    const ringEl = document.getElementById('header-ring-fg');
    const rev = Number(this.state.todayStats?.reviewedCount || 0);
    const goal = Math.max(10, Number(this.state.settings?.dailyNewLimit || 25));
    const ratio = Math.min(1, rev / goal);
    const circ = 47.12;
    if (numEl) numEl.textContent = String(rev);
    if (ringEl) ringEl.setAttribute('stroke-dashoffset', (circ * (1 - ratio)).toFixed(2));
  }

  async switchTab(tabId, payload = null) {
    if (!this.views[tabId]) return;
    if (this.activeTab !== tabId) haptic();
    this.closePhonePanels();
    this.activeTab = tabId;
    if (document.activeElement?.closest('#app-sidebar')) $('view-stage').focus({ preventScroll: true });
    $('queue-list').replaceChildren();
    $('queue-count').textContent = '';
    $('toolbar-modes').replaceChildren();
    $('toolbar-actions').replaceChildren();
    document.querySelectorAll('.nav-tab[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabId);
      if (b.dataset.tab === tabId) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    TABS.forEach((t) => {
      document.getElementById(`pane-${t.id}`)?.classList.toggle('hidden-pane', t.id !== tabId);
    });
    this.updateLayout();
    this.renderHeaderMeta();

    if (tabId === 'settings') this.views.settings.render();
    else if (tabId === 'study') {
      await this.views.study.loadQueue({ resume: windowsShell });
    } else if (tabId === 'dictation') {
      await this.views.dictation.loadItems();
    } else if (tabId === 'reader') {
      await this.views.reader.loadBooks();
    } else if (tabId === 'lexicon') {
      await this.views.lexicon.loadAndSelect(payload);
    } else if (tabId === 'analytics') {
      await this.views.analytics.load();
    }
  }

  buildPaletteActions() {
    const choices = this.state.decks;
    const deckSwitches = choices.map(d => ({
      badge: '切换词书', title: d.title, keywords: `deck ${d.id} ${d.title}`,
      run: () => this.selectDeck(d.id),
    }));

    return [
      { badge: '刷词', title: '前往：高速刷词台', shortcut: modifierLabel + '1', keywords: 'study review srs', run: () => this.switchTab('study') },
      { badge: '听写', title: '前往：双语听写与词形测验', shortcut: modifierLabel + '2', keywords: 'dictation ime conjugation', run: () => this.switchTab('dictation') },
      { badge: '刷词', title: '立即加练 20 个新词', shortcut: '+', keywords: 'extra new bonus', run: async () => {
        await this.switchTab('study');
        this.views.study.extraNew += 20;
        await this.views.study.loadQueue({ resume: windowsShell });
      } },
      { badge: '阅读', title: '前往：沉浸阅读与书架', shortcut: modifierLabel + '3', keywords: 'reader book epub ocr', run: () => this.switchTab('reader') },
      { badge: '词库', title: '前往：词库管理', shortcut: modifierLabel + '4', keywords: 'lexicon words search', run: () => this.switchTab('lexicon') },
      { badge: '统计', title: windowsShell ? '前往：学习统计' : '前往：学习热力图与设置', shortcut: modifierLabel + '5', keywords: windowsShell ? 'analytics stats heatmap' : 'analytics stats heatmap settings', run: () => this.switchTab('analytics') },
      ...(windowsShell ? [{ badge: '设置', title: '前往：设置', shortcut: 'Ctrl+6', keywords: 'settings 偏好 语音 外观 备份', run: () => this.switchTab('settings') }] : []),
      { badge: '外观', title: '切换 深空灰 / 瓷白 外观', shortcut: modifierLabel + '⇧L', keywords: 'theme dark light paper', run: () => this.toggleTheme() },
      ...deckSwitches,
    ];
  }

  bindShellEvents() {
    $('app').addEventListener('queue-focus', e => {
      if (this.activeTab === 'dictation' && this.views.dictation.drillType === 'mock') {
        const current = this.views.dictation.mockFocusIdx;
        $('queue-list').querySelectorAll('.queue-row').forEach((row, i) => {
          row.classList.toggle('active', i === current);
          if (i === current) row.setAttribute('aria-current', 'step');
          else row.removeAttribute('aria-current');
          row.querySelector('.queue-marker').textContent = i === current ? '●' : '·';
        });
      }
    });
    $('app').addEventListener('workspace-render', e => {
      if (e.target !== this.views[this.activeTab].container) return;
      for (const name of ['modes', 'actions']) {
        const controls = e.target.querySelector(`[data-toolbar="${name}"]`);
        const slot = $('toolbar-' + name);
        if (iosShell && name === 'actions') {
          if (this.activeTab === 'study' && controls) {
            const undo = e.target.querySelector('.dock-undo');
            if (undo) controls.prepend(undo);
            e.target.querySelector('.card-top-quiet')?.append(controls);
          }
        } else {
          slot.replaceChildren(...(controls ? [controls] : []));
        }
      }
      this.renderHeaderMeta();
      this.renderQueue();
    });
    if (iosShell) {
      $('phone-theme').onclick = () => this.toggleTheme();
      $('phone-tabs').onclick = e => {
        const tab = e.target.closest('[data-tab]')?.dataset.tab;
        if (tab) this.switchTab(tab);
      };
      $('phone-scrim').onclick = $('queue-dismiss').onclick = () => this.closePhonePanels();
      // The keyboard owns the lower part of the screen while composing.
      const viewport = window.visualViewport;
      const keyboard = () => document.documentElement.classList.toggle('phone-keyboard',
        viewport && innerHeight - viewport.height > 140);
      viewport?.addEventListener('resize', keyboard);
    }
    for (const bar of iosShell ? [] : document.querySelectorAll('[data-drag-region]')) {
      for (const [event, method] of [['mousedown', 'dragWindow'], ['dblclick', 'toggleZoom']]) {
        bar.addEventListener(event, e => {
          if (e.button === 0 && !e.target.closest('button, select, input, a, summary')) rpc(method).catch(() => {});
        });
      }
    }
    const toggleSidebar = () => {
      this.sidebarOpen = !this.sidebarOpen;
      this.updateLayout();
      $(this.sidebarOpen ? 'sidebar-close' : 'sidebar-expand').focus({ preventScroll: true });
    };
    $('sidebar-close').onclick = $('sidebar-expand').onclick = toggleSidebar;
    $('queue-toggle').onclick = () => {
      if (windowsShell && this.activeTab === 'study') this.windowsStudyQueueOpen = !this.windowsStudyQueueOpen;
      else this.queueOpen = !this.queueOpen;
      this.updateLayout();
    };
    $('queue-list').addEventListener('click', event => {
      const button = event.target.closest('button[data-study-index]');
      if (!button) return;
      this.views.study.selectQueueCard(Number(button.dataset.studyIndex));
      if (event.detail === 0) $('queue-list').querySelector('button[aria-current="step"]')?.focus({ preventScroll: true });
    });
    $('header-today-pill').onclick = () => this.switchTab('analytics');
    $('btn-shortcuts').onclick = () => this.toggleShortcuts(true);
    $('quick-add').onclick = () => this.newWord();
    $('app-sidebar').addEventListener('click', e => {
      const button = e.target.closest('button');
      if (button?.dataset.tab) this.switchTab(button.dataset.tab);
      if (button?.dataset.deck) {
        const id = button.dataset.deck;
        const scope = id;
        this.selectDeck(scope).catch(err => showToast(`词书切换失败：${err.message}`, 'error'));
      }
    });
    document.getElementById('btn-theme-toggle')?.addEventListener('click', () => this.toggleTheme());
    document.getElementById('btn-cmd-palette')?.addEventListener('click', () => this.palette.open());
    document.getElementById('shortcuts-close-btn')?.addEventListener('click', () => this.toggleShortcuts(false));
    document.getElementById('shortcuts-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'shortcuts-modal') this.toggleShortcuts(false);
    });

    window.addEventListener('keydown', (e) => {
      if (isImeComposing(e) || document.querySelector('dialog[open]')) return;

      const sm = document.getElementById('shortcuts-modal');
      if (sm && !sm.classList.contains('hidden')) {
        if (e.key === 'Tab') { e.preventDefault(); $('shortcuts-close-btn').focus(); }
        if (e.key === 'Escape' || e.key === '?') {
          e.preventDefault();
          this.toggleShortcuts(false);
        }
        return;
      }

      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !this.palette.isOpen) {
          e.preventDefault();
          this.toggleShortcuts(true);
          return;
        }
      }

      if (commandKey(e) && !e.altKey && !(e.ctrlKey && e.metaKey)) {
        const k = e.key.toLowerCase();
        if (!this.palette.isOpen && !e.shiftKey) {
          if (k === '\\' || (k === '.' && this.hasQueue) || k === 'n') {
            e.preventDefault();
            if (k === '\\') toggleSidebar();
            else if (k === '.') $('queue-toggle').click();
            else this.newWord();
            return;
          }
        }
        if (k === 'k') {
          e.preventDefault();
          this.palette.toggle();
          return;
        }
        if (e.shiftKey && k === 'l') {
          e.preventDefault();
          this.toggleTheme();
          return;
        }
        const tab = TABS.find(t => t.key === k);
        if (!e.shiftKey && tab) {
          e.preventDefault();
          this.switchTab(tab.id);
          return;
        }
      }

      if (this.palette.isOpen) return;

      if (e.key === 'Escape' && this.aiDrawer.isOpen) {
        e.preventDefault();
        this.aiDrawer.close();
        return;
      }

      if (this.aiDrawer.isOpen || e.target.closest?.('header button, nav button, footer button, summary, select')) return;
      const activeView = this.views[this.activeTab];
      activeView?.handleKeydown?.(e);
    });
  }
}

const app = new KotobaApp();
app.init();
