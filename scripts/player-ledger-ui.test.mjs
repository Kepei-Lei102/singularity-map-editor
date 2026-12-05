// 玩家账本抽屉的只读渲染：余额、小队 HP/ME、自己的流水/创伤、本场脱敏事件。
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
const temp = await mkdtemp(join(tmpdir(), 'ts-player-ledger-ui-'));
const bundle = join(temp, 'player-ledger-ui.cjs');
await build({
  stdin: {
    contents: `export { PlayerLedgerPanel } from './src/components/PlayerLedgerPanel';
export * as React from 'react';
export { createRoot } from 'react-dom/client';
export { act } from 'react';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
  jsx: 'automatic', logLevel: 'silent',
});
after(() => rm(temp, { recursive: true, force: true }));

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const api = createRequire(import.meta.url)(bundle);

const mounted = [];
after(() => {
  for (const { root, container } of mounted) {
    try { api.act(() => root.unmount()); } catch {}
    container.remove();
  }
});

function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = api.createRoot(container);
  api.act(() => root.render(element));
  mounted.push({ root, container });
  return container;
}

const pc = {
  id: 'a', name: '甲', color: '#fff', tags: [],
  credits: 120,
  traumas: [
    { id: 't1', description: '手抖', status: 'active', acquiredAt: 1_000_000, acquiredReason: '看见深海' },
    { id: 't2', description: '耳鸣', status: 'healed', acquiredAt: 900_000, acquiredReason: '爆炸', healedAt: 950_000, healingReason: '休息' },
  ],
};
const ledger = {
  history: [
    { id: 'e1', kind: 'income', source: 'initialization', delta: 50, reason: '初始信用点', occurredAt: 900_000, recordedAt: 900_000, balanceBefore: 0, balanceAfter: 50 },
    { id: 'e2', kind: 'income', source: 'session', delta: 70, reason: '本场报酬', occurredAt: 1_000_000, recordedAt: 1_000_000, sessionId: 's1', sessionTitle: '第一场', balanceBefore: 50, balanceAfter: 120 },
  ],
  roster: [
    { id: 'a', name: '甲', color: '#fff', hp: 8, hpMax: 10, me: 3, meMax: 5 },
    { id: 'b', name: '乙', color: '#0f0', hp: 6, hpMax: 8 },
  ],
  session: { id: 's1', title: '第一场', status: 'scheduled' },
  feed: [
    { kind: 'credit', id: 'f1', pcId: 'a', pcName: '甲', creditKind: 'income', delta: 70, reason: '本场报酬', occurredAt: 1_000_000 },
    { kind: 'trauma', id: 'f2', pcId: 'b', pcName: '乙', traumaId: 't3', action: 'acquire', description: '耳鸣', status: 'active', reason: '爆炸', occurredAt: 999_000 },
  ],
};

test('玩家账本：余额、小队、流水、创伤和本场事件都只读', () => {
  const box = render(api.React.createElement(api.PlayerLedgerPanel, { ledger, pc }));
  const text = box.textContent ?? '';
  assert.match(text, /信用点/);
  assert.match(text, /120/);
  assert.match(text, /小队/);
  assert.match(text, /HP 8 \/ 10/);
  assert.match(text, /ME 3 \/ 5/);
  assert.match(text, /本场报酬/);
  assert.match(text, /余额 120/);
  assert.match(text, /手抖/);
  assert.match(text, /看见深海/);
  assert.match(text, /已治愈/);
  assert.match(text, /第一场 · 进行中/);
  assert.match(text, /乙/);
  assert.match(text, /爆炸/);
  assert.equal(box.querySelectorAll('input, textarea, button').length, 0);
});

test('负债显示成人话，不把负数混成普通余额', () => {
  const box = render(api.React.createElement(api.PlayerLedgerPanel, {
    ledger: { ...ledger, history: [] },
    pc: { ...pc, credits: -75 },
  }));
  assert.match(box.textContent ?? '', /负债 75/);
  assert.ok(box.querySelector('.player-ledger-summary b.debt'));
});

test('没有账本载荷时给一句等待提示', () => {
  const box = render(api.React.createElement(api.PlayerLedgerPanel, { ledger: null, pc }));
  assert.match(box.textContent ?? '', /主持人还没有发来账本/);
});
