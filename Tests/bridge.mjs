import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../Web/bridge.js', import.meta.url), 'utf8');
async function bridge(name, native, tauri) {
  const classes = new Set();
  globalThis.window = { webkit: { messageHandlers: { native } }, __TAURI_INTERNALS__: tauri, addEventListener() {} };
  globalThis.document = { documentElement: { classList: classes } };
  const api = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#' + name);
  return { ...api, classes };
}

test('WKWebView takes precedence and preserves its audio scheme', async () => {
  const bridgeMac = await bridge('mac', { postMessage: async message => message }, { invoke: assert.fail });
  assert.deepEqual(await bridgeMac.rpc('tts', { text: '庭' }), { method: 'tts', args: { text: '庭' } });
  assert.equal(bridgeMac.classes.size, 0);
  assert.deepEqual(bridgeMac.dictationKeys, {word:'Tab', sentence:'⇧Tab', hint:'⌘/'});
  assert.equal(bridgeMac.isReplayKey({key:'Tab', shiftKey:true}),true);
  assert.equal(bridgeMac.isReplayKey({key:'r', code:'KeyR', altKey:true}),false);
  assert.equal(bridgeMac.audioURL('kotoba://cache/a.mp3'), 'kotoba://cache/a.mp3');
});

test('WebView2 routes RPC and encoded audio names without changing the payload', async () => {
  const win = await bridge('win', null, { invoke: async (...args) => args });
  assert.ok(win.classes.has('platform-windows'));
  assert.deepEqual(win.dictationKeys, {word:'Alt+R', sentence:'Alt+Shift+R', hint:'Ctrl+/'});
  assert.deepEqual(await win.rpc('bootstrap'), ['rpc', { method: 'bootstrap', args: {} }]);
  for (const kind of ['cache', 'media']) {
    assert.equal(win.audioURL('kotoba://' + kind + '/a%20b.wav'), 'http://kotoba.localhost/' + kind + '/a%20b.wav');
  }
  assert.equal(win.commandKey({ctrlKey: true, metaKey: false}), true);
});

test('native errors reach UI as Error objects', async () => {
  const win = await bridge('error', null, { invoke: async () => { throw '语音不可用'; } });
  await assert.rejects(win.rpc('tts'), { message: '语音不可用' });
});

test('RIM control and text palette meets the WCAG AA small-text threshold', async () => {
  const css = await readFile(new URL('../Web/styles.css', import.meta.url), 'utf8');
  const block = css.match(/html\[data-theme="rim"\]\s*\{([^}]*)\}/)[1];
  const palette = new Map([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value]));
  function luminance(token) {
    const value = palette.get(token);
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias) return luminance(alias[1]);
    assert.match(value, /^#[\da-f]{6}$/i, token);
    const [r, g, b] = value.slice(1).match(/../g).map(pair => {
      const channel = parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function check(foregrounds, backgrounds) {
    for (const foreground of foregrounds) {
      for (const background of backgrounds) {
        const a = luminance(foreground), b = luminance(background);
        const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(contrast >= 4.5, `${foreground} on ${background}: ${contrast.toFixed(2)}:1`);
      }
    }
  }
  check(['fg-primary', 'fg-secondary', 'fg-muted', 'accent'], [
    'bg-canvas', 'bg-card', 'queue', 'bg-subtle', 'bg-hover', 'glass-hover', 'selection', 'segment',
    'matte', 'accent-soft', // Includes selected tabs, choice labels and keyboard badges.
  ]);
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    check(['c-' + rating, 'fg-muted'], ['bg-card', 'c-' + rating + '-bg']);
  }
  check(['on-primary'], ['primary', 'primary-hover', 'crimson', 'c-easy']); // Includes play and pause.
});

