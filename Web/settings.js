import { dictationKeys, iosShell, rpc, showToast, stopAudio } from './bridge.js';
import { icon, publishToolbar, snapshotSegThumb, animateSegThumb } from './chrome.js';
import { openAnki, openImporter, sheet } from './decks.js';
import { escapeHtml } from './japanese.js';
import { MODES } from './study.js';
import { announceProviderStatus, bindProviderFields, loadProviderVoices, formAction, isOfficialMiniMaxURL, presets, providerFields, providerSources, configuredSource, speechDefaults } from './setup.js';

const groups = [
  ['plan', '外观与学习', '外观与学习计划', 'theme'],
  ['reading', '听写与阅读', '听写与沉浸阅读', 'reader'],
  ['providers', '模型与语音', '模型与语音提供商', 'tutor'],
  ['storage', '数据与备份', '数据、Anki 与存储', 'inbox'],
  ['guide', '使用说明', '使用说明', 'help'],
];

function usageGuide() {
  const topics = [
    ['完全不懂 API？新手 3 分钟上手指南', 'chat', '去填 API Key', [
      '什么是 API Key？把它当成「一张充了零钱的公交卡」——Kotoba 本身完全免费、不收抽成，去 AI 官网领一串 sk- 开头的密钥填进来就能按量使用（充 10 元就能学很久）。',
      '新手最省心方案：在上方选「DeepSeek」（对话最便宜）或「MiniMax 国内版」（勾选「同时开启日英语音」即可一 Key 通吃 AI 导师 + 真人感朗读），点右侧「获取 API Key ↗」去官网注册、充少量余额并复制密钥。',
      '粘贴即用，不用懂模型或网址：回到 Kotoba 把密钥粘进「API Key」框，点「测试连接」成功后点「保存并设为默认」即可。模型名、接口地址和默认日英语音都已自动配好，无需展开「高级选项」。',
      '零费用也能完整学习：不填密钥照样免费使用词书背诵、双语听写、本机系统语音和书架阅读；若电脑装了 Ollama 或 VOICEVOX，也能离线免密钥接入。',
    ]],
    ['配置日英语音朗读（含 MiniMax 避坑说明）', 'tts', '前往语音朗读设置', [
      '在「文字转语音」标签页选择服务商：想免费离线直接选「本机系统语音」；想听更自然的日英真人感朗读，推荐选「MiniMax 国内版」粘贴 Key 直接保存（自动配好日语 Japanese_KindLady 与英语 English_Graceful_Lady）。',
      'MiniMax 常见报错避坑（错误 1004 / 认证失败）：在 platform.minimaxi.com（国内开放平台，域名多一个 i）注册充值的密钥必须选「MiniMax 国内版」；国际站 platform.minimax.io 的密钥选「MiniMax 国际版」，两端不可混用。',
      '想换成自己克隆的音色，展开「高级选项」填入日语或英语音色 ID 即可。点「试听日语 / 试听英语」确认效果后再点「保存并设为默认」。',
    ]],
    ['把照片、文章和 Anki 整理成词书', 'import', '打开导入词书', [
      '打开「AI 智能整理」，选择日语或英语，粘贴文章或添加照片，再点击「开始整理」。',
      '照片默认在本机离线提取文字。勾选「多模态视觉直读原图」会把图片发给所选模型识别。',
      '在预览中校对释义、勾选词条，选择目标词书后确认导入。CSV、TSV 和 Anki 牌组可从「结构化文件 · 免 AI」免 AI 直接导入。',
    ]],
    ['用朗读练习双语听写', 'dictation', '进入双语听写', [
      '选定词书，在「双语听写」选择「原形听写」。' + (iosShell ? '轻点「重听原声」播放单词。' : `按 ${dictationKeys.word} 重听单词，有例句时按 ${dictationKeys.sentence} 听语境。`),
      '输入听到的词。使用日语输入法时先确认候选词，再核对答案。' + (iosShell ? '卡住时轻点「提示」。' : `需要提示时按 ${dictationKeys.hint}。`),
    ]],
  ];
  return topics.map(([title, action, label, steps], i) => `
    <details name="kotoba-guide" ${i === 0 ? 'open' : ''}><summary>${title}</summary>
      <ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>
      <button type="button" class="btn btn-secondary btn-sm" data-guide-action="${action}">${label}</button>
    </details>`).join('');
}

