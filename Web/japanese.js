// Japanese typography helpers: Ruby furigana parser, mora tokenizer, and Precision SVG Pitch Accent diagrammer.

export const ICON_SPEAKER = `<svg class="ico-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;

export const ICON_SEARCH = `<svg class="ico-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"></circle><line x1="20" y1="20" x2="16.5" y2="16.5"></line></svg>`;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unescapeAnki(str) {
  return String(str ?? '')
    .replace(/\\([\[\]_*`\\])/g, '$1')
    .replace(/&nbsp;/gi, ' ');
}

function renderRubyChunk(raw, hideRt = false) {
  const normalized = raw.replace(/ (?=[^\s\[\]]+\[[^\]]+\])/g, '');
  const re = /([一-龯々ヶ〆〇][^\s\[\]<>。、！？「」『』（）・]*|[ァ-ヴー]+|[^\s\[\]ぁ-ゖ。、！？「」『』（）・]+)\[([^\]]+)\]/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(normalized)) !== null) {
    if (m.index > last) {
      out += escapeHtml(normalized.slice(last, m.index));
    }
    const base = escapeHtml(m[1]);
    const rt = escapeHtml(m[2]);
    out += hideRt
      ? `<span class="ruby-plain">${base}</span>`
      : `<ruby>${base}<rt>${rt}</rt></ruby>`;
    last = m.index + m[0].length;
  }
  if (last < normalized.length) {
    out += escapeHtml(normalized.slice(last));
  }
  return out;
}

export function renderFurigana(input, { hideRt = false } = {}) {
  if (!input) return '';
  const cleaned = unescapeAnki(input)
    .replace(/<\s*strong\s*>/gi, '<b>')
    .replace(/<\s*\/\s*strong\s*>/gi, '</b>')
    .replace(/<(?!\/?b\b)[^>]*>/gi, '');

  const tokens = cleaned.split(/(<\/?b>)/i);
  let inBold = false;
  let html = '';
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === '<b>') {
      if (!inBold) {
        html += '<mark class="kw-hl">';
        inBold = true;
      }
    } else if (lower === '</b>') {
      if (inBold) {
        html += '</mark>';
        inBold = false;
      }
    } else if (tok) {
      html += renderRubyChunk(tok, hideRt);
    }
  }
  if (inBold) html += '</mark>';
  return html;
}

export function stripFuriganaToPlain(input) {
  if (!input) return '';
  return unescapeAnki(input)
    .replace(/<[^>]*>/g, '')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/ (?=[一-龯々ヶ〆〇ぁ-ゖァ-ヴー])/g, '')
    .trim();
}

const SMALL_COMBINERS = new Set([
  'ゃ', 'ゅ', 'ょ', 'ぁ', 'ぃ', 'ぅ', 'ぇ', 'ぉ', 'ゎ', 'ゕ', 'ゖ',
  'ャ', 'ュ', 'ョ', 'ァ', 'ィ', 'ゥ', 'ェ', 'ォ', 'ヮ', 'ヵ', 'ヶ',
]);

export function splitMorae(kana) {
  const clean = String(kana ?? '')
    .replace(/[\s・〜～（）()\[\]「」]/g, '')
    .trim();
  const chars = Array.from(clean);
  const morae = [];
  for (const ch of chars) {
    if (SMALL_COMBINERS.has(ch) && morae.length > 0) {
      morae[morae.length - 1] += ch;
    } else {
      morae.push(ch);
    }
  }
  return morae;
}

const CIRCLED_MAP = {
  '⓪': 0, '①': 1, '②': 2, '③': 3, '④': 4,
  '⑤': 5, '⑥': 6, '⑦': 7, '⑧': 8, '⑨': 9,
  '⑩': 10,
};

export function parsePitchAccents(pitchStr) {
  if (!pitchStr) return [];
  const res = [];
  for (const ch of Array.from(String(pitchStr))) {
    if (ch in CIRCLED_MAP) {
      res.push(CIRCLED_MAP[ch]);
    }
  }
  if (res.length > 0) return res;
  const nums = String(pitchStr).match(/\d+/g);
  return nums ? nums.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n)) : [];
}

/**
 * Precision NHK / Apple-dictionary style continuous SVG Pitch Accent contour.
 */