test('Windows study and dictation views call the persistent round RPCs', async () => {
  const card = {id: 'c', word: 'begin', lang: 'en'};
  const calls = [];
  let progress = null;
  await bridge('rounds', null, {invoke: async (command, {method, args}) => {
    assert.equal(command, 'rpc');
    calls.push({method, args});
    switch (method) {
      case 'getStudyQueue': return {cards: [card], completed: []};
      case 'saveStudySession': return {session: {id: args.id, kind: args.kind}};
      case 'getDictationProgress': return {progress: args.drillType === 'word' ? progress : null};
      case 'saveDictationProgress': progress = args; return {ok: true};
      default: throw Error('Unexpected call ' + method);
    }
  }});
  const {StudyView} = await import('../Web/study.js');
  const {DictationView} = await import('../Web/dictation.js');
  const options = {container: {}, getState: () => ({settings: {activeDeckId: 'deck'}})};
  let archived;
  const study = new StudyView({...options, onArchive: session => { archived = session; }});
  study.render = () => {};
  await study.loadQueue();
  study.revealed = true;
  await study.rate(3);
  assert.equal(archived.kind, 'study');
  const {args} = calls.find(call => call.method === 'saveStudySession');
  assert.equal(args.finalRating.cardId, card.id);
  assert.equal(args.items[0].status, 'perfect');

  function dictationView() {
    const view = new DictationView(options);
    view.render = view.presentCurrent = () => {};
    return view;
  }
  const first = dictationView();
  await first.loadItems();
  first.draft = 'beg';
  await first.persist();
  const reopened = dictationView();
  await reopened.loadItems({resumeLatest: true});
  assert.equal(reopened.draft, 'beg');
  assert.equal(reopened.roundId, first.roundId);
  assert.deepEqual(calls.filter(call => call.method === 'getDictationProgress').map(call => call.args.drillType),
    ['word', 'conjugation', 'mock', 'word', 'conjugation', 'mock']);
});

test('Again on the last word stays in this round until one final archive', async () => {
  const card = {id:'last', word:'again', state:0, reps:0};
  const archives = [];
  await bridge('again', null, {invoke: async (_, {method,args}) => {
    if (method === 'getStudyQueue') return {cards:[card]};
    if (method === 'rateCard') {
      assert.equal(args.rating,1);
      return {card:{...card,state:1,reps:1}, requeueIntraday:true, reviewId:1};
    }
    assert.equal(method,'saveStudySession');
    archives.push(args);
    return {session:{id:args.id,items:args.items}};
  }});
  const {StudyView} = await import('../Web/study.js');
  const view = new StudyView({getState:()=>({settings:{activeDeckId:'scope'}}),onArchive() {}});
  view.render = () => {};
  await view.loadQueue();
  view.revealed = true;
  await view.rate(1);
  assert.equal(view.saved,null);
  assert.equal(view.currentCard.reps,1);
  assert.equal(view.roundPosition,1);
  view.revealed = true;
  await view.rate(3);
  assert.equal(archives.length,1);
  assert.equal(archives[0].finalRating.roundId,archives[0].id);
  assert.equal(archives[0].items.length,1);
  assert.equal(archives[0].items[0].status,'perfect');
  assert.ok(archives[0].items[0].durationMs > archives[0].finalRating.durationMs);
});

test('a mock submission freezes its scorecard while the progress write is pending', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const archives = [];
  await bridge('mock-archive',null,{invoke:async (_, {method,args}) => {
    if (method === 'saveDictationProgress') { await pending; return {ok:true}; }
    assert.equal(method,'saveStudySession');
    archives.push(args);
    return {session:{id:args.id,items:args.items}};
  }});
  const {DictationView} = await import('../Web/dictation.js');
  const view = new DictationView({getState:()=>({settings:{}})});
  view.render = () => {};
  view.drillType = 'mock';
  view.allFetched = [{id:'a',lang:'en',word:'alpha'}, {id:'b',lang:'en',word:'beta'}];
  view.deckId = 'original';
  view.applyDrillFilter();
  view.mockAnswers = ['alpha','wrong'];
  const id = view.roundId;
  const grading = view.gradeMockQuiz();
  view.startMockQuiz([view.mockItems[1]]);
  assert.equal(view.roundId,id);
  assert.equal(view.mockResults.length,2);
  view.deckId = 'new-scope';
  view.entries[0].typed = 'changed';
  release();
  await grading;
  assert.equal(archives.length,1);
  assert.equal(archives[0].id,id);
  assert.equal(archives[0].deckId,'original');
  assert.equal(archives[0].items[0].typed,'alpha');
  assert.equal(archives[0].score,50);
});