function group(id, body) {
  const [, , title, glyph] = groups.find(g => g[0] === id);
  return `<section class="pref-section" id="pref-${id}" aria-labelledby="heading-${id}">
    <header><i aria-hidden="true">${icon(glyph)}</i><h2 id="heading-${id}">${title}</h2></header>
    <div class="pref-card">${body}</div></section>`;
}

function row(label, control, hint = '') {
  return `<div class="pref-row"><div class="pref-label">${label}${hint ? `<small>${hint}</small>` : ''}</div>${control}</div>`;
}
function toggle(key, label, hint) {
  return row(`<label for="pref-${key}">${label}</label>`, `<label class="apple-switch">
    <input id="pref-${key}" data-pref="${key}" type="checkbox" role="switch"><span class="apple-slider"></span></label>`, hint);
}
function select(key, label, choices, hint = '') {
  return row(`<label for="pref-${key}">${label}</label>`, `<select id="pref-${key}" data-pref="${key}">
    ${choices.map(([value, name]) => `<option value="${value}">${name}</option>`).join('')}</select>`, hint);
}
function limit(key, label, choices) {
  const input = `<input type="number" inputmode="numeric" required min="0" max="100000" step="1" id="pref-${key}" data-pref="${key}">`;
  const labelHtml = `<label for="pref-${key}">${label}</label>`;
  if (iosShell) return row(labelHtml, input);
  return row(labelHtml, `<div class="pref-limit">
    ${input}<select data-limit="${key}" aria-label="${label}预设">
      <option value="" disabled>预设</option>${choices.map(n => `<option value="${n}">${n}</option>`).join('')}
    </select></div>`);
}
function providerPanel(section) {
  const glyph = icon(section === 'chat' ? 'tutor' : 'dictation');
  return `<div class="provider-layout" id="pref-${section}" ${section === 'tts' ? 'hidden' : ''}>
    <div class="provider-sources" role="group" aria-label="提供商源"><h3>提供商源</h3>
      ${Object.entries(providerSources[section]).map(([id, source]) => `
        <button type="button" data-source="${id}" aria-pressed="false" disabled>
          <i aria-hidden="true">${glyph}</i><span><strong>${source.name}</strong><small>${source.detail}</small></span>
          <b data-default hidden>默认</b>
        </button>`).join('')}
    </div>
    <form id="pref-form-${section}" class="pref-form" autocomplete="off" novalidate>
      <fieldset class="pref-fields" disabled>${providerFields(section, 'pref-' + section, true)}</fieldset>
    </form></div>`;
}
function providerCenter() {
  return `<div class="provider-tabs" data-segment role="group" aria-label="提供商能力">
    <button type="button" data-capability="chat" aria-controls="pref-chat" aria-pressed="true">对话模型（AI 导师 / 制卡）</button>
    <button type="button" data-capability="tts" aria-controls="pref-tts" aria-pressed="false">文字转语音（TTS 日英朗读）</button>
  </div>${providerPanel('chat')}${providerPanel('tts')}`;
}

export class SettingsView {
  constructor(app) {
    this.app = app;
    this.container = document.getElementById('pane-settings');
    this.providerWrite = Promise.resolve();
  }

