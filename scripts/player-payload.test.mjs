// playerWorld 的私人卡片门：只有明确 private 的玩家本人拿得到余额/创伤；观众/默认投影拿不到。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-player-payload-'));
const bundle = join(temp, 'player-payload.cjs');
await build({
  stdin: {
    contents: `export { playerWorld } from './src/runtime/hostSession';
export { emptyWorld } from './src/core/defaults';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({}) },
});
after(() => rm(temp, { recursive: true, force: true }));

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;
globalThis.HTMLElement = dom.window.HTMLElement;
const api = createRequire(import.meta.url)(bundle);

const worldWithCard = () => {
  const w = api.emptyWorld();
  w.party = [{
    id: 'a', name: '甲', color: '#fff', tags: [],
    credits: 120,
    ledgerVersion: 3,
    traumas: [{ id: 't1', description: '手抖', status: 'active', acquiredAt: 1, acquiredReason: '深海' }],
  }];
  return w;
};

test('private 玩家投影：带自己的余额和创伤，仍不带主持人账本', () => {
  const w = worldWithCard();
  const out = api.playerWorld(w, null, 'a', { private: true });
  assert.equal(out.party.length, 1);
  assert.equal(out.party[0].credits, 120);
  assert.equal(out.party[0].traumas[0].description, '手抖');
  assert.equal(out.records, undefined);
  assert.equal(out.creditLedger, undefined);
  assert.equal(out.traumaLedger, undefined);
});

test('默认/观众投影：同一张卡不带私人账本字段', () => {
  const w = worldWithCard();
  for (const out of [api.playerWorld(w, null, 'a'), api.playerWorld(w, null, 'a', { private: false })]) {
    assert.equal(out.party.length, 1);
    assert.equal(out.party[0].credits, undefined);
    assert.equal(out.party[0].traumas, undefined);
    assert.equal(out.party[0].ledgerVersion, undefined);
  }
});

test('不在队伍里的 pcId 不会造出私人卡片', () => {
  const w = worldWithCard();
  const out = api.playerWorld(w, null, 'missing', { private: true });
  assert.deepEqual(out.party, []);
});
