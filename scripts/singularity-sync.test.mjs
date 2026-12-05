// 主站同步提交层：主站失败不落本地；主站成功才把 entryId/余额/版本镜像进 world。
import assert from 'node:assert/strict';
import { test, after, beforeEach, afterEach } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-singularity-sync-'));
const bundle = join(temp, 'sync.cjs');
try { await build({
  stdin: {
    contents: `export * from './src/runtime/singularitySync';
export * from './src/runtime/singularity';
export * from './src/core/store';
export * from './src/core/defaults';
export * from './src/rules/ledger';
export * from './src/core/schema.js';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
  jsx: 'automatic', logLevel: 'silent',
}); } catch (e) { await rm(temp, { recursive: true, force: true }); throw e; }

const saved = {
  window: globalThis.window, document: globalThis.document, location: globalThis.location,
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage,
  BroadcastChannel: globalThis.BroadcastChannel, crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'),
};
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const storage = () => {
  const data = new Map();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
};
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.crypto ??= (await import('node:crypto')).webcrypto;

const api = createRequire(import.meta.url)(bundle);
after(async () => {
  dom.window.close();
  if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator);
  else delete globalThis.navigator;
  if (saved.crypto) Object.defineProperty(globalThis, 'crypto', saved.crypto);
  else delete globalThis.crypto;
  globalThis.window = saved.window;
  globalThis.document = saved.document;
  globalThis.location = saved.location;
  globalThis.localStorage = saved.localStorage;
  globalThis.sessionStorage = saved.sessionStorage;
  globalThis.BroadcastChannel = saved.BroadcastChannel;
  await rm(temp, { recursive: true, force: true });
});

const CHAR = '11111111-1111-4111-8111-111111111111';
const PLAYER = '22222222-2222-4222-8222-222222222222';
const SESSION = '77777777-7777-4777-8777-777777777777';
const ENTRY = '88888888-8888-4888-8888-888888888888';

let calls = [];
let routes = [];
function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  routes = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    const method = init.method ?? 'GET';
    calls.push({ path, method });
    const route = routes.find((r) => r.method === method && r.path === path);
    return route ? json(route.body, route.status ?? 200) : json({ error: `没有 mock：${method} ${path}` }, 404);
  };
  api.saveConfig({ baseUrl: 'http://main.test', token: 'pat_test' });
  const w = api.emptyWorld();
  w.party = [{
    id: 'a', name: '甲', color: '#fff', tags: [], credits: 50, ledgerVersion: 0,
    source: { provider: 'singularity', characterId: CHAR, playerId: PLAYER, version: 7, fetchedAt: 1 },
  }];
  api.startRecord(w, {
    title: '第一场', participantPcIds: ['a'], id: 's1', now: 10,
    external: { provider: 'singularity', sessionId: SESSION, version: 3 },
  });
  api.replaceWorld(w);
});
afterEach(() => { delete globalThis.fetch; });

function pc() { return api.getWorld().party[0]; }
function record() { return api.getWorld().records[0]; }

test('主站失败：不写本地流水、不改余额、不推进账本版本', async () => {
  routes = [
    { method: 'GET', path: `/api/gm/play-sessions/${SESSION}/credits`, body: {
      sessionVersion: 3, sessionStatus: 'scheduled', entries: [],
      cards: [{ id: CHAR, name: '甲', credits: 50, version: 7, eligible: true }],
    } },
    { method: 'POST', path: `/api/gm/play-sessions/${SESSION}/credits`, status: 500, body: { error: '主站暂时不可用' } },
  ];
  await assert.rejects(
    () => api.postCreditToMain(pc(), record(), 'income', 10, '报酬'),
    /主站暂时不可用/,
  );
  assert.equal((api.getWorld().creditLedger ?? []).length, 0);
  assert.equal(pc().credits, 50);
  assert.equal(pc().ledgerVersion, 0);
  assert.equal(pc().source.version, 7);
});

test('主站成功：用主站 entryId/余额/版本落镜像，commandId 用 UUID', async () => {
  routes = [
    { method: 'GET', path: `/api/gm/play-sessions/${SESSION}/credits`, body: {
      sessionVersion: 3, sessionStatus: 'scheduled', entries: [],
      cards: [{ id: CHAR, name: '甲', credits: 50, version: 7, eligible: true }],
    } },
    { method: 'POST', path: `/api/gm/play-sessions/${SESSION}/credits`, status: 201, body: {
      entryId: ENTRY, credits: 60, version: 8,
    } },
  ];
  await api.postCreditToMain(pc(), record(), 'income', 10, '报酬');
  const entries = api.getWorld().creditLedger;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, ENTRY);
  assert.equal(entries[0].remoteEntryId, ENTRY);
  assert.equal(entries[0].remoteVersion, 8);
  assert.equal(entries[0].balanceBefore, 50);
  assert.equal(entries[0].balanceAfter, 60);
  assert.match(entries[0].commandId, /^[0-9a-f-]{36}$/);
  assert.equal(pc().credits, 60);
  assert.equal(pc().ledgerVersion, 1);
  assert.equal(pc().source.version, 8);
  assert.doesNotThrow(() => api.checkWorld(api.getWorld()));
});

test('主站余额和本地预期不一致：不落一条会破坏账本算术的镜像', async () => {
  routes = [
    { method: 'GET', path: `/api/gm/play-sessions/${SESSION}/credits`, body: {
      sessionVersion: 3, sessionStatus: 'scheduled', entries: [],
      cards: [{ id: CHAR, name: '甲', credits: 50, version: 7, eligible: true }],
    } },
    { method: 'POST', path: `/api/gm/play-sessions/${SESSION}/credits`, status: 201, body: {
      entryId: ENTRY, credits: 999, version: 8,
    } },
  ];
  await assert.rejects(
    () => api.postCreditToMain(pc(), record(), 'income', 10, '报酬'),
    /主站余额和本次记账不一致/,
  );
  assert.equal((api.getWorld().creditLedger ?? []).length, 0);
  assert.equal(pc().credits, 50);
});

test('不在主站参与名单里：直接拒绝，不发记账请求', async () => {
  routes = [
    { method: 'GET', path: `/api/gm/play-sessions/${SESSION}/credits`, body: {
      sessionVersion: 3, sessionStatus: 'scheduled', entries: [],
      cards: [{ id: CHAR, name: '甲', credits: 50, version: 7, eligible: false }],
    } },
  ];
  await assert.rejects(
    () => api.postCreditToMain(pc(), record(), 'expense', 5, '车费'),
    /不在主站本场参与名单/,
  );
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  assert.equal((api.getWorld().creditLedger ?? []).length, 0);
});