  async load() {
    const state = this.app.state;
    const anchors = iosShell ? '' : `<nav class="action-group pref-anchors" data-toolbar="modes" aria-label="设置分组">
        ${groups.map(([id, name]) => `<button aria-controls="pref-${id}" data-anchor="${id}">${name}</button>`).join('')}
      </nav>`;
    this.container.innerHTML = `
      ${anchors}
      <div class="pref-scroll"><div class="pref-document">
        <h1 class="document-title">偏好设置</h1>
        ${group('plan', [
          select('theme', '界面外观', [['dark', '石墨深色'], ['paper', '瓷白浅色'], ['rim', '理芽 · RIM']],
            iosShell ? '' : '<button type="button" class="pref-rim-badge" aria-pressed="false"><img src="assets/rim-listen.png" alt="" width="24" height="24">理芽 · RIM 彩蛋风格</button>'),
          limit('dailyNewLimit', '每日新词上限', [10, 20, 25, 35, 50, 80, 120]),
          limit('dailyReviewLimit', '每日复习上限', [50, 100, 200, 300, 500]),
          select('reviewMode', '默认刷词模式', MODES.map(m => [m.id, m.label])),
          toggle('autoPlayWord', '翻面自动朗读单词'),
          toggle('autoPlaySentence', '翻面自动朗读首条常规例句', '可与单词朗读同时开启，先读单词，再读例句。'),
        ].join(''))}
        ${group('reading', [
          toggle('dictationAlwaysMeaning', '听写默认显示中文释义消歧'),
          toggle('dictationSyncFsrs', '听写结果同步写入 FSRS'),
          row('<label for="pref-readerFontSize">阅读正文默认字号</label>',
            '<div class="pref-size"><input data-pref="readerFontSize" id="pref-readerFontSize" type="range" min="14" max="26" step="1"><output for="pref-readerFontSize"></output></div>'),
          select('readerSerif', '阅读正文字体', [['true', '明朝体'], ['false', '黑体']]),
          '<div class="pref-preview" aria-label="正文字体预览"><p lang="ja">窓を開けると、朝の光が差し込んだ。</p><p lang="en">Morning light came through the open window.</p></div>',
        ].join(''))}
        ${group('providers', providerCenter())}
        ${group('storage', [
          iosShell ? '' : row('数据目录', `<div class="pref-path"><code>${escapeHtml(state.directory || '暂无路径')}</code>
            <button class="btn btn-secondary" id="btn-reveal-dir">打开数据文件夹</button></div>`),
          iosShell ? '' : row('Anki 牌组', '<button class="btn btn-secondary" id="btn-sync-anki">选择 Anki 牌组</button>', '<span data-anki-status></span>'),
          iosShell ? '' : row('从完整 JSON 备份恢复', '<button class="btn btn-secondary" id="btn-restore-backup">恢复备份</button>'),
          row('备份与导出', '<div class="pref-buttons"><button class="btn btn-secondary" data-export="json">备份 JSON</button><button class="btn btn-secondary" data-export="tsv">导出词表 TSV</button></div>'),
        ].join(''))}
        ${group('guide', usageGuide())}
      </div></div>`;

    this.bindPreferences();
    this.bindNavigation();
    this.container.querySelectorAll('[data-capability]').forEach(button => {
      button.onclick = () => this.selectCapability(button.dataset.capability);
    });
    this.bindStorage();
    this.providers = {};
    this.syncProviderStatus(state.providers);
    publishToolbar(this.container);

    const chatForm = this.container.querySelector('#pref-form-chat');
    try {
      const initialStatus = state.providers.config ? state.providers : await rpc('providerStatus');
      if (!chatForm.isConnected) return;
      if (!state.providers.config) state.providers = initialStatus;
      const status = state.providers;
      for (const section of ['chat', 'tts']) this.bindProvider(section, status);
      void loadProviderVoices(chatForm, this.providers.tts);
    } catch (err) {
      if (!chatForm.isConnected) return;
      this.container.querySelectorAll('.pref-form output[role=status]').forEach(el => { el.textContent = err.message || String(err); });
    }
  }

  leave() {
    stopAudio();
    this.providers = {};
    this.container.replaceChildren();
  }

  bindPreferences() {
    this.container.querySelectorAll('[data-pref]').forEach(control => {
      const key = control.dataset.pref;
      this.syncPreference(key);
      control.onchange = () => {
        if (!control.reportValidity()) {
          showToast('请输入 0 到 100000 之间的整数', 'warn');
          this.syncPreference(key);
          return;
        }
        const value = control.type === 'checkbox' ? control.checked :
          control.type === 'number' ? control.valueAsNumber : control.value;
        this.app.savePreference(key, value);
      };
      if (key === 'readerFontSize') control.oninput = () => this.preview(control.value);
    });
    this.container.querySelector('.pref-rim-badge')?.addEventListener('click', () => this.app.savePreference('theme', 'rim'));
    this.container.querySelectorAll('[data-limit]').forEach(picker => {
      picker.onchange = () => this.app.savePreference(picker.dataset.limit, picker.value);
    });
  }

