import { iosShell, rpc, showToast } from './bridge.js';
import { sheet } from './decks.js';
import { icon } from './chrome.js';
import { escapeHtml as esc } from './japanese.js';

const names = { study: '刷词', dictation: '听写', mock: '模拟考' };
export const roundId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
export function practiceItem(card, status, typed = '') {
  return {cardId: card.id, word: card.word, reading: card.reading, meaning: card.meaning, status, typed};
}
export async function practiceCardsById(deckId, ids) {
  const cards = [];
  for (let offset = 0; offset < ids.length; offset += 1000) {
    const cardIds = ids.slice(offset, offset + 1000);
    const page = await rpc('searchCards', {deckId, cardIds, limit:cardIds.length, excludeSuspended:true});
    cards.push(...page.cards);
  }
  return cards;
}
export function formatTime(stamp) {
  const d = new Date(stamp * 1000);
  const day = d.toDateString() === new Date().toDateString() ? '今天' : d.toLocaleDateString('zh-CN');
  return day + ' ' + d.toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit', hour12:false});
}
export function sessionList(host, app, {deckId, recent = false, parentDialog} = {}) {
  let offset = 0;
  host.replaceChildren();
  async function load() {
    const {sessions} = await rpc('listStudySessions', {deckId:deckId || '', limit:recent ? 4 : 31, offset});
    if (!host.isConnected) return;
    host.querySelector('.more-records')?.remove();
    if (!sessions.length && !offset) {
      host.innerHTML = '<p class="archive-empty">完成一轮刷词或听写后，学习记录会自动归档到这里</p>';
      return;
    }
    for (const s of sessions.slice(0,30)) {
      const row = document.createElement('button');
      row.className = 'archive-row';
      const meta = (deckId ? '' : s.deckTitle + ' · ') + formatTime(s.createdAt);
      row.innerHTML = `<i class="record-icon">${icon(s.kind === 'mock' ? 'exam' : s.kind)}</i>
        <span><strong>${names[s.kind]} · ${s.totalCount} 词</strong><small>${esc(meta)}</small></span>
        <b>${s.kind === 'study' ? '记住 ' + s.correctCount : s.score + ' 分'}</b><em>›</em>`;
      row.onclick = () => showSession(app, s, false, parentDialog);
      host.append(row);
    }
    offset += Math.min(30,sessions.length);
    if (sessions.length > 30) {
      const more = document.createElement('button');
      more.className = 'btn more-records'; more.textContent = '更早的存档';
      more.onclick = () => { more.disabled = true; load().catch(err => { more.disabled = false; showToast(String(err),'error'); }); };
      host.append(more);
    }
  }
  return load().catch(err => { host.textContent = '存档读取失败 · ' + err.message; });
}

export function summaryMarkup(session) {
  const seconds = Math.round(session.durationMs / 1000);
  return `<p class="record-date">${esc(session.deckTitle)} · ${esc(formatTime(session.createdAt))}</p>
    <div class="summary-stats"><div><strong>${session.totalCount}</strong><span>本轮词数</span></div>
      <div><strong>${session.score}<small>${session.kind === 'study' ? '%' : '分'}</small></strong><span>${session.kind === 'study' ? '正确率' : '得分'}</span></div>
      <div><strong>${Math.floor(seconds / 60)}<small>:</small>${String(seconds % 60).padStart(2,'0')}</strong><span>用时</span></div></div>
    <div class="session-words">${session.items.map(i => `<div class="saved-word"><div><strong>${esc(i.word)}</strong> <small>${esc(i.reading || '')}</small>
      <p>${esc(i.meaning || '')}</p>${i.expected && i.expected !== i.word ? '<small>目标词形 · '+esc(i.expected)+'</small>' : ''}
      ${i.typed && i.status !== 'perfect' ? '<small>作答 · ' + esc(i.typed) + '</small>' : ''}</div>
      <span class="${i.status === 'perfect' ? 'remembered' : 'reinforce'}">${i.status === 'perfect' ? '✓' : '需强化'}</span></div>`).join('')}</div>`;
}

export function showSession(app, session, fresh = false, parentDialog) {
  const {d, body, action} = sheet(fresh ? '本轮学习已存档' : '学习存档');
  d.classList.add('session-sheet');
  const study = app.views.study;
  const canUndo = iosShell && fresh && session.kind === 'study' && study.saved?.id === session.id && app.state.todayStats?.canUndo;
  const missed = session.items.filter(i => i.status !== 'perfect');
  body.innerHTML = summaryMarkup(session) + `${canUndo ? '<button class="book-secondary" data-undo>撤销上一张评分</button>' : ''}
    <div class="record-actions">${missed.length ? '<button class="book-secondary" id="retry-missed">只重练错词</button>' : ''}
      <button class="book-primary" id="record-home">${iosShell ? '返回词书首页' : '前往词书架'}</button></div>`;
  if (iosShell) {
    const words = body.querySelector('.session-words');
    const fade = () => words.classList.toggle('more-below', words.scrollHeight - words.scrollTop - words.clientHeight > 1);
    const size = new ResizeObserver(fade);
    size.observe(words);
    words.addEventListener('scroll', fade, {passive:true});
    d.addEventListener('close', () => size.disconnect(), {once:true});
  }
  if (canUndo) action('[data-undo]', async (dismiss) => {
    await study.undo();
    if (!study.saved) dismiss();
  });
  action('#record-home', async (dismiss) => {
    dismiss();
    parentDialog?.close();
    if (iosShell) await app.deckHome(session.deckId);
    else await app.switchTab('bookshelf');
  });
  if (missed.length) action('#retry-missed', async (dismiss) => {
    const ids = [...new Set(missed.map(i => i.cardId))];
    const cards = await practiceCardsById(session.deckId, ids);
    if (!d.open) return;
    if (!cards.length) throw Error('这些词条已挂起或移出词书，原始作答仍保存在这里');
    dismiss();
    parentDialog?.close();
    await app.startRetry(session, cards);
  });
}
