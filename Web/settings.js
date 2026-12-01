import { dictationKeys, iosShell, rpc, showToast, stopAudio } from './bridge.js';
import { icon, publishToolbar } from './chrome.js';
import { openAnki, openImporter, sheet } from './decks.js';
import { escapeHtml } from './japanese.js';
import { MODES } from './study.js';
import { announceProviderStatus, bindProviderFields, formAction, providerFields } from './setup.js';

const groups = [
  ['plan', '外观与学习', '外观与学习计划', 'theme'],
  ['reading', '听写与阅读', '听写与沉浸阅读', 'reader'],
  ['chat', '模型提供商', 'AI 导师 · 模型提供商', 'tutor'],
  ['tts', 'TTS 语音', '日英语音朗读 · TTS 服务', 'dictation'],
  ['storage', '数据与备份', '数据、Anki 与存储', 'inbox'],
  ['guide', '使用说明', '使用说明', 'help'],
];

function usageGuide() {
  const topics = [
    ['接入 AI 模型提供商（解析与制卡）', 'chat', '前往模型提供商设置', [
      '在「AI 导师 · 模型提供商」选择 DeepSeek / OpenAI / Gemini / Ollama 等预设，填写对应的 Base URL、模型名称与 AI 模型 API Key（注意：这里是文本解析用密钥，不要填成 MiniMax 语音密钥）。',
      '点击「测试连接」。若认证失败，检查密钥与服务地址是否属于同一家平台。测试成功后点击「保存 AI 设置」。',
    ]],
    ['把照片、文章整理成词书', 'import', '打开导入词书', [
      '打开「AI 智能整理」，选择日语或英语，粘贴文章或添加照片，再点击「开始整理」。',
      '照片默认在本机提取文字。勾选「多模态视觉直读原图」会把图片发给所选模型。',
      '在预览中校对释义、勾选词条，选择目标词书后确认导入。CSV、TSV 和 Anki 牌组可从「结构化文件 · 免 AI」导入。',
    ]],
    ['配置 TTS 语音朗读（含 MiniMax 国内 / 国际）', 'tts', '前往 TTS 语音设置', [
      '在「日英语音朗读 · TTS 服务」选择「AI 高质量语音 (TTS)」，它拥有完全独立的 TTS 密钥与音色配置，不影响上方 AI 导师。',
      '使用 MiniMax 时：国内开放平台账号（platform.minimaxi.com 充值积分）请选「国内开放平台」地址 https://api.minimaxi.com/v1；国际账号选 https://api.minimax.io/v1。音色 Voice ID 可直接用官方音色（如 Japanese_KindLady）或填自己克隆的音色 ID。',
      '使用本地 VOICEVOX 时先启动本机服务。点击「试听日语」或「试听英语」确认音色后，点击「保存语音设置」。',
    ]],
    ['用朗读练习听写', 'dictation', '进入双语听写', [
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
  const badge = ['chat', 'tts'].includes(id) ? `<span class="pref-status" data-status="${id}" role="status"></span>` : '';
  return `<section class="pref-section" id="pref-${id}" aria-labelledby="heading-${id}">
    <header><i aria-hidden="true">${icon(glyph)}</i><h2 id="heading-${id}">${title}</h2>${badge}</header>
    <div class="pref-card">${body}</div></section>`;
}

function row(label, control, hint = '') {
  return `<div class="pref-row"><div class="pref-label">${label}${hint ? `<small>${hint}</small>` : ''}</div>${control}</div>`;
}
function toggle(key, label, hint) {
  return row(`<label for="pref-${key}">${label}</label>`, `<label class="apple-switch">
    <input id="pref-${key}" data-pref="${key}" type="checkbox" role="switch"><span class="apple-slider"></span></label>`, hint);
}
function select(key, label, choices) {
  return row(`<label for="pref-${key}">${label}</label>`, `<select id="pref-${key}" data-pref="${key}">
    ${choices.map(([value, name]) => `<option value="${value}">${name}</option>`).join('')}</select>`);
}
function limit(key, label, choices) {
  return row(`<label for="pref-${key}">${label}</label>`, `<div class="pref-limit">
    <div class="pref-pills" role="group" aria-label="${label}快捷档位">${choices.map(n =>
      `<button type="button" data-limit="${key}" value="${n}">${n}</button>`).join('')}</div>
    <input type="number" inputmode="numeric" required min="0" max="100000" step="1" id="pref-${key}" data-pref="${key}"></div>`);
}
function providerForm(section) {
  const title = section === 'chat' ? '保存 AI 设置' : '保存语音设置';
  return `<form id="pref-form-${section}" class="pref-form" autocomplete="off" novalidate>
    <fieldset class="pref-fields" disabled>${providerFields(section, 'pref-' + section)}</fieldset>
    <footer><output role="status" aria-live="polite"></output><button type="submit" class="btn btn-primary" disabled>${title}</button></footer>
    </form>`;
}

export class SettingsView {
  constructor(app) {
    this.app = app;
    this.container = document.getElementById('pane-settings');
    this.providerWrite = Promise.resolve();
  }

  async load() {
    const state = this.app.state;
    this.container.innerHTML = `
      <nav class="action-group pref-anchors" data-toolbar="modes" aria-label="设置分组">
        ${groups.map(([id, name]) => `<button aria-controls="pref-${id}" data-anchor="${id}">${name}</button>`).join('')}
      </nav>
      <div class="pref-scroll"><div class="pref-document">
        <h1 class="document-title">偏好设置</h1>
        ${group('plan', [
          select('theme', '界面外观', [['dark', '深空灰'], ['paper', '瓷白']]),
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
        ${group('chat', providerForm('chat'))}
        ${group('tts', providerForm('tts'))}
        ${group('storage', [
          row('数据目录', `<div class="pref-path"><code>${escapeHtml(state.directory || '暂无路径')}</code>
            ${iosShell ? '' : '<button class="btn btn-secondary" id="btn-reveal-dir">打开数据文件夹</button>'}</div>`),
          row(iosShell ? '词书导入' : 'Anki 牌组', `<button class="btn btn-secondary" id="btn-sync-anki">${iosShell ? '导入词书' : '选择 Anki 牌组'}</button>`,
            iosShell ? '' : '<span data-anki-status></span>'),
          iosShell ? '' : row('从完整 JSON 备份恢复', '<button class="btn btn-secondary" id="btn-restore-backup">恢复备份</button>'),
          row('备份与导出', '<div class="pref-buttons"><button class="btn btn-secondary" data-export="json">备份 JSON</button><button class="btn btn-secondary" data-export="tsv">导出词表 TSV</button></div>'),
        ].join(''))}
        ${group('guide', usageGuide())}
      </div></div>`;

    this.bindPreferences();
    this.bindNavigation();
    this.bindStorage();
    this.providers = {};
    this.syncProviderStatus(state.providers);
    publishToolbar(this.container);

    const chatForm = this.container.querySelector('#pref-form-chat');
    try {
      const [initialStatus, data] = await Promise.all([
        state.providers.config ? state.providers : rpc('providerStatus'),
        rpc('providerVoices').catch(err => { showToast('无法读取本机音色：' + err.message, 'warn'); return {}; }),
      ]);
      if (!chatForm.isConnected) return;
      if (!state.providers.config) state.providers = initialStatus;
      const status = state.providers;
      for (const section of ['chat', 'tts']) this.bindProvider(section, status, data.voices || []);
      this.syncProviderStatus(status);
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
    this.container.querySelectorAll('[data-limit]').forEach(button => {
      button.onclick = () => this.app.savePreference(button.dataset.limit, button.value);
    });
  }

  syncPreference(key) {
    const control = this.container.querySelector(`[data-pref="${key}"]`);
    if (!control) return;
    const value = this.app.state.settings[key];
    if (control.type === 'checkbox') control.checked = value === 'true';
    else if (control.value !== value) control.value = value;
    if (control.type === 'number') {
      this.container.querySelectorAll(`[data-limit="${key}"]`).forEach(button =>
        button.setAttribute('aria-pressed', String(button.value === value)));
    }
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
      const section = this.container.querySelector('#pref-' + action);
      section.scrollIntoView({block:'start'});
      section.querySelector('select, input')?.focus({preventScroll:true});
    };
    scroller.onscroll = () => {
      const top = scroller.getBoundingClientRect().top + 26;
      const current = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 ? sections.at(-1) :
        sections.filter(section => section.getBoundingClientRect().top <= top).at(-1) || sections[0];
      mark(current.id.slice(5));
    };
    mark(groups[0][0]);
  }

  bindProvider(section, status, voices) {
    const form = this.container.querySelector('#pref-form-' + section);
    const output = form.querySelector('output[role=status]');
    const feedback = (text = '') => { output.textContent = text; };
    form.querySelector('fieldset').disabled = false;
    form.querySelector('[type=submit]').disabled = false;
    const action = formAction(form, feedback);
    const fields = bindProviderFields(form, section, 'pref-' + section, status, voices, action, feedback);
    this.providers[section] = fields;
    const edited = () => {
      form.dataset.edited = 'true';
      feedback();
      this.syncProviderStatus(this.app.state.providers);
    };
    form.addEventListener('input', edited);
    form.addEventListener('change', edited);
    form.onsubmit = e => {
      e.preventDefault();
      if (!fields.valid()) return;
      void action('正在保存…', async () => {
        const args = { section, ...fields.fields() };
        const saving = this.providerWrite.then(() => rpc('providerSave', args));
        this.providerWrite = saving.catch(() => {});
        const result = await saving;
        fields.reset(result);
        delete form.dataset.edited;
        announceProviderStatus(result);
        feedback(result.warning || '已保存');
      });
    };
  }

  syncProviderStatus(status, refreshFields = false) {
    const anki = this.container.querySelector('[data-anki-status]');
    if (anki) anki.textContent = status.ankiAvailable ? '已挂载只读' : '未检测到';
    for (const section of ['chat', 'tts']) {
      const badge = this.container.querySelector(`[data-status="${section}"]`);
      if (!badge) continue;
      const edited = this.container.querySelector('#pref-form-' + section).dataset.edited;
      if (refreshFields) this.providers?.[section]?.sync(status, edited);
      const ready = section === 'chat' ? status.chatReady : status.ttsReady;
      badge.dataset.ready = String(!edited && Boolean(ready));
      badge.textContent = edited ? '有未保存的更改' : ready ? (section === 'chat' ? '已配置' : status.voice || '已就绪') : '未配置';
    }
  }

  bindStorage() {
    const restore = this.container.querySelector('#btn-restore-backup');
    if (restore) restore.onclick = () => {
      const {d, body, action} = sheet('恢复完整备份？');
      body.innerHTML = '<p>恢复会覆盖当前词库与学习记录。系统将先在数据目录保留一份还原前快照。</p><div class="deck-buttons"><button class="btn btn-secondary" data-cancel>取消</button><button class="btn btn-primary" data-confirm>选择备份并恢复</button></div>';
      action('[data-cancel]', () => d.close());
      action('[data-confirm]', async () => {
        const res = await rpc('restoreBackup');
        d.close();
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
    this.container.querySelector('#btn-sync-anki').onclick = () => (iosShell ? openImporter : openAnki)(this.app);
    for (const button of this.container.querySelectorAll('[data-export]')) button.onclick = async () => {
      try {
        const { saved } = await rpc('exportBackup', { format: button.dataset.export });
        if (saved) showToast(button.dataset.export === 'json' ? '完整学习备份已导出' : '词表 TSV 已导出', 'success');
      } catch (err) { showToast(err.message || String(err), 'error'); }
    };
  }
}