  syncPreference(key) {
    const control = this.container.querySelector(`[data-pref="${key}"]`);
    if (!control) return;
    const value = this.app.state.settings[key];
    if (key === 'theme') this.container.querySelector('.pref-rim-badge')?.setAttribute('aria-pressed', String(value === 'rim'));
    if (control.type === 'checkbox') control.checked = value === 'true';
    else if (control.value !== value) control.value = value;
    const picker = this.container.querySelector(`[data-limit="${key}"]`);
    if (picker) picker.value = [...picker.options].some(option => option.value === value) ? value : '';
    if (key === 'readerFontSize' || key === 'readerSerif') this.preview(this.app.state.settings.readerFontSize);
  }

  preview(size) {
    const box = this.container.querySelector('.pref-preview');
    box.style.fontSize = size + 'px';
    box.classList.toggle('jp-serif', this.app.state.settings.readerSerif !== 'false');
    box.classList.toggle('jp-sans', this.app.state.settings.readerSerif === 'false');
    this.container.querySelector('.pref-size output').textContent = size + ' px';
  }

  bindNavigation() {
    const scroller = this.container.querySelector('.pref-scroll');
    const buttons = [...this.container.querySelectorAll('[data-anchor]')];
    const sections = [...this.container.querySelectorAll('.pref-section')];
    const mark = id => buttons.forEach(button => {
      if (button.dataset.anchor === id) button.setAttribute('aria-current', 'location');
      else button.removeAttribute('aria-current');
    });
    buttons.forEach((button, index) => {
      button.onclick = () => sections[index].scrollIntoView({ block: 'start' });
    });
    for (const button of this.container.querySelectorAll('[data-guide-action]')) button.onclick = () => {
      const action = button.dataset.guideAction;
      if (action === 'import') return openImporter(this.app);
      if (action === 'dictation') return this.app.switchTab('dictation');
      this.selectCapability(action);
      this.container.querySelector('#pref-providers').scrollIntoView({block:'start'});
      this.container.querySelector(`#pref-${action} [data-source][aria-pressed=true]`)?.focus({preventScroll:true});
    };
    if (!buttons.length) return;
    scroller.onscroll = () => {
      const top = scroller.getBoundingClientRect().top + 26;
      const current = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 ? sections.at(-1) :
        sections.filter(section => section.getBoundingClientRect().top <= top).at(-1) || sections[0];
      mark(current.id.slice(5));
    };
    mark(groups[0][0]);
  }

  selectCapability(section) {
    const seg = this.container.querySelector('.provider-tabs');
    const thumb = !iosShell && snapshotSegThumb(seg);
    for (const tab of this.container.querySelectorAll('[data-capability]')) {
      const selected = tab.dataset.capability === section;
      tab.setAttribute('aria-pressed', String(selected));
      this.container.querySelector('#' + tab.getAttribute('aria-controls')).hidden = !selected;
    }
    animateSegThumb(seg, thumb);
  }

