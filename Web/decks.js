import { iosShell, rpc, showToast } from './bridge.js';
import { escapeHtml as esc } from './japanese.js';
import { language } from './language.js';
import { presentSheet } from './phone.js';

import { closeWithMotion } from './chrome.js';

export function sheet(title) {
  const d = document.createElement('dialog');
  d.className = 'deck-sheet';
  d.setAttribute('aria-label', title);
  d.innerHTML = iosShell
    ? `<button type="button" class="sheet-grabber" aria-label="关闭"><i></i></button><header><h2 tabindex="-1" autofocus>${esc(title)}</h2></header><section class="deck-content"></section><output class="deck-status" role="status"></output>`
    : `<header><h2>${esc(title)}</h2><button type="button" class="glass round" aria-label="关闭">×</button></header><section class="deck-content"></section><output class="deck-status" role="status"></output>`;
  const dismiss = e => closeWithMotion(d, e, () => d.close());
  d.querySelector('button').onclick = dismiss;
  if (!iosShell) d.addEventListener('cancel', e => {
    e.preventDefault();
    dismiss(e);
  });
  d.addEventListener('click', e => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss(e);
  });
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  if (iosShell) presentSheet(d);
  const find = selector => d.querySelector(selector);
  const status = message => { find('output').textContent = message; };
  function action(selector, run) {
    find(selector).onclick = async e => {
      const button = e.currentTarget;
      if (d.inert) return;
      button.disabled = true;
      try { await run(() => dismiss(e)); } catch (err) { status(err.message || String(err)); }
      finally { button.disabled = false; }
    };
  }
  return { d, find, status, action, body:find('.deck-content') };
}

export const deckDeletionMessage = title => '确认删除《' + title + '》及其词条、复习记录和词条对话？已完成的学习存档会保留。';

const langs = '<option value="auto">自动识别（日 / 英）</option><option value="ja">日语</option><option value="en">英语</option>';
function deckOptions(app) {
  return app.state.decks.map(d => `<option value="${esc(d.id)}">${esc(d.title)}</option>`).join('');
}
function fields() {
  return `<div class="deck-fields"><label>词书名称<input id="deck-name" maxlength="160"></label>
    <label>分组<input id="deck-group" value="我的词书"></label><label>词书语言<select id="deck-lang">${langs.slice(langs.indexOf('<option value="ja"'))}</select></label></div>`;
}
function values(find) {
  return {title:find('#deck-name').value.trim(),groupName:find('#deck-group').value.trim(),lang:find('#deck-lang').value};
}
export function phoneDeckEditor(app, deck) {
  const {body, find, action} = sheet(deck ? '编辑词书' : '新建空词书');
  body.innerHTML = fields() + '<button class="book-primary" id="deck-save">保存</button>';
  if (deck) {
    find('#deck-name').value = deck.title;
    find('#deck-group').value = deck.groupName;
    find('#deck-lang').value = deck.lang;
  }
  action('#deck-save', async (dismiss) => {
    if (deck) await app.shelf.patch(deck.id, values(find));
    else {
      const {deckId} = await rpc('saveDeck', values(find));
      await app.refreshSummary();
      await app.shelf.open(deckId);
    }
    dismiss();
  });
}