test('Windows replay shortcuts leave Tab navigation and IME composition alone', async () => {
  await bridge('replay', null, {invoke:assert.fail});
  const {DictationView} = await import('../Web/dictation.js');
  const view = new DictationView({getState:()=>({settings:{}})});
  view.items = [{id:'a'}];
  const heard = [];
  view.triggerWordAudio = () => heard.push('word');
  view.triggerSentenceAudio = () => heard.push('sentence');
  function press(key, options = {}) {
    let prevented = false;
    const handled = view.handleKeydown({key, ...options, preventDefault() { prevented = true; }});
    assert.equal(handled, prevented);
    return handled;
  }
  assert.equal(press('Tab'), false);
  assert.equal(press('Tab', {shiftKey:true}), false);
  assert.equal(press('r', {code:'KeyR', altKey:true}), true);
  assert.equal(press('R', {code:'KeyR', shiftKey:true, altKey:true}), true);
  assert.equal(press('r', {code:'KeyR', altKey:true, isComposing:true}), false);
  view.drillType = 'mock';
  view.mockItems = view.items;
  assert.equal(press('Tab'), false);
  assert.deepEqual(heard, ['word', 'sentence']);
});

test('jumping in a round grades the selected card and requeues Again after three other words', async () => {
  const cards = Array.from('abcdef', id => ({id, word:id, state:0}));
  const grades = [];
  await bridge('jump', null, {invoke:async (_, {method,args}) => {
    if (method === 'getStudyQueue') return {cards:cards.slice()};
    if (method === 'saveStudySession') return {session:{id:args.id, items:args.items}};
    assert.equal(method,'rateCard');
    grades.push(args.cardId);
    return {card:cards.find(c=>c.id === args.cardId), requeueIntraday:args.rating === 1};
  }});
  const {StudyView} = await import('../Web/study.js');
  let scroller = {scrollTop:40};
  const view = new StudyView({container:{querySelector:()=>scroller}, getState:()=>({settings:{activeDeckId:'d',autoPlayWord:'false'}})});
  view.render = () => { scroller = {scrollTop:0}; };
  await view.loadQueue();
  view.selectQueueCard(4);
  scroller.scrollTop = 37;
  view.reveal();
  assert.equal(scroller.scrollTop,37);
  await view.rate(1);
  assert.equal(view.currentCard.id,'f');
  for (let i = 0; i < 3; i++) { view.reveal(); await view.rate(3); }
  assert.deepEqual(grades, ['e','f','a','b']);
  assert.equal(view.currentCard.id, 'e');
  const resumeId = view.currentCard.id;
  await view.finish(false);
  assert.deepEqual(view.saved.items.map(i => i.cardId), grades);
  await view.loadQueue({resumeId});
  assert.equal(view.currentCard.id, 'e');
  assert.equal(view.roundItems.length, 0);
});