  bindProvider(section, status) {
    const form = this.container.querySelector('#pref-form-' + section);
    const output = form.querySelector('output[role=status]');
    const feedback = (text = '') => { output.textContent = text; };
    form.querySelector('fieldset').disabled = false;
    form.querySelector('[type=submit]').disabled = false;
    const panel = form.closest('.provider-layout');
    const sources = [...panel.querySelectorAll('[data-source]')];
    const advanced = form.querySelector('details');
    const keyLink = form.querySelector('[data-key-link]');
    const syncWrap = form.querySelector('[data-sync-pair]');
    const syncBox = form.elements.syncPair;
    const action = formAction(form, feedback);
    const fields = bindProviderFields(form, section, 'pref-' + section, status, [], action, feedback);
    const sourceId = () => section === 'chat' ? form.elements.preset.value : configuredSource(section, fields.fields());
    const officialMiniMax = id => {
      if (!providerSources[section][id]?.sync) return false;
      const endpointValue = (section === 'chat' ? form.elements.baseURL.value : form.elements.ttsBaseURL.value);
      return isOfficialMiniMaxURL(endpointValue, id === 'minimaxGlobal' || id === 'international');
    };
    const shouldAutoSync = (id, next) => officialMiniMax(id) &&
      (section === 'chat' ? next.config.engine === 'system' && !next.ttsKeyMask : !next.chatReady);
    function display(next, edited) {
      const id = sourceId();
      const meta = providerSources[section][id] || providerSources[section].custom || {};
      const active = configuredSource(section, next.config);
      for (const button of sources) {
        button.setAttribute('aria-pressed', String(button.dataset.source === id));
        button.querySelector('[data-default]').hidden = button.dataset.source !== active;
      }
      const ready = section === 'chat' ? next.chatReady : next.ttsReady;
      const badge = form.querySelector('[data-status]');
      badge.dataset.ready = String(!edited && id === active && ready);
      badge.textContent = id !== active ? '正在查看（保存后设为默认）' : edited ? '有未保存更改' : ready ? '当前默认' : '未配置';
      const customRelay = section === 'tts' && id === 'minimax' && !officialMiniMax(id);
      form.querySelector('[data-source-name]').textContent = customRelay ? 'MiniMax 兼容自定义节点' : (meta.name || id);
      keyLink.hidden = !meta.keyUrl || customRelay;
      keyLink.dataset.url = meta.keyUrl || '';
      keyLink.textContent = meta.linkLabel || '获取 API Key ↗';
      syncWrap.hidden = !officialMiniMax(id);
      const keyless = ['system', 'ollama', 'voicevox'].includes(id);
      form.querySelector('[data-keyless]').hidden = !keyless;
      form.elements[section + 'Key'].parentElement.hidden = keyless;
      const values = fields.fields();
      let summary;
      if (section === 'chat') summary = values.model ? '模型 ' + values.model : '请在高级选项中填写地址与模型';
      else if (id === 'system') summary = '本机日语 · 本机英语 ' + values.englishLocale;
      else {
        const defaults = speechDefaults[values.backend];
        const english = id === 'voicevox' ? '本机系统语音' : values.englishAiVoice || defaults[3];
        summary = [values.ttsModel, '日语 ' + (values.voice || defaults[2]), '英语 ' + english].filter(Boolean).join(' · ');
      }
      form.querySelector('[data-summary]').textContent = '预设 · ' + summary;
    }
    function edited() {
      form.dataset.edited = 'true';
      feedback();
      display(status, true);
    }
    keyLink.onclick = async () => {
      const url = keyLink.dataset.url;
      if (!url) return;
      try {
        const res = await rpc('openExternal', { url });
        if (res?.opened === false) showToast('未能打开浏览器，请手动访问：' + url, 'info', 5000);
      } catch (err) { showToast(err.message || String(err), 'warn'); }
    };
    this.providers[section] = {
      setVoices: fields.setVoices,
      reset(next) {
        status = next;
        fields.reset(next);
        delete form.dataset.edited;
        syncBox.checked = shouldAutoSync(sourceId(), next);
        display(next, false);
      },
      sync(next) {
        fields.sync(next, form.dataset.edited);
        status = next;
        if (!form.dataset.edited) syncBox.checked = shouldAutoSync(sourceId(), next);
        display(next, form.dataset.edited);
      },
    };
    for (const button of sources) {
      button.disabled = false;
      button.onclick = () => {
        const target = button.dataset.source;
        const resetRelay = section === 'tts' && target === 'minimax' && !officialMiniMax('minimax');
        if (form.hasAttribute('aria-busy') || (target === sourceId() && !resetRelay)) return;
        if (resetRelay) {
          form.elements.engine.value = 'ai';
          form.elements.backend.value = 'minimax';
          form.elements.backend.onchange();
        } else {
          fields.choose(target);
        }
        advanced.open = target === 'custom';
        syncBox.checked = shouldAutoSync(target, status);
        delete form.dataset.edited;
        feedback();
        display(status, false);
      };
    }
    advanced.open = sourceId() === 'custom';
    syncBox.checked = shouldAutoSync(sourceId(), status);
    form.addEventListener('input', edited);
    form.addEventListener('change', edited);
    display(status, false);
    form.onsubmit = e => {
      e.preventDefault();
      if (!fields.valid()) return;
      const values = fields.fields();
      const typedKey = section === 'chat' ? values.chatKey : values.ttsKey;
      const wantsSync = !syncWrap.hidden && syncBox.checked;
      if (wantsSync && !typedKey) {
        feedback('请粘贴一次 MiniMax API Key 以同步开启另一项，或取消勾选「同时开启」仅保存当前项。');
        return;
      }
      void action('正在保存…', async () => {
        const syncBoth = wantsSync && Boolean(typedKey);
        const args = syncBoth
          ? (section === 'chat'
            ? {
                ...values,
                engine: 'ai',
                backend: 'minimax',
                ttsBaseURL: values.baseURL,
                ttsModel: speechDefaults.minimax[1],
                voice: speechDefaults.minimax[2],
                englishAiVoice: speechDefaults.minimax[3],
                ttsKey: typedKey,
                clearTtsKey: false,
              }
            : {
                ...values,
                baseURL: values.ttsBaseURL,
                model: presets.minimax[2],
                chatKey: typedKey,
                clearChatKey: false,
              })
          : { section, ...values };
        const saving = this.providerWrite.then(() => rpc('providerSave', args));
        this.providerWrite = saving.catch(() => {});
        const result = await saving;
        status = result;
        fields.reset(result);
        delete form.dataset.edited;
        if (syncBoth) {
          this.providers[section === 'chat' ? 'tts' : 'chat']?.reset(result);
        }
        syncBox.checked = shouldAutoSync(sourceId(), result);
        display(result, false);
        announceProviderStatus(result);
        feedback(result.warning || (syncBoth ? '已同时保存 MiniMax 对话与语音' : '已保存'));
      });
    };
  }

