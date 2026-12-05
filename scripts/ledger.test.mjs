// 记账规则的端到端测试：场次生命周期、信用点收/支/冲正/初始发放、创伤获得/治愈/撤销/恢复，
// 以及每一步之后整份工程都能过 schema。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-ledger-rules-'));
const bundle = join(temp, 'ledger-rules.cjs');
await build({
  stdin: { contents: `export * from './src/rules/ledger'; export * from './src/core/defaults'; export * from './src/core/schema.js';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

const NOW = 1_000_000;
const setup = () => {
  const w = api.emptyWorld();
  w.party = [
    { id: 'a', name: '甲', color: '#fff', tags: [] },
    { id: 'b', name: '乙', color: '#0f0', tags: [] },
  ];
  return w;
};
const openRecord = (w, over = {}) => api.startRecord(w, {
  title: '第一场', participantPcIds: ['a', 'b'], id: 's1', now: NOW, ...over,
});
const schemaOk = (w) => assert.doesNotThrow(() => api.checkWorld(w));
const throws = (fn, re) => assert.throws(fn, re);

test('场次：参与者去重、同一时间只能有一场、结束/取消幂等', () => {
  const w = setup();
  const r = api.startRecord(w, { title: '第一场', participantPcIds: ['a', 'b', 'a'], id: 's1', now: NOW });
  assert.equal(r.status, 'scheduled');
  assert.deepEqual(r.participants.map((p) => p.pcId), ['a', 'b']);
  throws(() => api.startRecord(w, { title: '第二场', participantPcIds: ['a'], id: 's2' }), /已经有一场/);
  throws(() => api.startRecord(w, { title: '空场', participantPcIds: [] }), /至少要有一位/);
  throws(() => api.startRecord(w, { title: '外援', participantPcIds: ['z'] }), /角色不存在/);
  schemaOk(w);

  const done = api.endRecord(w, 's1', { now: NOW + 10 });
  assert.equal(done.status, 'completed');
  assert.equal(done.version, 2);
  assert.equal(api.endRecord(w, 's1').status, 'completed'); // 重复结束不改
  throws(() => api.cancelRecord(w, 's1'), /已经结束/);
  schemaOk(w);

  const second = api.startRecord(w, { title: '第二场', participantPcIds: ['a'], id: 's2', now: NOW + 20 });
  assert.equal(second.status, 'scheduled');
  const cancelled = api.cancelRecord(w, 's2', { now: NOW + 30 });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.endedAt, NOW + 30);
  schemaOk(w);
});

test('初始信用点：50、每角色一次、冲正后也不能再发', () => {
  const w = setup();
  const init = api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });
  assert.equal(w.party[0].credits, 50);
  assert.equal(w.party[0].ledgerVersion, 1);
  assert.equal(init.source, 'initialization');
  assert.equal(init.sessionId, null);
  assert.equal(init.kind, 'income');
  assert.equal(init.delta, 50);
  schemaOk(w);

  // 幂等：同一个命令号回来的是同一条
  const again = api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', now: NOW + 1 });
  assert.equal(again.id, init.id);
  assert.equal(w.party[0].credits, 50);

  throws(() => api.initializeCredit(w, { pcId: 'a', commandId: 'init-a-2' }), /已经发放过/);

  const rev = api.reverseCredit(w, { pcId: 'a', entryId: init.id, reason: '发错了', commandId: 'rev-init', id: 'e-rev-init', now: NOW + 2 });
  assert.equal(rev.kind, 'reversal');
  assert.equal(rev.source, 'initialization');
  assert.equal(w.party[0].credits, 0);
  throws(() => api.initializeCredit(w, { pcId: 'a', commandId: 'init-a-3' }), /已经发放过/);
  schemaOk(w);
});

test('收入/支出：余额和版本逐条推进，参与角色才让记', () => {
  const w = setup();
  openRecord(w);
  api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });

  const income = api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 30, reason: '任务报酬', commandId: 'c1', id: 'e1', now: NOW + 1 });
  assert.equal(income.delta, 30);
  assert.equal(income.balanceBefore, 50);
  assert.equal(income.balanceAfter, 80);
  assert.equal(w.party[0].credits, 80);
  assert.equal(w.party[0].ledgerVersion, 2);
  assert.equal(income.sessionId, 's1');

  const spend = api.creditExpense(w, { recordId: 's1', pcId: 'a', amount: 120, reason: '买装备', commandId: 'c2', id: 'e2', now: NOW + 2 });
  assert.equal(spend.delta, -120);
  assert.equal(w.party[0].credits, -40); // 允许负债
  schemaOk(w);

  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'z', amount: 1, reason: 'x', commandId: 'c-z' }), /角色不存在/);
  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 0, reason: 'x', commandId: 'c0' }), /正整数/);
  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 1.5, reason: 'x', commandId: 'c05' }), /正整数/);
  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 1, reason: '   ', commandId: 'c-empty' }), /不能为空/);
  schemaOk(w);
});

test('已结束/已取消的场次：不能记新账，但能冲正', () => {
  const w = setup();
  const r = openRecord(w);
  api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });
  api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 10, reason: '奖励', commandId: 'c1', id: 'e1', now: NOW + 1 });

  api.endRecord(w, r.id, { now: NOW + 2 });
  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 1, reason: '补记', commandId: 'c2' }), /已经结束或取消/);
  const rev = api.reverseCredit(w, { pcId: 'a', entryId: 'e1', reason: '多记了', commandId: 'r1', id: 'e-r1', now: NOW + 3 });
  assert.equal(rev.sessionId, 's1');
  assert.equal(w.party[0].credits, 50); // 50 + 10 - 10
  schemaOk(w);

  const w2 = setup();
  openRecord(w2);
  api.initializeCredit(w2, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });
  api.creditIncome(w2, { recordId: 's1', pcId: 'a', amount: 10, reason: '奖励', commandId: 'c1', id: 'e1', now: NOW + 1 });
  api.cancelRecord(w2, 's1', { now: NOW + 2 });
  throws(() => api.creditExpense(w2, { recordId: 's1', pcId: 'a', amount: 1, reason: '补记', commandId: 'c2' }), /已经结束或取消/);
  assert.equal(api.reverseCredit(w2, { pcId: 'a', entryId: 'e1', reason: '场次取消', commandId: 'r1', id: 'e-r1', now: NOW + 3 }).source, 'session');
  schemaOk(w2);
});

test('幂等命令号、乐观锁、冲正规则', () => {
  const w = setup();
  openRecord(w);
  api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });
  const e1 = api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 10, reason: '奖励', commandId: 'c1', id: 'e1', now: NOW + 1 });

  const retry = api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 10, reason: '奖励', commandId: 'c1', now: NOW + 2 });
  assert.equal(retry.id, e1.id);
  assert.equal(w.creditLedger.length, 2);
  assert.equal(w.party[0].credits, 60);

  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 1, reason: 'x', commandId: 'c2', expectedVersion: 1 }), /账本已经变化/);
  const e2 = api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 5, reason: '小费', commandId: 'c2', expectedVersion: 2, id: 'e2', now: NOW + 3 });
  assert.equal(e2.pcVersion, 3);

  // 冲正：继承原场次；只能一次；不能冲正冲正
  const rev = api.reverseCredit(w, { pcId: 'a', entryId: 'e1', reason: '退钱', commandId: 'r1', id: 'e-r1', now: NOW + 4 });
  assert.equal(rev.reversalOfEntryId, 'e1');
  assert.equal(rev.sessionId, 's1');
  assert.equal(w.party[0].credits, 55);
  throws(() => api.reverseCredit(w, { pcId: 'a', entryId: 'e1', reason: '再退', commandId: 'r2' }), /已经冲正过/);
  throws(() => api.reverseCredit(w, { pcId: 'a', entryId: 'e-r1', reason: '退冲正', commandId: 'r3' }), /不能冲正冲正流水/);
  throws(() => api.reverseCredit(w, { pcId: 'b', entryId: 'e1', reason: '别人', commandId: 'r4' }), /不属于这个角色/);
  throws(() => api.reverseCredit(w, { pcId: 'a', entryId: 'nope', reason: '不存在', commandId: 'r5' }), /原流水不存在/);
  schemaOk(w);
});

test('创伤：获得 → 治愈 → 恢复；撤销只能撤最后一条获得', () => {
  const w = setup();
  openRecord(w);
  const acq = api.acquireTrauma(w, { recordId: 's1', pcId: 'a', description: '怕水', reason: '差点淹死', commandId: 't1', id: 'tc1', now: NOW + 1 });
  assert.equal(acq.action, 'acquire');
  assert.equal(acq.sessionId, 's1');
  const traumaId = acq.traumaId;
  assert.equal(w.party[0].traumas.length, 1);
  assert.equal(w.party[0].traumas[0].status, 'active');
  assert.equal(w.party[0].ledgerVersion, 1);
  schemaOk(w);

  const heal = api.healTrauma(w, { recordId: 's1', pcId: 'a', traumaId, reason: '心理治疗', commandId: 't2', id: 'tc2', now: NOW + 2 });
  assert.equal(heal.status, 'healed');
  assert.equal(w.party[0].traumas[0].status, 'healed');
  assert.equal(w.party[0].traumas[0].healedSessionId, 's1');
  assert.equal(w.party[0].traumas[0].healingReason, '心理治疗');
  throws(() => api.healTrauma(w, { recordId: 's1', pcId: 'a', traumaId, reason: '再治', commandId: 't3' }), /只有有效创伤/);
  throws(() => api.voidTrauma(w, { pcId: 'a', traumaId, reason: '撤销', commandId: 't4' }), /只有有效创伤/);
  schemaOk(w);

  const restored = api.restoreTrauma(w, { pcId: 'a', traumaId, reason: '幻觉退去', commandId: 't5', id: 'tc5', now: NOW + 3 });
  assert.equal(restored.action, 'restore');
  assert.equal(restored.sessionId, 's1');
  assert.equal(w.party[0].traumas[0].status, 'active');
  assert.equal(w.party[0].traumas[0].healedAt, null);
  assert.equal(w.party[0].traumas[0].healingReason, null);
  throws(() => api.restoreTrauma(w, { pcId: 'a', traumaId, reason: '再恢复', commandId: 't6' }), /只有已治愈/);
  // 最后一条已经是 restore，不是 acquire，不能再撤销获得
  throws(() => api.voidTrauma(w, { pcId: 'a', traumaId, reason: '撤销', commandId: 't7' }), /后续记录/);
  schemaOk(w);
});

test('创伤归场次：撤销/恢复强制回原场次；取消的场次仍可纠错', () => {
  const w = setup();
  openRecord(w);
  const acq = api.acquireTrauma(w, { recordId: 's1', pcId: 'a', description: '手抖', reason: '开枪走火', commandId: 't1', id: 'tc1', now: NOW + 1 });
  const traumaId = acq.traumaId;
  api.cancelRecord(w, 's1', { now: NOW + 2 });
  // 取消后不能新增
  throws(() => api.healTrauma(w, { recordId: 's1', pcId: 'a', traumaId, reason: '治疗', commandId: 't2' }), /已经结束或取消/);
  // 撤销获得：回到原场次，允许
  const v = api.voidTrauma(w, { pcId: 'a', traumaId, reason: '规则判错', commandId: 't3', id: 'tc3', now: NOW + 3 });
  assert.equal(v.action, 'void');
  assert.equal(v.sessionId, 's1');
  assert.equal(w.party[0].traumas[0].status, 'voided');
  schemaOk(w);

  const w2 = setup();
  openRecord(w2);
  const acq2 = api.acquireTrauma(w2, { recordId: 's1', pcId: 'a', description: '耳鸣', reason: '爆炸', commandId: 't1', id: 'tc1', now: NOW });
  api.endRecord(w2, 's1', { now: NOW + 1 });
  const s2 = api.startRecord(w2, { title: '第二场', participantPcIds: ['a'], id: 's2', now: NOW + 2 });
  assert.equal(s2.status, 'scheduled');
  const heal2 = api.healTrauma(w2, { recordId: 's2', pcId: 'a', traumaId: acq2.traumaId, reason: '治疗', commandId: 't2', id: 'tc2', now: NOW + 3 });
  assert.equal(heal2.sessionId, 's2');
  assert.equal(w2.party[0].traumas[0].healedSessionId, 's2');
  // 恢复：回到治愈那一场（s2）
  const restore2 = api.restoreTrauma(w2, { pcId: 'a', traumaId: acq2.traumaId, reason: '复诊', commandId: 't3', id: 'tc3', now: NOW + 4 });
  assert.equal(restore2.sessionId, 's2');
  schemaOk(w2);
});

test('创伤命令号幂等、非参与角色不能获得', () => {
  const w = setup();
  openRecord(w, { participantPcIds: ['a'] });
  const acq = api.acquireTrauma(w, { recordId: 's1', pcId: 'a', description: '怕黑', reason: '关小黑屋', commandId: 't1', id: 'tc1', now: NOW });
  const retry = api.acquireTrauma(w, { recordId: 's1', pcId: 'a', description: '怕黑', reason: '关小黑屋', commandId: 't1', now: NOW + 1 });
  assert.equal(retry.id, acq.id);
  assert.equal(w.party[0].traumas.length, 1);
  throws(() => api.acquireTrauma(w, { recordId: 's1', pcId: 'b', description: '怕黑', reason: 'x', commandId: 't2' }), /不是本场参与角色/);
  // 信用点和创伤共用命令号空间：拿同一个号去记信用点要拒
  throws(() => api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 1, reason: '混用', commandId: 't1' }), /另一种记账/);
  schemaOk(w);
});

test('存档往返：账本写完后 JSON 再读一遍仍然过 schema', () => {
  const w = setup();
  openRecord(w);
  api.initializeCredit(w, { pcId: 'a', commandId: 'init-a', id: 'e-init', now: NOW });
  api.creditIncome(w, { recordId: 's1', pcId: 'a', amount: 20, reason: '报酬', commandId: 'c1', id: 'e1', now: NOW + 1 });
  const acq = api.acquireTrauma(w, { recordId: 's1', pcId: 'a', description: '怕水', reason: '落水', commandId: 't1', id: 'tc1', now: NOW + 2 });
  api.healTrauma(w, { recordId: 's1', pcId: 'a', traumaId: acq.traumaId, reason: '治疗', commandId: 't2', id: 'tc2', now: NOW + 3 });
  api.endRecord(w, 's1', { now: NOW + 4 });
  const saved = JSON.parse(JSON.stringify(w));
  schemaOk(saved);
  assert.equal(saved.party[0].credits, 70);
  assert.equal(saved.traumaLedger.length, 2);
});
