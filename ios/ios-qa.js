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
const scenarios = ['study-jp', 'study-en', 'dictation', 'drawer', 'analytics', 'light', 'import-preview'];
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
  if (scenario === 'interactions') {
    const click = selector => {
      const button = $(selector);
      if (!button || button.disabled) throw Error('Unavailable control ' + selector);
      button.click();
    };
    click('#btn-reveal-main');
    click('.rate-btn[data-rate="3"]');
    await waitFor(() => app.state.todayStats.canUndo && !app.views.study.busyRating, 'rating saved');
    await app.views.study.undo();
    click('#phone-progress');
    await waitFor(() => !$('#app-queue').inert, 'queue');
    click('#queue-dismiss');
    click('#phone-tabs [data-tab="lexicon"]');
    await waitFor(() => $('.lex-row'), 'word list');
    click('.lex-row'); click('#lex-back');
    if ($('#pane-lexicon').classList.contains('phone-detail')) throw Error('Inspector back failed');
    click('#phone-tabs [data-tab="reader"]');
    await waitFor(() => $('.reader-para'), 'reader');
    click('#btn-toggle-shelf');
    click('.shelf-item');
    await waitFor(() => $('.reader-layout.shelf-collapsed'), 'shelf selection');
    await app.views.reader.lookupSelection('朝', $('.reader-para').textContent);
    if ($('#reader-lookup-dock').hidden) throw Error('Reading lookup failed');
    click('#lookup-close-btn');
    await app.selectDeck('starter-en');
    click('#phone-tabs [data-tab="dictation"]');
    await waitFor(() => $('#dict-input'), 'dictation');
    $('#dict-input').value = app.views.dictation.currentCard.word;
    click('#dict-submit-btn');
    await waitFor(() => $('.verdict-perfect'), 'correct answer');
    click('[data-drill="mock"]');
    await waitFor(() => document.querySelectorAll('.mock-input').length === 10, 'ten questions');
    for (const [i, input] of [...document.querySelectorAll('.mock-input')].entries()) {
      input.value = app.views.dictation.mockItems[i].word;
      input.dispatchEvent(new Event('input'));
    }
    click('#mock-grade-btn');
    await waitFor(() => $('.mock-score-num')?.textContent.trim().startsWith('100'), 'exam scoring');
    await rpc('iosQAMarker', {scenario, ok: true});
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
  await rpc('qaStudyHistory');
  await app.refreshSummary();
  for (const name of scenario === 'tour' ? scenarios : [scenario]) {
    if (!scenarios.includes(name)) throw Error('Unknown scenario ' + name);
    app.closePhonePanels();
    $('dialog[open]')?.close();
    await app.switchTab('study');
    const en = ['study-en','dictation','import-preview'].includes(name);
    await app.selectDeck('starter-' + (en ? 'en' : 'ja'));
    if ((app.state.settings.theme === 'paper') !== (name === 'light')) await app.toggleTheme();
    app.views.study.reveal();
    if (name === 'drawer') $('#sidebar-expand').click();
    if (name === 'dictation') {
      await app.switchTab('dictation');
      $('#dict-hint-btn').click();
      await waitFor(() => $('.hint-skeleton'), 'English spelling');
      document.activeElement?.blur();
    }
    if (name === 'analytics') await app.switchTab('analytics');
    if (name === 'import-preview') {
      $('#open-importer').click();
      $('#import-lang').value = 'en';
      $('#import-lang').dispatchEvent(new Event('change'));
      $('#material').value = 'ephemeral, begin, color, observe';
      $('#material').dispatchEvent(new Event('input'));
      $('#extract').click();
      await waitFor(() => $('#import-preview tbody tr'), 'import preview');
    }
    await document.fonts.ready;
    await waitFor(() => !$('#kotoba-toast.show'), 'toast');
    await sleep(500);
    const rect = selector => {
      const r = $(selector).getBoundingClientRect();
      return {x:r.x, y:r.y, width:r.width, height:r.height, bottom:r.bottom, right:r.right};
    };
    const expected = {
      'study-jp': '.flashcard[lang=ja] .conj-grid', 'study-en': '.flashcard[lang=en] .ipa',
      light: '[data-theme=paper] .flashcard .conj-grid', dictation: '.hint-skeleton',
      analytics: '.heatmap-grid', drawer: '#app:not(.sidebar-closed) #app-sidebar',
      'import-preview': 'dialog[open] #import-preview'
    };
    if (!$(expected[name]) || !$(expected[name]).getBoundingClientRect().width) throw Error('Missing ' + name);
    const tabs = rect('#phone-tabs'), header = rect('.topbar-left');
    const dock = app.activeTab === 'study' ? rect('.study-dock') : null;
    const viewport = {width: innerWidth, height: innerHeight};
    const overflow = [$('html'), $('body'), $('.view-pane:not(.hidden-pane)'), $('dialog[open]')]
      .filter(Boolean).some(el => el.scrollWidth > el.clientWidth + 1);
    if (overflow || tabs.bottom > innerHeight || dock && dock.bottom > tabs.y - 4) throw Error('Phone layout overflow: ' + name);
    await rpc('iosQAMarker', {scenario: name, ok: true, viewport, header, tabs, dock});
    if (scenario === 'tour') await sleep(2000);
  }
} catch (error) {
  await rpc('iosQAMarker', {scenario, ok: false, error: String(error)});
}
