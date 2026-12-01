import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const host = 'http://localhost:5178';
const temp = await mkdtemp(join(tmpdir(), 'ts-savefail-'));
const bundle = join(temp, 'savefail.cjs');
await build({
  stdin: {
    contents: `export * from './src/core/defaults'; export * from './src/core/store';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({ VITE_APP_ROLE: 'host', VITE_HOST_ORIGIN: host, VITE_PLAYER_ORIGIN: 'http://localhost:5179' }) },
});

/** 能一键「塞满」的存储：满了以后 setItem 抛配额错误，和真浏览器一样。 */
function storage() {
  const m = new Map();
  const st = {
    full: false,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { if (st.full) throw new Error('QuotaExceededError'); m.set(k, v); },
    removeItem: (k) => m.delete(k),
  };
  return st;
}
const ls = storage();
const ss = storage();
globalThis.localStorage = ls;
globalThis.sessionStorage = ss;
globalThis.location = { origin: host, href: host + '/', search: '', protocol: 'http:' };
const events = [];
globalThis.window = {
  setTimeout: () => 0, setInterval: () => 0, clearTimeout: () => {}, clearInterval: () => {},
  addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: (e) => { events.push(e.type); return true; },
};
globalThis.document = { createElement: () => ({}) };
globalThis.BroadcastChannel = class { postMessage() {} addEventListener() {} close() {} };
globalThis.Path2D = class { rect() {} moveTo() {} lineTo() {} closePath() {} };
const require = createRequire(import.meta.url);
const m = require(bundle);

test.after(async () => { await rm(temp, { recursive: true, force: true }); });

test('自动保存失败：横幅要亮起来、提示要提到导出 zip', () => {
  ls.full = true;
  m.saveNow();
  assert.equal(m.saveFailedNow(), true, '存失败要留下标记，页面靠它挂横幅');
  assert.ok(events.includes('ts-save-failed'), '失败时发一个事件，页面监听它');
  assert.match(m.getUI().toast ?? '', /导出成 zip/);
});

test('存成功以后横幅收回去', () => {
  ls.full = false;
  m.saveNow();
  assert.equal(m.saveFailedNow(), false);
  assert.ok(events.includes('ts-save-ok'));
});
