import { nativeChrome } from './phone.js';
// ⌘5 Analytics Heatmap, FSRS Forecast & Deck Mastery.

import { icon, publishToolbar } from './chrome.js';
import { sessionList } from './sessions.js';
import { iosShell, rpc, showToast } from './bridge.js';
import { escapeHtml } from './japanese.js';

export class AnalyticsView {
  constructor({ container, getState, openSettings, selectDeck }) {
    this.container = container;
    this.getState = getState;
    this.openSettings = openSettings;
    this.selectDeck = selectDeck;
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
    const settingsButton = `<button id="btn-provider-settings" class="btn btn-ghost">${icon('settings')} 打开偏好设置</button>`;
    const today = st.todayStats || {};

    const retentionPct = d.totalReviews > 0 && d.retentionRate != null ? `${Math.round(Number(d.retentionRate) * 100)}%` : '—';
    const avgSec = d.avgDurationMs ? `${(Number(d.avgDurationMs) / 1000).toFixed(1)}s` : '—';
    const sb = d.stateBreakdown || { new: 0, learning: 0, review: 0, mastered: 0 };

    this.container.innerHTML = iosShell ? `
      <div class="analytics-scroll profile-stats">
        <div class="row-between"><h1 class="document-title" id="analytics-summary">我的</h1>${nativeChrome ? '' : settingsButton}</div>
        <div class="profile-metrics">
          <section><h2>今日复习</h2><strong>${today.reviewedCount || 0}</strong><small>今日新学 ${today.newLearnedCount || 0} 词</small></section>
          <section><h2>连续学习</h2><strong>${today.streakDays || 0}<small> 天</small></strong></section>
        </div>
        <section><h2>学习存档</h2><div class="session-list"></div></section>
        <section><div class="panel-head"><h2>学习活动</h2><small>近 20 周</small></div>
          <div class="chart-well">${this.renderHeatmap(d.heatmap || [])}</div></section>
        <details><summary>详细统计</summary>
          <dl><div><dt>记忆留存率</dt><dd>${retentionPct}</dd></div><div><dt>平均作答时间</dt><dd>${avgSec}</dd></div></dl>
          <h3>未来两周到期预测</h3><div class="chart-well">${this.renderForecast(d.forecast || [])}</div>
        </details>
      </div>` : `
      <div data-toolbar="modes" class="action-group">${settingsButton}</div>
      <div class="analytics-scroll">
        <div class="row-between"><h1 class="document-title" id="analytics-summary">学习统计</h1>
        </div>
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

        <section class="panel-card bento"><div class="panel-head"><h3>全部学习存档</h3></div><div class="session-list"></div></section>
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
                <button class="deck-prog-row ${settings.activeDeckId === dk.id ? 'active' : ''}" data-pick-deck="${escapeHtml(dk.id)}" ${settings.activeDeckId === dk.id ? 'aria-current="true"' : ''}>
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
      </div>
    `;

    sessionList(this.container.querySelector('.session-list'),window.__kotobaApp);
    this.bindEvents();
    publishToolbar(this.container);
  }

  bindEvents() {
    const settings = this.container.querySelector('#btn-provider-settings');
    if (settings) settings.onclick = this.openSettings;
    this.container.querySelectorAll('[data-pick-deck]').forEach(row => {
      row.onclick = () => this.selectDeck(row.dataset.pickDeck).catch(err => showToast(err.message || String(err), 'error'));
    });
  }
}
