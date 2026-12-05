// 玩家账本载荷：自己的流水/余额/创伤只给自己；本场 feed 只给脱敏后的事件。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-player-ledger-'));
const bundle = join(temp, 'player-ledger.cjs');
await build({
  stdin: {
    contents: `export { playerLedgerOf } from './src/rules/playerLedger';
export * from './src/rules/ledger';
export * from './src/core/defaults';
export * from './src/core/schema.js';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

const NOW = 1_000_000;
const setup = () => {
  const w = api.emptyWorld();
  w.party = [
    { id: 'a', name: '甲', color: '#fff', tags: [], credits: 0, ledgerVersion: 0, traumas: [] },
    { id: 'b', name: '乙', color: '#0f0', tags: [], credits: 0, ledgerVersion: 0, traumas: [] },
  ];
  return w;
};
const init = (w, id) => api.initializeCredit(w, { pcId: id, commandId: `init-${id}`, id: `e-init-${id}`, now: NOW });
const open = (w, id, title, participants, at) => api.startRecord(w, { id, title, participantPcIds: participants, now: at });
const income = (w, id, pcId, amount, reason, at) => api.creditIncome(w, {
  recordId: id, pcId, amount, reason, commandId: `c-${reason}`, id: `e-${reason}`, now: at,
});
const expense = (w, id, pcId, amount, reason, at) => api.creditExpense(w, {
  recordId: id, pcId, amount, reason, commandId: `c-${reason}`, id: `e-${reason}`, now: at,
});
const trauma = (w, id, pcId, description, reason, at) => api.acquireTrauma(w, {
  recordId: id, pcId, description, reason, commandId: `t-${description}`, id: `tr-${description}`, now: at,
});

test('玩家账本：自己的历史带余额，只含本人；旧场次标题保留', () => {
  const w = setup();
  init(w, 'a');
  init(w, 'b');
  open(w, 's1', '第一场', ['a', 'b'], NOW + 10);
  income(w, 's1', 'a', 30, '报酬', NOW + 20);
  expense(w, 's1', 'b', 10, '买子弹', NOW + 21);
  trauma(w, 's1', 'a', '手抖', '看见深海', NOW + 22);
  api.endRecord(w, 's1', { now: NOW + 30 });

  const mine = api.playerLedgerOf(w, 'a');
  assert.equal(mine.history.length, 2);
  assert.deepEqual(mine.history.map((e) => e.balanceAfter), [50, 80]);
  assert.equal(mine.history[0].source, 'initialization');
  assert.equal(mine.history[1].sessionTitle, '第一场');
  assert.ok(!mine.history.some((e) => e.id === 'e-买子弹')); // 乙的流水不混进甲的私人历史

  const other = api.playerLedgerOf(w, 'b');
  assert.deepEqual(other.history.map((e) => e.delta), [50, -10]);
});

test('本场事件：只给当前场次、跨角色、去掉余额和记账内部字段', () => {
  const w = setup();
  init(w, 'a');
  init(w, 'b');
  open(w, 's1', '第一场', ['a', 'b'], NOW + 10);
  income(w, 's1', 'a', 30, '第一场报酬', NOW + 20);
  trauma(w, 's1', 'a', '手抖', '看见深海', NOW + 21);
  api.endRecord(w, 's1', { now: NOW + 30 });
  open(w, 's2', '第二场', ['a', 'b'], NOW + 40);
  income(w, 's2', 'a', 5, '第二场报酬', NOW + 50);
  trauma(w, 's2', 'b', '耳鸣', '爆炸', NOW + 51);

  const ledger = api.playerLedgerOf(w, 'a');
  assert.equal(ledger.session.id, 's2');
  assert.equal(ledger.session.status, 'scheduled');
  assert.deepEqual(ledger.feed.map((e) => `${e.kind}:${e.pcName}`).sort(), ['credit:甲', 'trauma:乙']);
  assert.ok(!ledger.feed.some((e) => JSON.stringify(e).includes('第一场')));

  for (const e of ledger.feed) {
    for (const secret of ['balanceBefore', 'balanceAfter', 'commandId', 'pcVersion', 'actor']) {
      assert.ok(!(secret in e), `feed 不应带 ${secret}`);
    }
  }
  assert.equal(ledger.feed.find((e) => e.kind === 'credit').delta, 5);
  assert.equal(ledger.feed.find((e) => e.kind === 'trauma').description, '耳鸣');
});

test('冲正：private 历史和本场 feed 都能看出原流水已被冲正', () => {
  const w = setup();
  init(w, 'a');
  open(w, 's1', '第一场', ['a'], NOW + 10);
  const original = income(w, 's1', 'a', 40, '多记了', NOW + 20);
  const reversal = api.reverseCredit(w, { pcId: 'a', entryId: original.id, reason: '录入错误', commandId: 'rev', id: 'e-rev', now: NOW + 25 });

  const ledger = api.playerLedgerOf(w, 'a');
  const feedOriginal = ledger.feed.find((e) => e.id === original.id);
  assert.equal(feedOriginal.reversedByEntryId, reversal.id);
  assert.equal(feedOriginal.delta, 40);
  assert.ok(!('balanceAfter' in feedOriginal));
  assert.equal(ledger.history.find((e) => e.id === reversal.id).balanceAfter, 50);
});

test('小队栏只有身份和 HP/ME，没有别人的信用点/创伤', () => {
  const w = setup();
  init(w, 'a');
  open(w, 's1', '第一场', ['a', 'b'], NOW + 10);
  trauma(w, 's1', 'b', '耳鸣', '爆炸', NOW + 20);

  const ledger = api.playerLedgerOf(w, 'a');
  assert.deepEqual(ledger.roster.map((r) => r.name), ['甲', '乙']);
  for (const r of ledger.roster) {
    for (const secret of ['credits', 'traumas', 'ledgerVersion']) {
      assert.ok(!(secret in r), `小队栏不应带 ${secret}`);
    }
  }
});

test('旧工程没有场次/账本字段时返回空载荷，不抛错', () => {
  const w = { party: [{ id: 'a', name: '甲', color: '#fff', tags: [] }] };
  const ledger = api.playerLedgerOf(w, 'a');
  assert.deepEqual(ledger.history, []);
  assert.deepEqual(ledger.feed, []);
  assert.deepEqual(ledger.roster, [{ id: 'a', name: '甲', color: '#fff' }]);
  assert.equal(ledger.session, null);
});
