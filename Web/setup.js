// Provider configuration and playback shared by onboarding, Preferences and the study views.
import { iosShell, windowsShell, audioURL, rpc, showToast } from './bridge.js';

export const presets = {
  deepseek: ['DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat'],
  openai: ['OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini'],
  gemini: ['Google Gemini（OpenAI 兼容）', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash'],
  router: ['OpenRouter', 'https://openrouter.ai/api/v1', 'openai/gpt-4o-mini'],
  ollama: ['本地 Ollama', 'http://127.0.0.1:11434/v1', 'qwen2.5:7b'],
  custom: ['自定义 OpenAI 兼容端点', '', ''],
};
export const speechDefaults = {
  openai: ['https://api.openai.com/v1', 'tts-1', 'alloy'],
  minimax: ['https://api.minimaxi.com/v1', 'speech-2.8-hd', 'Japanese_KindLady'],
  voicevox: ['http://127.0.0.1:50021', '', '3'],
};
const player = new Audio();
if (iosShell && navigator.audioSession) navigator.audioSession.type = 'playback';
let sequence = 0;
let sheet;
let opening;
const sample = 'こんにちは、今日も一緒に日本語を勉強しましょう';

let cancelFile;

function stop() {
  sequence += 1;
  cancelFile?.();
  player.pause();
  player.removeAttribute('src');
  player.load();
  return rpc('providerStop').catch(() => {});
}

function playFile(url, waitEnded) {
  if (!url) return Promise.resolve(false);
  return new Promise(resolve => {
    function finish(ok) {
      player.removeEventListener('ended', ended);
      player.removeEventListener('error', failed);
      if (cancelFile === failed) cancelFile = undefined;
      resolve(ok);
    }
    const ended = () => finish(true);
    const failed = () => finish(false);
    cancelFile = failed;
    player.addEventListener('error', failed, { once: true });
    if (waitEnded) player.addEventListener('ended', ended, { once: true });
    player.src = audioURL(url);
    player.play().then(() => { if (!waitEnded) finish(true); }, failed);
  });
}

const speechText = item => (item.word || item.kanji || item.reading || '').replace(/<[^>]+>/g, '');

async function playItems(items, preview) {
  if (!items.length) return false;
  const stopped = stop();
  const token = sequence;
  let spoken = false;
  for (const [i, item] of items.entries()) {
    const waitEnded = i < items.length - 1;
    if (!spoken && await playFile(item.audioUrl, waitEnded)) {
      if (sequence !== token) return false;
      continue;
    }
    await stopped;
    if (sequence !== token) return false;
    const method = preview ? 'providerPreview' : 'tts';
    const args = preview || { text: speechText(item), lang: item.lang || 'auto' };
    // Native speech acknowledges enqueue, not completion. Keep subsequent items on
    // the same synthesizer, even when a later example also has a recording.
    if (spoken) Object.assign(args, { queue: true, systemOnly: true });
    else if (i > 0) args.queue = true;
    try {
      // Windows SAPI has no enqueue/completion RPC. Prefer a playable file,
      // then speak the remaining same-language text in a single utterance.
      const windowsSequence = windowsShell && waitEnded;
      let res;
      if (windowsSequence) {
        res = await rpc(method, { ...args, cacheOnly: true }).catch(() => ({}));
      } else {
        res = await rpc(method, args);
      }
      if (sequence !== token || res.cancelled) return false;
      if (res.notice) showToast(res.notice, 'info', 3600);
      spoken = Boolean(res.spoken);
      if (spoken || await playFile(res.audioUrl, waitEnded)) {
        if (sequence !== token) return false;
        continue;
      }
      if (sequence !== token) return false;
      const fallback = { ...args, systemOnly: true };
      if (windowsSequence) fallback.text = items.slice(i).map(speechText).join(item.lang === 'en' ? '. ' : '。');
      const result = await rpc(method, fallback);
      if (sequence !== token || !result.spoken) return false;
      if (windowsSequence) return true;
      spoken = true;
      showToast('音频无法播放，已切换到系统语音。', 'info');
    } catch (err) {
      if (sequence !== token) return false;
      if (preview) throw err;
      showToast(err.message || String(err), 'warn');
      return false;
    }
  }
  return token === sequence;
}

function play(item, options = {}) {
  return playItems(item ? [item] : [], options.preview);
}

export function playSequence(items) {
  return playItems(items.filter(Boolean));
}

export function providerFields(section, prefix) {
  if (section === 'chat') return `<p class="setup-section-note">用于词义解析、AI 伴读与照片/文章智能制卡；与下方「语音朗读（TTS）」密钥完全独立。</p>
        <label>模型提供商<select name="preset"></select></label>
        <label>模型 Base URL<input name="baseURL" spellcheck="false" required></label>
        <label>模型名称<input name="model" spellcheck="false" required></label>
        <label>AI 模型 API Key<input name="chatKey" type="password" autocomplete="new-password" spellcheck="false"></label>
        <label class="setup-clear" hidden><input name="clearChatKey" type="checkbox">移除已存的 AI 密钥</label>
        <label>AI 导师人设<textarea name="persona" rows="2" maxlength="10000"></textarea></label>
        <button type="button" id="${prefix}-test" class="btn btn-secondary">测试连接</button>`;
  return `<p class="setup-section-note">用于单词和例句朗读；AI 高质量语音支持单独填写 TTS 密钥与音色 ID，不影响 AI 导师配置。</p>
        <fieldset class="setup-options"><legend>选择朗读引擎</legend>
          <label><input type="radio" name="engine" value="system"><span>本机免费系统语音<small>离线即用</small></span></label>
          <label><input type="radio" name="engine" value="ai"><span>AI 高质量语音 (TTS)<small>独立密钥 · 离线缓存</small></span></label>
        </fieldset>
        <div id="${prefix}-remote" hidden>
          <label>TTS 语音服务商<select name="backend"><option value="openai">OpenAI 兼容 TTS</option>
            <option value="minimax">MiniMax TTS（国内 / 国际）</option><option value="voicevox">本地 VOICEVOX</option></select></label>
          <label>TTS 语音 Base URL<input name="ttsBaseURL" spellcheck="false" required></label>
          <div id="${prefix}-minimax-endpoints" class="setup-endpoint-pills" hidden>
            <span>MiniMax 平台节点：</span>
            <button type="button" data-tts-url="https://api.minimaxi.com/v1">国内开放平台 (minimaxi.com)</button>
            <button type="button" data-tts-url="https://api.minimax.io/v1">国际站 (minimax.io)</button>
          </div>
          <div class="setup-pair">
            <label>语音模型<input name="ttsModel" spellcheck="false"></label>
            <label><span id="${prefix}-voice-label">音色 Voice ID</span><input name="voice" spellcheck="false"></label>
          </div>
          <p id="${prefix}-minimax-hint" class="setup-field-hint" hidden>可使用官方音色（如 <code>Japanese_KindLady</code>、<code>Japanese_CalmLady</code>、<code>female-shaonv</code>），也可填自己克隆的自定义 Voice ID。</p>
          <label>TTS 语音 API Key（独立于 AI 导师密钥）<input name="ttsKey" type="password" autocomplete="new-password" spellcheck="false"></label>
          <label class="setup-clear" hidden><input name="clearTtsKey" type="checkbox">移除已存的语音密钥</label>
        </div>
        <label><span id="${prefix}-system-label">本机日语音色</span><select name="systemVoice"></select></label>
        <label>英语口音<select name="englishLocale"><option value="en-US">美音 · US</option><option value="en-GB">英音 · UK</option></select></label>
        <label>英语音色<select name="englishVoice"></select></label>
        <label class="setup-rate">语速<output for="${prefix}-rate"></output>
          <input name="rate" id="${prefix}-rate" type="range" min=".6" max="1.3" step=".05"></label>
        <div class="setup-sample"><p lang="ja">${sample}</p>
          <button type="button" id="${prefix}-preview" class="btn btn-secondary">试听日语</button><button type="button" id="${prefix}-preview-en" class="btn btn-secondary">试听英语</button></div>`;
}

const template = `
  <div class="setup-head">
    <div><p id="setup-step"></p><h2 id="setup-title"></h2></div>
    <button type="button" id="setup-skip" class="btn btn-ghost"></button>
  </div>
  <form autocomplete="off">
    <div class="setup-body">
      <section id="setup-ai">
        ${providerFields('chat', 'setup')}
      </section>
      <section id="setup-speech" hidden>
        ${providerFields('tts', 'setup')}
      </section>
      <p id="setup-feedback" role="status" aria-live="polite"></p>
    </div>
    <div class="setup-foot">
      <button type="button" id="setup-back" class="btn btn-ghost" hidden>上一步</button>
      <button type="submit" id="setup-next" class="btn btn-primary">下一步</button>
      <button type="submit" id="setup-save" class="btn btn-primary" hidden>保存设置</button>
    </div>
  </form>`;

export function announceProviderStatus(status) {
  window.dispatchEvent(new CustomEvent('kotoba-providers-changed', { detail: status }));
  if (status.warning) showToast(status.warning, 'warn', 5000);
}

// Both the wizard and the standalone forms use the same endpoint-bound key mask.
export function bindProviderFields(form, section, prefix, status, voices, action, feedback) {
  const f = form.elements;
  const el = suffix => form.querySelector('#' + prefix + '-' + suffix);
  const chat = section === 'chat';
  const endpoint = chat ? f.baseURL : f.ttsBaseURL;
  const secret = chat ? f.chatKey : f.ttsKey;
  const clear = chat ? f.clearChatKey : f.clearTtsKey;
  const keys = chat ? ['baseURL', 'model', 'persona'] :
    ['engine', 'backend', 'ttsBaseURL', 'ttsModel', 'voice', 'systemVoice', 'englishLocale', 'rate'];

  function mask() {
    const config = status.config;
    const same = endpoint.value.trim() === config[endpoint.name] && (chat || f.backend.value === config.backend);
    const saved = same && status[secret.name + 'Mask'];
    let local = false;
    try { local = ['127.0.0.1', 'localhost'].includes(new URL(endpoint.value).hostname); } catch {}
    secret.placeholder = saved && !clear.checked ? saved + ' · 已保存' : local ? '本地服务可留空' : '输入你的 API Key';
    clear.parentElement.hidden = !saved || (!chat && f.backend.value === 'voicevox');
  }
  function discardKey() {
    secret.value = '';
    clear.checked = false;
    mask();
  }
  function options(select, locale, current, label) {
    select.replaceChildren(new Option('系统默认' + label, ''));
    for (const v of voices.filter(v => v.locale === locale)) select.add(new Option(v.name, v.id));
    if (current && ![...select.options].some(o => o.value === current)) {
      select.add(new Option('此前的' + label + '（当前不可用）', current));
    }
    select.value = current || '';
  }
  function updateSpeech() {
    const ai = f.engine.value === 'ai';
    const vox = f.backend.value === 'voicevox';
    const minimax = f.backend.value === 'minimax';
    el('remote').hidden = !ai;
    endpoint.required = ai;
    f.ttsModel.required = ai && !vox;
    f.voice.required = ai;
    f.voice.pattern = vox ? '[0-9]+' : '.*';
    f.voice.inputMode = vox ? 'numeric' : 'text';
    f.ttsModel.parentElement.hidden = vox;
    secret.parentElement.hidden = vox;
    el('minimax-endpoints').hidden = !minimax;
    el('minimax-hint').hidden = !minimax;
    for (const btn of el('minimax-endpoints').querySelectorAll('[data-tts-url]')) {
      btn.setAttribute('aria-pressed', String(endpoint.value.trim().replace(/\/+$/, '') === btn.dataset.ttsUrl));
    }
    el('voice-label').textContent = vox ? '说话人编号' : '音色 Voice ID';
    el('system-label').textContent = ai ? '回退时使用的日语音色' : '本机日语音色';
    f.rate.previousElementSibling.textContent = Number(f.rate.value).toFixed(2).replace(/0$/, '') + '×';
    mask();
  }
  function reset(next) {
    status = next;
    const config = next.config;
    if (!chat) options(f.systemVoice, 'ja-JP', config.systemVoice, '日语音色');
    for (const key of keys) f[key].value = config[key] ?? '';
    if (chat) f.preset.value = Object.keys(presets).find(k => presets[k][1] === config.baseURL) || 'custom';
    else {
      options(f.englishVoice, f.englishLocale.value, config.englishVoice, '英语音色');
      updateSpeech();
    }
    discardKey();
  }
  function fields() {
    if (chat) return { baseURL: endpoint.value.trim(), model: f.model.value.trim(), persona: f.persona.value.trim(),
      chatKey: secret.value.trim(), clearChatKey: clear.checked };
    const values = { engine: f.engine.value, rate: Number(f.rate.value), systemVoice: f.systemVoice.value,
      englishLocale: f.englishLocale.value, englishVoice: f.englishVoice.value };
    if (values.engine === 'ai') {
      for (const key of ['backend', 'ttsBaseURL', 'ttsModel', 'voice']) values[key] = f[key].value.trim();
      if (values.backend !== 'voicevox') Object.assign(values, { ttsKey: secret.value.trim(), clearTtsKey: clear.checked });
    }
    return values;
  }
  function valid() {
    if (chat) return endpoint.reportValidity() && f.model.reportValidity();
    return f.engine.value !== 'ai' || (endpoint.reportValidity() && f.ttsModel.reportValidity() && f.voice.reportValidity());
  }

  clear.onchange = () => { secret.value = ''; mask(); };
  secret.oninput = () => { clear.checked = false; mask(); };
  endpoint.oninput = () => { if (chat) f.preset.value = 'custom'; else updateSpeech(); discardKey(); feedback(); };
  if (!chat) {
    for (const btn of el('minimax-endpoints').querySelectorAll('[data-tts-url]')) {
      btn.onclick = () => {
        endpoint.value = btn.dataset.ttsUrl;
        discardKey();
        updateSpeech();
        feedback();
        form.dispatchEvent(new Event('input', { bubbles: true }));
      };
    }
  }
  if (chat) {
    for (const [id, [name]] of Object.entries(presets)) f.preset.add(new Option(name, id));
    f.preset.onchange = () => {
      [, endpoint.value, f.model.value] = presets[f.preset.value];
      discardKey();
      feedback();
    };
    el('test').onclick = () => {
      if (!valid()) return;
      action('正在测试连接…', async () => {
        const res = await rpc('providerTest', fields());
        feedback((res.mocked ? '模拟连接成功' : '连接成功') + ' · ' + res.latencyMs + ' ms');
      });
    };
  } else {
    f.englishLocale.onchange = () => options(f.englishVoice, f.englishLocale.value,
      f.englishLocale.value === status.config.englishLocale ? status.config.englishVoice : '', '英语音色');
    f.backend.onchange = () => {
      [endpoint.value, f.ttsModel.value, f.voice.value] = speechDefaults[f.backend.value];
      discardKey();
      updateSpeech();
      feedback();
    };
    for (const radio of f.engine) radio.onchange = updateSpeech;
    f.rate.oninput = updateSpeech;
    for (const [id, lang] of [['preview', 'ja'], ['preview-en', 'en']]) el(id).onclick = () => {
      if (!valid()) return;
      action('正在准备试听…', async () => {
        const ok = await play({ word: sample }, { preview: { ...fields(), lang } });
        feedback(ok ? '试听已就绪' : '试听已停止');
      });
    };
  }
  reset(status);
  function sync(next, editing) {
    const changed = [...keys, ...(chat ? [] : ['englishVoice'])].some(key => status.config[key] !== next.config[key]);
    if (changed && !editing) reset(next);
    else { status = next; mask(); }
  }
  return { fields, reset, sync, valid };
}

export function formAction(root, feedback) {
  return async (message, body) => {
    if (root.getAttribute('aria-busy') === 'true') return;
    root.setAttribute('aria-busy', 'true');
    const controls = [...root.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled')];
    controls.forEach(el => { el.disabled = true; });
    feedback(message);
    try { await body(); }
    catch (err) { feedback(err.message || String(err)); }
    finally {
      root.removeAttribute('aria-busy');
      controls.forEach(el => { el.disabled = false; });
    }
  };
}

function createSheet(status, voices) {
  const dialog = document.createElement('dialog');
  dialog.id = 'kotoba-setup';
  dialog.setAttribute('aria-labelledby', 'setup-title');
  dialog.innerHTML = template;
  const $ = selector => dialog.querySelector(selector);
  const form = $('form');
  const feedback = (text = '') => { $('#setup-feedback').textContent = text; };
  const action = formAction(dialog, feedback);
  const chat = bindProviderFields(form, 'chat', 'setup', status, voices, action, feedback);
  const speech = bindProviderFields(form, 'tts', 'setup', status, voices, action, feedback);
  let step;
  function changeStep(n) {
    step = n;
    $('#setup-step').textContent = `首次设置 · ${step} / 2`;
    $('#setup-title').textContent = n === 1 ? '配置 AI 导师' : '设置日英朗读';
    $('#setup-ai').hidden = n !== 1;
    $('#setup-speech').hidden = n !== 2;
    $('#setup-back').hidden = n !== 2;
    $('#setup-next').hidden = n !== 1;
    $('#setup-save').hidden = n !== 2;
    $('#setup-skip').textContent = '稍后配置，先体验示范词';
    $('.setup-body').scrollTop = 0;
    feedback();
  }
  function finish(result) {
    dialog.close();
    announceProviderStatus(result);
  }
  function dismiss() {
    if (dialog.getAttribute('aria-busy') === 'true') return;
    void action('正在保存…', async () => finish(await rpc('providerSkip')));
  }
  dialog.addEventListener('keydown', e => e.stopPropagation());
  form.noValidate = true;
  form.onsubmit = e => {
    e.preventDefault();
    if (step === 1) {
      if (!chat.valid()) return;
      changeStep(2);
      $('input[name="engine"]:checked')?.focus();
    } else if (speech.valid()) {
      void action('正在保存…', async () => finish(await rpc('providerSave', { ...chat.fields(), ...speech.fields() })));
    }
  };
  $('#setup-back').onclick = () => { stop(); changeStep(1); form.elements.preset.focus(); };
  $('#setup-skip').onclick = dismiss;
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  dialog.addEventListener('close', () => {
    stop();
    form.elements.chatKey.value = form.elements.ttsKey.value = '';
    dialog.remove();
    sheet = undefined;
  }, { once: true });
  changeStep(1);
  document.body.append(dialog);
  dialog.showModal();
  if (!iosShell) form.elements.preset.focus();
  return dialog;
}

async function open({ onboarding = false } = {}) {
  if (!onboarding) return window.dispatchEvent(new CustomEvent('kotoba-open-settings'));
  if (sheet?.open) return sheet;
  if (opening) return opening;
  opening = Promise.all([rpc('providerStatus'), rpc('providerVoices')])
    .then(([status, data]) => {
      if (status.setupComplete || status.chatReady) return;
      sheet = createSheet(status, data.voices || []);
      return sheet;
    })
    .catch(err => { showToast(err.message || String(err), 'warn'); })
    .finally(() => { opening = undefined; });
  return opening;
}

export const KotobaSetup = {
  open, play, playSequence, stop,
  maybeOpen(wasEmptyBeforeSeed, status) {
    if (wasEmptyBeforeSeed && !status?.setupComplete && !status?.chatReady) return open({ onboarding: true });
  },
};
window.KotobaSetup = KotobaSetup;
