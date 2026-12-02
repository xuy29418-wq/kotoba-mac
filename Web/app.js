import { Bookshelf } from './bookshelf.js';
import { backPreview, bindPhoneShell, nativeChrome, presentSheet, syncPhoneChrome, updateStudyAccessory } from './phone.js';
import { showSession } from './sessions.js';
import { openImporter, manageDecks, phoneDeckEditor } from './decks.js';
import { lengthHint } from './language.js';
// Kotoba · Mac — Apple-Native Unified Window Shell, Segmented Toolbar & Global Router.

import { modifierLabel, dictationKeys, formatShortcut, windowsShell, iosShell, commandKey, rpc, stopAudio, isImeComposing, showToast } from './bridge.js';
import { ICON_SEARCH, escapeHtml } from './japanese.js';
import { deckCoverStyle, icon, snapshotSegThumb, animateSegThumb, bindGlassSheen, closeWithMotion, cancelCloseMotion } from './chrome.js';
import { AiDrawer } from './ai.js';
import { CommandPalette } from './palette.js';
import { StudyView } from './study.js';
import { DictationView } from './dictation.js';
import { ReaderView } from './reader.js';
import { LexiconView } from './lexicon.js';
import { AnalyticsView } from './analytics.js';

import { SettingsView } from './settings.js';

const TABS = [
  { id: 'study', label: '高速刷词', key: '1' },
  { id: 'dictation', label: '双语听写', key: '2' },
  { id: 'reader', label: '沉浸阅读', key: '3' },
  { id: 'lexicon', label: '词库管理', key: '4' },
  { id: 'analytics', label: '学习统计', key: '5' },
  { id: 'settings', label: '偏好设置', key: ',' },
];

