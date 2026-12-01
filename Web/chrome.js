// Compact line symbols share the same inline SVG convention as the audio and search controls.
const paths = {
  profile: '<circle cx="10" cy="6.4" r="3.2"/><path d="M3 17c.5-6.6 13.5-6.6 14 0Z"/>',
  sidebar: '<rect x="2" y="3.5" width="16" height="13" rx="2.6"/><path d="M7.2 4v12M4.4 7h.6m-.6 3h.6"/>',
  queue: '<rect x="2" y="3.5" width="16" height="13" rx="2.6"/><path d="M9 4v12M4.5 7.5h2m-2 3h2"/>',
  add: '<path d="M10 4v12M4 10h12"/>',
  study: '<rect x="3" y="6" width="12" height="11" rx="2.2"/><path d="M6.5 3.2h8.7a2 2 0 0 1 2 2v8M6.5 10h5M6.5 13h3"/>',
  dictation: '<path d="M2 8.5v3m3-6v9m3.4-12v15m3.5-12v9m3.3-11v12m3-8v4"/>',
  reader: '<path d="M10 5.2Q6 2.6 2 4.2v11.5q4-1.4 8 1 4-2.4 8-1V4.2q-4-1.6-8 1Zm0 0v11.2"/>',
  lexicon: '<rect x="2" y="3" width="4" height="14" rx="1.2"/><rect x="7" y="3" width="4" height="14" rx="1.2"/><path d="m12 5 3.5-1 3 12-3.5 1z"/>',
  analytics: '<path d="M3 17h14"/><rect x="3" y="10" width="2.8" height="4.5" rx=".7"/><rect x="8.5" y="6.5" width="2.8" height="8" rx=".7"/><rect x="14" y="3" width="2.8" height="11.5" rx=".7"/>',
  settings: '<path d="m8.1 2.1.5-1h2.8l.5 1 .4 1.3 1.3.6 1.5-.4 1-.1 1.5 2.5-.6.9-1 1.1.1 1.6 1 1.1.5.9-1.5 2.5-1-.1-1.5-.4-1.3.7-.4 1.4-.5.9H8.6l-.5-.9-.4-1.4-1.3-.7-1.5.4-1 .1-1.5-2.5.5-.9 1-1.1V8.1l-1-1.1-.5-.9 1.5-2.5 1 .1 1.5.4 1.3-.6Z" transform="translate(0 1)"/><circle cx="10" cy="10" r="2.8"/>',
  deck: '<path d="M5 2.7h9.5a1.4 1.4 0 0 1 1.4 1.4v12.8H5a2 2 0 0 1-2-2V5a2.3 2.3 0 0 1 2-2.3Zm-1.6 12q.5-1.4 2.2-1.4h10M7 3v7l2-1.3 2 1.3v-7"/>',
  exam: '<rect x="4" y="3.5" width="12" height="14" rx="2"/><path d="M7.5 2.5h5V5h-5zM7 8h6m-6 3h6m-6 3h3"/>',
  inbox: '<path d="m2.5 11.5 3-7h9l3 7v4.2a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Zm0 0H7l1.2 2h3.6l1.2-2h4.5"/>',
  star: '<path d="m10 2.3 2.4 4.8 5.3.8-3.9 3.8.9 5.4-4.7-2.5-4.7 2.5.9-5.4-3.9-3.8 5.3-.8Z"/>',
  mistakes: '<path d="M3 9a7 7 0 1 1 1.8 6M2.5 4.5v5h5M10 6v4.2l2.8 1.6"/>',
  chevron: '<path d="m5 8 5 5 5-5"/>',
  theme: '<circle cx="10" cy="10" r="7"/><path d="M10 3a7 7 0 0 1 0 14Z" fill="currentColor" stroke="none"/>',
  help: '<circle cx="10" cy="10" r="7.5"/><path d="M8 7.4a2.2 2.2 0 0 1 4.3.5c0 1.6-2.4 1.8-2.4 3.6m0 2.5h.1"/>',
  tutor: '<path d="m8.4 3 1.5 4.8 4.6 1.7-4.6 1.6-1.5 4.8-1.5-4.8-4.6-1.6 4.6-1.7Zm6.8-1.2.7 2.2 2.2.8-2.2.8-.7 2.2-.8-2.2-2.1-.8 2.1-.8Z"/>',
};

export function icon(name) {
  return `<svg class="symbol" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

// Let the shell mount the view's already-bound controls after each render.
export function publishToolbar(container) {
  container.dispatchEvent(new CustomEvent('workspace-render', { bubbles: true }));
}