test('lexicon appends 120-word pages and resolves a deep link by ID among matching words', async () => {
  const cards = Array.from({length:247}, (_, i) => ({id:String(i), deckId:'book', word:'a'}));
  const offsets = [];
  await bridge('pages', null, {invoke:async (_, {method,args}) => {
    assert.equal(method,'searchCards');
    assert.equal(args.limit,120);
    offsets.push(args.offset);
    return {cards:cards.slice(args.offset, args.offset+args.limit), total:cards.length};
  }});
  const {LexiconView} = await import('../Web/lexicon.js');
  const view = new LexiconView({container:{querySelector:()=>null}, getState:()=>({decks:[{id:'book'}]})});
  view.ensureShell = view.render = () => {};
  await view.loadAndSelect();
  assert.equal(view.cards.length,120);
  await view.search({append:true});
  assert.equal(view.cards.length,240);
  assert.equal(view.selectedCard.id,'0');
  await view.loadAndSelect(cards[245]);
  assert.deepEqual(offsets,[0,120,0,120,240]);
  assert.equal(view.cards.length,247);
  assert.equal(view.selectedCard.id,'245');
  assert.equal(view.deckFilter,'all');
});

test('a debounced scroll cannot write the old position into the next book or chapter', async () => {
  const writes = [];
  await bridge('scroll', null, {invoke:async (_, {method,args}) => {
    if (method === 'getBook') return {book:{id:args.bookId,chapters:[{},{}]}};
    assert.equal(method,'saveBookProgress');
    writes.push(args);
  }});
  const {ReaderView} = await import('../Web/reader.js');
  const paper = Object.assign(new EventTarget(), {isConnected:true, scrollTop:17});
  const container = {querySelector:s => s === '#reader-paper' ? paper : null, querySelectorAll:()=>[]};
  const view = new ReaderView({container});
  view.render = () => {};
  await view.openBook('first');
  view.bindEvents();
  paper.dispatchEvent(new Event('scroll'));
  paper.scrollTop = 77;
  paper.dispatchEvent(new Event('scroll'));
  await view.openBook('second');
  paper.scrollTop = 38;
  paper.dispatchEvent(new Event('scroll'));
  await view.setChapter(1);
  await new Promise(resolve => setTimeout(resolve, 270));
  assert.deepEqual(writes, [
    {bookId:'first',chapter:0,scroll:77}, {bookId:'second',chapter:1,scroll:0},
  ]);
});

test('restoring a large round fetches all saved IDs within the native search page limit', async () => {
  const ids = Array.from({length:1805}, (_, i) => String(i));
  const pages = [];
  await bridge('large-round', null, {invoke:async (_, {method,args}) => {
    assert.equal(method,'searchCards');
    assert.ok(args.excludeSuspended);
    assert.equal(args.limit,args.cardIds.length);
    pages.push(args.limit);
    return {cards:args.cardIds.map(id => ({id}))};
  }});
  const {practiceCardsById} = await import('../Web/sessions.js');
  assert.deepEqual((await practiceCardsById('large',ids)).map(c=>c.id), ids);
  assert.deepEqual(pages,[1000,805]);
});

async function windowsPlayback(name, invoke, voices = [], playbackError = false) {
  const played = [], utterances = [];
  await bridge(name, null, { invoke: (_, { method, args }) => method === 'providerStop' ? {} : invoke(method, args) });
  const events = new EventTarget();
  window.addEventListener = events.addEventListener.bind(events);
  window.dispatchEvent = events.dispatchEvent.bind(events);
  globalThis.Audio = class extends EventTarget {
    pause() {}
    load() {}
    removeAttribute() {}
    async play() {
      played.push(this.src);
      if (playbackError) throw Error('decode');
      queueMicrotask(() => this.dispatchEvent(new Event('ended')));
    }
  };
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  window.speechSynthesis = Object.assign(new EventTarget(), {
    getVoices: () => voices, cancel() {},
    speak(u) { utterances.push(u); u.onstart(); queueMicrotask(() => u.onend()); },
  });
  const { KotobaSetup } = await import(`../Web/setup.js?test=${name}`);
  return { player: KotobaSetup, played, utterances };
}