const PHONE_TABS = [
  {id:'home',label:'学习',icon:'study'}, {id:'bookshelf',label:'词书',icon:'lexicon'},
  {id:'reader',label:'阅读',icon:'reader'}, {id:'analytics',label:'我的',icon:'profile'}
];
const PANES = [...TABS,{id:'home',label:'学习'},{id:'bookshelf',label:'词书'}];
const COLLECTIONS = { all:'全部词书', starred:'重点星标', 'mistakes-today':'今日错词' };
const COLLECTION_ICONS = { all:'deck', starred:'star', 'mistakes-today':'mistakes' };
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
        dictationSyncFsrs: 'false',
        dictationAlwaysMeaning: 'false',
        readerFontSize: '18',
        readerSerif: 'true',
      },
      todayStats: { reviewedCount: 0, newLearnedCount: 0, streakDays: 0, canUndo: false },
      providers: {},
      directory: '',
    };
    this.preferenceWrites = new Map();
    this.activeTab = iosShell ? 'home' : 'study';
    this.lastBrowseTab = 'home';
    this.sidebarOpen = !iosShell;
    this.queueOpen = false;
  }

  async init() {
    for (const key of document.querySelectorAll('[data-dict-key]')) key.textContent = dictationKeys[key.dataset.dictKey];
    if (windowsShell) {
      for (const label of document.querySelectorAll('#shortcuts-modal kbd, #shortcuts-modal .sc-title')) {
        label.textContent = formatShortcut(label.textContent);
      }
    }
    const root = document.getElementById('app');
    const queueToggle = `<button class="glass round" id="queue-toggle" aria-label="折叠队列 ${modifierLabel}." aria-controls="app-queue">${icon('queue')}</button>`;
    root.innerHTML = `
      <aside id="app-sidebar" aria-label="侧边栏">
        <div class="sidebar-bar" data-drag-region>
          ${iosShell ? '<h2>我的词书</h2>' : ''}
          <button class="${iosShell ? 'glass round' : 'sidebar-subtle-btn'}" id="sidebar-close" aria-controls="app-sidebar" aria-label="折叠侧边栏 ${modifierLabel}\\">${icon('sidebar')}</button>
          <button class="${iosShell ? 'glass round' : 'sidebar-subtle-btn'}" id="quick-add" title="新建词条 ${modifierLabel}N">${icon('add')}</button>
        </div>
        <nav class="sidebar-scroll" aria-label="学习空间与词书">
          ${iosShell ? `
          <h2 class="group-label">学习空间</h2>
          ${TABS.map(t => `<button class="nav-tab side-row" data-tab="${t.id}" title="${t.label} ${modifierLabel}${t.key}">
            ${icon(t.id)}<span>${t.label}</span><small>${modifierLabel}${t.key}</small></button>`).join('')}
          <div class="deck-actions"><button id="open-importer" class="btn btn-primary">导入词书</button><button id="manage-decks" class="btn btn-ghost">管理</button></div>
          ` : `
          <button class="side-row" id="sidebar-search-btn" title="搜索词库与命令 ${modifierLabel}K">
            ${icon('search')}<span>搜索</span>
          </button>
          ${TABS.slice(0, 3).map(t => `<button class="nav-tab side-row" data-tab="${t.id}" title="${t.label} ${modifierLabel}${t.key}">
            ${icon(t.id)}<span>${t.label}</span></button>`).join('')}
          <div class="group-label"><span>资料库</span></div>
          ${TABS.slice(3).map(t => `<button class="nav-tab side-row" data-tab="${t.id}" title="${t.label} ${modifierLabel}${t.key}">
            ${icon(t.id)}<span>${t.label}</span></button>`).join('')}
          <button class="nav-tab side-row" id="open-bookshelf" data-tab="bookshelf">${icon('bookshelf')}<span>词书架与学习存档</span></button>
          <div id="dynamic-scopes"></div>
          <div class="group-label">
            <span>词书列表</span>
            <span class="group-label-actions">
              <button id="open-importer" title="导入词书">导入</button>
              <button id="manage-decks" title="管理词书">管理</button>
            </span>
          </div>
          `}
          <div id="dynamic-decks"></div>
        </nav>
        ${iosShell ? '' : `<footer class="sidebar-footer">
          <button id="header-today-pill" title="查看学习进度 ${modifierLabel}5">
            <span class="today-avatar"><svg width="17" height="17" viewBox="0 0 20 20" class="goal-ring-svg" aria-hidden="true">
              <circle class="ring-bg" cx="10" cy="10" r="7.5"/><circle class="ring-fg" id="header-ring-fg" cx="10" cy="10" r="7.5" stroke-dasharray="47.12"/>
            </svg></span><span>今日 <span id="header-today-num">0</span></span>
          </button>
          <button id="btn-theme-toggle" title="切换外观 ${formatShortcut('⌘⇧L')}">${icon('theme')}</button>
          <button id="btn-shortcuts" title="键盘快捷键 ?">${icon('help')}</button>
        </footer>`}
      </aside>
      ${iosShell ? `<button id="phone-scrim" aria-label="关闭面板" aria-hidden="true" inert></button>
        <div id="phone-nav-dock">
          <button id="phone-mini-study" hidden>
            <span class="deck-cover" aria-hidden="true"></span><span class="mini-caption"><strong></strong><small></small></span>
            <span class="mini-play" aria-hidden="true">${icon('play')}</span>
          </button>
          <nav id="phone-tabs" aria-label="学习空间"><i class="ios-tab-indicator" aria-hidden="true"></i>${PHONE_TABS.map(tab =>
            `<button class="nav-tab" data-tab="${tab.id}">${icon(tab.icon)}<span>${tab.label}</span></button>`).join('')}</nav>
          <button id="phone-search-btn" aria-label="搜索词库与命令" aria-haspopup="dialog" aria-controls="cmd-palette">${icon('search')}</button>
        </div>` : ''}
      <div id="workspace">
        <header class="topbar" data-drag-region>
          <div class="topbar-left">
            <button class="glass round" id="sidebar-expand" aria-label="展开侧边栏 ${modifierLabel}\\"
              aria-controls="app-sidebar" hidden>${icon('sidebar')}</button>
            ${iosShell ? queueToggle : ''}
            ${iosShell ? '<button class="glass round" id="settings-back" aria-label="返回上一页">‹</button><button class="glass round" id="focus-back" aria-label="返回">‹</button>' : ''}
            <div class="window-title"><strong id="window-title"${iosShell ? ' role="heading" aria-level="1"' : ''}></strong><span id="window-subtitle"></span></div>
          </div>
          <div class="toolbar-slot" id="toolbar-modes"></div>
          <div class="topbar-right">
            <div class="toolbar-slot" id="toolbar-actions"></div>
            ${iosShell ? `<button class="glass book-pill" id="finish-round" disabled>结束</button>` : ''}
            ${iosShell ? '' : queueToggle}
            <button class="glass omni" id="btn-cmd-palette" title="搜索词库 ${modifierLabel}K">${ICON_SEARCH}<span>搜索词库</span><kbd>${modifierLabel}K</kbd></button>
          </div>
          ${iosShell ? `<button id="focus-handle" aria-label="收起学习页面"><i></i></button><button class="focus-progress" id="focus-count" aria-controls="app-queue"><span role="progressbar" aria-label="本轮进度"><i></i></span>
            <span class="focus-count-label"></span>${icon('queue')}</button>` : ''}
        </header>
        <div class="workspace-body">
          <aside id="app-queue" class="collapsed" aria-label="今日队列">
            ${iosShell ? '<button type="button" class="sheet-grabber" id="queue-dismiss" aria-label="关闭队列"><i></i></button>' : ''}
            <div class="queue-head"><h2>今日队列</h2><span id="queue-count"></span>${iosShell ? '' : `<button id="queue-close" class="queue-close" aria-label="关闭队列">${icon('close')}</button>`}</div>
            <div class="queue-scroll" id="queue-list"></div>
          </aside>
          <main id="view-stage" class="view-stage" tabindex="-1">
            ${PANES.map(t => `<section id="pane-${t.id}" aria-label="${t.label}" class="view-pane hidden-pane"></section>`).join('')}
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
      getDeckTitle: id => this.state.decks.find(deck => deck.id === id)?.title,
      onInspectCard: async (card, search) => {
        await this.switchTab('lexicon', card, {search});
        return this.activeTab === 'lexicon' && this.views.lexicon.selectedCard?.id === card.id;
      },
    });

    this.shelf = new Bookshelf(this);
    const savePreference = (key, value) => this.savePreference(key, value);
    this.views = {
      home: {container:$('pane-home')},
      bookshelf: {container:$('pane-bookshelf')},
      study: new StudyView({
        container: document.getElementById('pane-study'),
        savePreference,
        getState: () => this.state,
        onStatsUpdated: onStatsAndDecks,
        onCardsChanged: () => this.refreshSummary(),
        onArchive: session => showSession(this,session,true),
        onSelectDeck: id => this.selectDeck(id),
        onGoDictation: () => this.switchTab('dictation'),
        aiDrawer: this.aiDrawer,
      }),
      dictation: new DictationView({
        container: document.getElementById('pane-dictation'),
        savePreference,
        getState: () => this.state,
        onStatsUpdated: onStatsAndDecks,
        onArchive: session => showSession(this,session,true),
        onGoStudy: () => this.switchTab('study'),
        aiDrawer: this.aiDrawer,
      }),
      reader: new ReaderView({
        container: document.getElementById('pane-reader'),
        getState: () => this.state,
        savePreference,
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
        openSettings: () => this.openSettings(),
        selectDeck: async id => {
          await this.setBook(id);
          await this.switchTab('study');
        },
      }),
      settings: new SettingsView(this),
    };

    $('open-importer').onclick = () => { this.closePhonePanels(); openImporter(this); };
    $('manage-decks').onclick = () => { this.closePhonePanels(); manageDecks(this); };
    window.addEventListener('kotoba-providers-changed', e => {
      this.state.providers = e.detail;
      this.views.settings.syncProviderStatus(e.detail, true);
    });
    if (!iosShell) bindGlassSheen(root);
    this.bindShellEvents();
    await this.bootstrapData();
    window.__kotobaApp = this;
    if (nativeChrome) await rpc('phoneReady');
  }

  async bootstrapData({restored = false} = {}) {
    try {
      const data = await rpc('bootstrap', {});
      this.state.decks = data?.decks || [];
      this.state.settings = { ...this.state.settings, ...(data?.settings || {}) };
      if (!['dark', 'paper', 'rim'].includes(this.state.settings.theme)) this.state.settings.theme = 'dark';
      this.state.todayStats = { ...this.state.todayStats, ...(data?.todayStats || {}) };
      this.state.providers = data?.providers || {};
      this.state.directory = data?.directory || '';
      const warnings = [data?.importWarning && `Anki 自动同步提示：${data.importWarning}`, data?.providers?.configWarning];
      if (warnings.some(Boolean)) showToast(warnings.filter(Boolean).join(' · '), 'warn', 5000);
      if (restored) {
        const {lexicon, reader, dictation} = this.views;
        clearTimeout(lexicon.debounceTimer);
        lexicon.requestId++;
        lexicon.editing = lexicon.creatingNew = false;
        lexicon.selectedCard = reader.activeBook = null;
        lexicon.query = '';
        lexicon.stateFilter = 'all';
        lexicon.deckFilter = this.state.settings.activeDeckId;
        dictation.deckId = undefined;
      }
      if (iosShell) await this.ensureBook();
      this.applyTheme();
      this.renderDeckSelector();
      this.renderHeaderMeta();

      await this.switchTab(this.activeTab, null, {reload:true});
      if (!iosShell) await window.KotobaSetup.maybeOpen(data.wasEmpty, this.state.providers);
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

  toggleShortcuts(show, event) {
    const modal = $('shortcuts-modal');
    if (show) {
      cancelCloseMotion(modal);
      this.shortcutFocus ??= document.activeElement;
      modal.inert = false;
      modal.classList.remove('hidden');
      $('app').inert = true;
      $('shortcuts-close-btn').focus();
    } else {
      closeWithMotion(modal, event, () => {
        modal.classList.add('hidden');
        if (!this.palette.isOpen) {
          $('app').inert = false;
          this.shortcutFocus?.focus({preventScroll:true});
        }
        this.shortcutFocus = null;
      });
    }
  }

  applyTheme() {
    const { theme } = this.state.settings;
    const root = document.documentElement;
    if (root.dataset.theme !== theme) {
      root.classList.add('theme-transitioning');
      clearTimeout(this.themeTimer);
      this.themeTimer = setTimeout(() => root.classList.remove('theme-transitioning'), 280);
    }
    root.dataset.theme = theme;
    if (iosShell) syncPhoneChrome(this);
    rpc('setAppearance', { theme }).catch(() => {});
  }

  toggleTheme() {
    return this.savePreference('theme', this.state.settings.theme === 'dark' ? 'paper' : 'dark');
  }

  savePreference(key, input) {
    const value = String(input);
    const pending = this.preferenceWrites.get(key) || { saved: this.state.settings[key], task: Promise.resolve() };
    const apply = current => {
      this.state.settings[key] = current;
      this.views.settings.syncPreference(key);
      if (key === 'theme') this.applyTheme();
      if (key === 'dailyNewLimit') this.renderHeaderMeta();
      if (key.startsWith('reader') && this.activeTab === 'reader') this.views.reader.syncTypography();
      if (key.startsWith('dictation') && this.activeTab === 'dictation') this.views.dictation.syncPreferences();
      if (key === 'reviewMode' && this.activeTab === 'study') this.views.study.modeChanged();
    };
    apply(value);
    // Serialize writes for one key. A rejected older edit must not undo a newer one.
    const task = pending.task.then(async () => {
      try {
        await rpc('saveSettings', { settings: { [key]: value } });
        pending.saved = value;
        return true;
      } catch (err) {
        if (pending.task === task) apply(pending.saved);
        showToast(`保存设置失败：${err.message || err}`, 'error');
        return false;
      } finally {
        if (pending.task === task) this.preferenceWrites.delete(key);
      }
    });
    pending.task = task;
    this.preferenceWrites.set(key, pending);
    return task;
  }

  openSettings() {
    if (document.querySelector('dialog[open], #extract-modal:not(.hidden), .view-pane:not(.hidden-pane) .modal-backdrop:not(.hidden)')) return;
    if (!$('shortcuts-modal').classList.contains('hidden')) this.toggleShortcuts(false);
    this.palette.close();
    if (this.aiDrawer.isOpen) this.aiDrawer.close();
    if (this.activeTab !== 'settings') return this.switchTab('settings');
  }

  renderDeckSelector() {
    const { decks, settings, todayStats } = this.state;
    const totals = Object.fromEntries(decks.map(d => [d.id, d.total]));
    totals.starred = todayStats.starredCount;
    totals['mistakes-today'] = todayStats.mistakesCount;
    totals.all = decks.filter(d => !d.archived).reduce((sum, d) => sum + d.total, 0);
    this.deckTotals = totals;
    const active = settings.activeDeckId;
    $('workspace').dataset.ambient = COLLECTIONS[active] ? active : decks.find(d => d.id === active)?.lang || 'ja';
    const scopesEl = $('dynamic-scopes');
    if (scopesEl) {
      scopesEl.innerHTML = Object.entries(COLLECTIONS).map(([id, title]) => `
        <button class="side-row scope-row ${id === settings.activeDeckId ? 'selected' : ''}" data-deck="${escapeHtml(id)}" aria-pressed="${id === settings.activeDeckId}">
          ${icon(COLLECTION_ICONS[id] || 'deck')}<span>${escapeHtml(title)}</span><small>${totals[id] || 0}</small>
        </button>`).join('');
    }


    const groups = new Map();
    for (const d of decks.filter(d => !d.archived)) {
      if (!groups.has(d.groupName)) groups.set(d.groupName, []);
      groups.get(d.groupName).push(d);
    }
    const sections = iosShell ? [...groups, ['学习范围', Object.entries(COLLECTIONS).map(([id,title]) => ({id,title}))]] : [...groups];
    const deckList = $('dynamic-decks');
    const collapsed = new Set([...deckList.querySelectorAll('details:not([open])')].map(el => el.dataset.group));
    deckList.innerHTML = sections.map(([group, items]) => `<details data-group="${escapeHtml(group)}" ${collapsed.has(String(group)) ? '' : 'open'} class="deck-group">
      <summary class="group-label">${escapeHtml(group)}${icon('chevron')}</summary>${items.map(d => `
      <button class="side-row deck-row ${d.id === settings.activeDeckId ? 'selected' : ''}" data-deck="${escapeHtml(d.id)}" aria-pressed="${d.id === settings.activeDeckId}">
        ${d.lang ? `<b class="deck-cover" style="${deckCoverStyle(d.id)}">${d.lang === 'en' ? 'EN' : 'JP'}</b>` : icon(COLLECTION_ICONS[d.id] || 'deck')}
        <span>${escapeHtml(d.title)}${d.lang && !iosShell ? `<i class="side-mastery" aria-label="已掌握 ${d.masteredCount}，学习中 ${d.learningCount}">
        <i style="width:${100*d.masteredCount/Math.max(1,d.total)}%"></i><i style="width:${100*d.learningCount/Math.max(1,d.total)}%"></i></i>` : ''}</span><small>${totals[d.id] || 0}</small></button>`).join('')}</details>`).join('');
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
    const queueVisible = this.hasQueue && this.queueOpen;
    $('app').classList.toggle('sidebar-closed', !this.sidebarOpen);
    $('app-sidebar').inert = !this.sidebarOpen;
    $('sidebar-close').hidden = !this.sidebarOpen;
    $('sidebar-expand').hidden = this.sidebarOpen;
    for (const id of ['sidebar-close', 'sidebar-expand']) {
      $(id).setAttribute('aria-expanded', String(this.sidebarOpen));
      $(id).title = $(id).getAttribute('aria-label');
    }
    if (iosShell) {
      const panelOpen = this.sidebarOpen || queueVisible;
      $('phone-scrim').setAttribute('aria-hidden', String(!panelOpen));
      $('phone-scrim').inert = !panelOpen;
      $('app-sidebar').setAttribute('aria-hidden', String(!this.sidebarOpen));
      $('app-queue').setAttribute('aria-hidden', String(!queueVisible));
      const dockInert = this.hasQueue || this.activeTab === 'settings' || panelOpen || document.documentElement.classList.contains('ios-kb-open');
      $('phone-nav-dock').inert = $('phone-tabs').inert = dockInert;
      $('view-stage').inert = document.querySelector('.topbar').inert = panelOpen;
      syncPhoneChrome(this);
    }
    const queue = $('app-queue');
    const openingQueue = iosShell && queueVisible && queue.classList.contains('collapsed');
    queue.classList.toggle('collapsed', !queueVisible);
    if (openingQueue) presentSheet(queue);
    $('app-queue').inert = !queueVisible;
    $('queue-toggle').setAttribute('aria-expanded', String(queueVisible));
    $('queue-toggle').title = (queueVisible ? '折叠' : '展开') + '队列 ' + modifierLabel + '.';
    $('queue-toggle').setAttribute('aria-label', $('queue-toggle').title);
    this.syncDockQueue(queueVisible);
  }

  syncDockQueue(visible) {
    const button = this.views[this.activeTab].container.querySelector('[data-dock-queue]');
    const previous = $('dock-queue-btn');
    if (previous && previous !== button) previous.removeAttribute('id');
    $('queue-toggle').hidden = !this.hasQueue || (!iosShell && Boolean(button));
    if (!button) return;
    button.id = 'dock-queue-btn';
    button.classList.toggle('is-active', visible);
    button.setAttribute('aria-expanded', String(visible));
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
      const hidden = study ? v.mode !== 'meaning' && !(i === active && v.revealed) : !answered;
      if (hidden) pending.add(c.word);
      return row(hidden ? `第 ${i + 1} 题 · ${lengthHint(c)}` : c.word,
        hidden ? (v.drillType === 'conjugation' ? '变形听写' : study ? '待揭晓' : '待听写') : c.meaning || c.pos || '已核对',
        answered ? '✓' : i === active ? '●' : '·', i === active, study ? i : null);
    });
    // A card may be both reviewed today and due again. Its history must not give away the pending answer.
    const history = v.completed;
    $('queue-count').textContent = `${items.length} 词`;
    $('queue-list').innerHTML = rows.join('') +
      (history.length ? '<h3>今日已完成</h3>' + history.map(c => row(pending.has(c.word) ? '本轮待测词' : c.word, ['重来', '困难', '良好', '简单'][c.rating - 1] || '', '✓')).join('') : '') +
      (!rows.length && !history.length ? '<p class="empty-inline">当前词书暂无待学词条</p>' : '');
  }

  async setBook(id) {
    if (this.state.settings.activeDeckId === id) return;
    await rpc('saveSettings',{settings:{activeDeckId:id}});
    this.state.settings.activeDeckId = id;
    this.renderDeckSelector();
    if (iosShell) this.renderHeaderMeta();
  }

  async ensureBook() {
    if (!iosShell && Object.hasOwn(COLLECTIONS, this.state.settings.activeDeckId)) return;
    const books = this.state.decks.filter(d => !d.archived);
    if (!books.some(d => d.id === this.state.settings.activeDeckId)) await this.setBook(books[0]?.id || (iosShell ? '' : 'all'));
  }

  openCollection(id) {
    const lexicon = this.views.lexicon;
    lexicon.deckFilter = id;
    lexicon.query = '';
    lexicon.stateFilter = 'all';
    return this.switchTab('lexicon', null, {reload:true});
  }

  async deckHome(id) {
    if (this.state.decks.some(d => d.id === id && !d.archived)) await this.setBook(id);
    else await this.ensureBook();
    await this.switchTab('home', null, {reload:true});
  }

  async startRetry(session,cards) {
    await this.setBook(session.deckId);
    if (session.kind === 'study') await this.switchTab('study',{cards});
    else await this.switchTab('dictation',{retry:{session,cards}});
  }

  async flushBeforeQuit() {
    const {study, dictation} = this.views;
    await Promise.all([study.finish(false), dictation.flush(), this.views.reader.flushScroll?.()]);
  }

  get practiceBusy() {
    const {study, dictation} = this.views;
    return study.busyRating || study.archiving || dictation.savingGrade || dictation.archiving;
  }

  async selectDeck(id) {
    if (this.practiceBusy) return;
    stopAudio();
    this.closePhonePanels();
    this.state.settings.activeDeckId = id;
    this.views.study.extraNew = 0;
    this.views.lexicon.deckFilter = id;
    this.views.lexicon.stateFilter = 'all';
    this.views.lexicon.query = '';
    this.views.lexicon.editing = this.views.lexicon.creatingNew = false;
    this.renderDeckSelector();
    const saving = rpc('saveSettings', { settings: { activeDeckId: id } });
    let target = this.hasQueue || this.activeTab === 'lexicon' ? this.activeTab : 'study';
    // The phone's end-of-round shortcut starts its mistakes round inside the focus view.
    if (iosShell && !(this.activeTab === 'study' && id === 'mistakes-today')) target = 'home';
    await Promise.all([saving, this.switchTab(target, null, {reload:true})]);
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
    const bodyHasTitle = !iosShell && ['analytics', 'settings'].includes(this.activeTab);
    $('window-title').textContent = bodyHasTitle ? '' : this.hasQueue ? title : PANES.find(t => t.id === this.activeTab).label;
    let subtitle = this.activeTab === 'settings' ? '应用与服务' : '学习记录';
    if (this.hasQueue) subtitle = `${this.deckTotals?.[id] || 0} 词 · 今日已学 ${this.state.todayStats.reviewedCount || 0}`;
    if (this.activeTab === 'reader') subtitle = view?.activeBook?.title || '我的书架';
    if (this.activeTab === 'lexicon') subtitle = `${view?.total || 0} 个词条`;
    if (iosShell && this.activeTab === 'home') subtitle = '';
    $('window-subtitle').textContent = bodyHasTitle ? '' : subtitle;
    if (iosShell) {
      updateStudyAccessory(this.activeTab, deck);
      syncPhoneChrome(this);
    }
    const numEl = document.getElementById('header-today-num');
    const ringEl = document.getElementById('header-ring-fg');
    const rev = Number(this.state.todayStats?.reviewedCount || 0);
    const goal = Math.max(10, Number(this.state.settings?.dailyNewLimit || 25));
    const ratio = Math.min(1, rev / goal);
    const circ = 47.12;
    if (numEl) numEl.textContent = String(rev);
    if (ringEl) ringEl.setAttribute('stroke-dashoffset', (circ * (1 - ratio)).toFixed(2));
  }

  updateFocusProgress() {
    const view = this.views[this.activeTab];
    const study = this.activeTab === 'study';
    const mock = !study && view.drillType === 'mock';
    const total = study ? view.roundTotal : (mock ? view.mockItems : view.items).length;
    const reviewed = (study ? view.roundItems : view.entries).length;
    const index = study ? view.roundPosition - 1 : mock ? view.mockFocusIdx : view.index;
    const current = view.saved?.totalCount ?? Math.min(index + 1, total);
    const track = document.querySelector('.focus-progress [role=progressbar]');
    track.setAttribute('aria-valuemax', total || 1);
    track.setAttribute('aria-valuenow', current);
    track.firstElementChild.style.transform = `scaleX(${total ? current / total : 0})`;
    $('focus-count').querySelector('.focus-count-label').textContent = `${current} / ${total}`;
    $('focus-count').setAttribute('aria-label', `第 ${current} 题，共 ${total} 题，查看队列`);
    $('finish-round').disabled = !reviewed || Boolean(view.saved);
  }

  openNativeImporter() {
    const dialog = openImporter(this);
    dialog.addEventListener('close', () => {
      if (this.activeTab === 'bookshelf') this.shelf.open(this.shelf.detailId, true);
    }, {once:true});
  }

  async nativeControl(action, value) {
    if (!nativeChrome) return;
    try {
      if (action === 'drawer') {
        this.sidebarOpen = !this.sidebarOpen;
        this.updateLayout();
        return;
      }
      if (this.sidebarOpen) this.closePhonePanels();
      switch (action) {
        case 'bookshelf': return await this.switchTab('bookshelf');
        case 'theme': return await this.savePreference('theme', value);
        case 'deck': return await this.deckHome(value);
        case 'scope': return await this.openCollection(value);
        case 'import': return this.openNativeImporter();
        case 'createDeck': return phoneDeckEditor(this);
        case 'manage': return manageDecks(this);
        case 'new': return await this.newWord();
        case 'settings': return await this.openSettings();
        case 'back':
          if (this.activeTab === 'bookshelf') return await this.shelf.back();
          return await this.backFromPhonePage();
        case 'listen': case 'dictate': case 'active': case 'pin': case 'edit': case 'export': case 'archive': case 'delete':
          if (this.activeTab === 'bookshelf') return await this.shelf.deckAction(action);
          return;
        case 'lexListen': return await this.views.lexicon.listen();
        case 'lexExport': return await this.views.lexicon.exportTSV();
        default: {
          const buttons = {readerShelf:'btn-toggle-shelf',
            larger:'btn-font-inc', smaller:'btn-font-dec', typeface:'btn-font-style', ai:'btn-reader-ai'};
          $(buttons[action])?.click();
        }
      }
    } catch (error) { showToast(error.message || String(error), 'error'); }
  }

  openNativeSearch() {
    if (!this.palette.isOpen) this.palette.open();
    this.palette.input.focus();
    syncPhoneChrome(this);
  }

  backFromPhonePage() {
    if (this.activeTab === 'settings') return this.popTo(this.settingsReturn);
    if (this.activeTab === 'lexicon') {
      if (this.views.lexicon.container.classList.contains('phone-detail')) return $('lex-back')?.click();
      return this.popTo(this.lexListReturn || {tab:'bookshelf'});
    }
  }

  browseLocation(tab, preview) {
    const pane = this.views[tab].container;
    const scroller = nativeChrome ? document.scrollingElement : pane.querySelector('.analytics-scroll,.reader-paper') || pane;
    const location = {tab, scrollTop:scroller.scrollTop,
      preview:preview === undefined ? backPreview(pane) : preview};
    if (tab === 'bookshelf') location.payload = {id:this.shelf.detailId, preserve:true};
    if (tab === 'lexicon') {
      const {query, deckFilter, stateFilter, selectedCard} = this.views.lexicon;
      location.filters = {query, deckFilter, stateFilter};
      location.payload = pane.classList.contains('phone-detail') ? selectedCard : null;
      location.detailReturn = this.lexReturn;
      location.listReturn = this.lexListReturn;
    }
    return location;
  }

  async popTo(location) {
    const {tab, payload, scrollTop} = location || {tab:'home'};
    if (location?.filters) {
      Object.assign(this.views.lexicon, location.filters);
      this.lexReturn = location.detailReturn;
      this.lexListReturn = location.listReturn;
    }
    const pending = this.switchTab(tab, payload, {back:true, returnSearch:location?.searchQuery});
    const navigation = this.navigation;
    const pane = this.views[tab].container;
    const scroller = () => nativeChrome ? document.scrollingElement : pane.querySelector('.analytics-scroll,.reader-paper') || pane;
    if (scrollTop == null || this.activeTab !== tab) return pending;
    scroller().scrollTop = scrollTop;
    const applied = scroller().scrollTop;
    await pending;
    if (this.activeTab === tab && this.navigation === navigation && scroller().scrollTop === applied) {
      scroller().scrollTop = scrollTop;
    }
  }

  dismissFocus() {
    if (this.hasQueue) return this.popTo(this.focusReturn);
  }

  async switchTab(tabId, payload = null, {back = false, search, returnSearch, coverReturn = false, reload = false} = {}) {
    if (!this.views[tabId]) return;
    if (tabId === this.activeTab && payload == null && !reload && !back && !search && returnSearch == null && !coverReturn) {
      if (document.activeElement?.closest('#app-sidebar')) $('view-stage').focus({preventScroll:true});
      return;
    }
    const leavingFocus = this.hasQueue;
    const enteringFocus = tabId === 'study' || tabId === 'dictation';
    if (this.practiceBusy && (!iosShell || leavingFocus)) return;
    const navigation = this.navigation = (this.navigation || 0) + 1;
    const previousTab = this.activeTab;
    const changed = previousTab !== tabId;
    const interactive = this.interactiveBack;
    const previousFlight = iosShell && this.resetPhoneNav();
    const interrupted = this.motionOrigin === tabId ? previousFlight : null;
    if (iosShell) this.motionOrigin = previousTab;
    if (iosShell && previousTab === 'bookshelf' && changed) {
      this.shelf.zoom?.dispose();
      this.shelf.zoom = null;
    }
    const outgoingSnapshot = iosShell && !interactive && (back || leavingFocus && PHONE_TABS.some(tab => tab.id === tabId))
      ? backPreview(this.views[previousTab].container) : null;
    let save;
    if (leavingFocus) {
      stopAudio();
      this.views.study.requestId++;
      this.views.dictation.requestId++;
    }
    if (this.activeTab === 'settings' && tabId !== 'settings') this.views.settings.leave();
    if (!iosShell && this.activeTab === 'study') {
      const study = this.views.study;
      this.studyCursor = {deckId:study.roundDeck, cardId:study.currentCard?.id};
    }
    if (this.activeTab === 'study' && this.views.study.roundItems?.length) {
      save = this.views.study.finish(false);
    } else if (previousTab === 'dictation') {
      save = this.views.dictation.flush();
    }
    if (save && (!iosShell || enteringFocus)) {
      await save;
      if (navigation !== this.navigation) return;
    }
    if (iosShell) this.sidebarOpen = this.queueOpen = false;
    if (changed && !leavingFocus) stopAudio();
    if (changed && !iosShell) this.queueOpen = false;
    this.activeTab = tabId;
    const phoneTab = ({ lexicon: 'bookshelf', settings: 'analytics' })[tabId] || tabId;
    if (iosShell) {
      if (!back && this.hasQueue && !leavingFocus) this.focusReturn = this.browseLocation(previousTab);
      if (!back && tabId === 'settings' && changed) this.settingsReturn = this.browseLocation(previousTab);
      if (!back && tabId === 'lexicon' && (changed || search)) {
        const source = this.browseLocation(previousTab, search?.preview);
        if (search) {
          source.searchQuery = search.query;
        }
        if (changed) this.lexListReturn = source;
        this.lexReturn = payload ? source : null;
      }
      const keepDeck = tabId === 'bookshelf' && payload?.preserve || this.hasQueue || tabId === 'lexicon' || tabId === 'settings';
      if (this.shelf.stack && changed && !keepDeck) {
        this.shelf.releaseLayers();
        this.shelf.detailId = '';
      }
      if (PHONE_TABS.some(t => t.id === phoneTab)) this.lastBrowseTab = phoneTab;
      $('app').dataset.page = tabId;
      $('app').classList.toggle('focus-mode', this.hasQueue);
      const index = PHONE_TABS.findIndex(t => t.id === phoneTab);
      if (index >= 0) $('phone-tabs').style.setProperty('--tab-index', index);
      if (this.hasQueue) {
        $('finish-round').disabled = true;
        this.views[tabId].container.replaceChildren();
      }
    }
    if (document.activeElement?.closest('#app-sidebar')) $('view-stage').focus({ preventScroll: true });
    $('queue-list').replaceChildren();
    $('queue-count').textContent = '';
    $('toolbar-modes').replaceChildren();
    $('toolbar-actions').replaceChildren();
    document.querySelectorAll('.nav-tab[data-tab]').forEach((b) => {
      const selected = b.dataset.tab === (b.closest('#phone-tabs') ? phoneTab : tabId);
      b.classList.toggle('active', selected);
      if (selected) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    PANES.forEach((t) => {
      const pane = $('pane-' + t.id);
      pane.classList.toggle('hidden-pane', t.id !== tabId);
      pane.classList.toggle('pane-enter', !iosShell && changed && t.id === tabId);
      if (iosShell) {
        pane.inert = t.id !== tabId;
        pane.classList.toggle('phone-tab-enter', changed && !back && !coverReturn && !leavingFocus && !payload?.origin &&
          PHONE_TABS.some(tab => tab.id === tabId) && t.id === tabId);
      }
    });
    if (nativeChrome && changed) window.scrollTo(0, tabId === 'reader' ? this.views.reader.readingScroll || 0 : 0);
    this.updateLayout();
    this.renderHeaderMeta();
    if (iosShell && returnSearch != null) this.palette.open(returnSearch);
    if (iosShell && !interactive) {
      if (outgoingSnapshot) this.phoneMotion.popTransition(outgoingSnapshot, leavingFocus,
        returnSearch != null ? this.palette.el.querySelector('.palette-box') : undefined, interrupted);
      else if (this.hasQueue && !leavingFocus) this.phoneMotion.enterFocus();
      else if (!back && tabId === 'settings' && changed) this.phoneMotion.pushTransition(this.settingsReturn.preview, interrupted);
      else if (!back && tabId === 'lexicon' && (changed || search)) this.phoneMotion.pushTransition(this.lexReturn?.preview || this.lexListReturn?.preview, interrupted);
    }
    await Promise.all([save, this.loadTab(tabId, payload, navigation, save)]);
  }

  async loadTab(tabId, payload, navigation, save) {
    if (this.hasQueue) {
      const writes = [...this.preferenceWrites.values()].map(write => write.task);
      if (iosShell && this.views.study.archiving) writes.push(this.views.study.archiving);
      if (writes.length) {
        await Promise.all(writes);
        if (navigation !== this.navigation) return;
      }
    }
    if (tabId === 'home') {
      if (iosShell && !this.views.home.container.firstElementChild) return this.shelf.home();
      if (save) await save;
      if (navigation !== this.navigation) return;
      await this.refreshSummary();
      if (navigation !== this.navigation) return;
      await this.ensureBook();
      if (navigation !== this.navigation) return;
      this.renderHeaderMeta();
      await this.shelf.home();
    } else if (tabId === 'bookshelf') {
      await this.shelf.open(payload?.id || '',payload?.preserve,payload?.origin);
    } else if (tabId === 'study') {
      const resumeId = !payload?.cards && this.studyCursor?.deckId === this.state.settings.activeDeckId
        ? this.studyCursor.cardId : null;
      await this.views.study.loadQueue({cards:payload?.cards, resumeId});
    } else if (tabId === 'dictation') {
      await this.views.dictation.loadItems(payload || {});
    } else if (tabId === 'reader') {
      if (iosShell && !this.views.reader.container.firstElementChild) this.views.reader.render();
      await this.views.reader.loadBooks();
    } else if (tabId === 'lexicon') {
      await this.views.lexicon.loadAndSelect(payload);
    } else if (tabId === 'settings') {
      await this.views.settings.load();
    } else if (tabId === 'analytics') {
      if (iosShell && !this.views.analytics.container.firstElementChild) this.views.analytics.render();
      await this.views.analytics.load();
    }
  }

  buildPaletteActions() {
    const choices = this.state.decks.filter(d => !d.archived);
    const deckSwitches = choices.map(d => ({
      badge: '切换词书', title: d.title, keywords: `deck ${d.id} ${d.title}`,
      run: () => this.selectDeck(d.id),
    }));

    const extra = { badge: '刷词', title: '立即加练 20 个新词', shortcut: '+', keywords: 'extra new bonus', run: async () => {
      if (this.practiceBusy) return;
      this.views.study.extraNew += 20;
      await this.switchTab('study', null, {reload:true});
    } };
    const preferences = { badge: '设置', title: iosShell ? '偏好设置' : '前往：偏好设置', shortcut: modifierLabel + ',', keywords: 'settings preferences', run: () => this.openSettings() };
    const appearance = { badge: '外观', title: iosShell ? '切换外观' : '切换石墨深色 / 瓷白浅色', shortcut: formatShortcut('⌘⇧L'), keywords: 'theme dark light paper', run: () => this.toggleTheme() };
    return [
      { badge: '刷词', title: '前往：高速刷词台', shortcut: modifierLabel + '1', keywords: 'study review srs', run: () => this.switchTab('study') },
      { badge: '听写', title: '前往：双语听写与词形测验', shortcut: modifierLabel + '2', keywords: 'dictation ime conjugation', run: () => this.switchTab('dictation') },
      extra,
      { badge: '阅读', title: '前往：沉浸阅读与书架', shortcut: modifierLabel + '3', keywords: 'reader book epub ocr', run: () => this.switchTab('reader') },
      { badge: '词库', title: '前往：词库管理', shortcut: modifierLabel + '4', keywords: 'lexicon words search', run: () => this.switchTab('lexicon') },
      { badge: '统计', title: '前往：学习统计', shortcut: modifierLabel + '5', keywords: 'analytics stats heatmap', run: () => this.switchTab('analytics') },
      preferences, appearance,
      ...deckSwitches,
    ];
  }

  bindShellEvents() {
    $('app').addEventListener('queue-focus', e => {
      if (this.activeTab === 'dictation' && this.views.dictation.drillType === 'mock') {
        const current = this.views.dictation.mockFocusIdx;
        if (iosShell) this.updateFocusProgress();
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
      const previousThumb = !iosShell && snapshotSegThumb($('toolbar-modes'));
      for (const name of ['modes', 'actions']) {
        const controls = e.target.querySelector(`[data-toolbar="${name}"]`);
        const slot = $('toolbar-' + name);
        if (iosShell && name === 'actions') {
          if (this.activeTab === 'study' && controls) {
            e.target.querySelector('.card-top-quiet')?.append(controls);
          }
        } else {
          slot.replaceChildren(...(controls ? [controls] : []));
        }
      }
      this.renderHeaderMeta();
      animateSegThumb($('toolbar-modes'), previousThumb);
      this.renderQueue();
      this.syncDockQueue(this.queueOpen && this.hasQueue);
      if (iosShell && this.hasQueue) this.updateFocusProgress();
    });
    if (iosShell) {
      $('settings-back').onclick = () => this.backFromPhonePage();
      $('focus-handle').onclick = $('focus-back').onclick = () => this.dismissFocus();
      $('focus-count').onclick = () => $('queue-toggle').click();
      $('finish-round').onclick = () => {
        const view = this.views[this.activeTab];
        if (view.busyRating || view.savingGrade || view.archiving) return;
        if (this.activeTab === 'study') view.finish();
        else if (view.entries.length) view.archive();
      };
      $('phone-search-btn').onclick = () => {
        this.palette.open();
        this.palette.input.focus(); // Keep keyboard activation inside the trusted tap.
      };
      $('phone-mini-study').onclick = () => this.switchTab('study');
      $('phone-scrim').onclick = $('queue-dismiss').onclick = () => this.closePhonePanels();
      this.resetPhoneNav = bindPhoneShell(this);
    }
    for (const bar of iosShell ? [] : document.querySelectorAll('[data-drag-region]')) {
      const isTitlebar = e => e.button === 0 && !e.target.closest('button, select, input, a, summary');
      bar.addEventListener('dblclick', e => {
        if (isTitlebar(e)) void rpc('toggleZoom').catch(() => {});
      });
      bar.addEventListener('mousedown', down => {
        if (!isTitlebar(down)) return;
        if (windowsShell) { void rpc('dragWindow').catch(() => {}); return; }
        const gesture = new AbortController();
        const end = () => gesture.abort();
        window.addEventListener('mouseup', end, {signal:gesture.signal});
        window.addEventListener('blur', end, {signal:gesture.signal});
        window.addEventListener('mousemove', move => {
          if (!(move.buttons & 1)) return end();
          if (Math.hypot(move.screenX - down.screenX, move.screenY - down.screenY) < 3) return;
          end();
          void rpc('dragWindow').catch(() => {});
        }, {signal:gesture.signal});
      });
    }
    const toggleSidebar = () => {
      this.sidebarOpen = !this.sidebarOpen;
      this.updateLayout();
      $(this.sidebarOpen ? (iosShell ? 'sidebar-close' : 'view-stage') : 'sidebar-expand').focus({ preventScroll: true });
    };
    $('sidebar-close').onclick = $('sidebar-expand').onclick = toggleSidebar;
    const toggleQueue = () => {
      this.queueOpen = !this.queueOpen;
      this.updateLayout();
    };
    $('queue-toggle').onclick = toggleQueue;
    if (!iosShell) {
      $('sidebar-search-btn').onclick = () => this.palette.open();
      $('queue-close').onclick = () => {
        this.queueOpen = false;
        this.updateLayout();
        $('view-stage').focus({preventScroll: true});
      };
      document.addEventListener('click', event => {
        const reader = this.views.reader;
        for (const menu of document.querySelectorAll('.reader-disclosure[open]')) {
          if (!menu.contains(event.target)) menu.open = false;
        }
        if (this.activeTab === 'reader' && !reader.shelfCollapsed && !reader.pasteModalOpen &&
            !event.target.closest('.reader-shelf, #btn-toggle-shelf, dialog, .modal-backdrop')) {
          reader.setShelfCollapsed(true);
        }
        if (event.target.closest('#dock-queue-btn')) {
          toggleQueue();
        } else if (this.queueOpen && !event.target.closest('#app-queue, #queue-toggle')) {
          this.queueOpen = false;
          this.updateLayout();
        }
      }, true);
    }
    $('queue-list').addEventListener('click', e => {
      const button = e.target.closest('button[data-study-index]');
      if (!button) return;
      this.views.study.selectQueueCard(Number(button.dataset.studyIndex));
      if (iosShell) this.closePhonePanels();
      else if (e.detail === 0) $('queue-list').querySelector('button[aria-current="step"]')?.focus({preventScroll:true});
    });
    $('header-today-pill')?.addEventListener('click', () => this.switchTab('analytics'));
    $('btn-shortcuts')?.addEventListener('click', () => this.toggleShortcuts(true));
    $('quick-add').onclick = () => this.newWord();
    $('app-sidebar').addEventListener('click', e => {
      const button = e.target.closest('button');
      if (button?.dataset.tab === 'settings') this.openSettings();
      else if (button?.dataset.tab) this.switchTab(button.dataset.tab);
      if (button?.dataset.deck) {
        const id = button.dataset.deck;
        const selection = iosShell && Object.hasOwn(COLLECTIONS, id) ? this.openCollection(id) : this.selectDeck(id);
        selection.catch(err => showToast(`词书切换失败：${err.message}`, 'error'));
      }
    });
    document.getElementById('btn-theme-toggle')?.addEventListener('click', () => this.toggleTheme());
    document.getElementById('btn-cmd-palette')?.addEventListener('click', () => this.palette.open());
    document.getElementById('shortcuts-close-btn')?.addEventListener('click', e => this.toggleShortcuts(false, e));
    document.getElementById('shortcuts-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'shortcuts-modal') this.toggleShortcuts(false, e);
    });

    if (!iosShell) {
      const root = document.documentElement;
      window.addEventListener('keydown', e => {
        if (['Tab', 'Enter', ' ', 'Escape', 'Home', 'End'].includes(e.key) || e.key.startsWith('Arrow') || commandKey(e)) {
          root.classList.add('desktop-keyboard-nav');
        }
      }, true);
      window.addEventListener('pointerdown', () => root.classList.remove('desktop-keyboard-nav'), true);
    }
    window.addEventListener('pagehide', () => this.views.reader.flushScroll());
    window.addEventListener('kotoba-open-settings', () => this.openSettings());
    window.addEventListener('keydown', (e) => {
      if (isImeComposing(e) || document.querySelector('dialog[open]')) return;

      if (this.palette.isOpen) {
        if (commandKey(e) && !e.altKey && !e.shiftKey) {
          if (e.key === ',') { e.preventDefault(); this.openSettings(); }
          else if (/^[1-5]$/.test(e.key)) {
            e.preventDefault();
            this.palette.close();
            this.switchTab(TABS[Number(e.key) - 1].id);
          } else if (e.key.toLowerCase() === 'k') {
            e.preventDefault();
            this.palette.toggle(e);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.palette.close(e);
        }
        return;
      }
      if (e.key === 'Escape' && document.querySelector('.modal-backdrop.is-closing')) {
        e.preventDefault();
        return;
      }
      if (this.aiDrawer.isExtractModalOpen) {
        if (e.key === 'Escape') { e.preventDefault(); this.aiDrawer.closeExtractModal(); }
        return;
      }
      if (this.activeTab === 'reader' && this.views.reader.pasteModalOpen) {
        this.views.reader.handleKeydown(e);
        return;
      }
      if (commandKey(e) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        this.openSettings();
        return;
      }
      const sm = document.getElementById('shortcuts-modal');
      if (sm && !sm.inert && !sm.classList.contains('hidden')) {
        if (e.key === 'Tab') { e.preventDefault(); $('shortcuts-close-btn').focus(); }
        if (e.key === 'Escape' || e.key === '?') {
          e.preventDefault();
          this.toggleShortcuts(false, e);
        }
        return;
      }

      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          this.toggleShortcuts(true);
          return;
        }
      }

      if (commandKey(e) && !e.altKey && !(e.ctrlKey && e.metaKey)) {
        const k = e.key.toLowerCase();
        if (!e.shiftKey) {
          if (k === '\\' || (k === '.' && this.hasQueue) || k === 'n') {
            e.preventDefault();
            if (k === '\\') toggleSidebar();
            else if (k === '.') toggleQueue();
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
        if (!e.shiftKey && ['1', '2', '3', '4', '5'].includes(k)) {
          e.preventDefault();
          const tab = TABS[Number(k) - 1];
          if (tab) this.switchTab(tab.id);
          return;
        }
      }

      if (e.key === 'Escape' && this.aiDrawer.isOpen) {
        e.preventDefault();
        this.aiDrawer.close();
        return;
      }

      if (!iosShell && e.key === 'Escape' && this.hasQueue && this.queueOpen) {
        e.preventDefault();
        $('queue-close').click();
        return;
      }
      if ([' ', 'Enter'].includes(e.key) && e.target.closest?.('#queue-list button')) return;
      if (!this.aiDrawer.isOpen && this.activeTab === 'reader' && e.key === 'Escape' && this.views.reader.handleKeydown(e)) return;
      if (this.aiDrawer.isOpen || e.target.closest?.('header button, nav button, footer button, summary, select')) return;
      const activeView = this.views[this.activeTab];
      activeView?.handleKeydown?.(e);
    });
  }
}

const app = new KotobaApp();
app.init();
