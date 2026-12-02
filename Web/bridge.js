// Native RPC bridge, zero-latency audio controller, and macOS IME guard.

let lastCompositionEndAt = 0;
let isComposingNow = false;

window.addEventListener('compositionstart', () => {
  isComposingNow = true;
}, true);

window.addEventListener('compositionend', () => {
  isComposingNow = false;
  lastCompositionEndAt = performance.now();
}, true);

export function isImeComposing(event) {
  if (!event) return isComposingNow;
  if (event.isComposing || event.keyCode === 229 || isComposingNow) return true;
  if (event.key === 'Enter' && performance.now() - lastCompositionEndAt < 65) return true;
  return false;
}

export const iosShell = window.__KOTOBA_IOS__ === true;
if (iosShell) document.documentElement.classList.add('platform-ios');

export function haptic(kind = 'light') {
  if (iosShell) void rpc('haptic', { kind }).catch(() => {});
}

export const windowsShell = !window.webkit?.messageHandlers?.native && Boolean(window.__TAURI_INTERNALS__);
if (windowsShell) document.documentElement.classList.add('platform-windows');

export const modifierLabel = windowsShell ? 'Ctrl+' : '⌘';
export function formatShortcut(label) {
  return windowsShell ? label.replaceAll('⌘', 'Ctrl+').replaceAll('⇧', 'Shift+').replaceAll('↵', 'Enter') : label;
}
export const dictationKeys = windowsShell
  ? { word: 'Alt+R', sentence: 'Alt+Shift+R', hint: 'Ctrl+/' }
  : { word: 'Tab', sentence: '⇧Tab', hint: '⌘/' };

export function isReplayKey(event) {
  if (event.ctrlKey || event.metaKey) return false;
  return windowsShell ? event.altKey && event.code === 'KeyR' : !event.altKey && event.key === 'Tab';
}

export function commandKey(event) {
  return windowsShell ? event.ctrlKey && !event.metaKey : event.metaKey;
}

export function audioURL(url) {
  return windowsShell ? url.replace(/^kotoba:\/\/(cache|media)\//, 'http://kotoba.localhost/$1/') : url;
}

export async function rpc(method, args = {}) {
  const handler = window.webkit?.messageHandlers?.native;
  if (handler) return handler.postMessage({ method, args });
  if (windowsShell) {
    try { return await window.__TAURI_INTERNALS__.invoke('rpc', { method, args }); }
    catch (error) { throw error instanceof Error ? error : new Error(String(error)); }
  }
  throw new Error(`原生桥接不可用（请通过 Kotoba 启动）：${method}`);
}

export function stopAudio() { window.KotobaSetup?.stop(); }
export function playCardAudio(card) { return window.KotobaSetup.play(card); }
export function playExampleAudio(example) { return window.KotobaSetup.play(example); }

let toastTimer = null;
let toastObserver;
let toast;

function positionToast() {
  const dialogs = document.querySelectorAll('dialog[open]');
  const host = document.activeElement?.closest('dialog[open]') || dialogs[dialogs.length - 1] || document.body;
  if (toast.parentNode !== host) host.appendChild(toast);
}
export function showToast(message, kind = 'info', duration = 2200) {
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'kotoba-toast';
    toast.setAttribute('role', 'status');
    toastObserver = new MutationObserver(positionToast);
  }
  const el = toast;
  positionToast();
  toastObserver.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['open']});
  el.textContent = message;
  el.className = `toast show toast-${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    toastObserver.disconnect();
    document.body.appendChild(el);
  }, duration);
}