export function manageDecks(app) {
  const { find, body, action, status } = sheet('管理词书');
  body.innerHTML = `<label>词书<select id="deck-id"><option value="">新建词书…</option>${deckOptions(app)}</select></label>
    ${fields()}<div class="deck-buttons"><button class="btn btn-ghost" id="deck-delete">删除词书</button><button class="btn btn-secondary" id="deck-export">导出 JSON</button><button class="btn btn-primary" id="deck-save">保存</button></div>`;
  const select = find('#deck-id');
  function update() {
    const current = app.state.decks.find(x => x.id === select.value);
    const remove = find('#deck-delete');
    delete remove.dataset.confirm;
    remove.textContent = '删除词书';
    status('');
    find('#deck-name').value = current?.title || '';
    find('#deck-group').value = current?.groupName || '我的词书';
    find('#deck-lang').value = current?.lang || 'ja';
    find('#deck-delete').hidden = find('#deck-export').hidden = !current;
  }
  select.value = app.state.decks.some(x => x.id === app.state.settings.activeDeckId) ? app.state.settings.activeDeckId : '';
  select.onchange = update;
  update();
  action('#deck-save', async (dismiss) => {
    const {deckId} = await rpc('saveDeck',{ id:select.value, ...values(find) });
    dismiss(); await app.refreshSummary(); await app.selectDeck(deckId);
  });
  action('#deck-export', async () => {
    if ((await rpc('exportDeck', {id:select.value}))?.saved) showToast('词书已导出', 'success');
  });
  action('#deck-delete', async (dismiss) => {
    const b = find('#deck-delete');
    const deck = app.state.decks.find(item => item.id === select.value);
    if (!deck) return;
    if (b.dataset.confirm !== deck.id) {
      b.dataset.confirm = deck.id;
      status(deckDeletionMessage(deck.title));
      b.textContent = '确认删除';
      return;
    }
    await rpc('deleteDeck',{id:deck.id});
    dismiss(); await app.bootstrapData();
  });
}

export function openAnki(app) {
  const {body, status, action} = sheet('从 Anki 导入');
  rpc('listAnki').then(({decks}) => {
    body.innerHTML = decks.length ? decks.map((v,i) => `<label class="anki-row"><input type="checkbox" data-idx="${i}">${esc(v.profile)} · ${esc(v.title)}</label>`).join('') +
      '<button id="anki-import" class="btn btn-primary">导入所选牌组</button>' : '<p>未找到本机 Anki 牌组。也可在「结构化文件」中选择 .apkg。</p>';
    if (decks.length) action('#anki-import', async (dismiss) => {
      const selected = [...body.querySelectorAll(':checked')].map(e => decks[Number(e.dataset.idx)]);
      if (!selected.length) return status('请勾选牌组');
      for (const profile of new Set(selected.map(v => v.profile))) {
        await rpc('syncAnki',{profile,ids:selected.filter(v => v.profile === profile).map(v => v.id)});
      }
      dismiss(); await app.bootstrapData();
    });
  }).catch(e => status(e.message));
}

