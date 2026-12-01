import { openAnki, openImporter } from './decks.js';
import { iosShell, rpc, showToast } from './bridge.js';
import { escapeHtml } from './japanese.js';

function usageGuide() {
  const topics = [
    ['接入 AI 服务', [
      '打开「AI 与语音偏好」。在「配置 AI 导师」中选择服务预设，核对服务商提供的 Base URL 和模型名称，再填入该服务的 API Key。',
      '点「测试连接」。若提示认证失败，核对密钥和地址是否属于同一家服务；若提示模型不存在，核对该账户能使用的模型名称。',
      '点「下一步」。只做词书时，保留本机系统语音即可；点「保存设置」后再开始导入。'
    ], 'provider', '打开 AI 与语音偏好'],
    ['把照片、文章整理成词书', [
      '打开「导入词书 → AI 智能整理」，选择日语或英语。第一次可先粘贴一句 “I opened the window.”，再点「开始整理」。',
      '也可以选择照片或文档。默认先在本机提取文字，再把文字发给所选服务；勾选「多模态视觉直读原图」会发送图片，需要支持图片的模型。',
      '在预览里核对词义、修改词条，勾选要保留的词。选定目标词书或创建新词书，点「确认导入」。CSV、TSV、Anki 牌组可从「结构化文件 · 免 AI」导入。'
    ], 'import', '打开导入词书'],
    ['配置 AI 朗读（TTS）', [
      '打开「AI 与语音偏好」，点「下一步」进入「设置日英朗读」，选择「AI 高质量语音」。',
      '选 OpenAI 兼容 TTS 或 MiniMax 时，填写语音服务的地址、模型、音色和语音 API Key。聊天和语音分别配置。使用本地 VOICEVOX 时，先启动本机服务，再选择音色。',
      '按词书语言点「试听日语」或「试听英语」，听到预期音色后点「保存设置」。词条自带的录音会优先播放；云端朗读不可用时会尝试系统语音。'
    ], 'provider', '打开朗读设置向导'],
    ['用朗读练习听写', [
      '先在侧栏选中词书，再进「双语听写」。选「原形听写」，点「重听原声」或按 Alt+R，听当前词。',
      '在输入框写下听到的词。日语输入法组词时先按 Enter 确认候选词，完成后再按 Enter 核对。需要上下文时，有例句的词可按 Alt+Shift+R 重听例句。',
      '卡住时点「提示」；核对后进入下一题。「听写选项」中可打开释义提示，或让听写结果计入复习计划。'
    ], 'dictation', '进入双语听写']
  ];
  return `<div class="guide-topics">${topics.map(([title, steps, action, label], i) => `
    <details name="kotoba-guide" ${i === 0 ? 'open' : ''}><summary>${title}</summary>
      <ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>
      <button class="btn btn-secondary btn-sm" data-guide-action="${action}">${label}</button>
    </details>`).join('')}</div>`;
}

