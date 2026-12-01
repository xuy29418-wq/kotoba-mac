import { openAnki, openImporter } from './decks.js';
// ⌘5 Analytics Heatmap, FSRS Forecast & System Settings.

import { publishToolbar } from './chrome.js';
import { sessionList } from './sessions.js';
import { windowsShell, iosShell, rpc, showToast } from './bridge.js';
import { escapeHtml } from './japanese.js';

export class AnalyticsView {
  constructor({ container, getState, onSettingsChanged, onSynced }) {
    this.container = container;
    this.getState = getState;
    this.onSettingsChanged = onSettingsChanged;
    this.onSynced = onSynced;
    this.data = null;
  }

  async load() {
    try {
      this.data = await rpc('getAnalytics', {});
      this.render();
    } catch (err) {
      this.container.innerHTML = `<div class="empty-stage">加载统计数据失败：${escapeHtml(err.message || err)}</div>`;
    }
  }

  renderHeatmap(heatmap = []) {
    // Expects up to 180 days [{date, count}]
    const cells = heatmap.slice(-140);
    if (!cells.length) {
      return '<div class="muted-hint">开始刷词后将自动生成每日学习热力图</div>';
    }
    return `
      <div class="heatmap-grid">
        ${cells.map((d) => {
          const c = Number(d.count || 0);
          const lv = c === 0 ? 0 : c < 15 ? 1 : c < 40 ? 2 : c < 80 ? 3 : 4;
          return `<span class="hm-cell hm-${lv}" title="${escapeHtml(d.date)}：复习 ${c} 次"></span>`;
        }).join('')}
      </div>
      <div class="heatmap-legend">
        <span>少</span>
        <span class="hm-cell"></span>
        <span class="hm-cell hm-1"></span>
        <span class="hm-cell hm-2"></span>
        <span class="hm-cell hm-3"></span>
        <span class="hm-cell hm-4"></span>
        <span>多</span>
      </div>
    `;
  }

