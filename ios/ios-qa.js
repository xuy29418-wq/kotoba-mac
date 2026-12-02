// Called by the simulator host with an isolated database and fixture providers.
const $ = selector => document.querySelector(selector);
const rpc = (method, args = {}) => window.webkit.messageHandlers.native.postMessage({ method, args });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(test, label, attempts = 200) {
  for (let i = 0; i < attempts; i++) {
    if (test()) return;
    await sleep(60);
  }
  throw Error('Timed out: ' + label);
}
try {
  await waitFor(() => window.__kotobaApp, 'bootstrap');
  const app = window.__kotobaApp;
  $('#setup-skip')?.click();
  await waitFor(() => !$('dialog[open]'), 'onboarding');
  if (scenario === 'native-tabs') return; // The UI test drives the actual tab buttons.
  if (scenario === 'native-scroll') {
    await app.switchTab('bookshelf', {id:'starter-ja'});
    return; // XCTest scrolls the document through the native web view.
  }
  if (scenario === 'imports') {
    const results = await rpc('iosQAImports');
    const audio = new Audio('kotoba://cache/test.wav');
    audio.muted = true;
    await audio.play();
    await waitFor(() => audio.ended, 'cached file playback');
    await rpc('iosQAMarker', {scenario, ok: true, results, audioDuration: audio.duration});
    return;
  }
  const presentations = {
    photos: ['pickDeckFiles', {source:'photos'}, 'PHPickerViewController'],
    files: ['pickDeckFiles', {structured:true}, 'UIDocumentPickerViewController'],
    'reader-files': ['importFiles', {}, 'UIDocumentPickerViewController'],
    'share-deck': ['exportDeck', {id:'starter-en'}, 'UIActivityViewController'],
    'share-backup': ['exportBackup', {format:'json'}, 'UIActivityViewController']
  };
  if (presentations[scenario]) {
    const [method, args, expected] = presentations[scenario];
    let failure;
    if (scenario === 'reader-files') {
      await app.switchTab('reader');
      if (app.views.reader.shelfCollapsed) {
        if (window.__KOTOBA_IOS_NATIVE_CHROME__) await app.nativeControl('readerShelf');
        else $('#btn-toggle-shelf').click();
      }
      $('.reader-add summary').click();
      const file = $('.reader-add[open] #btn-import-file');
      if (!file?.getBoundingClientRect().width) throw Error('Missing reader file import');
      file.click();
    } else if (scenario === 'share-deck') {
      await app.switchTab('bookshelf', {id:'starter-en'});
      if (window.__KOTOBA_IOS_NATIVE_CHROME__) {
        void app.nativeControl('export');
      } else {
        $('#detail-menu').click();
        $('[data-op="export"]').click();
      }
    } else rpc(method, args).catch(err => { failure = err; });
    for (let i = 0; i < 100; i++) {
      if (failure) throw failure;
      const {presented} = await rpc('iosQAPresentation');
      if (presented === expected) {
        await rpc('iosQAMarker', {scenario, ok: true, presented});
        return;
      }
      await sleep(80);
    }
    throw Error('Expected native presentation ' + expected);
  }
  const click = selector => {
    const el = $(selector);
    if (!el || el.disabled || !el.getBoundingClientRect().width) throw Error('Unavailable ' + selector);
    el.click();
  };
  const nativeChrome = window.__KOTOBA_IOS_NATIVE_CHROME__ === true;
  const browse = tab => nativeChrome ? app.switchTab(tab) : click(`#phone-tabs [data-tab="${tab}"]`);
  function selectValue(selector, value) {
    const control = $(selector);
    if (!control?.getBoundingClientRect().width) throw Error('Unavailable ' + selector);
    control.value = value;
    if (control.value !== value) throw Error('Unavailable option ' + value);
    control.dispatchEvent(new Event('change', {bubbles:true}));
  }
  async function settings() {
    await browse('analytics');
    if (nativeChrome) await app.nativeControl('settings'); else click('#btn-provider-settings');
    await waitFor(() => $('#pref-theme'), 'settings');
  }
  async function deckAction(op) {
    if (nativeChrome) return app.nativeControl(op);
    click('#detail-menu');
    click(`[data-op="${op}"]`);
  }
  async function checkChrome(tab, mini, hidden = false) {
    for (let i = 0; i < 50; i++) {
      const chrome = await rpc('iosQAChrome');
      if (chrome.attached && chrome.tab === tab && chrome.mini === mini && chrome.hidden === hidden &&
          (hidden || chrome.clearance > 0)) return;
      await sleep(40);
    }
    throw Error('Native chrome did not settle on ' + tab);
  }
  const done = details => rpc('iosQAMarker',{scenario,ok:true,...details});
  const tabs = [...document.querySelectorAll('#phone-tabs .nav-tab')].map(b=>b.textContent.trim());
  if (tabs.join('/') !== '学习/词书/阅读/我的' || app.activeTab !== 'home') throw Error('Launch navigation');
  const study = app.views.study, dict = app.views.dictation;
  const box = el => el.getBoundingClientRect();
  function check(condition, message) { if (!condition) throw Error(message); }
  function checkInputs(inputs) {
    check(inputs.length, 'Missing spelling field');
    for (const input of inputs) {
      for (const [name,value] of Object.entries({autocorrect:'off',autocapitalize:'none',spellcheck:'false',autocomplete:'off',enterkeyhint:'done'}))
        check(input.getAttribute(name) === value, input.id + ' ' + name);
    }
  }
  function focusRow() {
    const back = box($('#focus-back')), modes = box($('#toolbar-modes .mode-seg')), finish = box($('#finish-round'));
    for (const r of [back,finish]) check(Math.abs((r.top+r.height/2)-(modes.top+modes.height/2)) < 2, 'Focus controls wrap');
    check(back.width === 40 && back.height === 40 && back.right <= modes.left && modes.right <= finish.left, 'Focus control spacing');
    check(box($('.focus-progress')).top >= modes.bottom && $('#focus-count').textContent.includes('/'), 'Missing progress');
  }
  async function dragCard(dx, dy, ending = 'pointerup') {
    const target = $('.flashcard .card-back-stage');
    const send = (type,x,y) => target.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,
      isPrimary:true,pointerType:'touch',pointerId:42,clientX:160+x,clientY:240+y}));
    send('pointerdown',0,0);
    const nativeScrollAllowed = send('pointermove',dx,dy);
    await new Promise(requestAnimationFrame);
    const stage = target.closest('.study-stage-center');
    const cue = stage.dataset.swipe;
    const shift = new DOMMatrix(getComputedStyle($('.flashcard')).transform).m41;
    send(ending,dx,dy);
    return {cue,shift,nativeScrollAllowed};
  }
  function edgeBack() {
    const target = $('.view-pane:not(.hidden-pane)');
    for (const [type,x] of [['touchstart',12],['touchend',105]]) {
      const t = new Touch({identifier:1,target,clientX:x,clientY:250});
      target.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,touches:type==='touchend'?[]:[t],changedTouches:[t]}));
    }
  }
  async function enterStudy() {
    click('#home-study');
    await waitFor(()=>app.activeTab==='study' && $('#btn-reveal-main'),'study');
  }
  async function review(rating) {
    click('#btn-reveal-main');
    click('.rate-btn[data-rate="'+rating+'"]');
    await waitFor(()=>!study.busyRating,'rating');
  }
  async function sampleRound(count) {
    await enterStudy();
    for (let i = 0; study.currentCard && study.roundItems.length < count; i++) await review([4,3,2,4,3][i%5]);
    if (study.currentCard) click('#finish-round');
    await waitFor(()=>$('dialog[open].session-sheet'),'summary');
  }
  async function homeFromRecord() {
    click('#record-home');
    await waitFor(()=>app.activeTab==='home' && $('#pane-home .archive-row'),'recent session');
  }
  if (scenario === 'resume-write') {
    await sampleRound(3); await homeFromRecord();
    click('[data-practice=dictation]');
    await waitFor(()=>$('#dict-input'),'dictation');
    click('.dict-options summary'); click('#dict-sync-fsrs');
    $('#dict-input').value = dict.currentCard.word;
    click('#dict-submit-btn');
    await waitFor(()=>$('#dict-next-btn') && !dict.savingGrade,'answer');
    click('#dict-next-btn');
    $('#dict-input').value='draft';
    $('#dict-input').dispatchEvent(new Event('input'));
    click('[data-drill="mock"]');
    const inputs = document.querySelectorAll('.mock-input');
    inputs[4].focus(); inputs[4].value='exam draft'; inputs[4].dispatchEvent(new Event('input'));
    await dict.flush();
    await done({wordCursor:1,mockCursor:4}); return;
  }
  if (scenario === 'resume-read') {
    if (!$('#pane-home .archive-row') || $('[data-practice=dictation] .poster-caption')?.textContent !== '继续第 5 题') throw Error('Missing saved home');
    click('[data-practice=dictation]');
    await waitFor(()=>$('.resume-line') && dict.drillType==='mock','resume mock on relaunch');
    if (dict.mockFocusIdx!==4 || dict.mockAnswers[4]!=='exam draft') throw Error('Lost exam draft');
    click('[data-drill="word"]');
    if (!dict.syncFsrs || dict.index!==1 || $('#dict-input').value!=='draft') throw Error('Lost word cursor');
    click('.dict-options summary'); click('#dict-reset');
    await waitFor(()=>dict.index===0 && !dict.resume,'restart word');
    click('[data-drill="mock"]');
    if (dict.mockAnswers[4]!=='exam draft') throw Error('Reset leaked into mock');
    click('#mock-grade-btn'); await waitFor(()=>$('dialog.session-sheet[open]'),'archive exam');
    await homeFromRecord();
    const {sessions} = await rpc('listStudySessions',{deckId:'starter-ja'});
    if (sessions.length!==2 || sessions[0].kind!=='mock') throw Error('Archive after relaunch');
    click('#pane-home .archive-row');
    await waitFor(()=>$('dialog[open] #retry-missed'),'saved exam details');
    click('#retry-missed');
    await waitFor(()=>app.activeTab==='dictation' && dict.drillType==='mock' && dict.mockItems.length===10 && !dict.mockResults,'retry exam');
    await done({archives:sessions.length,retryKind:dict.drillType}); return;
  }
  if (scenario === 'bookshelf-management') {
    await browse('bookshelf');
    const openBook = async () => {
      click('[data-open="starter-ja"]');
      await waitFor(() => app.shelf.detailId === 'starter-ja' && $('.book-word'), 'open selected book');
    };
    await openBook(); await deckAction('pin');
    await waitFor(()=>app.shelf.deck?.pinned, 'pin');
    await deckAction('edit');
    check(!$('#deck-id') && $('#deck-name').value === app.shelf.deck.title, 'Edit bound to detail');
    $('#deck-name').value = '日语笔记'; click('#deck-save');
    await waitFor(()=>!$('dialog[open]') && $('.detail-head h1')?.textContent === '日语笔记','rename');
    await deckAction('archive');
    await waitFor(()=>!$('dialog[open]') && !app.shelf.detailId && !$('#pane-bookshelf [data-open="starter-ja"]'),'archive');
    if (app.state.settings.activeDeckId === 'starter-ja') throw Error('Archived book still active');
    click('.archived-books summary'); click('[data-restore="starter-ja"]');
    await waitFor(()=>$('[data-open="starter-ja"]'),'restore');
    await openBook(); await deckAction('active');
    await waitFor(()=>app.activeTab==='home' && $('#home-study') && !$('dialog[open]'),'set active');
    await sampleRound(2); await homeFromRecord();
    await browse('bookshelf'); await openBook(); click('#book-archives');
    await waitFor(()=>$('dialog[open] .archive-row'),'per-deck archive');
    click('dialog[open] .sheet-grabber');
    await deckAction('delete'); click('#delete-confirm');
    await waitFor(()=>!$('dialog[open]') && !app.state.decks.some(d=>d.id==='starter-ja'),'delete fixture');
    const {sessions} = await rpc('listStudySessions',{deckId:'starter-ja'});
    if (sessions[0]?.deckTitle!=='日语笔记') throw Error('Original archive title lost');
    await done({preservedArchive:sessions.length}); return;
  }
  if (scenario === 'interactions') {
    await enterStudy(); await review(3);
    click('#study-undo-btn'); await waitFor(() => !study.busyRating, 'undo rating');
    if (study.roundItems.length) throw Error('Undo did not remove round item');
    click('#focus-back'); await waitFor(()=>app.activeTab==='home','home');
    await browse('bookshelf'); click('[data-lang="en"]');
    if (document.querySelectorAll('.shelf-card').length!==1) throw Error('Language filter');
    click('[data-open="starter-en"]'); await waitFor(()=>$('.book-word'),'detail');
    click('.book-word-main'); await waitFor(()=>$('#lex-back'),'inspector');
    click('#lex-edit-btn'); await waitFor(()=>$('#ed-word'),'editor');
    if (nativeChrome) await app.nativeControl('back', ''); else click('#lex-back');
    await waitFor(()=>app.activeTab === 'bookshelf' && $('.detail-results .book-word'),'detail back');
    click('#shelf-start'); await waitFor(()=>study.currentCard?.lang==='en','active English deck');
    click('#focus-back'); await waitFor(()=>app.activeTab==='bookshelf' && $('#shelf-back'),'return to deck');
    await browse('home');
    await sampleRound(3); click('#retry-missed');
    await waitFor(()=>study.roundTotal===1 && study.currentCard,'retry missed');
    await review(4); await homeFromRecord();
    await browse('reader'); await waitFor(()=>$('.reader-para'),'reader');
    if (nativeChrome) await app.nativeControl('readerShelf'); else click('#btn-toggle-shelf');
    click('.reader-add summary');
    check([...document.querySelectorAll('.reader-add button')].map(b => b.textContent).join('/') ===
      '从文件导入/粘贴文本/剪贴板图片 OCR/导入 Markdown 目录', 'Reader import options');
    click('#btn-paste-text');
    check(!$('#paste-close-btn') && $('#paste-save-btn'), 'Paste actions');
    click('#paste-cancel-btn');
    if (app.views.reader.activeBook.chapters.length === 1) check(!$('#reader-ch-select') && !$('#btn-prev-ch') && !$('#btn-next-ch'), 'Single chapter');
    click('.reader-shelf-scrim');
    await app.views.reader.lookupSelection('朝',$('.reader-para').textContent);
    if ($('#reader-lookup-dock').hidden) throw Error('Reader lookup');
    click('#lookup-close-btn'); await browse('analytics');
    await waitFor(()=>$('#pane-analytics .archive-row') && $('.heatmap-grid') && $('.profile-stats details:not([open])'),'all sessions');
    check(!$('.profile-stats .deck-prog-row'), 'Duplicate deck progress');
    click('.profile-stats summary');
    check(box($('.profile-stats .forecast-bars')).width > 0, 'Detailed statistics');
    await done({tabs}); return;
  }
  if (scenario === 'round2-interactions') {
    const title = $('.home-hero h2').textContent;
    check(!$('.topbar').innerText.includes(title) && $('#window-title').innerText === '学习', 'Duplicate home title');
    check(!box($('#sidebar-expand')).width && !$('#window-subtitle').textContent && !$('#phone-deck-picker') &&
      !$('#phone-theme') && !$('#home-dictation') && !$('.home-hero .mastery-legend') &&
      $('.home-actions').children.length === 1 && !$('.poster-cta'), 'Clean home');
    const search = $('#phone-search-btn'), mini = $('#phone-mini-study');
    if (nativeChrome) {
      await checkChrome('home', true);
      check(!box(mini).width && !box(search).width, 'HTML chrome hidden');
      app.openNativeSearch();
    } else {
      check(search.parentElement === $('#phone-nav-dock') && box(search).width === 56 &&
      box(search).left > box($('#phone-tabs')).right && !mini.hidden, 'Detached search on home');
      click('#phone-search-btn');
    }
    check(app.palette.isOpen && $('#app').inert && document.activeElement === $('#palette-input'), 'Search focus');
    const screen = $('#cmd-palette'), surface = box($('.palette-box')), insets = getComputedStyle(screen);
    check(Math.abs(surface.width - screen.clientWidth + parseFloat(insets.paddingLeft) + parseFloat(insets.paddingRight)) < 1 &&
      Math.abs(surface.bottom - box(screen).bottom + parseFloat(insets.paddingBottom)) < 1, 'Full-screen search');
    check(!$('#palette-list').childElementCount && !$('#palette-list').textContent, 'Empty phone search');
    for (const [query, title] of [['偏好设置','偏好设置'], [app.state.decks[0].title,app.state.decks[0].title]]) {
      $('#palette-input').value = query;
      $('#palette-input').dispatchEvent(new Event('input'));
      await waitFor(() => app.palette.items.some(item => item.action?.title === title), 'Search command or deck');
    }
    if (nativeChrome) await checkChrome('search', false, true);
    const {cards} = await rpc('searchCards', {deckId:'starter-en',limit:1});
    $('#palette-input').value = cards[0].word;
    $('#palette-input').dispatchEvent(new Event('input'));
    await waitFor(()=>app.palette.items.some(item=>item.card?.id === cards[0].id), 'Global lexicon search');
    click('#palette-close');
    check(!app.palette.isOpen && !$('#app').inert, 'Search dismissal');
    if (nativeChrome) {
      await app.switchTab('bookshelf');
      click('[data-scope="all"]');
      await waitFor(() => app.activeTab === 'lexicon' && $('#lex-list .lex-row'), 'lexicon list');
      check(!$('#lex-listen-btn') && Math.abs(box($('#lex-list')).bottom - innerHeight) < 1,
        'Listen dock or empty space underneath lexicon');
      $('#view-stage').focus({preventScroll:true});
      check(getComputedStyle($('#view-stage')).outlineStyle === 'none', 'Lexicon stage focus ring');
      click('[data-st="new"]');
      await waitFor(() => $('[data-st="new"].active') && app.views.lexicon.cards.length, 'Lexicon state filter');
      const count = app.views.lexicon.total;
      await app.nativeControl('lexListen', '');
      await waitFor(() => $('.listen-sheet[open]') && Math.abs(box($('.listen-sheet')).bottom - innerHeight) < 1, 'native listen action');
      check($('.listen-sheet .sheet-grabber#listen-close-btn') && !$('.listen-head #listen-close-btn') &&
        !$('.listen-view-seg') && !$('#listen-loop-btn'), 'Single grabber and card controls');
      const transport = label => click(`.listen-transport [aria-label="${label}"]`);
      const index = $('.listen-index-pill').textContent;
      transport('下一个');
      check($('.listen-index-pill').textContent !== index, 'Advance track');
      transport('上一个');
      check($('.listen-index-pill').textContent === index, 'Previous track');
      transport('播放'); transport('暂停');
      click('#listen-eye-btn');
      check($('#listen-eye-btn').getAttribute('aria-pressed') === 'true' && $('#listen-answer-zone.is-masked'), 'Mask current word');
      click('#listen-eye-btn');
      click('#listen-queue-btn');
      check($('#listen-queue-btn').getAttribute('aria-pressed') === 'true' &&
        document.querySelectorAll('.listen-track').length === count, 'Filtered playback queue');
      click('#listen-order-btn'); click('#listen-loop-btn');
      check($('#listen-order-btn').getAttribute('aria-pressed') === 'true' &&
        $('#listen-loop-btn').getAttribute('aria-pressed') === 'false', 'Shuffle and loop');
      click('#listen-queue-btn'); click('#listen-settings-btn');
      check($('.listen-settings-drawer [data-interval]') && $('[data-repeat]') && $('[data-timer]'), 'Playback options');
      click('#listen-close-btn');
      await app.nativeControl('back', '');
      check(app.activeTab === 'bookshelf', 'Lexicon back to bookshelf');
      await settings();
      await checkChrome('analytics', false, true);
      check(!box($('.topbar')).height && !$('.pref-anchors') && !$('.pref-rim-badge') && !$('.pref-path') &&
        !$('#btn-sync-anki') && !$('.pref-pills'), 'Compact settings controls');
      selectValue('#pref-theme', 'paper');
      await waitFor(() => document.documentElement.dataset.theme === 'paper', 'Settings theme');
      selectValue('#pref-theme', 'dark');
      selectValue('#pref-dailyNewLimit', '37');
      await waitFor(() => Number(app.state.settings.dailyNewLimit) === 37, 'Custom daily limit');
      $('.pref-preview').scrollIntoView({block:'end', behavior:'instant'});
      const preview = box($('.pref-preview')), lastLine = box($('.pref-preview p:last-child'));
      check(lastLine.bottom <= preview.bottom + 1 && lastLine.bottom <= box($('.pref-scroll')).bottom + 1,
        'Reading preview text clipped');
      await app.nativeControl('back', '');
      check(app.activeTab === 'analytics', 'Settings back to profile');
    }
    if (!nativeChrome) {
      const firstTab = $('#phone-tabs [data-tab=home]'), nextTab = $('#phone-tabs [data-tab=bookshelf]');
      const start = box(firstTab).left + box(firstTab).width / 2, end = start + box(nextTab).width;
      const slide = (type,x) => firstTab.dispatchEvent(new PointerEvent(type, {bubbles:true,
        isPrimary:true, pointerId:21, pointerType:'touch', clientX:x, clientY:box(firstTab).top+16}));
      slide('pointerdown', start);
      slide('pointermove', (start + end) / 2);
      await new Promise(requestAnimationFrame);
      const lens = box($('.ios-tab-indicator'));
      check(lens.left > box(firstTab).left && lens.left < box(nextTab).left, 'Lens follows finger');
      slide('pointercancel', start);
      check(app.activeTab === 'home' && !$('#phone-tabs.lens-pressed'), 'Cancelled lens drag');
      slide('pointerdown', start); slide('pointermove', end); slide('pointerup', end);
      await waitFor(()=>app.activeTab === 'bookshelf' && $('.shelf-card'), 'Drag selects tab');
    }
    for (const tab of ['bookshelf','reader','analytics','home']) {
      await app.switchTab(tab);
      if (nativeChrome) {
        await checkChrome(tab, true);
        check([...document.querySelectorAll('.hidden-pane')].every(p => !p.getClientRects().length), 'Inactive pane visible');
        continue;
      }
      const active = $('#phone-tabs .active');
      await waitFor(()=>Math.abs(box($('.ios-tab-indicator')).left-box(active).left)<1,'indicator '+tab);
      check(Math.abs(box($('.ios-tab-indicator')).width-box(active).width)<1, 'Indicator width');
      check(!mini.hidden && mini.querySelector('strong').textContent === title &&
        mini.textContent.includes('今日已学') && box(mini).bottom < box(active).top, 'Study accessory on '+tab);
    }
    for (const selector of ['#phone-mini-study .mini-play', '#phone-mini-study']) {
      await app.switchTab('bookshelf');
      if (nativeChrome) await app.switchTab('study'); else click(selector);
      await waitFor(()=>app.activeTab==='study' && $('#btn-reveal-main') && study.currentCard,'Accessory starts study');
      check(study.currentCard.deckId === app.state.settings.activeDeckId && $('#phone-nav-dock').inert, 'Accessory deck');
      click('#focus-back');
      await waitFor(()=>app.activeTab==='bookshelf', 'Return from accessory');
    }
    click('[data-open="starter-ja"]');
    await waitFor(()=>$('.detail-results .book-word'), 'Scrollable detail');
    if (!nativeChrome) {
      const shelf = $('#pane-bookshelf');
      shelf.scrollTop = 100;
      await waitFor(()=>$('#app').classList.contains('phone-nav-compact'), 'Scroll down compacts tabs');
      shelf.scrollTop -= 20;
      await waitFor(()=>!$('#app').classList.contains('phone-nav-compact'), 'Scroll up expands tabs');
      shelf.scrollTop += 45;
      await waitFor(()=>$('#app').classList.contains('phone-nav-compact'), 'Scroll down again');
      click('#phone-tabs [data-tab=home]');
      check(!$('#app').classList.contains('phone-nav-compact') && app.activeTab === 'bookshelf', 'Tap expands compact tabs');
      shelf.scrollTop = 0;
    } else {
      check(document.scrollingElement.scrollHeight > innerHeight, 'Native document must scroll');
    }
    check(!$('.status-filters') && !$('.cover-progress') && !$('.shelf-card .book-menu'), 'Compact bookshelf controls');
    const options = [...$('#book-filter').options].map(option => option.value);
    check(options.join('/') === 'all/new/learning/mastered/starred/mistakes', 'Book filter choices');
    selectValue('#book-filter', 'new');
    await waitFor(() => $('.detail-results .book-word'), 'New cards');
    const scope = {deckId:app.shelf.detailId, stateFilter:'new'};
    const {cards:newCards} = await rpc('searchCards', {...scope, limit:1});
    const input = $('.album-page input[type=search]');
    input.value = newCards[0].word; input.dispatchEvent(new Event('input'));
    const matched = await rpc('searchCards', {...scope, query:input.value, limit:60});
    await waitFor(() => $('#book-result-count').textContent === matched.total + ' 词' &&
      $('.detail-results .book-word-main')?.textContent.includes(newCards[0].word), 'Filter and search');
    await deckAction('listen');
    await waitFor(() => $('.listen-sheet[open]'), 'Listen to this selection');
    click('#listen-queue-btn');
    check(document.querySelectorAll('.listen-track').length === matched.total, 'Deck listening respects query and filter');
    click('#listen-close-btn');
    click('#book-archives');
    await waitFor(() => $('dialog[open].session-sheet .archive-row,dialog[open].session-sheet .archive-empty'), 'Deck archives');
    click('dialog[open].session-sheet .sheet-grabber');
    await waitFor(() => !$('.shared-cover-ghost'), 'Cover zoom completed');
    edgeBack(); await waitFor(()=>!app.shelf.detailId && !$('.book-detail-layer') && $('.shelf-card'),'edge back from detail');
    await app.switchTab('home'); await enterStudy(); focusRow();
    click('#focus-count');
    check(!$('#phone-scrim').inert && $('#app-queue').getAttribute('aria-hidden') === 'false', 'Queue opens with scrim');
    click('#phone-scrim');
    check($('#phone-scrim').inert && $('#app-queue').inert && $('#phone-scrim').getAttribute('aria-hidden') === 'true', 'Queue dismisses with scrim');
    check($('#finish-round').disabled, 'Empty round can finish');
    const recall = document.createElement('template');
    recall.innerHTML = study.renderFront.call({mode:'recall'}, study.currentCard);
    checkInputs(recall.content.querySelectorAll('#study-recall-input'));
    check(!$('#btn-play-word'), 'Duplicate front speaker');
    click('#front-replay-btn'); check(!study.revealed, 'Speaker flipped card');
    click('.flashcard .word-hero');
    check(study.revealed && $('#btn-play-word'), 'Canvas tap and back speaker');
    const vertical = await dragCard(22,70);
    check(vertical.nativeScrollAllowed && !vertical.shift && !study.roundItems.length && getComputedStyle($('.study-stage-center')).touchAction.includes('pan-y'),'Vertical drag stolen');
    const short = await dragCard(55,8);
    check(short.shift>20 && !short.cue && !study.roundItems.length,'Short drag');
    await dragCard(90,4,'pointercancel');
    check(!study.roundItems.length && !$('.is-dragging'),'Cancelled drag rated');
    for (const [dx, rating, cue] of [[92,3,'good'],[-90,1,'again']]) {
      if (!study.revealed) click('.flashcard');
      const card = study.currentCard.id;
      const swipe = await dragCard(dx,6);
      check(swipe.cue === cue, 'Missing swipe cue '+cue);
      await waitFor(()=>!study.busyRating && study.currentCard.id!==card, 'Swipe rating '+rating);
      check(study.completed[0].rating===rating, 'Incorrect persisted rating');
    }
    check(study.roundItems.length===2 && !$('#finish-round').disabled,'Duplicate rating');
    edgeBack(); await waitFor(()=>app.activeTab==='home' && $('#pane-home .archive-row'),'edge back saves study');
    click('[data-practice=dictation]'); await waitFor(()=>$('#dict-input'),'dictation'); focusRow();
    checkInputs([$('#dict-input')]);
    check(!$('.dictation-stage-card h1') && box($('#dict-wave-btn')).width && !box($('.dict-dock-replay')).width, 'Closed keyboard audio');
    check($('#finish-round').disabled,'Empty dictation can finish');
    click('[data-drill="conjugation"]'); checkInputs([$('#dict-input')]);
    check($('.conj-target-label[role=heading]')?.textContent.includes(dict.currentTargetConj.label), 'Target form heading');
    click('[data-drill="mock"]'); checkInputs(document.querySelectorAll('.mock-input'));
    click('[data-drill="word"]'); click('#dict-giveup-btn');
    await waitFor(()=>$('#dict-retype-input') && !dict.savingGrade,'retype'); checkInputs([$('#dict-retype-input')]);
    click('#finish-round'); await waitFor(()=>$('dialog.session-sheet[open]'),'finish one dictation');
    click('#record-home'); await waitFor(()=>app.activeTab==='home' && $('#home-study'),'dictation archived');
    click('[data-practice=dictation]'); await waitFor(()=>app.activeTab==='dictation' && $('#pane-dictation .study-stage-center'),'resume remaining drill'); edgeBack();
    await waitFor(()=>app.activeTab==='home','edge back from dictation');
    await done({ratings:[3,1],tabs}); return;
  }
  const shot = scenario.replace(/^r[12]-/, '');
  if (shot === 'study-focus') {
    await enterStudy(); click('#btn-reveal-main');
    if (study.roundTotal!==16 || !$('.rating-grid')) throw Error('Focus layout');
    focusRow();
  } else if (shot === 'session-summary') {
    await sampleRound(16);
    if (document.querySelectorAll('.saved-word').length!==16) throw Error('Incomplete scorecard');
    const list = $('.session-words');
    await waitFor(()=>list.classList.contains('more-below'),'summary fade');
    list.scrollTop=list.scrollHeight; await waitFor(()=>!list.classList.contains('more-below'),'final row readable');
    list.scrollTop=0;
  } else if (shot === 'dictation') {
    await app.deckHome('starter-en'); click('[data-practice=dictation]');
    await waitFor(()=>$('#dict-input') && dict.currentCard?.lang==='en','English dictation'); focusRow();
    checkInputs([$('#dict-input')]);
    // The UI test taps the actual input and accessory, opening the system keyboard.
    try {
      await waitFor(()=>document.documentElement.classList.contains('ios-kb-open'),'software keyboard',750);
    } catch {
      throw Error('Software keyboard unavailable: focus=' + document.activeElement?.id + ', layout=' + innerHeight +
        ', visual=' + window.visualViewport.height + ', scale=' + window.visualViewport.scale);
    }
    await waitFor(()=>{
      const bar = box($('.dict-phone-dock'));
      return Math.abs(bar.bottom - (window.visualViewport.height-8)) <= 2 && box($('#dict-input')).bottom <= bar.top;
    }, 'keyboard settled');
    check(!box($('#dict-wave-btn')).width && box($('.dict-dock-replay')).width, 'Keyboard dock owns replay');
    $('#dict-input').setAttribute('aria-label', '听写键盘就绪');
    await waitFor(()=>dict.hintLevel===1, 'native hint tap',750);
    await sleep(500);
    const dock = box($('.dict-phone-dock')), input = box($('#dict-input')), viewport = window.visualViewport;
    check(document.activeElement === $('#dict-input') && dict.hintLevel===1,'Accessory lost focus');
    check(Math.abs(dock.bottom-(viewport.height-8))<=2 && input.bottom<=dock.top && input.top>=0,
      'Keyboard placement ' + JSON.stringify({dock:dock.bottom,input:input.y,height:viewport.height,top:viewport.offsetTop}));
  } else {
    await sampleRound(5); await homeFromRecord();
    if (shot === 'light') {
      await settings(); selectValue('#pref-theme', 'paper');
      await waitFor(()=>$('[data-theme=paper]'),'light');
      if (nativeChrome) await app.nativeControl('back'); else click('#settings-back');
      await browse('home');
      await waitFor(() => $('#home-study'), 'Light home');
    }
    else if (shot === 'bookshelf' || shot === 'deck-detail') {
      await browse('bookshelf');
      await waitFor(()=>$('.shelf-card'),'bookshelf');
      if (shot === 'deck-detail') {
        click('[data-open="starter-ja"]'); selectValue('#book-filter', 'learning');
        await waitFor(()=>$('.book-word'),'filtered list');
      }
    } else if (shot !== 'home') throw Error('Unknown scenario ' + scenario);
  }
  await document.fonts.ready; await waitFor(()=>!$('#kotoba-toast.show'),'toast'); await sleep(450);
  const rect = el => {
    const {x,y,width,height,bottom}=el.getBoundingClientRect(); return {x,y,width,height,bottom};
  };
  const pane = $('.view-pane:not(.hidden-pane)');
  await waitFor(()=>!$('.shared-cover-ghost'), 'Cover arrived');
  const header = rect($('dialog[open] header') || pane.querySelector('.detail-head') || pane.querySelector('.book-heading,.book-back') || (app.hasQueue ? $('#focus-back') : $('#window-title')));
  const tabRect = nativeChrome ? null : rect($('#phone-tabs'));
  const dock = pane.querySelector('.rating-grid');
  if (pane.scrollWidth>pane.clientWidth+1 || (app.hasQueue && (!$('#phone-tabs').inert || (!nativeChrome && Number(getComputedStyle($('#phone-tabs')).opacity)>0))) ||
      dock && rect(dock).bottom>innerHeight || header.y<0) throw Error('Layout overflow');
  await done({header,tabs:app.hasQueue?null:tabRect,viewport:{width:innerWidth,height:innerHeight}});
  if (shot === 'dictation') $('#dict-input').setAttribute('aria-label', '听写布局已验证');
} catch (error) {
  const viewport = window.visualViewport;
  const keyboard = scenario === 'r2-dictation' ? {
    focused:document.activeElement?.id, open:document.documentElement.classList.contains('ios-kb-open'),
    offset:getComputedStyle(document.documentElement).getPropertyValue('--kb-offset'),
    layout:innerHeight, visual:viewport.height, top:viewport.offsetTop, scrollY,
    dock:$('.dict-phone-dock')?.getBoundingClientRect().toJSON(), input:$('#dict-input')?.getBoundingClientRect().toJSON()
  } : undefined;
  await rpc('iosQAMarker', {scenario, ok: false, error: String(error), ...(keyboard && {keyboard})});
}