export function renderPitchDiagram(reading, pitchStr) {
  const morae = splitMorae(reading);
  const accents = parsePitchAccents(pitchStr);
  if (!morae.length) {
    return pitchStr ? `<span class="pitch-label-quiet">${escapeHtml(pitchStr)}</span>` : '';
  }
  if (!accents.length) {
    return `<span class="reading-plain">${escapeHtml(reading)}</span>`;
  }

  const k = accents[0];
  const n = morae.length;
  const heights = morae.map((_, idx) => {
    const pos = idx + 1;
    if (k === 0) return pos === 1 ? 0 : 1;
    if (k === 1) return pos === 1 ? 1 : 0;
    return pos === 1 ? 0 : pos <= k ? 1 : 0;
  });
  const particleHigh = k === 0 ? 1 : 0;

  let typeLabel = '';
  if (k === 0) typeLabel = '平板';
  else if (k === 1) typeLabel = '頭高';
  else if (k >= n) typeLabel = '尾高';
  else typeLabel = '中高';

  const step = 22;
  const padX = 11;
  const yH = 5;
  const yL = 15;
  const totalCols = n + 1;
  const svgW = padX * 2 + (totalCols - 1) * step;
  const svgH = 20;

  const allH = [...heights, particleHigh];
  const pts = allH.map((h, i) => ({ x: padX + i * step, y: h ? yH : yL }));
  const solidPts = pts.slice(0, n).map((p) => `${p.x},${p.y}`).join(' ');
  const tailLine = `<line x1="${pts[n - 1].x}" y1="${pts[n - 1].y}" x2="${pts[n].x}" y2="${pts[n].y}" class="pitch-svg-tail" />`;

  const dots = pts.map((p, i) => {
    const isParticle = i === n;
    const isDropKernel = k > 0 && i === k - 1;
    if (isParticle) {
      return `<circle cx="${p.x}" cy="${p.y}" r="2.5" class="pitch-node-particle" />`;
    }
    return `<circle cx="${p.x}" cy="${p.y}" r="${isDropKernel ? 3.1 : 2.5}" class="${isDropKernel ? 'pitch-node-drop mora-drop' : 'pitch-node'}" />`;
  }).join('');

  const labels = morae.map((m, i) => (
    `<span class="mora-glyph" style="width:${step}px">${escapeHtml(m)}</span>`
  )).join('') + `<span class="mora-glyph mora-glyph-p" style="width:${step}px">が</span>`;

  return `
    <span class="pitch-wrap" title="声调：${escapeHtml(pitchStr)}（${typeLabel}型，末尾虚点表示助词が/を高低）">
      <span class="mora-track pitch-svg-track">
        <svg class="pitch-svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" aria-hidden="true">
          ${n > 1 ? `<polyline points="${solidPts}" pathLength="1" class="pitch-svg-line" />` : ''}
          ${tailLine}
          ${dots}
        </svg>
        <span class="mora-glyph-row">${labels}</span>
      </span>
      <span class="pitch-label-quiet">${escapeHtml(pitchStr)} ${typeLabel}</span>
    </span>
  `;
}

export function normalizeKanaForCompare(str) {
  const s = String(str ?? '').normalize('NFKC').replace(/[\s・〜～（）()\[\]「」『』。、！？]/g, '');
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += ch;
    }
  }
  return out;
}

function htmlToPlainText(html, { preferRt = false } = {}) {
  if (!html) return '';
  let text = String(html);
  if (preferRt) {
    text = text.replace(/<ruby>[\s\S]*?<rt>([\s\S]*?)<\/rt><\/ruby>/gi, '$1');
  } else {
    text = text.replace(/<rt>[\s\S]*?<\/rt>/gi, '');
  }
  text = text.replace(/<[^>]*>/g, '');
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

export function extractClozeTarget(sentenceHtml, word, reading) {
  if (!sentenceHtml) return { maskedHtml: '', hasBlank: false, removedText: '', removedReading: '' };
  if (sentenceHtml.includes('class="kw-hl"')) {
    const match = sentenceHtml.match(/<mark class="kw-hl">([\s\S]*?)<\/mark>/);
    const inner = match ? match[1] : '';
    const removedText = htmlToPlainText(inner, { preferRt: false });
    const removedReading = htmlToPlainText(inner, { preferRt: true });
    const maskedHtml = sentenceHtml.replace(/<mark class="kw-hl">[\s\S]*?<\/mark>/g, '<span class="cloze-blank">＿＿＿</span>');
    return { maskedHtml, hasBlank: true, removedText, removedReading };
  }
  const cleanWord = String(word ?? '').replace(/^[〜～]|(\(.*?\))$/g, '').trim();
  const escaped = cleanWord ? escapeHtml(cleanWord) : '';
  if (escaped && sentenceHtml.includes(escaped)) {
    return {
      maskedHtml: sentenceHtml.replaceAll(escaped, '<span class="cloze-blank">＿＿＿</span>'),
      hasBlank: true,
      removedText: cleanWord,
      removedReading: String(reading ?? '').trim(),
    };
  }
  return { maskedHtml: sentenceHtml, hasBlank: false, removedText: '', removedReading: '' };
}

export function maskTargetInSentence(sentenceHtml, word, reading) {
  return extractClozeTarget(sentenceHtml, word, reading).maskedHtml;
}