  renderForecast(forecast = []) {
    const maxDue = Math.max(10, ...forecast.map((f) => Number(f.due || 0)));
    return `
      ${forecast.length && forecast.every(day => !Number(day.due)) ? '<span class="forecast-empty">未来两周暂无到期词</span>' : ''}
      <div class="forecast-bars">
        ${forecast.slice(0, 14).map((f, idx) => {
          const due = Number(f.due || 0);
          const pct = Math.max(5, Math.round((due / maxDue) * 100));
          const shortDate = String(f.date || '').replace(/^0/, '').replace(/-0?/, '/');
          return `
            <div class="fc-col" title="${escapeHtml(f.date)} 预计到期 ${due} 词">
              <span class="fc-num">${due || ''}</span>
              <div class="fc-bar-wrap"><div class="fc-bar ${due ? '' : 'fc-zero'}" style="height:${due ? pct : 3}%"></div></div>
              <span class="fc-date">${idx === 0 ? '今天' : escapeHtml(shortDate)}</span>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  render() {
    const st = this.getState();
    const d = this.data || {};
    const decks = st.decks || [];
    const settings = st.settings || {};
    const providers = st.providers || {};
    const today = st.todayStats || {};

    const retentionPct = d.totalReviews > 0 && d.retentionRate != null ? `${Math.round(Number(d.retentionRate) * 100)}%` : '—';
    const avgSec = d.avgDurationMs ? `${(Number(d.avgDurationMs) / 1000).toFixed(1)}s` : '—';
    const sb = d.stateBreakdown || { new: 0, learning: 0, review: 0, mastered: 0 };

    this.container.innerHTML = `
      <div data-toolbar="modes" class="action-group">
        <button data-scroll-to="summary">学习概览</button><button data-scroll-to="settings">偏好设置</button>
      </div>
      <div class="analytics-scroll">
        <h1 class="document-title" id="analytics-summary">${iosShell ? '我的' : '学习概览'}</h1>
        <div class="kpi-grid bento">
          <div class="kpi-card">
            <span class="kpi-label">今日复习次数</span>
            <strong class="kpi-val">${today.reviewedCount || 0}</strong>
            <span class="kpi-sub">今日新学 ${today.newLearnedCount || 0} 词</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">连续打卡</span>
            <strong class="kpi-val">${today.streakDays || 0} <small>天</small></strong>
            <span class="kpi-sub">累计记录 ${d.totalReviews || 0} 次</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">记忆留存率</span>
            <strong class="kpi-val">${retentionPct}</strong>
            <span class="kpi-sub">FSRS 目标留存 90%</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">平均作答时间</span>
            <strong class="kpi-val">${avgSec}</strong>
            <span class="kpi-sub">已稳定掌握 ${sb.mastered || 0} 词</span>
          </div>
        </div>

        <div class="analytics-two-col">
          <section class="panel-card bento">
            <div class="panel-head">
              <h3>学习活动</h3>
              <span class="muted-hint">近 20 周</span>
            </div>
            <div class="chart-well">${this.renderHeatmap(d.heatmap || [])}</div>
          </section>

          <section class="panel-card bento">
            <div class="panel-head">
              <h3>到期预测</h3>
              <span class="muted-hint">未来 14 天</span>
            </div>
            <div class="chart-well">${this.renderForecast(d.forecast || [])}</div>
          </section>
        </div>

        ${windowsShell ? '' : '<section class="panel-card bento"><div class="panel-head"><h3>全部学习存档</h3></div><div class="session-list"></div></section>'}
        <div class="analytics-two-col">
          <section class="panel-card bento">
            <div class="panel-head">
              <h3>词书掌握进度</h3>
              <span class="muted-hint">${decks.length} 本</span>
            </div>
            <div class="deck-progress-list">
              ${decks.filter(dk => !dk.archived).map((dk) => {
                const total = Math.max(1, dk.total || 0);
                const pMaster = Math.round(((dk.masteredCount || 0) / total) * 100);
                const pLearn = Math.round((((dk.total - dk.newCount - (dk.masteredCount || 0)) || 0) / total) * 100);
                return `
                  <button class="deck-prog-row ${settings.activeDeckId === dk.id ? 'active' : ''}" data-pick-deck="${escapeHtml(dk.id)}">
                    <div class="row-between">
                      <strong>${escapeHtml(dk.title)}</strong>
                      <span class="muted-hint">总 ${dk.total} · 待新学 ${dk.newCount} · 今日到期 ${dk.dueCount}</span>
                    </div>
                    <div class="prog-bar-stack">
                      <span class="prog-seg-master" style="width:${pMaster}%"></span>
                      <span class="prog-seg-learn" style="width:${Math.max(0, pLearn)}%"></span>
                    </div>
                  </button>
                `;
              }).join('')}
            </div>
          </section>

          <section class="panel-card bento">
            <div class="panel-head">
              <h3 id="analytics-settings">偏好设置</h3>
              <span class="muted-hint">本机</span>
            </div>
            <div class="settings-form">
              <div class="setting-row">
                <span>每日新词上限</span>
                <select id="set-daily-new" class="select-sm">
                  ${['10', '20', '25', '35', '50', '80', '120'].map((n) => `<option value="${n}" ${String(settings.dailyNewLimit) === n ? 'selected' : ''}>每天 ${n} 个新词</option>`).join('')}
                </select>
              </div>
              <div class="setting-row">
                <span>界面外观</span>
                <select id="set-theme" class="select-sm">
                  <option value="dark" ${settings.theme !== 'paper' ? 'selected' : ''}>石墨灰</option>
                  <option value="paper" ${settings.theme === 'paper' ? 'selected' : ''}>瓷白</option>
                </select>
              </div>
              <div class="setting-row">
                <span>翻面自动朗读单词</span>
                <label class="apple-switch">
                  <input type="checkbox" aria-label="翻面自动朗读单词" id="set-autoplay-word" ${settings.autoPlayWord !== 'false' ? 'checked' : ''} />
                  <span class="apple-slider"></span>
                </label>
              </div>
              <div class="setting-row">
                <span>翻面自动朗读首条句子</span>
                <label class="apple-switch">
                  <input type="checkbox" aria-label="翻面自动朗读首条例句" id="set-autoplay-sent" ${settings.autoPlaySentence === 'true' ? 'checked' : ''} />
                  <span class="apple-slider"></span>
                </label>
              </div>
              <div class="setting-divider"></div>
              <div class="provider-badges">
                <span class="tag-subtle">AI：${providers.chatReady ? escapeHtml(providers.model || '已就绪') : '未配置'}</span>
                <span class="tag-subtle">语音：${escapeHtml(providers.voice || '系统语音')}</span>
                <span class="tag-subtle">Anki 离线媒体库：${providers.ankiAvailable ? '已挂载只读' : '未检测到'}</span>
              </div>
              <div class="row-gap-sm wrap-row" style="margin-top:10px">
                <button class="btn btn-secondary btn-sm" id="btn-provider-settings">AI 与语音偏好</button><button class="btn btn-ghost btn-sm" id="btn-sync-anki">${iosShell ? '导入词书' : '选择 Anki 牌组'}</button>
                <button class="btn btn-ghost btn-sm" id="btn-export-json">${iosShell ? '备份导出' : '备份 JSON'}</button>
                <button class="btn btn-ghost btn-sm" id="btn-reveal-dir">打开数据文件夹</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    if (!windowsShell) sessionList(this.container.querySelector('.session-list'),window.__kotobaApp);
    this.bindEvents();
    publishToolbar(this.container);
  }

  bindEvents() {
    this.container.querySelectorAll('[data-scroll-to]').forEach(button => {
      button.onclick = () => this.container.querySelector('#analytics-' + button.dataset.scrollTo).scrollIntoView({ block: 'start' });
    });
    const saveKey = async (k, v) => {
      try {
        await rpc('saveSettings', { settings: { [k]: String(v) } });
        this.onSettingsChanged?.({ [k]: String(v) });
        showToast('设置已更新', 'info', 1100);
      } catch (err) {
        showToast(`保存设置失败：${err.message || err}`, 'error');
      }
    };

    this.container.querySelector('#set-daily-new')?.addEventListener('change', (e) => saveKey('dailyNewLimit', e.target.value));
    this.container.querySelector('#set-theme')?.addEventListener('change', (e) => saveKey('theme', e.target.value));
    this.container.querySelector('#set-autoplay-word')?.addEventListener('change', (e) => saveKey('autoPlayWord', e.target.checked));
    this.container.querySelector('#set-autoplay-sent')?.addEventListener('change', (e) => saveKey('autoPlaySentence', e.target.checked));

    this.container.querySelectorAll('.deck-prog-row[data-pick-deck]').forEach((row) => {
      row.addEventListener('click', () => saveKey('activeDeckId', row.dataset.pickDeck));
    });

    this.container.querySelector('#btn-provider-settings').onclick = () => window.KotobaSetup.open();
    this.container.querySelector('#btn-sync-anki').onclick = () => (iosShell ? openImporter : openAnki)(window.__kotobaApp);

    this.container.querySelector('#btn-export-json')?.addEventListener('click', async () => {
      try {
        const res = await rpc('exportBackup', { format: 'json' });
        if (res?.saved) showToast('完整学习备份已导出', 'success');
      } catch (err) {
        showToast(`备份失败：${err.message || err}`, 'error');
      }
    });

    this.container.querySelector('#btn-reveal-dir')?.addEventListener('click', () => {
      rpc('revealData', {}).catch(() => {});
    });
  }
}
