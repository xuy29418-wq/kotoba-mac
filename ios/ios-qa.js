// Called by the simulator host with an isolated database and fixture providers.
const $ = selector => document.querySelector(selector);
const rpc = (method, args = {}) => window.webkit.messageHandlers.native.postMessage({ method, args });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(test, label) {
  for (let i = 0; i < 200; i++) {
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
    click('.book-word'); await waitFor(()=>$('#lex-back'),'inspector');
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
  if (scenario === 'r1-study-focus') {
    await enterStudy(); click('#btn-reveal-main');
    if (study.roundTotal!==16 || !$('.rating-grid')) throw Error('Focus layout');
  } else if (scenario === 'r1-session-summary') {
    await sampleRound(16);
    if (document.querySelectorAll('.saved-word').length!==16) throw Error('Incomplete scorecard');
  } else {
    await sampleRound(5); await homeFromRecord();
    if (scenario === 'r1-light') { click('#phone-theme'); await waitFor(()=>$('[data-theme=paper]'),'light'); }
    else if (scenario === 'r1-bookshelf' || scenario === 'r1-deck-detail') {
      click('#phone-tabs [data-tab="bookshelf"]');
      await waitFor(()=>$('.shelf-card'),'bookshelf');
      if (scenario === 'r1-deck-detail') {
        click('[data-open="starter-ja"]'); click('[data-filter="learning"]');
        await waitFor(()=>$('.book-word'),'filtered list');
      }
    } else if (scenario !== 'r1-home') throw Error('Unknown scenario ' + scenario);
  }
  await document.fonts.ready; await waitFor(()=>!$('#kotoba-toast.show'),'toast'); await sleep(450);
  const rect = el => {
    const {x,y,width,height,bottom}=el.getBoundingClientRect(); return {x,y,width,height,bottom};
  };
  const pane = $('.view-pane:not(.hidden-pane)');
  const header = rect($('dialog[open] header') || pane.querySelector('.book-heading,.book-back') || $('#focus-back'));
  const tabRect = rect($('#phone-tabs'));
  const dock = pane.querySelector('.rating-grid');
  if (pane.scrollWidth>pane.clientWidth+1 || (app.hasQueue && tabRect.width) ||
      dock && rect(dock).bottom>innerHeight || header.y<0) throw Error('Layout overflow');
  await done({header,tabs:tabRect.width?tabRect:null,viewport:{width:innerWidth,height:innerHeight}});
} catch (error) {
  await rpc('iosQAMarker', {scenario, ok: false, error: String(error)});
}
