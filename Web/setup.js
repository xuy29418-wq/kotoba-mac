// Provider configuration and playback shared by onboarding, Preferences and the study views.
import { iosShell, audioURL, rpc, showToast } from './bridge.js';

const presets = {
  deepseek: ['DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-chat'],
  openai: ['OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini'],
  gemini: ['Google Gemini（OpenAI 兼容）', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash'],
  router: ['OpenRouter', 'https://openrouter.ai/api/v1', 'openai/gpt-4o-mini'],
  ollama: ['本地 Ollama', 'http://127.0.0.1:11434/v1', 'qwen2.5:7b'],
  custom: ['自定义 OpenAI 兼容端点', '', ''],
};
const speechDefaults = {
  openai: ['https://api.openai.com/v1', 'tts-1', 'alloy'],
  minimax: ['https://api.minimax.io/v1', 'speech-2.8-hd', ''],
  voicevox: ['http://127.0.0.1:50021', '', '3'],
};
const player = new Audio();
if (iosShell && navigator.audioSession) navigator.audioSession.type = 'playback';
let sequence = 0;
let sheet;
let opening;
const sample = 'こんにちは、今日も一緒に日本語を勉強しましょう';

function stop() {
  sequence += 1;
  player.pause();
  player.removeAttribute('src');
  player.load();
  void rpc('providerStop').catch(() => {});
}

async function playFile(url) {
  if (!url) return false;
  try {
    player.src = audioURL(url);
    await player.play();
    return true;
  } catch { return false; }
}

async function play(item, options = {}) {
  if (!item) return false;
  stop();
  const token = sequence;
  if (item.audioUrl && await playFile(item.audioUrl)) return token === sequence;
  if (token !== sequence) return false;
  const text = item.word || item.kanji || item.reading;
  if (!text) return false;
  const preview = Boolean(options.preview);
  const method = preview ? 'providerPreview' : 'tts';
  const args = preview ? options.preview : { text: text.replace(/<[^>]+>/g, ''), lang:item.lang || 'auto' };
  try {
    const res = await rpc(method, args);
    if (token !== sequence || res?.cancelled) return false;
    if (res.notice) showToast(res.notice, 'info', 3600);
    if (res.spoken) return true;
    if (await playFile(res.audioUrl)) return token === sequence;
    if (token !== sequence) return false;
    const fallback = await rpc(method, { ...args, systemOnly: true });
    if (token !== sequence) return false;
    showToast('音频无法播放，已切换到系统语音。', 'info');
    return Boolean(fallback.spoken);
  } catch (error) {
    if (token !== sequence) return false;
    if (preview) throw error;
    showToast(error.message || String(error), 'warn');
    return false;
  }
}

const template = `
  <div class="setup-head">
    <div><p id="setup-step"></p><h2 id="setup-title"></h2></div>
    <button type="button" id="setup-skip" class="btn btn-ghost"></button>
  </div>
  <form autocomplete="off">
    <div class="setup-body">
      <section id="setup-ai">
        <label>服务预设<select name="preset"></select></label>
        <label>Base URL<input name="baseURL" spellcheck="false" required></label>
        <label>模型名称<input name="model" spellcheck="false" required></label>
        <label>API Key<input name="chatKey" type="password" autocomplete="new-password" spellcheck="false"></label>
        <label class="setup-clear" hidden><input name="clearChatKey" type="checkbox">移除已存的 AI 密钥</label>
        <label>AI 导师人设<textarea name="persona" rows="2" maxlength="10000"></textarea></label>
        <button type="button" id="setup-test" class="btn btn-secondary">测试连接</button>
      </section>
      <section id="setup-speech" hidden>
        <fieldset class="setup-options"><legend>选择朗读引擎</legend>
          <label><input type="radio" name="engine" value="system"><span>本机免费系统语音<small>离线即用</small></span></label>
          <label><input type="radio" name="engine" value="ai"><span>AI 高质量语音<small>生成后离线缓存</small></span></label>
        </fieldset>
        <div id="setup-remote" hidden>
          <label>语音服务<select name="backend"><option value="openai">OpenAI 兼容 TTS</option>
            <option value="minimax">MiniMax TTS</option><option value="voicevox">本地 VOICEVOX</option></select></label>
          <label>语音 Base URL<input name="ttsBaseURL" spellcheck="false" required></label>
          <div class="setup-pair">
            <label>语音模型<input name="ttsModel" spellcheck="false"></label>
            <label><span id="setup-voice-label">音色名称</span><input name="voice" spellcheck="false"></label>
          </div>
          <label>语音 API Key<input name="ttsKey" type="password" autocomplete="new-password" spellcheck="false"></label>
          <label class="setup-clear" hidden><input name="clearTtsKey" type="checkbox">移除已存的语音密钥</label>
        </div>
        <label><span id="setup-system-label">本机日语音色</span><select name="systemVoice"></select></label>
        <label>英语口音<select name="englishLocale"><option value="en-US">美音 · US</option><option value="en-GB">英音 · UK</option></select></label>
        <label>英语音色<select name="englishVoice"></select></label>
        <label class="setup-rate">语速<output for="setup-rate"></output>
          <input name="rate" id="setup-rate" type="range" min=".6" max="1.3" step=".05"></label>
        <div class="setup-sample"><p lang="ja">こんにちは、今日も一緒に日本語を勉強しましょう</p>
          <button type="button" id="setup-preview" class="btn btn-secondary">试听日语</button><button type="button" id="setup-preview-en" class="btn btn-secondary">试听英语</button></div>
      </section>
      <p id="setup-feedback" role="status" aria-live="polite"></p>
    </div>
    <div class="setup-foot">
      <button type="button" id="setup-back" class="btn btn-ghost" hidden>上一步</button>
      <button type="submit" id="setup-next" class="btn btn-primary">下一步</button>
      <button type="submit" id="setup-save" class="btn btn-primary" hidden>保存设置</button>
    </div>
  </form>`;

function createSheet(status, voices, onboarding) {
  const dialog = document.createElement('dialog');
  dialog.id = 'kotoba-setup';
  dialog.setAttribute('aria-labelledby', 'setup-title');
  dialog.innerHTML = template;
  const $ = selector => dialog.querySelector(selector);
  const form = $('form');
  const f = form.elements;
  const config = status.config;
  const addOption = (select, text, value) => select.add(new Option(text, value));
  for (const [id, [name]] of Object.entries(presets)) addOption(f.preset, name, id);
  addOption(f.systemVoice, '系统默认日语音色', '');
  for (const voice of voices.filter(v => v.locale === "ja-JP")) addOption(f.systemVoice, voice.name, voice.id);
  if (config.systemVoice && !voices.some(v => v.id === config.systemVoice)) {
    addOption(f.systemVoice, '此前的日语音色（当前不可用）', config.systemVoice);
  }
  for (const [key, value] of Object.entries(config)) {
    if (f.namedItem(key)) f.namedItem(key).value = String(value);
  }
  f.preset.value = Object.keys(presets).find(k => presets[k][1] === config.baseURL) || 'custom';
  function englishVoices() {
    const current = f.englishVoice.value || config.englishVoice;
    f.englishVoice.replaceChildren(new Option('系统默认英语音色', ''));
    for (const v of voices.filter(v => v.locale === f.englishLocale.value)) addOption(f.englishVoice, v.name, v.id);
    if ([...f.englishVoice.options].some(o => o.value === current)) f.englishVoice.value = current;
  }
  englishVoices();
  f.englishLocale.onchange = englishVoices;
  let step = 1;
  let busy = false;
  const feedback = (text = '') => { $('#setup-feedback').textContent = text; };
  function masks() {
    for (const [field, clear, same, mask] of [
      ['chatKey', 'clearChatKey', f.baseURL.value === config.baseURL, status.chatKeyMask],
      ['ttsKey', 'clearTtsKey', f.ttsBaseURL.value === config.ttsBaseURL && f.backend.value === config.backend, status.ttsKeyMask],
    ]) {
      const local = field === 'chatKey' ? f.baseURL.value : f.ttsBaseURL.value;
      const saved = same && Boolean(mask) && !f[clear].checked;
      let isLocal = false;
      try { isLocal = ['127.0.0.1', 'localhost'].includes(new URL(local).hostname); } catch {}
      f[field].placeholder = saved ? mask + ' · 已保存' : isLocal ? '本地服务可留空' : '输入你的 API Key';
      f[clear].parentElement.hidden = !(same && mask);
    }
  }
  function updateEngine() {
    const ai = f.engine.value === 'ai';
    const vox = f.backend.value === 'voicevox';
    $('#setup-remote').hidden = !ai;
    f.ttsModel.parentElement.hidden = vox;
    f.ttsKey.parentElement.hidden = vox;
    $('#setup-voice-label').textContent = vox ? '说话人编号' : 'Voice ID';
    $('#setup-system-label').textContent = ai ? '回退时使用的日语音色' : '本机日语音色';
    $('#setup-rate').previousElementSibling.textContent = Number(f.rate.value).toFixed(2).replace(/0$/, '') + '×';
    masks();
  }
  function changeStep(n) {
    step = n;
    $('#setup-step').textContent = (onboarding ? '首次设置' : '偏好设置') + ' · ' + step + ' / 2';
    $('#setup-title').textContent = n === 1 ? '配置 AI 导师' : '设置日英朗读';
    $('#setup-ai').hidden = n !== 1;
    $('#setup-speech').hidden = n !== 2;
    $('#setup-back').hidden = n !== 2;
    $('#setup-next').hidden = n !== 1;
    $('#setup-save').hidden = n !== 2;
    $('#setup-skip').textContent = onboarding ? '稍后配置，先体验示范词' : '取消';
    $('.setup-body').scrollTop = 0;
    feedback();
    updateEngine();
  }
  function fields(section) {
    const values = {};
    if (section !== 'tts') {
      for (const key of ['baseURL', 'model', 'persona', 'chatKey']) values[key] = f[key].value.trim();
      values.clearChatKey = f.clearChatKey.checked;
    }
    if (section !== 'chat') {
      values.engine = f.engine.value;
      values.systemVoice = f.systemVoice.value;
      values.englishLocale = f.englishLocale.value;
      values.englishVoice = f.englishVoice.value;
      values.rate = Number(f.rate.value);
      if (values.engine === 'ai') {
        for (const key of ['backend', 'ttsBaseURL', 'ttsModel', 'voice', 'ttsKey']) values[key] = f[key].value.trim();
        values.clearTtsKey = f.clearTtsKey.checked;
      }
    }
    return values;
  }
  async function action(message, body) {
    if (busy) return;
    busy = true;
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')];
    controls.forEach(el => { el.disabled = true; });
    feedback(message);
    try { await body(); }
    catch (err) { feedback(err?.message || String(err)); }
    finally {
      busy = false;
      controls.forEach(el => { el.disabled = false; });
    }
  }
  function finish(result) {
    dialog.close();
    window.dispatchEvent(new CustomEvent('kotoba-providers-changed', { detail: result }));
  }
  function dismiss() {
    if (busy) return;
    if (onboarding) void action('正在保存…', async () => finish(await rpc('providerSkip')));
    else dialog.close();
  }
  dialog.addEventListener('keydown', e => e.stopPropagation());
  form.noValidate = true; // Hidden step two may contain an incomplete draft.
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (busy) return;
    if (step === 1) {
      if (!f.baseURL.reportValidity() || !f.model.reportValidity()) return;
      changeStep(2);
      $('input[name="engine"]:checked')?.focus();
    } else {
      const args = fields();
      void action('正在保存…', async () => finish(await rpc('providerSave', args)));
    }
  });
  $('#setup-test').onclick = () => {
    const args = fields('chat');
    void action('正在测试连接…', async () => {
      const res = await rpc('providerTest', args);
      feedback((res.mocked ? '模拟连接成功' : '连接成功') + ' · ' + res.latencyMs + ' ms');
    });
  };
  for (const [button, lang] of [['#setup-preview', 'ja'], ['#setup-preview-en', 'en']]) $(button).onclick = () => {
    const args = { ...fields('tts'), lang };
    void action('正在准备试听…', async () => {
      const ok = await play({ word: sample }, { preview: args });
      feedback(ok ? '试听已就绪' : '试听已停止');
    });
  };
  $('#setup-back').onclick = () => { stop(); changeStep(1); f.preset.focus(); };
  $('#setup-skip').onclick = dismiss;
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  dialog.addEventListener('close', () => {
    stop();
    f.chatKey.value = '';
    f.ttsKey.value = '';
    dialog.remove();
    sheet = undefined;
  }, { once: true });
  function clearDraft(kind) {
    const chat = kind === 'chat';
    f[chat ? 'chatKey' : 'ttsKey'].value = '';
    f[chat ? 'clearChatKey' : 'clearTtsKey'].checked = false;
    masks();
    feedback();
  }
  f.preset.onchange = () => {
    const [, url, model] = presets[f.preset.value];
    f.baseURL.value = url; f.model.value = model;
    clearDraft('chat');
  };
  f.baseURL.oninput = () => { f.preset.value = 'custom'; clearDraft('chat'); };
  f.ttsBaseURL.oninput = () => clearDraft('tts');
  f.backend.onchange = () => {
    [f.ttsBaseURL.value, f.ttsModel.value, f.voice.value] = speechDefaults[f.backend.value];
    clearDraft('tts');
    updateEngine();
  };
  f.clearChatKey.onchange = () => { f.chatKey.value = ''; masks(); };
  f.clearTtsKey.onchange = () => { f.ttsKey.value = ''; masks(); };
  f.chatKey.oninput = () => { f.clearChatKey.checked = false; masks(); };
  f.ttsKey.oninput = () => { f.clearTtsKey.checked = false; masks(); };
  form.addEventListener('change', e => { if (e.target.name === 'engine') updateEngine(); });
  f.rate.oninput = updateEngine;
  changeStep(1);
  document.body.append(dialog);
  dialog.showModal();
  if (!iosShell) f.preset.focus();
  return dialog;
}

async function open({ onboarding = false } = {}) {
  if (sheet?.open) return sheet;
  if (opening) return opening;
  opening = Promise.all([rpc('providerStatus'), rpc('providerVoices')])
    .then(([status, data]) => {
      if (onboarding && (status.setupComplete || status.chatReady)) return;
      sheet = createSheet(status, data.voices || [], onboarding);
      return sheet;
    })
    .catch(err => { showToast(err.message || String(err), 'warn'); })
    .finally(() => { opening = undefined; });
  return opening;
}

export const KotobaSetup = {
  open, play, stop,
  maybeOpen(wasEmptyBeforeSeed, status) {
    if (wasEmptyBeforeSeed && !status?.setupComplete && !status?.chatReady) return open({ onboarding: true });
  },
};
window.KotobaSetup = KotobaSetup;
