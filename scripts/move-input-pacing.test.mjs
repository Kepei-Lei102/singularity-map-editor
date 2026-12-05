// 玩家端方向键的节奏：一次按键只发一条 move，按住连发不叠请求，
// 过期回执不能放行，真回执到了才继续下一步，松键就停。
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-move-input-'));
const bundle = join(temp, 'move-input.cjs');
await build({
  stdin: {
    contents: `export { PlayerView } from './src/components/PlayerView';
export * from './src/core/defaults';
export * as React from 'react';
export { createRoot } from 'react-dom/client';
export { act } from 'react';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
  jsx: 'automatic', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({ VITE_APP_ROLE: 'player' }) },
});
after(() => rm(temp, { recursive: true, force: true }));

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/?binding=b1&session=s1' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Event = dom.window.Event;
globalThis.MessageEvent = dom.window.MessageEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const storage = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.BroadcastChannel = class { postMessage() {} addEventListener() {} removeEventListener() {} close() {} };
globalThis.crypto ??= (await import('node:crypto')).webcrypto;

/** 玩家窗口往主持人端发的一切都从这里过；只关心 move。 */
const sent = [];
const opener = { closed: false, postMessage(data) { sent.push(data); } };
dom.window.opener = opener;
dom.window.setInterval = () => 0; // 心跳定时器不拖住测试进程
const api = createRequire(import.meta.url)(bundle);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const moves = () => sent.filter((m) => m.type === 'move');

const mounted = [];
afterEach(() => {
  for (const { root, container } of mounted) {
    try { api.act(() => root.unmount()); } catch {}
    container.remove();
  }
  mounted.length = 0;
  sent.length = 0;
});

const msg = (type, extra = {}) => ({
  __ts: 'ts-map', seq: `${type}-${Math.random()}`, from: 's1', inst: 'i1', born: 1, type, ...extra,
});
function send(data) {
  const ev = new dom.window.MessageEvent('message', { data, source: opener, origin: 'http://localhost' });
  api.act(() => dom.window.dispatchEvent(ev));
}
const key = (type, keyName, repeat = false) => api.act(() => dom.window.dispatchEvent(
  new dom.window.KeyboardEvent(type, { key: keyName, repeat, bubbles: true, cancelable: true }),
));

async function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = api.createRoot(container);
  api.act(() => { root.render(api.React.createElement(api.PlayerView)); });
  await sleep(0);
  mounted.push({ root, container });
  return container;
}

const token = { id: 't1', x: 5, y: 4, facing: '东' };
const ack = (id, extra = {}) => msg('move-result', { ok: true, msg: '', kind: 'move', id, token, ...extra });

test('按住方向键只留一个在途请求；过期回执不放行，真回执才继续', async () => {
  await mount();
  key('keydown', 'ArrowRight');
  await sleep(60);
  assert.equal(moves().length, 1, '第一次按下立即走一格');

  // 浏览器按住连发：e.repeat 的这一串不能再叠出请求。
  for (let i = 0; i < 5; i++) { key('keydown', 'ArrowRight', true); await sleep(20); }
  assert.equal(moves().length, 1, '按住连发不能把请求灌成一长串');

  // 过期回执（id 对不上）不能清掉在途请求，否则旧位置会盖掉新位置。
  send(ack('mv-stale'));
  await sleep(160);
  assert.equal(moves().length, 1, '过期回执不应放行下一步');

  // 真回执到了，按 110ms 的节奏继续走。
  send(ack('mv1'));
  await sleep(220);
  assert.equal(moves().length, 2, '收到回执后继续发下一条');

  // 松键就停：下一条回执不该再唤起移动。
  key('keyup', 'ArrowRight');
  send(ack('mv2'));
  await sleep(200);
  assert.equal(moves().length, 2, '松键后不再发');
});

test('走不通的回执会停住按住的方向，不会每 110ms 刷一次失败', async () => {
  await mount();
  key('keydown', 'ArrowUp');
  await sleep(60);
  assert.equal(moves().length, 1);
  send(msg('move-result', { ok: false, msg: '前面走不通', kind: 'failed', id: 'mv1' }));
  await sleep(200);
  assert.equal(moves().length, 1, '失败后停住，不继续重试');
});