function chunks(text, size = 1800) {
  const chars = Array.from(text.trim()), parts = [];
  for (let i=0; i<chars.length; i+=size) parts.push(chars.slice(i,i+size).join(''));
  return parts;
}
const columns = {word:'单词',reading:'读音 / IPA',meaning:'中文释义',pos:'词性',pitch:'声调 / 级别',furigana:'振假名',variants:'变体',lang:'语言'};
export function openImporter(app) {
  const {d, body, find, status, action} = sheet('导入词书');
  d.id = 'import-center';
  let tab = 'ai', files = [], cards = [], choice = 'auto', page = 0, title = '', group = '', deckLang = '', target = '', draft = '', visual = false, generation = 0;
  const checked = new Set();
  const batchID = Array.from(crypto.getRandomValues(new Uint32Array(4)), x => x.toString(16)).join("-");
  function cancel() { generation++; void rpc('cancelExtraction',{id:batchID}).catch(() => {}); }
  d.addEventListener('close', cancel);
  function showInputs() {
    body.innerHTML = `<div class="mode-seg import-tabs"><button id="tab-ai" class="seg-btn ${tab === 'ai' ? 'active' : ''}">AI 智能整理</button><button id="tab-file" class="seg-btn ${tab === 'file' ? 'active' : ''}">结构化文件 · 免 AI</button></div>
      <label>目标语言<select id="import-lang">${langs}</select></label>
      ${tab === 'ai' ? `<label>粘贴词表、文章或笔记<textarea id="material" rows="5" placeholder="${iosShell ? '粘贴要整理的学习材料' : '在此粘贴文字，或将照片、文档拖入面板'}"></textarea></label>
        <label class="check-line"><input type="checkbox" id="vision">多模态视觉直读原图</label>` : ''}
      <div class="drop-area">${iosShell && tab === 'ai' ? `<div class="photo-actions"><button class="btn btn-secondary" id="pick-photos">选择相册照片</button>${window.__KOTOBA_CAMERA__ ? '<button class="btn btn-secondary" id="pick-camera">拍照</button>' : ''}</div>` : ''}<button class="btn btn-secondary" id="pick-files">${tab === 'ai' ? (iosShell ? '从文件选择' : '选择照片或文档') : '选择结构化文件'}</button>
      <small>${tab === 'ai' ? 'PNG · JPEG · HEIC · WebP · DOCX · PDF · TXT · MD' : 'TSV · CSV · APKG · Kotoba JSON'}</small><div id="file-list"></div></div>
      ${tab === 'ai' ? '<div class="deck-buttons"><button id="extract" class="btn btn-primary">开始整理</button></div>' : ''}`;
    find('#import-lang').value = choice;
    find('#import-lang').onchange = e => { choice = e.target.value; };
    for (const [id,next] of [['#tab-ai','ai'],['#tab-file','file']]) find(id).onclick = () => {
      if (next === tab) return;
      files=[]; tab=next; status(''); showInputs();
    };
    if (tab === 'ai') {
      find('#material').value = draft;
      find('#material').oninput = e => { draft=e.target.value; };
      find('#vision').checked = visual;
      find('#vision').onchange = e => { visual=e.target.checked; files=[]; listFiles(); };
      action('#extract', extract);
    }
    function listFiles() { find('#file-list').textContent = files.map(f => f.name).join(' · '); }
    listFiles();
    function receive(result) {
      if (!d.open || !result.length) return;
      if (tab === 'ai') { files.push(...result); listFiles(); return; }
      const file = result[0];
      if (file.rows) return mapping(file);
      if (file.books) {
        detach();
        body.innerHTML = `<label>从备份选择词书<select id="backup-deck">${file.books.map((book,i) => `<option value="${i}">${esc(book.name)} · ${book.cards.length} 词</option>`).join('')}</select></label>
          <button class="btn btn-primary" id="backup-preview">预览词条</button>`;
        action('#backup-preview', () => {
          const book = file.books[Number(find('#backup-deck').value)];
          if (!book) throw Error('备份没有词书');
          ready(book.cards, book.name, book.deck);
        });
        return;
      }
      if (!file.cards) throw Error('请选择支持的结构化文件');
      ready(file.cards, file.name, file.deck);
    }
    for (const source of ['photos', 'camera']) {
      if (find('#pick-' + source)) action('#pick-' + source, async () =>
        receive((await rpc('pickDeckFiles', { source, vision: visual })).files));
    }
    action('#pick-files', async () => receive((await rpc('pickDeckFiles',{structured:tab === 'file',vision:visual})).files));
    async function dropped(input) {
      const parsed = [];
      const firstOnly = tab === 'file' && input.length > 1;
      for (const f of firstOnly ? [input[0]] : input) {
        if (f.size > 100_000_000) throw Error('拖入文件暂限 100 MB，较大文件请使用选择按钮');
        const url = await new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=reject; reader.readAsDataURL(f); });
        const result = await rpc('readDeckFile',{name:f.name,bytes:url.slice(url.indexOf(',')+1),vision:visual});
        parsed.push(...result.files);
      }
      receive(parsed);
      if (firstOnly && d.open) {
        const notice = '一次仅导入一个结构化文件，本次选用「' + input[0].name + '」。';
        status([find('output').textContent, notice].filter(Boolean).join(' '));
      }
    }
    body.ondragover = e => e.preventDefault();
    body.ondrop = e => { e.preventDefault(); dropped(e.dataTransfer.files).catch(err => status(err.message)); };
    body.onpaste = e => { if (e.clipboardData.files.length) { e.preventDefault(); dropped(e.clipboardData.files).catch(err=>status(err.message)); } };
  }
  function detach() { body.ondrop = body.ondragover = body.onpaste = null; }
  function mapping(file) {
    const rows = file.rows;
    if (!rows.length) return status('文件没有数据行');
    detach();
    const width = rows.reduce((n,r)=>Math.max(n,r.length),0);
    const keys = Object.keys(columns);
    const header = rows[0].map(s => keys.find(k => k === s.trim().toLowerCase() || columns[k] === s.trim()) || '');
    body.innerHTML = `<h3>列映射</h3><p>${esc(file.name)} · 前五行</p><label class="check-line"><input id="skip-header" type="checkbox" ${header.includes('word')?'checked':''}>第一行是表头</label>
      <div class="preview-scroll"><table><thead><tr>${Array.from({length:width},(_,i)=>`<th><select data-col="${i}"><option value="">忽略</option>${keys.map(k => `<option value="${k}" ${(header.includes('word') ? header[i] : ['word',width===2?'meaning':'reading','meaning'][i]) === k ? 'selected' : ''}>${esc(columns[k])}</option>`).join('')}</select></th>`).join('')}</tr></thead>
      <tbody>${rows.slice(0,5).map(r=>`<tr>${r.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div><button class="btn btn-primary" id="map-preview">预览词条</button>`;
    action('#map-preview', () => {
      const map = [...body.querySelectorAll('[data-col]')].map(e => e.value);
      const used = map.filter(Boolean);
      if (!used.includes('word') || new Set(used).size !== used.length) throw Error('请选择单词列，每个字段仅映射一次');
      ready(rows.slice(find('#skip-header').checked ? 1 : 0).map(r=>Object.fromEntries(map.flatMap((k,i)=>k?[[k,r[i] || '']]:[]))),file.name);
    });
  }
  async function extract() {
    const batches = [...chunks(draft).map(text=>({text})),...files.flatMap(f=>f.image?[{text:'',images:[f.image]}]:(f.pages || []).flatMap(p=>chunks(p).map(text=>({text}))))];
    if (!batches.length) return status('请先添加文字、照片或文档');
    const gen = ++generation;
    detach();
    body.innerHTML='<h3>正在整理词条</h3><progress id="progress"></progress><button class="btn btn-ghost" id="cancel-job">取消整理</button>';
    find('#cancel-job').onclick=()=>{ cancel(); status('整理已取消'); showInputs(); };
    const out=[];
    try {
      for (const [i,batch] of batches.entries()) {
        status(`正在整理第 ${i+1} / ${batches.length} 批 · 已识别 ${out.length} 词`);
        find('#progress').max=batches.length; find('#progress').value=i;
        const res=await rpc('extractBatch',{...batch,lang:choice,id:batchID});
        if (gen !== generation || !d.open) return;
        out.push(...res.cards);
      }
      ready(out,files[0]?.name || '我的学习词书');
    } catch(err) {
      if (gen === generation && d.open) { showInputs(); status(err.message || String(err)); }
    }
  }
  function ready(rows, name, meta={}) {
    const seen=new Set();
    cards=rows.filter(c=>typeof c.word==='string' && c.word.trim()).map(c=>({...c,lang:language(choice==='auto'?c.lang:choice,c.word)}))
      .filter(c=>{const key=JSON.stringify([c.lang,c.word.normalize('NFKC').trim(),c.reading || '']);if(seen.has(key)) return false;seen.add(key);return true;});
    if (!cards.length) { showInputs(); return status('没有可导入的词条'); }
    title=name; group=meta.groupName || '我的词书'; deckLang=choice==='auto' ? meta.lang || cards[0].lang : choice;
    checked.clear(); cards.forEach((_,i)=>checked.add(i)); page=0; detach(); status(''); preview();
  }
  function preview() {
    d.querySelector(':scope > .preview-pagination')?.remove();
    const start=page*30, end=Math.min(cards.length,start+30);
    body.innerHTML=`<div class="deck-preview-head"><h3>校准词条</h3><small>${start+1}–${end} / ${cards.length}</small></div>
      <div class="preview-scroll"><table id="import-preview"><thead><tr><th>导入</th><th>语言</th><th>单词</th><th>读音 / IPA</th><th>词性</th><th>中文释义</th><th>例 / 形</th></tr></thead><tbody>
      ${cards.slice(start,end).map((c,i)=>`<tr data-i="${start+i}"><td><input type="checkbox" aria-label="导入此词" ${checked.has(start+i)?'checked':''}></td><td><select data-field="lang" aria-label="词条语言"><option value="ja">JP</option><option value="en" ${c.lang==='en'?'selected':''}>EN</option></select></td>
      ${['word','reading','pos','meaning'].map(k=>`<td><input aria-label="${columns[k]}" data-field="${k}" value="${esc(c[k])}"></td>`).join('')}
      <td>${(c.examples || []).filter(x=>x.type!=='変').length} / ${(c.examples || []).filter(x=>x.type==='変').length}</td></tr>`).join('')}</tbody></table></div>
      ${cards.length>30?'<div class="deck-buttons preview-pagination"><button id="prev">上一页</button><button id="next">下一页</button></div>':''}
      <label>导入位置<select id="target-deck"><option value="">新建词书</option>${deckOptions(app)}</select></label><div id="new-deck">${fields()}</div>
      <div class="deck-buttons"><button id="restart" class="btn btn-ghost">返回</button><button id="commit-import" class="btn btn-primary"></button></div>`;
    function tally(){ find('#commit-import').textContent=`确认导入 ${checked.size} 个词`; find('#commit-import').disabled=!checked.size; }
    tally();
    find('#import-preview').oninput = e=>{
      const row=e.target.closest('tr[data-i]'); if(!row) return;
      const i=Number(row.dataset.i);
      if(e.target.type==='checkbox'){ if(e.target.checked) checked.add(i); else checked.delete(i); tally(); }
      else if(e.target.dataset.field) cards[i][e.target.dataset.field]=e.target.value;
    };
    find('#target-deck').value=target;
    find('#new-deck').hidden=Boolean(target);
    find('#target-deck').onchange=e=>{target=e.target.value;find('#new-deck').hidden=Boolean(target);};
    for(const [id,value,set] of [['#deck-name',title,v=>title=v],['#deck-group',group,v=>group=v],['#deck-lang',deckLang,v=>deckLang=v]]) {
      find(id).value=value;find(id).oninput=e=>set(e.target.value);
    }
    if(cards.length>30) {
      if (iosShell) body.after(find('.preview-pagination'));
      find('#prev').disabled=!page;find('#next').disabled=end===cards.length;
      function turnPage(delta) {
        page += delta;
        preview();
        if (iosShell) find('.deck-preview-head').scrollIntoView({block:'start'});
      }
      find('#prev').onclick = () => turnPage(-1);
      find('#next').onclick = () => turnPage(1);
    }
    find('#restart').onclick = () => {
      d.querySelector(':scope > .preview-pagination')?.remove();
      showInputs();
    };
    action('#commit-import',async()=>{
      const selected=cards.filter((_,i)=>checked.has(i));
      const result=await rpc('importDeck',{cards:selected, ...(target?{deckId:target}:{deck:values(find)})});
      d.querySelector(':scope > .preview-pagination')?.remove();
      status(''); body.innerHTML=`<h3>已导入 ${result.saved} 个词</h3><div class="deck-buttons"><button id="start-dict" class="btn btn-secondary">开始听写</button><button id="start-study" class="btn btn-primary">开始刷词</button></div>`;
      await app.refreshSummary();
      for(const [id,view] of [['#start-study','study'],['#start-dict','dictation']]) action(id,async(dismiss)=>{dismiss();await app.selectDeck(result.deckId);await app.switchTab(view);});
    });
  }
  showInputs();
  return d;
}
