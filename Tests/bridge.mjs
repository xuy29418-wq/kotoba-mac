import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../Web/bridge.js', import.meta.url), 'utf8');
async function bridge(name, native, tauri) {
  const classes = new Set();
  globalThis.window = { webkit: { messageHandlers: { native } }, __TAURI_INTERNALS__: tauri, addEventListener() {} };
  globalThis.document = { documentElement: { classList: classes } };
  const api = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#' + name);
  return { ...api, classes };
}

test('WKWebView takes precedence and preserves its audio scheme', async () => {
  const bridgeMac = await bridge('mac', { postMessage: async message => message }, { invoke: assert.fail });
  assert.deepEqual(await bridgeMac.rpc('tts', { text: '庭' }), { method: 'tts', args: { text: '庭' } });
  assert.equal(bridgeMac.classes.size, 0);
  assert.equal(bridgeMac.audioURL('kotoba://cache/a.mp3'), 'kotoba://cache/a.mp3');
});

test('WebView2 routes RPC and encoded audio names without changing the payload', async () => {
  const win = await bridge('win', null, { invoke: async (...args) => args });
  assert.ok(win.classes.has('platform-windows'));
  assert.deepEqual(await win.rpc('bootstrap'), ['rpc', { method: 'bootstrap', args: {} }]);
  for (const kind of ['cache', 'media']) {
    assert.equal(win.audioURL('kotoba://' + kind + '/a%20b.wav'), 'http://kotoba.localhost/' + kind + '/a%20b.wav');
  }
  assert.equal(win.commandKey({ctrlKey: true, metaKey: false}), true);
});

test('native errors reach UI as Error objects', async () => {
  const win = await bridge('error', null, { invoke: async () => { throw '语音不可用'; } });
  await assert.rejects(win.rpc('tts'), { message: '语音不可用' });
});
