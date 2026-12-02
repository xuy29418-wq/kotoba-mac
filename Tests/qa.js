// Automated End-to-End WKWebView Verification Suite (invoked ONLY under --qa <dir>).
(async function runKotobaQA() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const callNative = (method, args = {}) => window.webkit.messageHandlers.native.postMessage({ method, args });

  const $ = (selector) => document.querySelector(selector);
  const rect = (element) => element?.getBoundingClientRect();
  const visible = el => !!rect(el)?.width && !el.closest('[inert]') && getComputedStyle(el).visibility === 'visible';
  function meetsRowContrast(row, text = row) {
    if (!row || !text) return false;
    function luminance(cssColor) {
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(cssColor);
      if (!rgb) return NaN;
      const [r,g,b] = rgb.slice(1).map(value => {
        const c = Number(value) / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126*r + .7152*g + .0722*b;
    }
    const bg = luminance(getComputedStyle(row).backgroundColor), fg = luminance(getComputedStyle(text).color);
    return (Math.max(bg,fg) + .05) / (Math.min(bg,fg) + .05) >= 4.5;
  }
  const key = (key, options = {}, target = window) => target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  );
  const captures = {};
  const snapshot = async (name) => {
    await document.fonts.ready;
    // Wait for transient toast messages and entry transitions, excluding looping audio indicators.
    for (let i = 0; i < 100 && $('#kotoba-toast.show'); i += 1) await sleep(50);
    const transitions = document.getAnimations().filter(animation =>
      animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime),
    );
    // WebKit can suspend the compositor when another simulator window takes focus.
    // The native capture reactivates the QA window and verifies its full bounds.
    await Promise.race([Promise.allSettled(transitions.map(animation => animation.finished)), sleep(1200)]);
    await Promise.race([new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))), sleep(350)]);
    const result = await callNative('qaSnapshot', { name });
    captures[name] = result.capture;
    assert("full_window_" + name, result.capture === "window", result.capture);
  };
  const checks = [];
  const assert = (name, cond, detail = '') => {
    checks.push({ name, ok: Boolean(cond), detail });
  };
  const eventually = async (name, predicate) => {
    for (let i = 0; i < 60; i += 1) {
      if (await predicate()) return assert(name, true);
      await sleep(50);
    }
    assert(name, false, 'Timed out waiting for the interface');
  };
  const buttonFor = (label) => [...document.querySelectorAll('button')].find((el) =>
    rect(el).width > 0 && label.test([el.title, el.getAttribute('aria-label'), el.textContent].join(' ')),
  );
  const controlled = (button) => document.getElementById(button?.getAttribute('aria-controls'));
  const closestColumn = (el, width) => {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (Math.abs(rect(node).width - width) <= 1 && rect(node).height > innerHeight * 0.8) return node;
    }
    return null;
  };

  try {
    for (let i = 0; i < 60 && !window.__kotobaApp; i += 1) await sleep(100);
    const app = window.__kotobaApp;
    assert('app_bootstrapped', Boolean(app), 'KotobaApp attached');
    assert('fresh_install_uses_dark_theme', document.documentElement.dataset.theme === 'dark');

    await eventually('onboarding_shown', () => !!$('#kotoba-setup[open]'));
    assert('byok_key_masked_input_and_presets', $('#kotoba-setup input[name=chatKey]').type === 'password' && $('#kotoba-setup select[name=preset]').options.length === 12);
    window.dispatchEvent(new CustomEvent('kotoba-open-settings'));
    assert('native_settings_respects_onboarding', app.activeTab !== 'settings' && !!$('#kotoba-setup[open]'));
    await snapshot('onboarding-ai.png');
    $('#setup-next').click();
    assert('free_voice_default_and_jp_en_previews', $('#setup-speech input[value=system]').checked && !!$('#setup-preview-en') && !!$('#setup-preview'));
    $('#setup-speech input[value=ai]').click();
    assert('three_ai_speech_backends', !$('#setup-remote').hidden && $('#setup-remote select').options.length === 3);
    const wizard = $('#kotoba-setup form').elements;
    wizard.backend.value = 'minimax';
    wizard.backend.dispatchEvent(new Event('change', { bubbles: true }));
    assert('wizard_minimax_domestic_with_bilingual_defaults', wizard.ttsBaseURL.value === 'https://api.minimaxi.com/v1' &&
      wizard.voice.value === 'Japanese_KindLady' && wizard.englishAiVoice.value === 'English_Graceful_Lady');
    wizard.ttsKey.value = 'fixture-setup-key';
    for (const id of ['#setup-preview', '#setup-preview-en']) {
      $(id).click();
      await eventually(id + '_default_voice', () => $('#setup-feedback').textContent === '试听已就绪');
    }
    await snapshot('onboarding-speech.png');
    $('#setup-skip').click();
    await eventually('skip_onboarding', () => !$('#kotoba-setup[open]'));

    await callNative('qaSeed', {
      cards: [
        {
          id: 'qa-1',
          deckId: 'qa-ja',
          word: '近づく',
          reading: 'ちかづく',
          furigana: '近[ちか]づく',
          pitch: '③',
          pos: '自動1',
          meaning: '靠近；临近；亲近',
          variants: '近付く',
          freqOrder: 1,
          examples: [
            { type: '', kanji: '目的地に近づいた', furigana: '目的地[もくてきち]に <b>近[ちか]づい</b>た', meaning: '接近目的地了', audio: '' },
            { type: '', kanji: '夏休みが近づく', furigana: '夏休[なつやす]みが <b>近[ちか]づく</b>', meaning: '暑假快到了', audio: '' },
            { type: '関', kanji: '近づける', furigana: '近[ちか]づける', meaning: '［他動］让……靠近', audio: '' },
            { type: '変', label: 'て形', kanji: '近づいて', reading: 'ちかづいて', meaning: 'て形（ちかづいて）', alt: '', audio: '' },
            { type: '変', label: 'ない形', kanji: '近づかない', reading: 'ちかづかない', meaning: 'ない形（ちかづかない）', alt: '', audio: '' },
            { type: '変', label: '可能形', kanji: '近づける', reading: 'ちかづける', meaning: '可能形（ちかづける）', alt: '', audio: '' },
          ],
        },
        {
          id: 'qa-2',
          deckId: 'qa-ja',
          word: '手掛かり',
          reading: 'てがかり',
          furigana: '手掛[てが]かり',
          pitch: '②',
          pos: '名',
          meaning: '线索，头绪',
          freqOrder: 2,
          examples: [
            { type: '', kanji: '事件の手掛かりをつかむ', furigana: '事件[じけん]の <b>手掛[てが]かり</b>をつかむ', meaning: '抓住案件的线索', audio: '' },
          ],
        },
      ],
    });

    await callNative('saveSettings', { settings: {
      theme: 'dark', activeDeckId: 'qa-ja', dailyNewLimit: '37', reviewMode: 'meaning', autoPlayWord: 'false',
    } });
    for (const cardId of ['qa-1', 'qa-2']) await callNative('updateCardMeta', { cardId, resetFsrs: true });
    await app.bootstrapData();
    await sleep(140);

    // Measure the visible split and use its controls, including when the sidebar is gone.
    const guide = $('#onboarding-strip');
    const sidebarToggle = buttonFor(/侧[边栏]|側[邊欄]|⌘\\/);
    const sidebar = controlled(sidebarToggle) || closestColumn($('[data-tab="study"]'), 220);
    const queueToggle = $('#queue-toggle');
    const queue = controlled(queueToggle) || closestColumn(
      [...document.querySelectorAll('h2, h3, header, span, strong')].find(el => el.textContent.startsWith('今日队列')), 292,
    );
    const card = $('.flashcard');
    assert('onboarding_overlay_removed', !guide || !rect(guide).width || sidebar?.contains(guide));
    assert('study_queue_loaded', app.views.study.queue.length === 2);
    assert('front_word_visible', $('.word-hero')?.textContent.includes('近づく'));
    const sr = rect(sidebar), cr = rect(card);
    assert('single_sidebar_with_collapsed_queue', sr.width === 220 && getComputedStyle(queue).width === '292px' && queue.inert &&
      getComputedStyle(queue).visibility === 'hidden' && sr.right <= cr.left + 1);
    assert('flush_glass_sidebar', sr.left === 0 && sr.top === 0 && sr.bottom === innerHeight &&
      parseFloat(getComputedStyle(sidebar).borderTopLeftRadius) === 0);
    const studyDock = () => $('#pane-study .liquid-dock');
    const surface = studyDock();
    const bounds = rect(surface);
    surface.dispatchEvent(new PointerEvent('pointerover', {bubbles:true, pointerType:'mouse',
      clientX:bounds.left + 32, clientY:bounds.top + 12}));
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await eventually('glass_sheen_tracks_pointer', () => surface.classList.contains('has-sheen') &&
        Math.abs(parseFloat(surface.style.getPropertyValue('--gx')) - 32) < 2);
    }
    surface.dispatchEvent(new PointerEvent('pointerleave'));
    assert('glass_sheen_clears_on_exit', !surface.classList.contains('has-sheen'));
    assert('study_dock_controls', ['dock-play-btn','study-undo-btn','btn-reveal-main','dock-ai-btn','dock-queue-btn']
      .every(id => studyDock()?.contains(document.getElementById(id))));
    assert('front_is_editorial_canvas', card && cr.top < innerHeight * 0.28 &&
      getComputedStyle(card).boxShadow === 'none');
    await snapshot('study-front.png');

    assert('expanded_search_in_sidebar', visible($('#sidebar-search-btn')) && !visible($('#btn-cmd-palette')));
    if (sidebarToggle && sidebar) {
      sidebarToggle.click();
      await eventually('sidebar_collapses', () => rect(sidebar).width <= 1);
      const expand = buttonFor(/侧[边栏]|側[邊欄]|⌘\\/);
      assert('collapsed_search_in_toolbar', visible($('#btn-cmd-palette')) && !visible($('#sidebar-search-btn')));
      expand.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
      expand.focus();
      assert('pointer_sidebar_expander_has_no_ring', getComputedStyle(expand).outlineStyle === 'none');
      const er = rect(expand);
      assert('expand_control_reachable', er && er.left >= 76 && er.width > 0 &&
        expand.contains(document.elementFromPoint(er.x + er.width / 2, er.y + er.height / 2)));
      if (rect(sidebar).width <= 1) await snapshot('study-collapsed.png');
      key('\\', { metaKey: true });
      await eventually('sidebar_shortcut_restores_width', () => Math.abs(rect(sidebar).width - 220) <= 1);
      assert('expanded_sidebar_focuses_stage', document.activeElement === $('#view-stage'));
    } else {
      assert('sidebar_toggle_available', false);
    }
    if (queue && queueToggle) {
      assert('study_queue_owned_by_dock', !visible(queueToggle) && visible($('#dock-queue-btn')));
      key('.', { metaKey: true });
      await eventually('queue_shortcut_opens', () => !queue.inert && getComputedStyle(queue).visibility === 'visible');
      key('Escape');
      assert('escape_dismisses_queue', queue.inert);
      $('#dock-queue-btn').click();
      assert('dock_toggles_queue', !queue.inert && $('#dock-queue-btn').getAttribute('aria-expanded') === 'true');
      $('#view-stage').click();
      assert('outside_click_dismisses_queue', queue.inert);
      $('#dock-queue-btn').click();
      $('#queue-close').click();
      assert('close_button_collapses_queue', queue.inert);
      $('#dock-queue-btn').click();
      await eventually('queue_button_restores_drawer', () => !queue.inert && rect(queue).width === 292);
      $('#queue-list [data-study-index="1"]').click();
      assert('queue_click_selects_second_card', app.views.study.currentCard.id === 'qa-2' &&
        $('#queue-list [aria-current=step]').dataset.studyIndex === '1');
      await app.switchTab('bookshelf');
      await app.switchTab('study');
      assert('return_to_study_keeps_selected_card', app.views.study.currentCard.id === 'qa-2');
      for (const mode of ['choice', 'listening', 'cloze', 'meaning']) {
        const control = document.querySelector(`[data-mode="${mode}"]`);
        control?.click();
        await eventually(`study_mode_${mode}`, () => app.views.study.mode === mode);
        if (mode !== 'meaning') {
          const visibleQueue = controlled(buttonFor(/队列|⌘\./)) || queue;
          assert(`${mode}_queue_hides_answers`, visibleQueue.textContent.includes('拍') &&
            !/近づく|手掛かり|ちかづく|てがかり/.test(visibleQueue.textContent));
        }
        if (mode === 'choice') {
          await eventually('choice_mode_renders_options', () => document.querySelectorAll('.choice-opt').length >= 2);
          await snapshot('study-choice.png');
        }
        if (mode === 'cloze') {
          await eventually('context_mode_renders_select_and_type', () => !!$('[data-cloze-style="select"]') && !!$('[data-cloze-style="type"]') && document.querySelectorAll('.choice-opt').length >= 2);
          await snapshot('study-context.png');
          $('[data-cloze-style="type"]').click();
          await eventually('context_mode_switches_to_typing', () => !!$('#study-recall-input'));
          $('[data-cloze-style="select"]').click();
        }
      }
      $('#queue-list [data-study-index="0"]').click();
    } else {
      assert('queue_toggle_available', false);
    }

    assert('study_ignores_system_shortcuts', ['m', 'f', 'r'].every(k =>
      !app.views.study.handleKeydown(new KeyboardEvent('keydown', { key: k, metaKey: true }))));
    const frontDock = studyDock(), dockBounds = rect(frontDock);
    // 2. Space Reveal + Pitch Contour + Ruby Furigana
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await sleep(140);
    assert('card_revealed_by_space', app.views.study.revealed === true);
    assert('flip_preserves_outer_dock', frontDock === studyDock() && Math.abs(rect(frontDock).y - dockBounds.y) < 1 &&
      rect(frontDock).height === dockBounds.height && frontDock.querySelectorAll('[data-rate]').length === 4);
    assert('pitch_diagram_rendered', Boolean(document.querySelector('.mora-track')) && Boolean(document.querySelector('.mora-drop')));
    assert('ruby_furigana_rendered', Boolean(document.querySelector('ruby rt')));
    const studyScroll = $('#pane-study .study-stage-center');
    studyScroll.scrollTop = studyScroll.scrollHeight;
    assert('study_note_clears_floating_dock', rect($('#note-add-btn')).bottom + 4 <= rect(studyDock()).top &&
      parseFloat(getComputedStyle($('#pane-study .flashcard')).paddingBottom) >= 108);
    studyScroll.scrollTop = 0;
    await snapshot('study-back.png');

    // Real HTML audio completion drives the equalizer even with providers isolated.
    const header = Uint8Array.from(atob('UklGRiR9AABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQB9AAA='), ch => ch.charCodeAt(0));
    const clip = URL.createObjectURL(new Blob([header, new Uint8Array(32000)], {type:'audio/wav'}));
    async function checkPlayback(name, row, example) {
      const audio = example.audioUrl;
      try {
        example.audioUrl = clip;
        row.click();
        await eventually(name + '_active', () => window.KotobaSetup.isPlaying(example) && row.matches('.is-playing-ex') &&
          row.querySelectorAll('.ex-eq i').length === 3 && meetsRowContrast(row, row.querySelector('.example-zh')));
        await eventually(name + '_ended', () => !window.KotobaSetup.isPlaying(example) && !row.matches('.is-playing-ex'));
      } finally { example.audioUrl = audio; }
    }
    await checkPlayback('study_example', $('.example-item[data-ex-idx="0"]'),
      app.views.study.currentCard.examples.find(ex => !['変','関'].includes(ex.type)));

    // 3. FSRS Rating (Good = 3) & Undo (Z)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    await sleep(150);
    assert('next_card_advanced', app.views.study.currentCard?.id === 'qa-2');
    assert('rated_card_in_completed_queue', queue.textContent.includes('今日已完成') && queue.textContent.includes('近づく'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    await sleep(150);
    assert('undo_restored_card', app.views.study.currentCard?.id === 'qa-1');

    assert('undo_removes_completed_row', !queue.textContent.includes('今日已完成'));

    // 4. Japanese IME dictation (⌘2)
    await app.switchTab('dictation');
    await sleep(150);
    const blindQueue = () => queue.textContent.includes('拍') && !/近づく|手掛かり|ちかづく|てがかり/.test(queue.textContent);
    assert('word_dictation_queue_is_blind', blindQueue());
    assert('dictation_deduplicates_queue_and_title', !visible(queueToggle) && visible($('#dock-queue-btn')) &&
      !$('#pane-dictation .dictation-stage-card h1'));
    const dictDock = () => $('#pane-dictation .liquid-dock');
    assert('dictation_dock_controls', ['dock-dict-play','dock-dict-sent','dict-hint-btn','dict-submit-btn','dict-giveup-btn','dock-queue-btn']
      .every(id => dictDock()?.contains(document.getElementById(id))));
    const originalDictDock = dictDock();
    const dictInput = document.getElementById('dict-input');
    assert('dictation_ime_input_mounted', Boolean(dictInput));
    assert('mora_rhythm_dots_rendered', document.querySelectorAll('.mora-dot').length === 4, 'ち・か・づ・く = 4 morae');

    // Advance 1 hint level so snapshot shows progressive hint cleanly
    key('/', { metaKey: true });
    await sleep(100);
    key('h', { metaKey: true });
    assert('progressive_hint_rendered', Boolean(document.querySelector('.hint-meaning')));
    await snapshot('dictation-listen.png');

    // Verify Japanese IME composition Enter protection
    const dictInput2 = document.getElementById('dict-input');
    dictInput2.value = 'ちかづく';
    window.dispatchEvent(new CompositionEvent('compositionstart'));
    dictInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    window.dispatchEvent(new CompositionEvent('compositionend'));
    await sleep(90);
    assert('ime_enter_protected', app.views.dictation.checked === null);

    // Submit kana-only reading -> should get 'kana_only' tier and show retype box!
    await app.views.dictation.submitAnswer();
    await sleep(120);
    assert('kana_only_tier_graded', app.views.dictation.checked?.status === 'kana_only');
    assert('retype_box_visible', Boolean(document.getElementById('dict-retype-input')));
    assert('dictation_grading_preserves_dock', dictDock() === originalDictDock);
    assert('dictation_review_actions_in_dock', dictDock().contains($('#dict-retype-input')) && dictDock().contains($('#dict-next-btn')));
    await checkPlayback('dictation_example', $('#dict-res-ex'), app.views.dictation.getCardRegularExamples(app.views.dictation.currentCard)[0]);
    URL.revokeObjectURL(clip);
    await snapshot('dictation-checked.png');

    // Retype full Kanji word '近づく' -> should advance to qa-2!
    const retype = document.getElementById('dict-retype-input');
    retype.value = '近づく';
    app.views.dictation.checkRetype();
    await sleep(120);
    assert('retype_advanced_to_next', app.views.dictation.currentCard?.id === 'qa-2');

    // Exact Kanji answer on qa-2 -> 'perfect' tier!
    const dictInput3 = document.getElementById('dict-input');
    dictInput3.value = '手掛かり';
    await app.views.dictation.submitAnswer();
    await sleep(100);
    assert('perfect_kanji_graded', app.views.dictation.checked?.status === 'perfect');

    // 4b. Test Final-Exam Conjugation Dictation Mode
    $('[data-drill="conjugation"]').click();
    await sleep(120);
    assert('conj_drill_loaded', app.views.dictation.items.length === 1 && Boolean(app.views.dictation.currentTargetConj));
    assert('conjugation_queue_is_blind', blindQueue());
    assert('conjugation_keeps_target_heading', visible($('.conj-target-label[role=heading]')));
    await snapshot('dictation-conj.png');
    const targetForm = app.views.dictation.currentTargetConj.kanji;
    document.getElementById('dict-input').value = targetForm;
    await app.views.dictation.submitAnswer();
    await sleep(100);
    assert('conj_drill_perfect', app.views.dictation.checked?.status === 'perfect');

    // 4c. Test 10-word Mock Quiz mode
    $('[data-drill="mock"]').click();
    await sleep(120);
    assert('mock_quiz_mounted', document.querySelectorAll('.mock-input').length === 2);
    assert('ungraded_exam_queue_is_blind', blindQueue());
    await snapshot('mock-quiz.png');
    const firstAnswer = $('.mock-input');
    firstAnswer.value = '近づく';
    firstAnswer.dispatchEvent(new Event('input', { bubbles: true }));
    key('Enter', { metaKey: true }, firstAnswer);
    const submittedId = app.views.dictation.roundId;
    const nextSet = $('#mock-next-set'), retryMiss = $('#mock-retry-miss');
    assert('mock_archive_locks_both_buttons', nextSet?.disabled && retryMiss?.disabled);
    nextSet.click();
    retryMiss.click();
    await app.selectDeck('inbox');
    await eventually('mock_double_click_keeps_submitted_scorecard', async () => {
      const {sessions} = await callNative('listStudySessions',{deckId:'qa-ja'});
      const matches = sessions.filter(item => item.id === submittedId);
      return matches.length === 1 && matches[0].score === 50 && matches[0].items.length === 2 &&
        app.views.dictation.roundId === submittedId && app.state.settings.activeDeckId === 'qa-ja' && !$('#mock-next-set').disabled;
    });
    await sleep(100);
    assert('mock_two_item_score', /^50\s*\/\s*100$/.test($('.mock-score-num')?.textContent.trim()));
    assert('mock_two_graded_rows', document.querySelectorAll('.mock-res-row').length === 2 &&
      Boolean($('.mock-st-perfect') && $('.mock-st-miss')));
    const sheet = $('.mock-quiz-card');
    assert('mock_results_on_canvas', sheet && rect(sheet).top < innerHeight * 0.28 &&
      getComputedStyle(sheet).boxShadow === 'none' && rect($('.mock-result-list')).width > rect(sheet).width * 0.72);
    await snapshot('mock-graded.png');

    // 4d. Test ? Shortcuts Modal
    document.activeElement?.blur();
    key('?');
    await sleep(100);
    assert('shortcuts_modal_open', !document.getElementById('shortcuts-modal').classList.contains('hidden'));
    await snapshot('shortcuts.png');
    key('Escape');
    assert('shortcuts_esc_inert', $('#shortcuts-modal').inert);
    await eventually('shortcuts_esc_closes', () => !rect($('#shortcuts-modal')).width);

    // 5. Reader & Command Palette smoke check
    await app.switchTab('reader');
    await sleep(100);
    assert('single_chapter_hides_navigation', app.views.reader.activeBook?.chapters.length === 1 &&
      !$('#reader-ch-select') && !$('#btn-prev-ch') && !$('#btn-next-ch'));
    assert('reader_shelf_initially_closed', $('.reader-shelf').inert && $('#btn-toggle-shelf').getAttribute('aria-expanded') === 'false');
    $('#btn-toggle-shelf').click();
    assert('reader_shelf_floats', !$('.reader-shelf').inert && getComputedStyle($('.reader-shelf')).position === 'absolute');
    $('#reader-paper').click();
    assert('reader_shelf_dismisses_outside', $('.reader-shelf').inert);
    await app.views.reader.lookupSelection('近づく', '駅に近づく。');
    await sleep(120);
    assert('reader_local_hit', (app.views.reader.lookupState?.localMatches?.length || 0) >= 1);
    await snapshot('reader.png');
    $('#btn-reader-ai').click();
    await eventually('reader_tutor_opens', () => app.aiDrawer.isOpen);
    await snapshot('reader-tutor.png');
    key('Escape', {isComposing:true}, $('#ai-input'));
    assert('ai_composing_escape_keeps_drawer_open', app.aiDrawer.isOpen);
    key('Escape');
    assert('ai_close_returns_to_opener', document.activeElement === $('#btn-reader-ai'));
    key('Escape');
    assert('reader_escape_closes_lookup', !app.views.reader.lookupState && document.activeElement === $('#reader-paper'));
    $('#btn-toggle-shelf').click();
    key('Escape', {}, $('#btn-toggle-shelf'));
    assert('reader_escape_returns_to_shelf_toggle', $('.reader-shelf').inert && document.activeElement === $('#btn-toggle-shelf'));

    await app.switchTab('lexicon');
    await sleep(140);
    assert('lexicon_mojitest_three_state_and_controls',
      document.querySelectorAll('.seg-btn[data-st]').length === 5 &&
      !!$('#lex-mask-meaning') && !!$('#lex-mask-reading') &&
      !!$('#lex-listen-btn') && document.querySelectorAll('.lex-row-audio').length >= 2);
    $('#lex-mask-meaning').click();
    assert('lexicon_mask_meaning_toggles', $('#lex-mask-meaning').getAttribute('aria-pressed') === 'true' &&
      document.querySelectorAll('.lex-row-meaning.is-masked').length >= 1);
    const lexList = $('#lex-list'), lexRows = [...lexList.querySelectorAll('.lex-row')];
    const mask = $('#lex-mask-meaning');
    lexRows[1].click(); lexRows[0].click();
    assert('lexicon_selection_updates_in_place', lexList.firstElementChild === lexRows[0] &&
      mask === $('#lex-mask-meaning') && lexRows[0].classList.contains('active') &&
      !lexRows[0].querySelector('.lex-row-meaning.is-masked') && !!lexRows[1].querySelector('.lex-row-meaning.is-masked'));
    mask.click();
    await snapshot('lexicon-list.png');
    const staleListen = app.views.lexicon.listen($('#lex-listen-btn'));
    await Promise.all([staleListen, app.switchTab('reader')]);
    assert('listen_fetch_does_not_follow_navigation', !$('#kotoba-listen-dialog'));
    await app.switchTab('lexicon');
    $('#lex-listen-btn').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    $('#lex-listen-btn').click();
    await eventually('listen_player_opens_card_view', () => !!$('#kotoba-listen-dialog[open]') && !!$('#listen-card-surface'));
    assert('rim_chibi_open_icon_loaded', $('#listen-eye-btn img')?.getAttribute('src') === 'assets/rim-open.png');
    await snapshot('listen-player.png');
    $('#listen-eye-btn').click();
    assert('rim_chibi_cover_icon_toggles', $('#listen-eye-btn img')?.getAttribute('src') === 'assets/rim-cover.png' && !!$('.rim-peek-sticker'));
    await snapshot('listen-player-masked.png');
    $('#listen-eye-btn').click();
    const listSegment = $('#kotoba-listen-dialog [data-view="list"]');
    listSegment.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    listSegment.focus();
    listSegment.click();
    assert('listen_pointer_focus_has_no_ring', getComputedStyle(listSegment).outlineStyle === 'none');
    await eventually('listen_player_list_view', () => document.querySelectorAll('.listen-track').length >= 2);
    const listenList = $('#listen-playlist'), listenRow = listenList.firstElementChild;
    const transport = $('#listen-play-btn'), scrollBody = listenList.parentElement;
    $('#listen-next-btn').click();
    assert('listen_track_change_preserves_nodes', $('#listen-playlist') === listenList &&
      listenList.firstElementChild === listenRow && scrollBody === listenList.parentElement && transport === $('#listen-play-btn'));
    $('#listen-settings-btn').click();
    assert('listen_player_settings_drawer', !!$('.listen-settings-drawer'));
    $('#listen-close-btn').click();
    await eventually('listen_player_closes', () => !$('#kotoba-listen-dialog'));

    const lexSearch = $('#lex-search-input');
    lexSearch.value = '近づく';
    lexSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await eventually('lexicon_search_selects_match', () => document.querySelectorAll('.lex-row').length === 1 &&
      $('.lex-row.active .lex-word')?.textContent === '近づく');
    assert('lexicon_list_and_inspector', $('#lex-inspector')?.innerText.includes('靠近') && !!$('#lex-edit-btn'));
    assert('lexicon_preserves_search_input', lexSearch === $('#lex-search-input') && queue.inert);
    await snapshot('lexicon.png');
    $('#lex-edit-btn').click();
    assert('lexicon_editor_opens_selected_word', $('#ed-word')?.value === '近づく');
    $('#lex-cancel-edit').click();

    await callNative('qaStudyHistory');
    await app.refreshSummary();
    await app.switchTab('analytics');
    await sleep(140);
    assert('analytics_heatmap_20_weeks', document.querySelectorAll('.heatmap-grid .hm-cell').length === 140 &&
      !!$('.heatmap-legend'));
    assert('analytics_forecast_14_days', app.views.analytics.data?.forecast.length === 14);
    const settingsEntry = $('#app-sidebar [data-tab=settings]');
    assert('analytics_deck_mastery_and_settings_entry', !!$('.deck-prog-row') && visible(settingsEntry) &&
      !$('#btn-provider-settings') && !$('#pane-analytics .settings-form') && !$('#window-title').textContent);
    await snapshot('analytics.png');
    settingsEntry.click();
    await eventually('sidebar_settings_from_analytics', () => app.activeTab === 'settings' && visible($('#pref-theme')));
    await app.switchTab('analytics');
    key(',', {metaKey:true});
    await eventually('settings_shortcut_from_analytics', () => app.activeTab === 'settings' && visible($('#pref-theme')));
    await app.switchTab('analytics');

    const editSetting = (control, value) => {
      control.value = value;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    };
    // A second field in the other form may contain an incomplete, unsaved draft.
    key('k', { metaKey: true });
    key(',', { metaKey: true }, $('#palette-input'));
    await eventually('settings_shortcut_from_palette', () => app.activeTab === 'settings' && !app.palette.isOpen &&
      $('#pref-form-chat [type=submit]')?.disabled === false);
    const topics = [...document.querySelectorAll('#pref-guide details[name="kotoba-guide"]')];
    assert('usage_guide_anchor_and_four_topics', !!$('#toolbar-modes [data-anchor=guide]') && topics.length === 4 &&
      topics[0].textContent.includes('新手 3 分钟上手指南') &&
      $('#pref-guide').textContent.includes('⌘/') && !$('#pref-guide').textContent.includes('下一步'));
    for (const section of ['chat','tts']) {
      const link = $(`#pref-guide [data-guide-action="${section}"]`);
      link.closest('details').open = true;
      link.click();
      assert('usage_guide_targets_' + section, $(`#pref-${section}`).contains(document.activeElement));
    }
    $('#pref-guide [data-guide-action=import]').click();
    assert('usage_guide_opens_importer', !!$('#import-center[open]'));
    $('#import-center').close();
    assert('existing_custom_new_limit', $('#pref-dailyNewLimit').value === '37' &&
      $('[data-limit=dailyNewLimit]').value === '');
    const reviewLimit = $('#pref-dailyReviewLimit');
    reviewLimit.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    reviewLimit.focus();
    assert('numeric_pointer_focus_uses_border', getComputedStyle(reviewLimit).outlineStyle === 'none');

    editSetting(reviewLimit, '237');
    await eventually('custom_review_limit_persisted', async () => (await callNative('bootstrap')).settings.dailyReviewLimit === '237');
    assert('settings_keeps_focus_and_custom_limit', reviewLimit === document.activeElement && reviewLimit.value === '237' &&
      $('[data-limit=dailyReviewLimit]').value === '');
    const preset = $('select[data-limit=dailyReviewLimit]');
    assert('compact_limit_picker_offers_300', visible(preset) && [...preset.options].some(o => o.value === '300'));
    editSetting(preset, '300');
    await eventually('review_limit_preset_persisted', async () => (await callNative('bootstrap')).settings.dailyReviewLimit === '300' &&
      reviewLimit.value === '300');
    editSetting($('#pref-readerFontSize'), '21');
    await eventually('reader_size_persisted_and_previewed', async () => (await callNative('bootstrap')).settings.readerFontSize === '21' &&
      $('.pref-preview').style.fontSize === '21px');
    await snapshot('settings.png');

    const aiForm = $('#pref-form-chat'), ttsForm = $('#pref-form-tts');
    const ai = aiForm.elements, tts = ttsForm.elements;
    const tab = id => $(`[data-capability="${id}"]`).click();
    const source = (section, id) => $(`#pref-${section} [data-source="${id}"]`);
    const providerOutput = form => form.querySelector('output[role=status]').textContent;
    const isDefault = button => !button.querySelector('[data-default]').hidden;
    const submit = form => form.querySelector('[type=submit]').click();
    tab('chat');
    assert('provider_source_catalog', $('#pref-tts').hidden && !$('#pref-chat').hidden &&
      $('#pref-chat').querySelectorAll('[data-source]').length === 12 && $('#pref-tts').querySelectorAll('[data-source]').length === 5);
    source('chat','minimax').click();
    assert('minimax_llm_preset_and_sync_default',
      ai.baseURL.value === 'https://api.minimaxi.com/v1' &&
      ai.model.value === 'MiniMax-M3.1-Flash' &&
      !aiForm.querySelector('[data-key-link]').hidden &&
      aiForm.querySelector('[data-key-link]').dataset.url.startsWith('https://platform.minimaxi.com/') &&
      !aiForm.querySelector('[data-sync-pair]').hidden &&
      ai.syncPair.checked === true);
    const extOk = await callNative('openExternal', { url: aiForm.querySelector('[data-key-link]').dataset.url });
    let extBlocked = false;
    try { await callNative('openExternal', { url: 'http://example.com' }); } catch { extBlocked = true; }
    assert('open_external_https_only', extOk.opened === true && extBlocked);
    $('#pref-providers').scrollIntoView({ block: 'start' });
    await snapshot('providers-hub.png');
    editSetting(ai.chatKey, 'fixture-minimax-both');
    submit(aiForm);
    await eventually('minimax_one_key_sync_saves_both', async () => {
      const st = await callNative('providerStatus');
      return isDefault(source('chat','minimax')) && isDefault(source('tts','minimax')) &&
        st.config.model === 'MiniMax-M3.1-Flash' && st.config.engine === 'ai' &&
        st.config.backend === 'minimax' && st.config.ttsModel === 'speech-2.8-hd' &&
        st.config.voice === 'Japanese_KindLady' && st.config.englishAiVoice === 'English_Graceful_Lady' &&
        providerOutput(aiForm).includes('已同时保存');
    });
    source('chat','custom').click();
    assert('custom_endpoint_shows_advanced', aiForm.querySelector('details').open && aiForm.querySelector('[data-key-link]').hidden && aiForm.querySelector('[data-sync-pair]').hidden);
    source('chat','kimi').click();
    assert('kimi_model_preset', !aiForm.querySelector('details').open &&
      ai.baseURL.value === 'https://api.moonshot.cn/v1' && ai.model.value === 'kimi-k3.1-pro');
    editSetting(ai.chatKey, 'fixture-chat');
    $('#pref-chat-test').click();
    await eventually('settings_provider_test', () => providerOutput(aiForm).includes('连接成功'));
    submit(aiForm);
    await eventually('key_only_chat_default', () => isDefault(source('chat','kimi')) && providerOutput(aiForm) === '已保存');
    tab('tts');
    source('tts','international').click();
    assert('international_endpoint_preset', tts.ttsBaseURL.value === 'https://api.minimax.io/v1' && !ttsForm.querySelector('[data-sync-pair]').hidden && tts.syncPair.checked === false);
    source('tts','minimax').click();
    editSetting(tts.ttsKey, 'fixture-speech');
    submit(ttsForm);
    await eventually('key_only_speech_default', async () => {
      const {config} = await callNative('providerStatus');
      return isDefault(source('tts','minimax')) && config.ttsModel === 'speech-2.8-hd' &&
        config.voice === 'Japanese_KindLady' && config.englishAiVoice === 'English_Graceful_Lady' &&
        config.model === 'kimi-k3.1-pro' &&
        providerOutput(ttsForm) === '已保存' && !ttsForm.querySelector('details').open;
    });
    ttsForm.querySelector('summary').click();
    editSetting(tts.ttsBaseURL, '');
    tab('chat');
    aiForm.querySelector('summary').click();
    editSetting(ai.model, 'qa-tutor');
    submit(aiForm);
    await eventually('chat_saves_without_speech', async () => (await callNative('providerStatus')).config.model === 'qa-tutor' &&
      providerOutput(aiForm) === '已保存' && tts.ttsBaseURL.value === '' && tts.engine.value === 'ai');
    editSetting(ai.model, '');
    tab('tts');
    editSetting(tts.ttsBaseURL, 'https://api.minimaxi.com/v1');
    editSetting(tts.voice, 'fixture-ja');
    editSetting(tts.englishAiVoice, 'fixture-en');
    editSetting(tts.rate, '1.15');
    for (const id of ['#pref-tts-preview', '#pref-tts-preview-en']) {
      $(id).click();
      await eventually(id + '_ready', () => providerOutput(ttsForm) === '试听已就绪');
    }
    submit(ttsForm);
    await eventually('speech_saves_without_chat', async () => {
      const {config} = await callNative('providerStatus');
      return config.rate === 1.15 && config.model === 'qa-tutor' && ai.model.value === '' &&
        config.voice === 'fixture-ja' && config.englishAiVoice === 'fixture-en' && providerOutput(ttsForm) === '已保存';
    });
    key('3', { metaKey: true });
    await eventually('reader_uses_settings_size', () => app.activeTab === 'reader' &&
      $('#reader-paper')?.style.getPropertyValue('--reader-fs') === '21px');
    $('#toolbar-actions .reader-type summary').click();
    assert('reader_type_menu_exposes_font_controls', ['dec','inc','style'].every(id => visible($('#btn-font-' + id))));
    $('#btn-font-inc').click();
    await eventually('reader_control_persists_size', async () => (await callNative('bootstrap')).settings.readerFontSize === '23');
    app.toggleShortcuts(true);
    window.dispatchEvent(new CustomEvent('kotoba-open-settings'));
    await eventually('native_settings_dismisses_shortcuts', () => !rect($('#shortcuts-modal')).width &&
      app.activeTab === 'settings' && $('#pref-readerFontSize')?.value === '23');

    const themeSelect = $('#pref-theme');
    key('l', {metaKey: true, shiftKey: true});
    await eventually('keyboard_theme_syncs_preferences', () => themeSelect.value === 'paper' && document.documentElement.dataset.theme === 'paper');
    key('l', {metaKey: true, shiftKey: true});
    await eventually('keyboard_theme_syncs_back', () => themeSelect.value === 'dark');
    assert('settings_offers_all_three_themes', [...themeSelect.options].map(option => option.value).join(',') === 'dark,paper,rim');
    await eventually('rim_badge_art_loaded', () => $('#pref-plan img[src="assets/rim-listen.png"]')?.naturalWidth > 0);
    const rimBadge = $('.pref-rim-badge');
    assert('rim_is_opt_in', themeSelect.value === 'dark' && rimBadge.getAttribute('aria-pressed') === 'false');
    rimBadge.click();
    await eventually('badge_selects_rim', () => themeSelect.value === 'rim' && rimBadge.getAttribute('aria-pressed') === 'true');
    assert('rim_theme_crossfades', document.documentElement.classList.contains('theme-transitioning'));
    editSetting(themeSelect, 'paper');
    await eventually('settings_can_leave_rim', async () => document.documentElement.dataset.theme === 'paper' &&
      rimBadge.getAttribute('aria-pressed') === 'false' && (await callNative('bootstrap')).settings.theme === 'paper');
    editSetting(themeSelect, 'rim');
    await eventually('rim_preference_persisted', async () => document.documentElement.dataset.theme === 'rim' &&
      (await callNative('bootstrap')).settings.theme === 'rim');
    await app.bootstrapData();
    assert('bootstrap_restores_rim_selection', document.documentElement.dataset.theme === 'rim' && $('#pref-theme').value === 'rim');
    await app.switchTab('study');
    app.views.study.reveal();
    async function checkThemeRow(theme) {
      key('k', {metaKey:true});
      await eventually(theme + '_selected_command_contrast', () => meetsRowContrast($('.palette-item.active'), $('.palette-item.active span')));
      key('k', {metaKey:true});
    }
    await checkThemeRow('rim');
    await snapshot('study-rim.png');
    $('#btn-theme-toggle').click();
    await eventually('sidebar_returns_rim_to_dark', async () => document.documentElement.dataset.theme === 'dark' &&
      (await callNative('bootstrap')).settings.theme === 'dark');
    key('l', { metaKey: true, shiftKey: true });
    await eventually('study_light_appearance', () => document.documentElement.dataset.theme === 'paper');
    await sleep(1200);
    await checkThemeRow('paper');
    await snapshot('study-light.png');
    await app.toggleTheme();
    assert('light_returns_to_dark', document.documentElement.dataset.theme === 'dark' &&
      (await callNative('bootstrap')).settings.theme === 'dark');

    key('k', { metaKey: true });
    assert('palette_opens_with_keyboard', app.palette.isOpen);
    $('#palette-input').value = '手掛';
    $('#palette-input').dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(160);
    assert('palette_found_card', app.palette.items.some((it) => it.type === 'card' && it.card.word === '手掛かり'));
    const resultRow = $('.palette-item.active');
    key('ArrowDown', {}, $('#palette-input'));
    assert('spotlight_preserves_result_nodes', resultRow.isConnected);
    key('ArrowUp', {}, $('#palette-input'));
    assert('spotlight_active_and_inert', $('#app').inert && meetsRowContrast($('.palette-item.active'), $('.palette-item.active .tag-deck')));
    assert('palette_allows_phrase_spaces', key(' ', {}, $('#palette-input')));
    assert('palette_uses_deck_title', $('.palette-item.active .tag-deck').textContent ===
      app.state.decks.find(d => d.id === app.palette.items[app.palette.selectedIndex].card.deckId)?.title);
    await snapshot('palette.png');
    key('1', {metaKey:true}, $('#palette-input'));
    assert('palette_tab_shortcut_dismisses_first', !app.palette.isOpen && !$('#app').inert && app.activeTab === 'study');

    // A separate fixture deck exercises a full exam without changing the two-item screenshot.
    const fullExam = [
      ['雨', 'あめ'], ['窓', 'まど'], ['春', 'はる'], ['空', 'そら'], ['風', 'かぜ'],
      ['本', 'ほん'], ['紙', 'かみ'], ['山', 'やま'], ['花', 'はな'], ['森', 'もり'],
    ].map(([word, reading], i) => ({ id: `qa-full-${i}`, deckId: 'qa-ten', word, reading, freqOrder: i + 1 }));
    await callNative('qaSeed', { cards: fullExam });
    await callNative('saveSettings', { settings: { activeDeckId: 'qa-ten' } });
    await app.bootstrapData();
    await app.switchTab('dictation');
    $('[data-drill="mock"]').click();
    const answers = [...document.querySelectorAll('.mock-input')];
    assert('mock_full_ten_items', answers.length === 10);
    for (const [index, input] of answers.entries()) {
      input.value = app.views.dictation.mockItems[index].word;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    $('#mock-grade-btn').click();
    assert('mock_full_score', $('.mock-score-num')?.textContent.trim().match(/^100\s*\/\s*100$/) &&
      document.querySelectorAll('.mock-st-perfect').length === 10);
    await snapshot('mock-graded-ten.png');
    await callNative('qaSeed');
    await app.refreshSummary();
    await app.switchTab('study');
    await app.selectDeck('qa-en');
    const english = app.views.study.currentCard;
    assert('english_front', english.lang === 'en' && $('.flashcard .word-hero').textContent === 'ephemeral');
    app.views.study.reveal();
    assert('english_ipa', $('.flashcard .ipa')?.innerText === english.reading);
    assert('english_derivations', $('.flashcard .conj-head')?.innerText.includes('词形与派生') && $('.flashcard .conj-grid')?.innerText.includes('ephemerality'));
    assert('english_example_highlight', $('.flashcard mark')?.textContent === english.word);
    assert('english_has_no_japanese_phonetics', !$('.flashcard .mora-track, .flashcard .mora-count, .flashcard ruby') &&
      !$('.flashcard .back-phonetics').innerText.includes('拍'));
    await snapshot('english-study.png');
    await app.switchTab('dictation');
    $('[data-drill="word"]').click();
    assert('english_blind_queue_letters_and_phrase', $('#queue-list').textContent.includes('9 字母') &&
      $('#queue-list').textContent.includes('2 词 · 8 字母') && !/ephemeral|take part|拍/.test($('#queue-list').textContent));
    const meaningToggle = $('#dict-always-meaning');
    meaningToggle.click();
    await eventually('english_immediate_meaning_persisted', async () => (await callNative('bootstrap')).settings.dictationAlwaysMeaning === 'true' &&
      !!$('#pane-dictation .hint-meaning') && app.views.dictation.hintLevel === 0);
    meaningToggle.click();
    key('h',{altKey:true});
    assert('english_skeleton_hint', $('.hint-skeleton')?.innerText.includes('e _') && $('.hint-skeleton').innerText.endsWith('l'));
    await snapshot('english-dictation.png');
    $('#dict-input').value = ' EpHeMeRaL ';
    await app.views.dictation.submitAnswer();
    assert('english_case_grading', app.views.dictation.checked.status === 'perfect');
    $('[data-drill="conjugation"]').click();
    const dict = app.views.dictation;
    while (dict.currentCard && dict.currentCard.word !== 'begin' && dict.index < dict.items.length - 1) dict.nextCard();
    dict.conjIndex = dict.getCardConjugations(dict.currentCard).findIndex(f => f.label === '过去分词');
    dict.render();
    assert('english_participle_prompt', $('.conj-target-label')?.innerText.includes('过去分词') && $('.conj-base-word')?.innerText === 'begin');
    $('#dict-input').value='BEGUN';
    await dict.submitAnswer();
    assert('english_irregular_form_graded', dict.checked.status === 'perfect');
    $('[data-drill="mock"]').click();
    for (const [i,input] of [...document.querySelectorAll('.mock-input')].entries()) {
      const word = dict.mockItems[i].word;
      input.value=word === 'color' ? 'Colour' : word.toUpperCase();
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    $('#mock-grade-btn').click();
    assert('english_mock_variant_and_score', dict.mockResults.length === 10 && dict.mockResults.some(r=>r.typed === 'Colour' && r.status === 'perfect') && dict.mockResults.every(r=>r.status==='perfect'));
    assert('english_phrase_normalization',dict.evaluateInput('  TAKE   part ',{word:'take part',lang:'en'}).status === 'perfect');
    await snapshot('english-mock.png');

    $('#open-importer').click();
    $('#import-lang').value='en'; $('#import-lang').dispatchEvent(new Event('change'));
    $('#material').value='ephemeral, begin, color, observe'; $('#material').dispatchEvent(new Event('input'));
    $('#extract').click();
    await eventually('ai_import_preview_rows',()=>$('#import-preview tbody')?.rows.length === 4);
    $('#deck-name').value='English field notes'; $('#deck-name').dispatchEvent(new Event('input'));
    const edit=$('#import-preview input[data-field=meaning]');
    edit.value='转瞬即逝的'; edit.dispatchEvent(new Event('input',{bubbles:true}));
    $('#import-preview tbody tr:last-child input[type=checkbox]').click();
    assert('ai_preview_edit_and_selection',$('#commit-import').textContent.includes('3'));
    await snapshot('import-preview.png');
    $('#commit-import').click();
    await eventually('ai_preview_confirmed',()=>!!$('#start-study'));
    $('#start-study').click();
    await eventually('ai_import_deck_in_sidebar',()=>app.views.study.currentCard?.meaning === '转瞬即逝的' || (app.state.decks.some(d=>d.title==='English field notes' && d.total===3) && !$('#import-center[open]')));
    const imported=app.state.decks.find(d=>d.title==='English field notes');
    const search=await callNative('searchCards',{deckId:imported.id,query:'转瞬即逝的'});
    assert('ai_edited_row_persisted',search.total === 1 && imported.total === 3);

    // Submit an actual synthetic page through native Vision and ImageIO.
    const canvas=document.createElement('canvas');
    canvas.width=1080; canvas.height=260;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,1080,260);ctx.fillStyle='black';ctx.font='52px Georgia';
    ctx.fillText('begin   observe   ephemeral',40,120);
    const bytes=canvas.toDataURL('image/png').split(',')[1];
    const material={name:'page.png',bytes};
    const ocr=(await callNative('readDeckFile',{...material,vision:false})).files[0];
    assert('offline_photo_ocr_recognizes_source',ocr.pages.join(' ').toLowerCase().includes('ephemeral'));
    const photo=(await callNative('readDeckFile',{...material,vision:true})).files[0];
    assert('multimodal_photo_compressed',photo.image.startsWith('data:image/jpeg;base64,'));
    const imageCards=await callNative('extractBatch',{id:'qa-photo',text:'',images:[photo.image],lang:'en'});
    assert('multimodal_photo_to_canonical_ipa',imageCards.cards.some(c=>c.lang==='en' && c.reading.includes('/') && c.furigana===''));

    $('#open-importer').click();
    $('#tab-file').click();
    const transfer=new DataTransfer();
    transfer.items.add(new File(['meaning,word,reading\r\n开始,begin,/bɪˈɡɪn/\r\n参加,take part,/teɪk pɑːrt/'],'Mapped.csv',{type:'text/csv'}));
    transfer.items.add(new File(['unused'], 'Second.csv', {type:'text/csv'}));
    $('#import-center[open] .deck-content').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    await eventually('csv_drop_column_preview',()=>!!$('#map-preview'));
    assert('multiple_structured_files_name_first', $('#import-center .deck-status').textContent.includes('Mapped.csv'));
    assert('csv_header_fields_mapped', $('[data-col="0"]').value === 'meaning' && $('[data-col="1"]').value === 'word');
    $('#map-preview').click();
    await eventually('csv_mapped_words_ready',()=>$('#import-preview tbody')?.rows.length===2 && $('#import-preview [data-field=word]').value === 'begin');
    $('#import-center').close();

    await app.switchTab('study');
    await app.selectDeck(imported.id);
    app.views.study.reveal();
    await app.views.study.rate(2);
    $('#finish-round').click();
    await eventually('desktop_round_archived',()=>!!$('dialog[open].session-sheet #retry-missed'));
    assert('desktop_archive_destination_label', $('#record-home').textContent === '前往词书架');
    $('#record-home').click();
    await eventually('desktop_recent_archive',()=>app.activeTab==='bookshelf' && !!$('#open-bookshelf[aria-current=page]'));
    await eventually('desktop_bookshelf_summary', () => visible($('#pane-bookshelf [data-open]')) && !$('#pane-bookshelf .mastery-track'));
    await snapshot('bookshelf.png');
    $('#pane-bookshelf [data-open]').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    $('#pane-bookshelf [data-open]').click();
    await eventually('desktop_bookshelf_mastery', () => visible($('.detail-head .mastery-track')) && visible($('.detail-head .mastery-legend')));
    const cover = rect($('.detail-head .book-cover'));
    assert('deck_detail_square_art', cover?.width >= 100 && Math.abs(cover.width - cover.height) <= 1);
    await snapshot('deck-detail.png');
    $('#detail-menu').click();
    const deckMenu = $('dialog.deck-options-sheet[open]');
    assert('deck_options_fit_compact_menu', visible(deckMenu) && rect(deckMenu).width <= 300 && deckMenu.querySelectorAll('[data-op]').length === 6);
    await snapshot('deck-menu.png');
    deckMenu.close();
    const {sessions} = await callNative('listStudySessions',{deckId:imported.id});
    assert('desktop_saved_word_snapshot',sessions.length===1 && sessions[0].items[0].status==='miss');
    await app.selectDeck('qa-en');
    await app.switchTab('dictation',{resumeLatest:true});
    $('[data-drill="word"]').click();
    assert('desktop_restores_graded_word',dict.checked?.typed==='EpHeMeRaL' && !!$('#pane-dictation .resume-line'));
    const exams = await callNative('listStudySessions',{deckId:'qa-en'});
    assert('desktop_saved_mock_scorecard',exams.sessions.some(s=>s.kind==='mock' && s.score===100 && s.items.length===10));

    // Use an isolated deck so requeue/undo/quit checks leave the original screenshot fixtures alone.
    await callNative('qaSeed',{cards:[
      {id:'p1-a',deckId:'p1',word:'alpha',lang:'en',freqOrder:1},
      {id:'p1-b',deckId:'p1',word:'beta',lang:'en',freqOrder:2},
    ]});
    await app.switchTab('study');
    await app.selectDeck('p1');
    const study = app.views.study;
    const grade = async rating => { study.reveal(); await study.rate(rating); };
    const firstGrade = grade(1);
    await app.selectDeck('qa-en');
    await firstGrade;
    assert('rating_blocks_sidebar_deck_change', app.state.settings.activeDeckId === 'p1' &&
      (await callNative('bootstrap')).settings.activeDeckId === 'p1');
    assert('again_requeues_updated_card', study.queue.map(c => c.id).join() === 'p1-b,p1-a' &&
      study.queue[1].reps === 1 && study.roundPosition === 2);
    const beforeRepeat = [study.roundId, study.currentCard.id, study.roundItems.length];
    key('1', {metaKey:true});
    $('.nav-tab[data-tab=study]').click();
    assert('same_tab_preserves_partial_round', beforeRepeat.join() ===
      [study.roundId, study.currentCard?.id, study.roundItems.length].join() &&
      !(await callNative('listStudySessions',{deckId:'p1'})).sessions.length);
    await grade(3);
    await grade(1);
    const p1Round = study.roundId;
    assert('last_again_keeps_round_open', study.currentCard?.id === 'p1-a' && study.currentCard.reps === 2 &&
      !study.saved && study.roundTotal === 2 && study.roundPosition === 2 &&
      !(await callNative('listStudySessions',{deckId:'p1'})).sessions.length);
    await grade(3);
    assert('retest_archives_one_final_result_per_word', study.saved?.id === p1Round && study.saved.totalCount === 2 &&
      study.saved.correctCount === 2 && new Set(study.saved.items.map(i => i.cardId)).size === 2);
    $('dialog.session-sheet[open]').close();
    assert('finished_queue_falls_back_to_toolbar', visible(queueToggle) && !$('#dock-queue-btn'));
    queueToggle.click();
    assert('finished_queue_toolbar_opens', !queue.inert);
    key('.', {metaKey:true});
    assert('finished_queue_shortcut_closes', queue.inert);
    await callNative('rateCard',{cardId:english.id, rating:3});
    await study.undo();
    assert('archived_undo_reopens_matching_scope', study.currentCard?.id === 'p1-a' && study.currentCard.reps === 2 &&
      study.roundItems.find(i=>i.cardId==='p1-a')?.status === 'miss' && !(await callNative('listStudySessions',{deckId:'p1'})).sessions.length);
    study.reveal();
    const inFlight = study.rate(1);
    await Promise.all([inFlight,app.flushBeforeQuit(),app.flushBeforeQuit()]);
    const partial = (await callNative('listStudySessions',{deckId:'p1'})).sessions;
    assert('quit_flush_archives_pending_grade_once', partial.length === 1 && partial[0].id === p1Round &&
      partial[0].totalCount === 2 && partial[0].correctCount === 1);

    await callNative('saveDictationProgress',{deckId:'p1',drillType:'word',roundId:'resume-p1',order:['p1-a','p1-b'],currentIndex:0});
    await callNative('updateCardMeta',{cardId:'p1-a',suspended:true});
    await app.switchTab('dictation',{resumeLatest:true});
    assert('resume_excludes_suspended_saved_id', dict.items.map(c=>c.id).join() === 'p1-b');
    const draft = $('#dict-input');
    draft.value = 'be';
    draft.dispatchEvent(new Event('input',{bubbles:true}));
    await app.flushBeforeQuit();
    const resumed = (await callNative('getDictationProgress',{deckId:'p1',drillType:'word'})).progress;
    assert('quit_flush_writes_dictation_draft', resumed.draft === 'be' && resumed.order.join() === 'p1-b');
    await callNative('updateCardMeta',{cardId:'p1-a',suspended:false});
    // The fixture changed directly through native RPC. Explicitly reload its queue.
    await app.switchTab('dictation', null, {reload:true});
    $('[data-drill="mock"]').click();
    const focusInput = document.querySelectorAll('.mock-input')[1];
    focusInput.focus();
    const focused = dict.mockItems[1];
    // Seed a conversation so opening the drawer only loads the chosen context.
    await callNative('saveChat',{chatId:'card:'+focused.id,messages:[{role:'user',content:'已有提问'}]});
    $('#dict-toolbar-ai').click();
    await eventually('mock_toolbar_uses_focused_word', () => app.aiDrawer.chatId === 'card:'+focused.id &&
      app.aiDrawer.messages.some(m => m.content === '已有提问'));
    const replying = app.aiDrawer.ask({question:'QA 忙碌时保留此条'});
    assert('ai_clear_disabled_during_reply', $('#ai-clear-btn').disabled);
    $('#ai-clear-btn').click();
    await app.aiDrawer.clearHistory();
    await replying;
    const chat = (await callNative('getChat',{chatId:'card:'+focused.id})).messages;
    assert('busy_clear_preserves_chat_on_disk', !$('#ai-clear-btn').disabled && chat.some(m=>m.content==='已有提问'));
    app.aiDrawer.close();

    await app.switchTab('lexicon');
    const lex = app.views.lexicon;
    lex.query = ''; lex.deckFilter = 'p1'; await lex.loadAndSelect();
    $('#lex-edit-btn').click();
    $('#ed-note').value = '未提交的助记';
    lex.query = 'p1-no-such-word'; await lex.search();
    assert('lex_edit_zero_matches_keeps_draft', !lex.total && lex.editing && $('#ed-note')?.value === '未提交的助记');
    $('#lex-cancel-edit').click();
    lex.newWord(); $('#ed-word').value = 'new draft';
    await lex.search();
    assert('lex_new_zero_matches_keeps_draft', lex.creatingNew && $('#ed-word')?.value === 'new draft');
    $('#lex-cancel-edit').click();

    const {cards:large} = await callNative('qaSeed', {cards:Array.from({length:245}, (_, i) => ({
      id:'p3-' + i, deckId:'p3', lang:'en', word:i === 244 ? 'needle' : 'row-' + i,
      meaning:'needle ' + i, freqOrder:i,
      examples:[{kanji:'old sentence',meaning:'旧',audio:'recording.wav'}],
    }))});
    await app.refreshSummary();
    lex.query = ''; lex.deckFilter = 'p3'; await lex.loadAndSelect();
    assert('lex_first_page_size', lex.cards.length === 120 && $('#lex-load-more').textContent.includes('120 / 共 245'));
    $('#lex-load-more').click();
    await eventually('lex_appends_page', () => lex.cards.length === 240 && $('.lex-row.active').dataset.cid === 'p3-0');
    await app.switchTab('lexicon',large[244]);
    assert('lex_deep_link_matches_inspector', $('.lex-row.active')?.dataset.cid === 'p3-244' &&
      $('#lex-inspector .meaning-banner')?.textContent === 'needle 244' && !$('#lex-load-more'));
    $('#lex-edit-btn').click();
    $('#ed-ex-zh').value = '新译';
    $('#ed-save-btn').click();
    await eventually('translated_example_keeps_audio', () => !!$('#lex-edit-btn') &&
      lex.selectedCard?.examples[0]?.meaning === '新译' && lex.selectedCard.examples[0].audio === 'recording.wav');
    $('#lex-edit-btn').click(); $('#ed-ex-jp').value = 'new sentence'; $('#ed-save-btn').click();
    await eventually('edited_sentence_drops_audio', async () => {
      const card = (await callNative('searchCards',{cardIds:['p3-244']})).cards[0];
      return !lex.editing && card.examples[0].kanji === 'new sentence' && !card.examples[0].audio && !card.examples[0].audioUrl;
    });
    await app.switchTab('bookshelf');
    const shelfPane = $('#pane-bookshelf');
    const shelfTrigger = $('[data-open="p3"]');
    shelfTrigger.scrollIntoView({block:'nearest'});
    const shelfOffset = shelfPane.scrollTop;
    shelfTrigger.click();
    await eventually('deck_detail_opens', () => !!$('#shelf-listen') && app.shelf.detailId === 'p3');
    const pendingListen = app.shelf.listen(app.shelf.deck);
    await app.shelf.back();
    await pendingListen;
    assert('bookshelf_back_restores_scroll_and_focus', shelfPane.scrollTop === shelfOffset &&
      document.activeElement === $('[data-open="p3"]') && !$('#kotoba-listen-dialog'));
    for (const scope of ['all','starred','mistakes-today','qa-en']) {
      await app.setBook(scope);
      await app.shelf.patch('p3', {pinned:scope === 'starred'});
      assert('shelf_patch_preserves_' + scope, app.state.settings.activeDeckId === scope &&
        (await callNative('bootstrap')).settings.activeDeckId === scope);
    }
    const allBefore = app.deckTotals.all;
    await app.shelf.patch('p3', {archived:true});
    assert('sidebar_all_omits_archived', app.deckTotals.all === allBefore - 245 &&
      (await callNative('searchCards',{deckId:'all'})).total === app.deckTotals.all);
    await app.shelf.patch('p3', {archived:false});
    $('[data-menu="p3"]').click(); $('[data-op=active]').click();
    await eventually('shelf_active_opens_study', () => app.activeTab === 'study' &&
      app.views.study.roundDeck === 'p3' && !!$('.nav-tab[data-tab=study][aria-current=page]'));
    await app.switchTab('bookshelf');
    await app.setBook('starred');
    $('[data-menu="p3"]').click(); $('[data-op=delete]').click(); $('#delete-confirm').click();
    await eventually('shelf_delete_preserves_virtual_scope', () => !$('[data-menu="p3"]') &&
      !document.querySelector('dialog.deck-sheet[open]') && app.state.settings.activeDeckId === 'starred');
    const tempBook = (await callNative('importText',{title:'QA 移除确认',text:'# 第一章\n书架删除回归测试\n## 第二章\n' + '阅读段落。\n'.repeat(180)})).book;
    assert('pasted_headings_reach_reader', tempBook.chapters.map(c=>c.title).join() === '第一章,第二章');
    await callNative('saveChat',{chatId:'book:'+tempBook.id,messages:[{role:'user',content:'伴读'}]});
    await callNative('saveCard',{card:{id:'p1-b',word:'beta',origin:{bookId:tempBook.id}}});
    await app.switchTab('reader');
    const reader = app.views.reader;
    await reader.openBook(tempBook.id); await reader.setChapter(1);
    assert('multi_chapter_toolbar', visible($('#btn-prev-ch')) && visible($('#reader-ch-select')) && visible($('#btn-next-ch')));
    const paper = $('#reader-paper');
    paper.scrollTop = 120; paper.dispatchEvent(new Event('scroll'));
    await app.flushBeforeQuit();
    const quitBook = (await callNative('getBook',{bookId:tempBook.id})).book;
    assert('quit_flush_writes_reading_position', quitBook.readingChapter === 1 && quitBook.readingScroll === 120);
    paper.dispatchEvent(new Event('scroll'));
    const nextBook = reader.books.find(b=>b.id!==tempBook.id);
    await reader.openBook(nextBook.id); await sleep(300);
    const oldBook = (await callNative('getBook',{bookId:tempBook.id})).book;
    assert('scroll_saved_to_original_book', oldBook.readingChapter === 1 && oldBook.readingScroll === 120 &&
      (await callNative('getBook',{bookId:nextBook.id})).book.readingScroll === nextBook.readingScroll);
    if ($('.reader-shelf').inert) $('#btn-toggle-shelf').click();
    function openPaste() {
      $('.reader-add summary').click();
      assert('reader_import_menu_all_options', ['import-file','paste-text','ocr-clip','import-folder'].every(id => visible($('#btn-' + id))));
      $('#btn-paste-text').click();
      return $('#paste-text-modal');
    }
    const firstPaste = openPaste();
    key('Escape',{},$('#paste-body-input'));
    assert('paste_escape_immediately_inert', firstPaste.inert);
    await eventually('escape_closes_paste_from_textarea', () => !$('#paste-text-modal'));
    const secondPaste = openPaste();
    $('#paste-title-input').click();
    assert('paste_card_click_keeps_open', !!$('#paste-text-modal'));
    $('#paste-text-modal').click();
    assert('paste_backdrop_immediately_inert', secondPaste.inert);
    await eventually('backdrop_closes_paste', () => !$('#paste-text-modal'));
    const deleteButton = () => $(`.shelf-del-btn[data-del-book="${tempBook.id}"]`);
    deleteButton().click();
    const confirm = () => $('dialog.deck-sheet[open]');
    assert('reader_delete_explains_effect', confirm()?.textContent.includes('伴读聊天记录') && confirm()?.textContent.includes('生词会保留'));
    confirm().querySelector('[data-cancel]').click();
    assert('reader_cancel_keeps_book', (await callNative('getBook',{bookId:tempBook.id})).book.id === tempBook.id);
    deleteButton().click(); confirm().querySelector('[data-confirm]').click();
    await eventually('reader_confirm_removes_only_book_and_chat', async () => !deleteButton() &&
      !(await callNative('getChat',{chatId:'book:'+tempBook.id})).messages.length &&
      (await callNative('searchCards',{cardIds:['p1-b']})).cards[0].origins.some(o=>o.bookId===tempBook.id));
    await app.switchTab('settings');
    $('#btn-restore-backup').click();
    assert('restore_requires_overwrite_confirmation', confirm()?.textContent.includes('覆盖当前词库与学习记录') &&
      confirm()?.textContent.includes('还原前快照'));
    confirm().querySelector('[data-cancel]').click();
    assert('cancel_restore_preserves_library', (await callNative('listStudySessions',{deckId:'p1'})).sessions.length === 1);
    $('#pref-guide [data-guide-action=dictation]').click();
    await eventually('usage_guide_opens_dictation', () => app.activeTab === 'dictation');
    await callNative('saveSettings', { settings: { activeDeckId: 'qa-ja' } });
    await callNative('qaReport', { ok: checks.every(check => check.ok), failed:checks.filter(check=>!check.ok).length, checks, captures });
  } catch (err) {
    await callNative('qaReport', { ok: false, error: String(err?.stack || err), checks, captures });
  }
})();
