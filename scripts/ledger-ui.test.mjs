// 队伍面板记账 UI：用 jsdom + react-dom 真挂 SessionBar / PcLedger，不测视觉样式。
// 只验证点击之后 world 里的账本和面板上的数字对得上；领域规则由 ledger.test.mjs 覆盖。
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
const temp = await mkdtemp(join(tmpdir(), 'ts-ledger-ui-'));
const bundle = join(temp, 'ledger-ui.cjs');
try { await build({
  stdin: {
    contents: `export { SessionBar, PcLedger } from './src/components/Ledger';
export * as React from 'react';
export { createRoot } from 'react-dom/client';
export { act } from 'react';
export * from './src/core/defaults';
export * from './src/core/store';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
  jsx: 'automatic', logLevel: 'silent',
}); } catch (e) { await rm(temp, { recursive: true, force: true }); throw e; }

const isolated = process.env.NODE_TEST_CONTEXT !== undefined;
if (isolated) {
const saved = {
  window: globalThis.window,
  document: globalThis.document,
  location: globalThis.location,
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  HTMLElement: globalThis.HTMLElement,
  Event: globalThis.Event,
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
  BroadcastChannel: globalThis.BroadcastChannel,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'),
  IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
};
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Event = dom.window.Event;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const storage = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.crypto ??= (await import('node:crypto')).webcrypto;
globalThis.confirm = () => true;

const api = createRequire(import.meta.url)(bundle);
const mounted = [];
afterEach(() => {
  for (const { root, container } of mounted) {
    try { api.act(() => root.unmount()); } catch {}
    container.remove();
  }
  mounted.length = 0;
});
after(async () => {
  dom.window.close();
  delete globalThis.confirm;
  for (const [key, value] of Object.entries(saved)) {
    if (key === 'navigator' || key === 'crypto') {
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    } else if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

const fixture = () => {
  const w = api.emptyWorld();
  w.party = [
    { id: 'a', name: '甲', color: '#fff', tags: [] },
    { id: 'b', name: '乙', color: '#0f0', tags: [] },
  ];
  api.replaceWorld(w);
};

const mount = (element) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = api.createRoot(container);
  mounted.push({ root, container });
  api.act(() => root.render(element));
  return container;
};
const mountPc = (pcId) => {
  function Host() {
    const w = api.useWorld();
    const pc = w.party.find((p) => p.id === pcId);
    return pc ? api.React.createElement(api.PcLedger, { pc }) : null;
  }
  return mount(api.React.createElement(Host));
};
const setValue = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
  api.act(() => { setter.call(input, value); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
};
const findButton = (container, text) => {
  const b = [...container.querySelectorAll('button')].find((x) => (x.textContent ?? '').includes(text));
  assert.ok(b, `找不到按钮：${text}`);
  return b;
};
const click = (container, text) => api.act(() => findButton(container, text).click());
const pc = (id = 'a') => api.getWorld().party.find((p) => p.id === id);

test('开一场 → 记收入/支出：余额、流水、面板同步', () => {
  fixture();
  const bar = mount(api.React.createElement(api.SessionBar));
  click(bar, '开始本场');
  const record = api.getWorld().records[0];
  assert.equal(record.status, 'scheduled');
  assert.deepEqual(record.participants.map((p) => p.pcId), ['a', 'b']);
  assert.ok(bar.textContent.includes('进行中'));

  const panel = mountPc('a');
  setValue(panel.querySelector('input[aria-label="信用点金额"]'), '25');
  setValue(panel.querySelector('input[aria-label="信用点原因"]'), '任务报酬');
  click(panel, '收入');
  assert.equal(pc().credits, 25);
  assert.equal(pc().ledgerVersion, 1);
  assert.equal(api.getWorld().creditLedger.length, 1);
  assert.ok(panel.textContent.includes('任务报酬'));
  assert.ok(panel.textContent.includes('红利') === false);
  assert.ok(panel.textContent.includes('余额 25'));

  setValue(panel.querySelector('input[aria-label="信用点金额"]'), '100');
  setValue(panel.querySelector('input[aria-label="信用点原因"]'), '买装备');
  click(panel, '支出');
  assert.equal(pc().credits, -75);
  assert.equal(api.getWorld().creditLedger.length, 2);
  assert.ok(panel.textContent.includes('-100'));

  click(bar, '结束本场');
  assert.equal(api.getWorld().records[0].status, 'completed');
  assert.ok(![...panel.querySelectorAll('button')].some((b) => (b.textContent ?? '').includes('收入')));
});

test('冲正：填原因后余额回滚，原流水不再显示冲正按钮', () => {
  fixture();
  const bar = mount(api.React.createElement(api.SessionBar));
  click(bar, '开始本场');
  const panel = mountPc('a');
  setValue(panel.querySelector('input[aria-label="信用点金额"]'), '30');
  setValue(panel.querySelector('input[aria-label="信用点原因"]'), '预支');
  click(panel, '收入');

  click(panel, '冲正');
  setValue(panel.querySelector('input[aria-label="冲正原因"]'), '记错人了');
  click(panel, '确认');
  const ledger = api.getWorld().creditLedger;
  assert.equal(ledger.length, 2);
  assert.equal(ledger[1].kind, 'reversal');
  assert.equal(ledger[1].reversalOfEntryId, ledger[0].id);
  assert.equal(pc().credits, 0);
  assert.ok(panel.textContent.includes('记错人了'));
  assert.ok(panel.textContent.includes('冲正'));
});

test('初始信用点、创伤获得 → 治愈 → 恢复 → 撤销', () => {
  fixture();
  const panel = mountPc('a');
  click(panel, '发放初始 50');
  assert.equal(pc().credits, 50);
  assert.equal(api.getWorld().creditLedger[0].source, 'initialization');

  const bar = mount(api.React.createElement(api.SessionBar));
  click(bar, '开始本场');

  setValue(panel.querySelector('input[aria-label="创伤描述"]'), '怕水');
  setValue(panel.querySelector('input[aria-label="创伤获得原因"]'), '落水');
  click(panel, '记一条创伤');
  assert.equal(pc().traumas.length, 1);
  assert.equal(pc().traumas[0].status, 'active');

  click(panel, '治愈');
  click(panel, '确认治愈');
  assert.equal(pc().traumas[0].status, 'healed');
  assert.ok(panel.textContent.includes('已治愈'));

  click(panel, '恢复');
  click(panel, '确认恢复');
  assert.equal(pc().traumas[0].status, 'active');
  assert.equal(pc().traumas[0].healingReason, null);

  setValue(panel.querySelector('input[aria-label="创伤描述"]'), '手抖');
  click(panel, '记一条创伤');
  const row = [...panel.querySelectorAll('.ledger-row')].find((x) => x.textContent.includes('手抖'));
  assert.ok(row, '找不到「手抖」这条创伤');
  const voidButton = [...row.querySelectorAll('button')].find((x) => x.textContent.includes('撤销获得'));
  assert.ok(voidButton, '创伤行里没有撤销按钮');
  api.act(() => voidButton.click());
  click(panel, '确认撤销');
  assert.equal(pc().traumas[1].status, 'voided');
  assert.ok(panel.textContent.includes('已撤销'));
});

test('不是本场参与角色：只读提示，没有记收支入口', () => {
  fixture();
  const bar = mount(api.React.createElement(api.SessionBar));
  click(bar, '乙'); // 取消勾选乙
  click(bar, '开始本场');
  assert.deepEqual(api.getWorld().records[0].participants.map((p) => p.pcId), ['a']);

  const panel = mountPc('b');
  assert.ok(panel.textContent.includes('不是本场参与角色'));
  const actions = [...panel.querySelectorAll('button')].filter((b) => (b.textContent ?? '').includes('收入'));
  assert.equal(actions.length, 0);
});
}
