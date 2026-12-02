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
    rpc(method, args).catch(err => { failure = err; });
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
    const target = $('.flashcard .card-state-dot');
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
    for (let i=0;i<count;i++) await review([4,3,2,4,3][i%5]);
    if (study.currentCard) click('#finish-round');
    await waitFor(()=>$('dialog[open].session-sheet'),'summary');
  }
  async function homeFromRecord() {
    click('#record-home');
    await waitFor(()=>app.activeTab==='home' && $('#pane-home .archive-row'),'recent session');
  }
  if (scenario === 'resume-write') {
    await sampleRound(3); await homeFromRecord();
    click('#home-dictation');
    await waitFor(()=>$('#dict-input'),'dictation');
    click('#dict-sync-fsrs');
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
    if (!$('#pane-home .archive-row') || !$('#home-dictation small')) throw Error('Missing saved home');
    click('#home-dictation');
    await waitFor(()=>$('.resume-line') && dict.drillType==='mock','resume mock on relaunch');
    if (dict.mockFocusIdx!==4 || dict.mockAnswers[4]!=='exam draft') throw Error('Lost exam draft');
    click('[data-drill="word"]');
    if (!dict.syncFsrs || dict.index!==1 || $('#dict-input').value!=='draft') throw Error('Lost word cursor');
    click('#dict-reset');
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
    click('#phone-tabs [data-tab="bookshelf"]');
    const menu = () => click('[data-menu="starter-ja"]');
    menu(); click('[data-op="pin"]');
    await waitFor(()=>!$('dialog[open]') && app.state.decks.find(d=>d.id==='starter-ja').pinned,'pin');
    menu(); click('[data-op="rename"]'); $('#rename-title').value='日语笔记'; click('#rename-save');
    await waitFor(()=>!$('dialog[open]') && $('[data-open="starter-ja"]').textContent.includes('日语笔记'),'rename');
    menu(); click('[data-op="archive"]');
    await waitFor(()=>!$('dialog[open]') && !$('#pane-bookshelf [data-open="starter-ja"]'),'archive');
    if (app.state.settings.activeDeckId === 'starter-ja') throw Error('Archived book still active');
    click('.archived-books summary'); click('[data-restore="starter-ja"]');
    await waitFor(()=>$('[data-open="starter-ja"]'),'restore');
    menu(); click('[data-op="active"]');
    await waitFor(()=>app.activeTab==='home' && $('#home-study') && !$('dialog[open]'),'set active');
    await sampleRound(2); await homeFromRecord();
    click('#phone-tabs [data-tab="bookshelf"]'); click('[data-open="starter-ja"]'); click('[data-filter="archive"]');
    await waitFor(()=>$('.detail-results .archive-row'),'per-deck archive');
    click('#detail-menu'); click('[data-op="delete"]'); click('#delete-confirm');
    await waitFor(()=>!$('dialog[open]') && !app.state.decks.some(d=>d.id==='starter-ja'),'delete fixture');
    const {sessions} = await rpc('listStudySessions',{deckId:'starter-ja'});
    if (sessions[0]?.deckTitle!=='日语笔记') throw Error('Original archive title lost');
    await done({preservedArchive:sessions.length}); return;
  }
  if (scenario === 'interactions') {
    await enterStudy(); await review(3); await study.undo();
    if (study.roundItems.length) throw Error('Undo did not remove round item');
    click('#focus-back'); await waitFor(()=>app.activeTab==='home','home');
    click('#phone-tabs [data-tab="bookshelf"]'); click('[data-lang="en"]');
    if (document.querySelectorAll('.shelf-card').length!==1) throw Error('Language filter');
    click('[data-open="starter-en"]'); await waitFor(()=>$('.book-word'),'detail');
    click('.book-word-main'); await waitFor(()=>$('#lex-back'),'inspector');
    click('#lex-edit-btn'); await waitFor(()=>$('#ed-word'),'editor'); click('#lex-back');
    await waitFor(()=>$('.book-word'),'detail back');
    click('#shelf-start'); await waitFor(()=>study.currentCard?.lang==='en','active English deck');
    click('#focus-back'); await waitFor(()=>app.activeTab==='home','home');
    await sampleRound(3); click('#retry-missed');
    await waitFor(()=>study.roundTotal===1 && study.currentCard,'retry missed');
    await review(4); await homeFromRecord();
    click('#phone-tabs [data-tab="reader"]'); await waitFor(()=>$('.reader-para'),'reader');
    await app.views.reader.lookupSelection('朝',$('.reader-para').textContent);
    if ($('#reader-lookup-dock').hidden) throw Error('Reader lookup');
    click('#lookup-close-btn'); click('#phone-tabs [data-tab="analytics"]');
    await waitFor(()=>$('#pane-analytics .archive-row') && $('.heatmap-grid') && $('#btn-provider-settings'),'all sessions');
    await done({tabs}); return;
  }
  if (scenario === 'round2-interactions') {
    const title = $('.home-hero h2').textContent;
    check(!$('.topbar').innerText.includes(title) && $('#window-title').innerText === '学习', 'Duplicate home title');
    check(box($('#window-subtitle')).top >= box($('#window-title')).bottom, 'Home date');
    const search = $('#phone-search-btn'), mini = $('#phone-mini-study');
    check(search.parentElement === $('#phone-nav-dock') && box(search).width === 56 &&
      box(search).left > box($('#phone-tabs')).right && mini.hidden, 'Detached search on home');
    click('#phone-search-btn');
    check(app.palette.isOpen && $('#app').inert && document.activeElement === $('#palette-input'), 'Search focus');
    const {cards} = await rpc('searchCards', {deckId:'starter-en',limit:1});
    $('#palette-input').value = cards[0].word;
    $('#palette-input').dispatchEvent(new Event('input'));
    await waitFor(()=>app.palette.items.some(item=>item.card?.id === cards[0].id), 'Global lexicon search');
    click('#palette-close');
    check(!app.palette.isOpen && !$('#app').inert, 'Search dismissal');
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
    for (const tab of ['bookshelf','reader','analytics','home']) {
      await app.switchTab(tab);
      const active = $('#phone-tabs .active');
      await waitFor(()=>Math.abs(box($('.ios-tab-indicator')).left-box(active).left)<1,'indicator '+tab);
      check(Math.abs(box($('.ios-tab-indicator')).width-box(active).width)<1, 'Indicator width');
      if (tab === 'home') check(mini.hidden, 'Accessory hidden on home');
      else check(!mini.hidden && mini.querySelector('strong').textContent === title &&
        mini.textContent.includes('今日已学') && box(mini).bottom < box(active).top, 'Study accessory on '+tab);
    }
    for (const selector of ['#phone-mini-study .mini-play', '#phone-mini-study']) {
      await app.switchTab('bookshelf');
      click(selector);
      await waitFor(()=>app.activeTab==='study' && $('#btn-reveal-main') && study.currentCard,'Accessory starts study');
      check(study.currentCard.deckId === app.state.settings.activeDeckId && $('#phone-nav-dock').inert, 'Accessory deck');
      click('#focus-back');
      await waitFor(()=>app.activeTab==='home' && $('#home-study'), 'Return from accessory');
    }
    click('#phone-deck-picker'); click('[data-open="starter-ja"]');
    await waitFor(()=>$('.detail-results .book-word'), 'Scrollable detail');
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
    const rail = $('.status-filters'), pills = [...rail.children];
    check(pills.every(el=>box(el).top === box(pills[0]).top), 'Filter pill wrap');
    rail.scrollLeft = rail.scrollWidth;
    check(box(pills.at(-1)).right <= box(rail).right+1, 'Archive pill unreachable');
    edgeBack(); await waitFor(()=>$('.shelf-card'),'edge back from detail');
    await app.switchTab('home'); await enterStudy(); focusRow();
    click('#focus-count');
    check(!$('#phone-scrim').inert && $('#app-queue').getAttribute('aria-hidden') === 'false', 'Queue opens with scrim');
    click('#phone-scrim');
    check($('#phone-scrim').inert && $('#app-queue').inert && $('#phone-scrim').getAttribute('aria-hidden') === 'true', 'Queue dismisses with scrim');
    check($('#finish-round').disabled, 'Empty round can finish');
    const recall = document.createElement('template');
    recall.innerHTML = study.renderFront.call({mode:'recall'}, study.currentCard);
    checkInputs(recall.content.querySelectorAll('#study-recall-input'));
    click('#btn-play-word'); check(!study.revealed, 'Speaker flipped card');
    click('.flashcard .card-state-dot');
    check(study.revealed, 'Canvas tap');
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
    click('#home-dictation'); await waitFor(()=>$('#dict-input'),'dictation'); focusRow();
    checkInputs([$('#dict-input')]); check($('#finish-round').disabled,'Empty dictation can finish');
    click('[data-drill="conjugation"]'); checkInputs([$('#dict-input')]);
    click('[data-drill="mock"]'); checkInputs(document.querySelectorAll('.mock-input'));
    click('[data-drill="word"]'); click('#dict-giveup-btn');
    await waitFor(()=>$('#dict-retype-input') && !dict.savingGrade,'retype'); checkInputs([$('#dict-retype-input')]);
    click('#finish-round'); await waitFor(()=>$('dialog.session-sheet[open]'),'finish one dictation');
    click('#record-home'); await waitFor(()=>app.activeTab==='home' && $('#home-study'),'dictation archived');
    click('#home-dictation'); await waitFor(()=>app.activeTab==='dictation' && $('#pane-dictation .study-stage-center'),'resume remaining drill'); edgeBack();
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
    await app.deckHome('starter-en'); click('#home-dictation');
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
    $('#dict-input').setAttribute('aria-label', '听写键盘就绪');
    await waitFor(()=>dict.hintLevel===1, 'native hint tap',750);
    await sleep(500);
    const dock = box($('.dict-phone-dock')), input = box($('#dict-input')), viewport = window.visualViewport;
    check(document.activeElement === $('#dict-input') && dict.hintLevel===1,'Accessory lost focus');
    check(Math.abs(dock.bottom-(viewport.height-8))<=2 && input.bottom<=dock.top && input.top>=0,
      'Keyboard placement ' + JSON.stringify({dock:dock.bottom,input:input.y,height:viewport.height,top:viewport.offsetTop}));
  } else {
    await sampleRound(5); await homeFromRecord();
    if (shot === 'light') { click('#phone-theme'); await waitFor(()=>$('[data-theme=paper]'),'light'); }
    else if (shot === 'bookshelf' || shot === 'deck-detail') {
      click('#phone-tabs [data-tab="bookshelf"]');
      await waitFor(()=>$('.shelf-card'),'bookshelf');
      if (shot === 'deck-detail') {
        click('[data-open="starter-ja"]'); click('[data-filter="learning"]');
        await waitFor(()=>$('.book-word'),'filtered list');
      }
    } else if (shot !== 'home') throw Error('Unknown scenario ' + scenario);
  }
  await document.fonts.ready; await waitFor(()=>!$('#kotoba-toast.show'),'toast'); await sleep(450);
  const rect = el => {
    const {x,y,width,height,bottom}=el.getBoundingClientRect(); return {x,y,width,height,bottom};
  };
  const pane = $('.view-pane:not(.hidden-pane)');
  const header = rect($('dialog[open] header') || pane.querySelector('.book-heading,.book-back') || (app.hasQueue ? $('#focus-back') : $('#window-title')));
  const tabRect = rect($('#phone-tabs'));
  const dock = pane.querySelector('.rating-grid');
  if (pane.scrollWidth>pane.clientWidth+1 || (app.hasQueue && (!$('#phone-tabs').inert || Number(getComputedStyle($('#phone-tabs')).opacity)>0)) ||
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