export function settingsContent({ settings, providers }, standalone, selected = 'learning') {
  const learning = `
<div class="setting-row">
  <label for="set-daily-new">每日新词上限</label>
  <select id="set-daily-new" class="select-sm">
    ${['10', '20', '25', '35', '50', '80', '120'].map((n) => `<option value="${n}" ${String(settings.dailyNewLimit) === n ? 'selected' : ''}>每天 ${n} 个新词</option>`).join('')}
  </select>
</div>
<div class="setting-row">
  <label for="set-theme">界面外观</label>
  <select id="set-theme" class="select-sm">
    <option value="dark" ${settings.theme !== 'paper' ? 'selected' : ''}>石墨灰</option>
    <option value="paper" ${settings.theme === 'paper' ? 'selected' : ''}>瓷白</option>
  </select>
</div>`;
  const playback = `<div class="setting-row">
  <label for="set-autoplay-word">翻面自动朗读单词</label>
  <label class="apple-switch">
    <input type="checkbox" aria-label="翻面自动朗读单词" id="set-autoplay-word" ${settings.autoPlayWord !== 'false' ? 'checked' : ''} />
    <span class="apple-slider"></span>
  </label>
</div>
<div class="setting-row">
  <label for="set-autoplay-sent">翻面自动朗读首条例句</label>
  <label class="apple-switch">
    <input type="checkbox" aria-label="翻面自动朗读首条例句" id="set-autoplay-sent" ${settings.autoPlaySentence === 'true' ? 'checked' : ''} />
    <span class="apple-slider"></span>
  </label>
</div>`;
  const services = `
<div class="provider-badges">
  <span class="tag-subtle">AI：${providers.chatReady ? escapeHtml(providers.model || '已就绪') : '未配置'}</span>
  <span class="tag-subtle">语音：${escapeHtml(providers.voice || '系统语音')}</span>
</div>
<div class="row-gap-sm wrap-row">
  <button class="btn btn-secondary btn-sm" id="btn-provider-settings">AI 与语音偏好</button>
</div>`;
  const data = `
<div class="provider-badges"><span class="tag-subtle anki-status">Anki 离线媒体库：${providers.ankiAvailable ? '已挂载只读' : '未检测到'}</span></div>
<div class="row-gap-sm wrap-row">
  <button class="btn btn-ghost btn-sm" id="btn-sync-anki">${iosShell ? '导入词书' : '选择 Anki 牌组'}</button>
  <button class="btn btn-ghost btn-sm" id="btn-export-json">${iosShell ? '备份导出' : '备份 JSON'}</button>
  <button class="btn btn-ghost btn-sm" id="btn-reveal-dir">打开数据文件夹</button>
</div>`;
  if (!standalone) return `<section class="panel-card bento">
    <div class="panel-head"><h3 id="analytics-settings">偏好设置</h3><span class="muted-hint">本机</span></div>
    <div class="settings-form">${learning}${playback}<div class="setting-divider"></div>${services}${data}</div>
  </section>`;
  const groups = [
    ['learning', '学习与外观', learning],
    ['audio', 'AI 与朗读', playback + services],
    ['library', '词库与备份', data],
    ['guide', '使用指南', selected === 'guide' ? usageGuide() : ''],
  ];
  const [active, heading, content] = groups.find(([id]) => id === selected) || groups[0];
  return `<div class="analytics-scroll win-settings">
    <h1 class="document-title">设置</h1>
    <div class="preferences-layout">
      <nav aria-label="设置分类" class="preferences-index">
        ${groups.map(([id, title]) => `<button data-pref-group="${id}" aria-controls="preferences-content" ${id === active ? 'aria-current="page"' : ''}>${title}</button>`).join('')}
      </nav>
      <section id="preferences-content" class="panel-card" aria-labelledby="preferences-heading">
        <h2 id="preferences-heading">${heading}</h2><div class="settings-form">${content}</div>
      </section>
    </div>
  </div>`;
}

export function bindSettings(container, saveKey) {
  container.querySelector('#set-daily-new')?.addEventListener('change', (e) => saveKey('dailyNewLimit', e.target.value));
  container.querySelector('#set-theme')?.addEventListener('change', (e) => saveKey('theme', e.target.value));
  container.querySelector('#set-autoplay-word')?.addEventListener('change', (e) => saveKey('autoPlayWord', e.target.checked));
  container.querySelector('#set-autoplay-sent')?.addEventListener('change', (e) => saveKey('autoPlaySentence', e.target.checked));

  container.querySelector('#btn-provider-settings')?.addEventListener('click', () => window.KotobaSetup.open());
  container.querySelector('#btn-sync-anki')?.addEventListener('click', () => (iosShell ? openImporter : openAnki)(window.__kotobaApp));

  container.querySelector('#btn-export-json')?.addEventListener('click', async () => {
    try {
      const res = await rpc('exportBackup', { format: 'json' });
      if (res?.saved) showToast('完整学习备份已导出', 'success');
    } catch (err) {
      showToast(`备份失败：${err.message || err}`, 'error');
    }
  });

  container.querySelector('#btn-reveal-dir')?.addEventListener('click', () => {
    rpc('revealData', {}).catch(err => showToast(`打开文件夹失败：${err.message || err}`, 'error'));
  });
}