  syncProviderStatus(status, refreshFields = false) {
    const anki = this.container.querySelector('[data-anki-status]');
    if (anki) anki.textContent = status.ankiAvailable ? '已挂载只读' : '未检测到';
    if (refreshFields) {
      for (const fields of Object.values(this.providers || {})) fields.sync(status);
    }
  }

  bindStorage() {
    const restore = this.container.querySelector('#btn-restore-backup');
    if (restore) restore.onclick = () => {
      const {body, action} = sheet('恢复完整备份？');
      body.innerHTML = '<p>恢复会覆盖当前词库与学习记录。系统将先在数据目录保留一份还原前快照。</p><div class="deck-buttons"><button class="btn btn-secondary" data-cancel>取消</button><button class="btn btn-primary" data-confirm>选择备份并恢复</button></div>';
      action('[data-cancel]', (dismiss) => dismiss());
      action('[data-confirm]', async (dismiss) => {
        const res = await rpc('restoreBackup');
        dismiss();
        if (!res.restored) return;
        await this.app.bootstrapData({restored:true});
        const {decks, cards, revlog} = res.counts;
        showToast(`已恢复 ${decks} 本词书、${cards} 个词条、${revlog} 条复习记录`, 'success');
      });
    };
    const reveal = this.container.querySelector('#btn-reveal-dir');
    if (reveal) reveal.onclick = async () => {
      try {
        const res = await rpc('revealData');
        if (res?.opened === false) throw Error('系统未能打开数据目录');
      } catch (err) { showToast(err.message || String(err), 'error'); }
    };
    this.container.querySelector('#btn-sync-anki')?.addEventListener('click', () => openAnki(this.app));
    for (const button of this.container.querySelectorAll('[data-export]')) button.onclick = async () => {
      try {
        const { saved } = await rpc('exportBackup', { format: button.dataset.export });
        if (saved) showToast(button.dataset.export === 'json' ? '完整学习备份已导出' : '词表 TSV 已导出', 'success');
      } catch (err) { showToast(err.message || String(err), 'error'); }
    };
  }
}
