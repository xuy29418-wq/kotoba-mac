import { escapeHtml, renderPitchDiagram, renderFurigana, splitMorae } from './japanese.js';

export function language(choice, word) {
  return ['ja','en'].includes(choice) ? choice : /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word) || !/\p{Script=Latin}/u.test(word) ? 'ja' : 'en';
}
export function lengthHint(card) {
  if (card.lang !== 'en') return `${splitMorae(card.reading || card.word).length} 拍`;
  const words = card.word.trim().split(/\s+/).length;
  return (words > 1 ? `${words} 词 · ` : '') + `${(card.word.match(/\p{L}/gu) || []).length} 字母`;
}
export function phonetics(card) {
  if (card.lang !== 'en') return renderPitchDiagram(card.reading, card.pitch);
  return (card.reading ? `<span class="ipa">${escapeHtml(card.reading)}</span>` : '') +
    (card.pitch ? `<span class="tag-subtle">${escapeHtml(card.pitch)}</span>` : '');
}
export function exampleText(card, ex, options) {
  if (card.lang !== 'en') return renderFurigana(ex?.furigana || ex?.kanji, options);
  return escapeHtml(ex?.kanji || '').replace(/&lt;b&gt;/gi,'<mark class="kw-hl">').replace(/&lt;\/b&gt;/gi,'</mark>');
}
export function gradeEnglish(input, expected, variants = '') {
  const norm = s => String(s).normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  return [expected, ...String(variants).split(/[,，;；/／|]/)].some(s => norm(s) && norm(s) === norm(input)) ? 'perfect' : 'miss';
}
