// Provider configuration and playback shared by onboarding, Preferences and the study views.
import { iosShell, windowsShell, audioURL, rpc, showToast } from './bridge.js';

export const presets = {
  deepseek: ['DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-flash'],
  minimax: ['MiniMax 国内版', 'https://api.minimaxi.com/v1', 'MiniMax-M3.1-Flash'],
  minimaxGlobal: ['MiniMax 国际版', 'https://api.minimax.io/v1', 'MiniMax-M3.1-Flash'],
  zhipu: ['智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', 'glm-4.7-flash'],
  qwen: ['通义千问 Qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
  siliconflow: ['硅基流动 SiliconFlow', 'https://api.siliconflow.cn/v1', 'Qwen/Qwen2.5-7B-Instruct'],
  kimi: ['Moonshot / Kimi', 'https://api.moonshot.cn/v1', 'kimi-k3.1-pro'],
  openai: ['OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini'],
  gemini: ['Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash'],
  router: ['OpenRouter', 'https://openrouter.ai/api/v1', 'openai/gpt-4o-mini'],
  ollama: ['本地 Ollama', 'http://127.0.0.1:11434/v1', 'qwen2.5:7b'],
  custom: ['自定义 OpenAI 兼容', '', ''],
};
const chatMeta = {
  deepseek: { tag: '高性价比 · 推荐新手', keyUrl: 'https://platform.deepseek.com/api_keys' },
  minimax: { tag: '一 Key 通吃对话 + 语音', keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key', sync: 'minimax' },
  minimaxGlobal: { tag: '国际站 · 一 Key 通吃', keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key', sync: 'international' },
  zhipu: { tag: '国内直连 · 免费额度', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  qwen: { tag: '阿里云百炼 · 稳定直连', keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1' },
  siliconflow: { tag: '聚合多模型 · 新手友好', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  kimi: { tag: '长文本伴读友好', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  openai: { tag: '官方 GPT 系列', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { tag: 'OpenAI 兼容 · 多模态强', keyUrl: 'https://aistudio.google.com/apikey' },
  router: { tag: '全球多模型聚合', keyUrl: 'https://openrouter.ai/keys' },
  ollama: { tag: '本机离线 · 免密钥', keyUrl: 'https://ollama.com/download', linkLabel: '下载 Ollama ↗' },
  custom: { tag: '任意中转站或私有端点' },
};
export const speechDefaults = {
  openai: ['https://api.openai.com/v1', 'tts-1', 'alloy', 'alloy'],
  minimax: ['https://api.minimaxi.com/v1', 'speech-2.8-hd', 'Japanese_KindLady', 'English_Graceful_Lady'],
  voicevox: ['http://127.0.0.1:50021', '', '3'],
};
const player = new Audio();
if (iosShell && navigator.audioSession) navigator.audioSession.type = 'playback';
let sequence = 0;
let playingItem = null;
let playbackRequest = 0;
let activeSpeech = null;
const pendingSpeech = new Map();

function setPlaying(item) {
  if (playingItem === item) return;
  playingItem = item;
  window.dispatchEvent?.(new Event('kotoba-playback-change'));
}

window.addEventListener('kotoba-speech-started', ({detail}) => {
  const item = pendingSpeech.get(detail.request);
  if (!item) return;
  activeSpeech = detail;
  setPlaying(item);
});
window.addEventListener('kotoba-speech-ended', ({detail}) => {
  if (!activeSpeech || activeSpeech.speechID !== detail) return;
  pendingSpeech.delete(activeSpeech.request);
  activeSpeech = null;
  setPlaying(null);
});
let sheet;
let opening;
const sample = 'こんにちは、今日も一緒に日本語を勉強しましょう';

const englishSample = 'We begin each lesson with a question.';
let cancelFile;
let cancelSpeech;

function stop() {
  sequence += 1;
  activeSpeech = null;
  pendingSpeech.clear();
  setPlaying(null);
  cancelFile?.();
  cancelSpeech?.();
  if (windowsShell) window.speechSynthesis?.cancel();
  player.pause();
  player.removeAttribute('src');
  player.load();
  return rpc('providerStop').catch(() => {});
}

function playFile(result, item, waitEnded, preview = false) {
  const url = result.audioDataUrl || result.audioUrl;
  if (!url) return Promise.resolve(false);
  return new Promise(resolve => {
    const timeout = preview ? setTimeout(() => { player.pause(); finish(false); }, 30000) : undefined;
    let finished = false;
    function finish(ok) {
      if (finished) return;
      finished = true;
      if (playingItem === item) setPlaying(null);
      clearTimeout(timeout);
      player.removeEventListener('ended', ended);
      player.removeEventListener('error', failed);
      if (cancelFile === failed) cancelFile = undefined;
      resolve(ok);
    }
    const ended = () => finish(true);
    const failed = () => finish(false);
    cancelFile = failed;
    player.addEventListener('error', failed, { once: true });
    player.addEventListener('ended', ended, { once: true });
    let src = url.startsWith('data:') ? url : audioURL(url);
    if (preview && /^https?:\/\/kotoba\.localhost\//.test(src)) {
      const fresh = new URL(src);
      fresh.searchParams.set('preview', String(sequence));
      src = fresh.href;
    }
    player.src = src;
    player.play().then(() => {
      if (!finished) setPlaying(item);
      if (!waitEnded) resolve(true);
    }, failed);
  });
}

const speechText = item => (item.word || item.kanji || item.reading || '').replace(/<[^>]+>/g, '');

// WebView2 can populate voices asynchronously, especially on first launch.
async function browserSpeech(speech, diagnostic, token, item) {
  const synth = window.speechSynthesis;
  const locales = speech.locale === 'ja-JP' ? ['ja-JP'] :
    [speech.locale, speech.locale === 'en-GB' ? 'en-US' : 'en-GB'];
  function matchingVoice() {
    const voices = synth?.getVoices() || [];
    for (const locale of locales) {
      const matches = voices.filter(v => v.lang.replace(/_/g, '-').toLowerCase() === locale.toLowerCase());
      if (matches.length) return matches.find(v => [v.name, v.voiceURI].includes(speech.voice)) || matches[0];
    }
  }
  let voice = matchingVoice();
  if (!voice && synth) {
    await new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        synth.removeEventListener('voiceschanged', changed);
        cancelSpeech = undefined;
        resolve();
      };
      const changed = () => { if (matchingVoice()) done(); };
      const timer = setTimeout(done, 1500);
      cancelSpeech = done;
      synth.addEventListener('voiceschanged', changed);
      changed();
    });
    if (token !== sequence) return false;
    voice = matchingVoice();
  }
  if (!voice || !window.SpeechSynthesisUtterance) {
    throw Error(`${diagnostic}。浏览器没有可用的${speech.locale === 'ja-JP' ? '日语' : '英语'}语音，请在 Windows 语言设置中安装对应的语音包，或选择 AI 语音。`);
  }
  return new Promise((resolve, reject) => {
    const utterance = new window.SpeechSynthesisUtterance(speech.text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = speech.rate;
    function finish(error) {
      if (playingItem === item) setPlaying(null);
      clearTimeout(timer);
      cancelSpeech = undefined;
      utterance.onstart = utterance.onend = utterance.onerror = null;
      if (error) {
        synth.cancel();
        reject(Error(`${diagnostic}。浏览器朗读失败（${error}）。`));
      } else resolve(token === sequence);
    }
    let timer = setTimeout(() => finish('未开始播放'), 6000);
    utterance.onstart = () => {
      if (token === sequence) setPlaying(item);
      clearTimeout(timer);
      timer = setTimeout(() => finish('播放超时'), 15000 + speech.text.length * 1500);
    };
    cancelSpeech = () => finish();
    utterance.onend = () => finish();
    utterance.onerror = e => finish(e.error || '语音不可用');
    try { synth.speak(utterance); } catch (error) { finish(error.message); }
  });
}

async function playItems(items, preview, waitAll = false, onQueuedSpeech = null, defaultLang = 'auto') {
  if (!items.length) return false;
  const stopped = stop();
  const token = sequence;
  let queued = false;
  for (const [i, item] of items.entries()) {
    const waitEnded = Boolean(preview) || Boolean(waitAll) || i < items.length - 1;
    const request = ++playbackRequest;
    let queuedNative = false;
    try {
      await stopped;
      if (sequence !== token) return false;
      if (!queued && await playFile(item, item, waitEnded, preview)) continue;
      if (sequence !== token) return false;
      const method = preview ? 'providerPreview' : 'tts';
      const text = preview ? '' : speechText(item);
      const lang = item.lang || defaultLang;
      const args = preview ? { ...preview } : { text, lang };
      if (!preview && waitAll && !windowsShell) args.waitEnded = true;
      args.playbackRequest = request;
      pendingSpeech.set(request, item);
      if (queued) Object.assign(args, { queue: true, systemOnly: true });
      if (windowsShell) args.webSpeechFallback = true;
      let result = await rpc(method, args);
      if (sequence !== token || result.cancelled) return false;
      if (result.notice) showToast(result.notice, 'info', 3600);
      if (!result.spoken && !result.systemSpeechError) {
        if (await playFile(result, item, waitEnded, preview)) continue;
        if (sequence !== token) return false;
        if (preview) throw Error('试听音频无法播放，请检查音频格式和声音输出设备。');
        showToast('音频无法播放，已切换到系统语音。', 'info');
        result = await rpc(method, { ...args, systemOnly: true });
        if (sequence !== token || result.cancelled) return false;
      }
      if (windowsShell && result.systemSpeechError) {
        // A late native event must not clear a Web Speech utterance for the same item.
        pendingSpeech.delete(request);
        if (activeSpeech?.request === request) {
          activeSpeech = null;
          setPlaying(null);
        }
        if (!await browserSpeech(result.speech, result.systemSpeechError, token, item)) return false;
      } else if (!result.spoken) {
        throw Error('未能开始朗读，请检查语音设置。');
      }
      // Apple speech without waitEnded acknowledges enqueue; with waitEnded it resolves on didFinish.
      if (!windowsShell && result.spoken && !result.waited) {
        queuedNative = Boolean(result.speechID);
        queued = true;
        onQueuedSpeech?.({ text, lang, rate: result.rate });
      }
    } catch (err) {
      if (sequence !== token) return false;
      if (preview) throw err;
      showToast(err.message || String(err), 'warn', 5500);
      return false;
    } finally {
      if (!queuedNative) {
        pendingSpeech.delete(request);
        if (activeSpeech?.request === request) {
          activeSpeech = null;
          setPlaying(null);
        }
      }
    }
  }
  return token === sequence;
}

function play(item, options = {}) {
  return playItems(item ? [item] : [], options.preview);
}

export function playSequence(items, options = {}) {
  return playItems(items.filter(Boolean), undefined, Boolean(options.waitEnded), options.onQueuedSpeech || null, options.lang);
}

const domesticMiniMaxURLs = ['https://api.minimaxi.com/v1', 'https://api.minimax.cn/v1'];
const internationalURL = 'https://api.minimax.io/v1';
export function isOfficialMiniMaxURL(url, international = false) {
  const normalized = (url || '').trim().replace(/\/+$/, '');
  return international ? normalized === internationalURL : domesticMiniMaxURLs.includes(normalized);
}
const miniDescription = `${speechDefaults.minimax[1]} · 日语 ${speechDefaults.minimax[2]} / 英语 ${speechDefaults.minimax[3]}`;
export const providerSources = {
  chat: Object.fromEntries(Object.entries(presets).map(([id, [name, , model]]) => {
    const meta = chatMeta[id] || {};
    return [id, {
      name,
      detail: [meta.tag, model].filter(Boolean).join(' · ') || 'OpenAI 兼容协议',
      keyUrl: meta.keyUrl || '',
      linkLabel: meta.linkLabel || '获取 API Key ↗',
      sync: meta.sync || '',
    }];
  })),
  tts: {
    system: { name: '本机系统语音', detail: '免费离线 · 免密钥', keyUrl: '' },
    minimax: {
      name: 'MiniMax 国内版',
      detail: '高拟真 · ' + miniDescription,
      keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
      linkLabel: '获取 API Key ↗',
      sync: 'minimax',
    },
    international: {
      name: 'MiniMax 国际版',
      detail: '国际站 · ' + miniDescription,
      keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
      linkLabel: '获取 API Key ↗',
      sync: 'minimaxGlobal',
    },
    openai: {
      name: 'OpenAI TTS',
      detail: 'tts-1 · 日英默认 alloy',
      keyUrl: 'https://platform.openai.com/api-keys',
      linkLabel: '获取 API Key ↗',
    },
    voicevox: {
      name: '本地 VOICEVOX',
      detail: '本机日语 · 说话人 3 · 免密钥',
      keyUrl: 'https://voicevox.hiroshiba.jp/',
      linkLabel: '下载 VOICEVOX ↗',
    },
  },
};

export function configuredSource(section, config) {
  if (section === 'chat') {
    if (isOfficialMiniMaxURL(config.baseURL, false)) return 'minimax';
    return Object.keys(presets).find(id => presets[id][1] === config.baseURL) || 'custom';
  }
  if (config.engine === 'system') return 'system';
  if (config.backend === 'minimax' && isOfficialMiniMaxURL(config.ttsBaseURL, true)) return 'international';
  return config.backend;
}

export function providerFields(section, prefix, panel = false) {
  const chat = section === 'chat';
  const key = chat ? 'chatKey' : 'ttsKey';
  const keyField = `<label>${panel ? 'API Key' : chat ? 'AI 模型 API Key' : 'TTS 语音 API Key'}<input name="${key}" type="password" autocomplete="new-password" spellcheck="false"></label>`;
  const clear = `<label class="setup-clear" hidden><input name="${chat ? 'clearChatKey' : 'clearTtsKey'}" type="checkbox">移除已存的${chat ? ' AI ' : '语音'}密钥</label>`;
  const selector = chat ? '<label>模型提供商<select name="preset"></select></label>' : `
    <fieldset class="setup-options"><legend>选择朗读引擎</legend>
      <label><input type="radio" name="engine" value="system"><span>本机免费系统语音<small>离线即用</small></span></label>
      <label><input type="radio" name="engine" value="ai"><span>AI 高质量语音 (TTS)<small>独立密钥 · 离线缓存</small></span></label>
    </fieldset>`;
  const backend = `<label ${panel ? 'hidden' : ''}>TTS 语音服务商<select name="backend"><option value="openai">OpenAI 兼容 TTS</option>
    <option value="minimax">MiniMax TTS（国内 / 国际）</option><option value="voicevox">本地 VOICEVOX</option></select></label>`;
  const advanced = chat ? `
    <label>模型 Base URL<input name="baseURL" spellcheck="false" required></label>
    <label>模型名称<input name="model" spellcheck="false" required></label>
    <label>AI 导师人设<textarea name="persona" rows="2" maxlength="10000"></textarea></label>` : `
    <div id="${prefix}-remote" hidden>
      ${backend}
      ${panel ? '' : keyField + clear}
      <label>TTS 语音 Base URL<input name="ttsBaseURL" spellcheck="false" required></label>
      <div id="${prefix}-minimax-endpoints" class="setup-endpoint-pills" hidden>
        <span>MiniMax 平台节点</span>
        <button type="button" data-tts-url="${speechDefaults.minimax[0]}">国内开放平台 (minimaxi.com)</button>
        <button type="button" data-tts-url="${internationalURL}">国际站 (minimax.io)</button>
      </div>
      <label>语音模型<input name="ttsModel" spellcheck="false"></label>
      <label><span id="${prefix}-voice-label">日语音色 ID</span><input name="voice" spellcheck="false"></label>
      <label>英语音色 ID<input name="englishAiVoice" spellcheck="false"></label>
      <p id="${prefix}-minimax-hint" class="setup-field-hint" hidden>可分别填写日语和英语克隆音色 ID。留空使用对应语言的官方音色。</p>
    </div>
    <label><span id="${prefix}-system-label">本机日语音色</span><select name="systemVoice"></select></label>
    <label>英语口音<select name="englishLocale"><option value="en-US">美音 · US</option><option value="en-GB">英音 · UK</option></select></label>
    <label>本机英语音色<select name="englishVoice"></select></label>
    <label class="setup-rate">语速<output for="${prefix}-rate"></output>
      <input name="rate" id="${prefix}-rate" type="range" min=".6" max="1.3" step=".05"></label>`;
  const actions = chat ? `<button type="button" id="${prefix}-test" class="btn btn-secondary">测试连接</button>` :
    `<button type="button" id="${prefix}-preview" class="btn btn-secondary">试听日语</button>
     <button type="button" id="${prefix}-preview-en" class="btn btn-secondary">试听英语</button>`;
  if (!panel) return `${selector}${chat ? keyField + clear : ''}${advanced}<div class="setup-sample">${chat ? '' : `<p lang="ja">${sample}</p>`}${actions}</div>`;
  const syncLabel = chat
    ? `同时开启 MiniMax 日英语音（日语 ${speechDefaults.minimax[2]} / 英语 ${speechDefaults.minimax[3]}）`
    : `同时开启 MiniMax 对话模型（${presets.minimax[2]}）`;
  return `<div hidden>${selector}</div>
    <header class="provider-heading">
      <h3 data-source-name></h3>
      <button type="button" class="btn btn-ghost btn-xs provider-key-link" data-key-link hidden>获取 API Key ↗</button>
      <span class="pref-status" data-status="${section}"></span>
    </header>
    <p class="provider-purpose">${chat ? '用于 AI 导师讲解、伴读和智能制卡。粘贴 API Key 即可保存使用。' : '用于单词、例句和听写的日英朗读。粘贴 API Key 即自动配好日英语音。'}</p>
    ${keyField}<p data-keyless hidden>免密钥，即开即用</p>
    <label class="provider-sync" data-sync-pair hidden><input type="checkbox" name="syncPair"><span>${syncLabel}</span></label>
    <p class="provider-summary" data-summary></p>
    <div class="provider-actions">${actions}<button type="submit" class="btn btn-primary" disabled>保存并设为默认</button></div>
    <output role="status" aria-live="polite"></output>
    <details class="provider-advanced"><summary>高级选项（地址、模型与音色微调）</summary><div>${advanced}${clear}</div></details>`;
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
    ['engine', 'backend', 'ttsBaseURL', 'ttsModel', 'voice', 'englishAiVoice', 'systemVoice', 'englishLocale', 'rate'];

  function mask() {
    const config = status.config;
    const same = endpoint.value.trim() === config[endpoint.name] && (chat || f.backend.value === config.backend);
    const saved = same && status[secret.name + 'Mask'];
    let local = false;
    try { local = ['127.0.0.1', 'localhost'].includes(new URL(endpoint.value).hostname); } catch {}
    secret.placeholder = saved && !clear.checked ? saved + ' · 已保存' : local ? '本地服务可留空' : '输入你的 API Key';
    clear.parentElement.hidden = !saved || (!chat && (f.engine.value === 'system' || f.backend.value === 'voicevox'));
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
    f.voice.placeholder = speechDefaults[f.backend.value][2];
    f.englishAiVoice.placeholder = speechDefaults[f.backend.value][3] || '本机英语音色';
    f.englishAiVoice.parentElement.hidden = vox;
    f.voice.pattern = vox ? '[0-9]+' : '.*';
    f.voice.inputMode = vox ? 'numeric' : 'text';
    f.ttsModel.parentElement.hidden = vox;
    secret.parentElement.hidden = !ai || vox;
    el('minimax-endpoints').hidden = !minimax;
    el('minimax-hint').hidden = !minimax;
    for (const btn of el('minimax-endpoints').querySelectorAll('[data-tts-url]')) {
      btn.setAttribute('aria-pressed', String(endpoint.value.trim().replace(/\/+$/, '') === btn.dataset.ttsUrl));
    }
    el('voice-label').textContent = vox ? '日语说话人编号' : '日语音色 ID';
    el('system-label').textContent = ai ? '回退时使用的日语音色' : '本机日语音色';
    f.rate.previousElementSibling.textContent = Number(f.rate.value).toFixed(2).replace(/0$/, '') + '×';
    mask();
  }
  function reset(next) {
    status = next;
    const config = next.config;
    if (!chat) options(f.systemVoice, 'ja-JP', config.systemVoice, '日语音色');
    for (const key of keys) f[key].value = config[key] ?? '';
    if (chat) f.preset.value = configuredSource(section, config);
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
      for (const key of ['backend', 'ttsBaseURL', 'ttsModel', 'voice', 'englishAiVoice']) values[key] = f[key].value.trim();
      if (values.backend !== 'voicevox') Object.assign(values, { ttsKey: secret.value.trim(), clearTtsKey: clear.checked });
    }
    return values;
  }
  function valid() {
    if (chat) return endpoint.reportValidity() && f.model.reportValidity();
    return f.engine.value !== 'ai' || (endpoint.reportValidity() && f.ttsModel.reportValidity() && f.voice.reportValidity());
  }

  form.addEventListener('invalid', event => {
    const details = event.target.closest('details');
    if (details) details.open = true;
  }, true);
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
      [endpoint.value, f.ttsModel.value, f.voice.value, f.englishAiVoice.value = ''] = speechDefaults[f.backend.value];
      discardKey();
      updateSpeech();
      feedback();
    };
    for (const radio of f.engine) radio.onchange = updateSpeech;
    f.rate.oninput = updateSpeech;
    for (const [id, lang] of [['preview', 'ja'], ['preview-en', 'en']]) el(id).onclick = () => {
      if (!valid()) return;
      action('正在准备试听…', async () => {
        const ok = await play({ word: lang === 'en' ? englishSample : sample }, { preview: { ...fields(), lang } });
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
  function choose(id) {
    if (id === configuredSource(section, status.config)) {
      reset(status);
    } else if (chat) {
      f.preset.value = id;
      f.preset.onchange();
    } else {
      f.engine.value = id === 'system' ? 'system' : 'ai';
      if (id !== 'system') {
        f.backend.value = id === 'international' ? 'minimax' : id;
        f.backend.onchange();
        if (id === 'international') endpoint.value = internationalURL;
      }
      discardKey();
      updateSpeech();
    }
  }
  function setVoices(list) {
    voices = list;
    options(f.systemVoice, 'ja-JP', f.systemVoice.value, '日语音色');
    options(f.englishVoice, f.englishLocale.value, f.englishVoice.value, '英语音色');
  }
  return { fields, reset, sync, valid, choose, setVoices };
}

export async function loadProviderVoices(root, fields) {
  try {
    const data = await rpc('providerVoices');
    if (root.isConnected) fields.setVoices(data.voices || []);
  } catch (err) {
    if (root.isConnected) showToast('无法读取本机音色：' + err.message, 'warn');
  }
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

function createSheet(status) {
  const dialog = document.createElement('dialog');
  dialog.id = 'kotoba-setup';
  dialog.setAttribute('aria-labelledby', 'setup-title');
  dialog.innerHTML = template;
  const $ = selector => dialog.querySelector(selector);
  const form = $('form');
  const feedback = (text = '') => { $('#setup-feedback').textContent = text; };
  const action = formAction(dialog, feedback);
  const chat = bindProviderFields(form, 'chat', 'setup', status, [], action, feedback);
  const speech = bindProviderFields(form, 'tts', 'setup', status, [], action, feedback);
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
  void loadProviderVoices(dialog, speech);
  if (!iosShell) form.elements.preset.focus();
  return dialog;
}

async function open({ onboarding = false } = {}) {
  if (!onboarding) return window.dispatchEvent(new CustomEvent('kotoba-open-settings'));
  if (sheet?.open) return sheet;
  if (opening) return opening;
  opening = rpc('providerStatus')
    .then(status => {
      if (status.setupComplete || status.chatReady) return;
      sheet = createSheet(status);
      return sheet;
    })
    .catch(err => { showToast(err.message || String(err), 'warn'); })
    .finally(() => { opening = undefined; });
  return opening;
}

export const KotobaSetup = {
  open, play, playSequence, stop,
  getPlayingItem: () => playingItem,
  isPlaying: item => !!item && playingItem === item,
  maybeOpen(wasEmptyBeforeSeed, status) {
    if (wasEmptyBeforeSeed && !status?.setupComplete && !status?.chatReady) return open({ onboarding: true });
  },
};
window.KotobaSetup = KotobaSetup;