test('Windows native speech highlights the current example until its matching end event', async () => {
  let request, finish;
  const { player } = await windowsPlayback('native-events', (_, args) => {
    request = args.playbackRequest;
    return new Promise(resolve => { finish = resolve; });
  });
  const example = { kanji: '庭に出る' };
  const play = player.play(example);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(request);
  const speech = (event, detail) => window.dispatchEvent(Object.assign(new Event('kotoba-speech-' + event), { detail }));
  assert.equal(player.getPlayingItem(), null);
  speech('started', { request, speechID: 18 });
  assert.equal(player.getPlayingItem(), example);
  speech('ended', 17);
  assert.equal(player.getPlayingItem(), example);
  speech('ended', 18);
  assert.equal(player.getPlayingItem(), null);
  finish({ spoken: true });
  assert.ok(await play);
});

test('Windows preview prefers inline audio and refreshes a protocol-only response', async () => {
  const media = 'data:audio/mpeg;base64,SUQzMTI=';
  const urls = [{ audioDataUrl: media, audioUrl: 'kotoba://cache/one.mp3' }, { audioUrl: 'kotoba://cache/two.wav' }];
  const { player, played } = await windowsPlayback('preview', (method, args) => {
    assert.equal(method, 'providerPreview');
    assert.equal(args.engine, 'ai');
    return urls.shift();
  });
  for (const lang of ['ja', 'en']) assert.ok(await player.play({}, { preview: { lang, engine: 'ai' } }));
  assert.equal(played[0], media);
  assert.match(played[1], /^http:\/\/kotoba\.localhost\/cache\/two\.wav\?preview=\d+$/);
});

test('Windows reports AI service and playback errors on preview without substituting system speech', async () => {
  let requests = 0;
  const { player, utterances } = await windowsPlayback('bad-preview', () => {
    if (++requests === 1) throw Error('MiniMax 认证失败（1004）');
    return { audioUrl: 'kotoba://cache/corrupt.mp3' };
  }, [], true);
  const preview = () => player.play({}, { preview: { lang:'ja', engine:'ai' } });
  await assert.rejects(preview, /MiniMax 认证失败（1004）/);
  await assert.rejects(preview, /试听音频无法播放/);
  assert.equal(requests, 2);
  assert.equal(utterances.length, 0);
});

test('system preview and normal reading use Web Speech after native failure, with locale and speed', async () => {
  const voices = ['ja-JP', 'en-US', 'en-GB'].map(lang => ({ lang, name: lang }));
  const { player, utterances } = await windowsPlayback('web-speech', (method, args) => {
    assert.ok(args.webSpeechFallback);
    const english = args.lang === 'en';
    return { systemSpeechError:'OneCore / SAPI 5 均不可用', speech:{
      text:args.text || (english ? 'Hello' : 'こんにちは'), locale:english ? 'en-GB' : 'ja-JP', rate:.85,
    } };
  }, voices);
  for (const lang of ['ja', 'en']) assert.ok(await player.play({}, { preview: { engine:'system', lang } }));
  assert.ok(await player.play({ word:'lesson', lang:'en' }));
  assert.deepEqual(utterances.map(u => [u.text, u.voice.lang, u.rate]), [
    ['こんにちは','ja-JP',.85], ['Hello','en-GB',.85], ['lesson','en-GB',.85],
  ]);
  voices.splice(0);
  await assert.rejects(() => player.play({}, { preview:{engine:'system',lang:'en'} }), /浏览器没有可用的英语语音/);
});

test('stopping a pending Web Speech fallback prevents a later voiceschanged event from speaking', async () => {
  let requested;
  const pending = new Promise(resolve => { requested = resolve; });
  const { player, utterances } = await windowsPlayback('cancel-speech', () => {
    requested();
    return { systemSpeechError:'系统语音不可用', speech:{ text:'庭', locale:'ja-JP', rate:1 } };
  });
  const play = player.play({}, { preview:{engine:'system',lang:'ja'} });
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  await player.stop();
  window.speechSynthesis.dispatchEvent(new Event('voiceschanged'));
  assert.equal(await play, false);
  assert.equal(utterances.length, 0);
});
