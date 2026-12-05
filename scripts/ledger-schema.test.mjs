// 信用点/心理创伤账本的工程文件校验：旧工程不带这些字段要照常通过，新字段按账本规则查。
// 直接 import schema.js（纯 JS，不依赖构建），所以 node scripts/ledger-schema.test.mjs 就能跑。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWorld } from '../src/core/schema.js';

const map = () => ({
  id: 'm1', name: '测试图', layer: '现实', floor: 1, width: 2, height: 1, notes: '',
  cells: ['floor', 'floor'],
  fineCells: Array.from({ length: 18 }, () => 'floor'),
  d100: [0, 0],
  fog: [0, 0],
  objects: [], tokens: [],
});
const base = () => ({
  version: 3, name: '测试', terrains: [], materials: [], maps: [map()],
  connections: [], party: [{ id: 'pc1', name: '甲', color: '#fff', tags: [] }],
  flows: [], log: [], media: [], session: 1, playerMapId: null, visionMode: 'shared', marks: [], npcs: [],
});
const record = (over = {}) => ({
  id: 's1', title: '第一场', status: 'scheduled', participants: [{ pcId: 'pc1' }], version: 1, startedAt: 0,
  ...over,
});
const credit = (over = {}) => ({
  id: 'c1', commandId: 'cmd1', pcId: 'pc1', pcVersion: 1,
  kind: 'income', source: 'session', sessionId: 's1',
  delta: 10, balanceBefore: 50, balanceAfter: 60,
  reason: '任务奖励', occurredAt: 1, recordedAt: 2,
  ...over,
});
const traumaChange = (over = {}) => ({
  id: 'tc1', commandId: 'cmdT1', pcId: 'pc1', pcVersion: 2, traumaId: 't1',
  action: 'acquire', description: '怕水', status: 'active', reason: '落水',
  sessionId: 's1', occurredAt: 3,
  ...over,
});
const trauma = (over = {}) => ({
  id: 't1', description: '怕水', status: 'active', acquiredAt: 3, acquiredReason: '落水',
  ...over,
});
const ok = (w) => { assert.doesNotThrow(() => checkWorld(w)); };
const bad = (w, re) => { assert.throws(() => checkWorld(w), re); };

test('旧工程没有 records / creditLedger / traumaLedger / credits，照常通过', () => {
  ok(base());
  const w = base();
  w.party.push({ id: 'pc2', name: '乙', color: '#0f0', tags: [], hp: 3 });
  ok(w);
});

test('完整的一本账可以通过', () => {
  const w = base();
  w.party[0].credits = 60;
  w.party[0].ledgerVersion = 2;
  w.party[0].traumas = [trauma()];
  w.records = [record()];
  w.creditLedger = [credit()];
  w.traumaLedger = [traumaChange()];
  ok(w);
});

test('信用点必须是安全整数，余额必须平', () => {
  for (const credits of [0.5, 9007199254740992, -9007199254740992]) {
    const w = base(); w.party[0].credits = credits; bad(w, /credits/);
  }
  const w = base();
  w.records = [record()];
  w.creditLedger = [credit({ balanceAfter: 61 })];
  bad(w, /余额不平/);
  ok(Object.assign(base(), { records: [record()], creditLedger: [credit()] }));
});

test('收支符号、金额不能是 0、余额用 BigInt 求和', () => {
  const w1 = base(); w1.records = [record()];
  w1.creditLedger = [credit({ delta: 0, balanceAfter: 50 })];
  bad(w1, /不能是 0/);

  const w2 = base(); w2.records = [record()];
  w2.creditLedger = [credit({ delta: -10 })];
  bad(w2, /收入必须是正数/);

  const w3 = base(); w3.records = [record()];
  w3.creditLedger = [credit({ kind: 'expense', delta: 10, balanceBefore: 60, balanceAfter: 70 })];
  bad(w3, /支出必须是负数/);

  // 贴着安全整数的边界，BigInt 求和能抓出浮点误差
  const w4 = base(); w4.records = [record()];
  w4.creditLedger = [credit({
    delta: 1,
    balanceBefore: 9007199254740991,
    balanceAfter: 9007199254740991,
  })];
  bad(w4, /余额不平/);
});

test('冲正：必须指向原流水、同一角色、金额取反、只能一次', () => {
  const reversal = (over = {}) => credit({
    id: 'c2', commandId: 'cmd2', pcVersion: 2, kind: 'reversal',
    reversalOfEntryId: 'c1', delta: -10, balanceBefore: 60, balanceAfter: 50,
    ...over,
  });

  const good = base();
  good.records = [record()];
  good.creditLedger = [credit(), reversal()];
  ok(good);

  const missing = base(); missing.records = [record()];
  missing.creditLedger = [credit(), reversal({ reversalOfEntryId: 'nope' })];
  bad(missing, /找不到被冲正的流水/);

  const self = base(); self.records = [record()];
  self.creditLedger = [credit(), reversal({ reversalOfEntryId: 'c2' })];
  bad(self, /找不到被冲正的流水|不能冲正自己/);

  const twice = base(); twice.records = [record()];
  twice.creditLedger = [
    credit(),
    reversal(),
    reversal({ id: 'c3', commandId: 'cmd3', pcVersion: 3 }),
  ];
  bad(twice, /已经被冲正过/);

  const wrongAmount = base(); wrongAmount.records = [record()];
  wrongAmount.creditLedger = [credit(), reversal({ delta: -9, balanceBefore: 60, balanceAfter: 51 })];
  bad(wrongAmount, /相反数/);

  const otherPc = base(); otherPc.party.push({ id: 'pc2', name: '乙', color: '#0f0', tags: [] });
  otherPc.records = [record()];
  otherPc.creditLedger = [credit(), reversal({ pcId: 'pc2' })];
  bad(otherPc, /同一角色/);

  const reversalOfReversal = base(); reversalOfReversal.records = [record()];
  reversalOfReversal.creditLedger = [
    credit(),
    reversal(),
    credit({
      id: 'c3', commandId: 'cmd3', pcVersion: 3, kind: 'reversal',
      reversalOfEntryId: 'c2', delta: 10, balanceBefore: 50, balanceAfter: 60,
    }),
  ];
  bad(reversalOfReversal, /不能冲正冲正流水/);
});

test('流水必须挂在本场记录上，非场次流水不能有 sessionId', () => {
  const missingRecord = base();
  missingRecord.creditLedger = [credit()]; // 没有 records
  bad(missingRecord, /找不到场次/);

  const nonSession = base();
  nonSession.records = [record()];
  nonSession.creditLedger = [credit({ source: 'adjustment', sessionId: 's1' })];
  bad(nonSession, /非场次流水不能关联场次/);

  const noSession = base();
  noSession.records = [record()];
  noSession.creditLedger = [credit({ sessionId: null })];
  bad(noSession, /场次来源必须关联场次/);
});

test('版本号、命令号不能重复；初始发放每角色一次', () => {
  const dupVersion = base();
  dupVersion.records = [record()];
  dupVersion.creditLedger = [
    credit(),
    credit({ id: 'c2', commandId: 'cmd2', pcVersion: 1, delta: 1, balanceBefore: 60, balanceAfter: 61 }),
  ];
  bad(dupVersion, /版本号/);

  // 信用点和创伤共用同一个版本序列
  const crossVersion = base();
  crossVersion.records = [record()];
  crossVersion.creditLedger = [credit()];
  crossVersion.traumaLedger = [traumaChange({ pcVersion: 1 })];
  bad(crossVersion, /版本号/);

  const dupCommand = base();
  dupCommand.records = [record()];
  dupCommand.creditLedger = [
    credit(),
    credit({ id: 'c2', pcVersion: 2, delta: 1, balanceBefore: 60, balanceAfter: 61 }),
  ];
  bad(dupCommand, /命令号/);

  const twoInit = base();
  twoInit.creditLedger = [
    credit({ sessionId: null, source: 'initialization', id: 'i1', commandId: 'cmdI1', pcVersion: 1 }),
    credit({ sessionId: null, source: 'initialization', id: 'i2', commandId: 'cmdI2', pcVersion: 2, balanceBefore: 60, balanceAfter: 110, delta: 50 }),
  ];
  bad(twoInit, /只能发放一次初始信用点/);
});

test('创伤实例：状态和治愈字段一致', () => {
  const activeWithHeal = base();
  activeWithHeal.party[0].traumas = [trauma({ healedAt: 9 })];
  bad(activeWithHeal, /有效创伤不能带治愈信息/);

  const healedNoTime = base();
  healedNoTime.party[0].traumas = [trauma({ status: 'healed' })];
  bad(healedNoTime, /治愈时间和原因/);

  const good = base();
  good.party[0].traumas = [trauma({
    status: 'healed', healedAt: 9, healedSessionId: 's1', healingReason: '治疗',
  })];
  good.records = [record()];
  ok(good);

  const dupId = base();
  dupId.party[0].traumas = [trauma(), trauma()];
  bad(dupId, /重复的 ID/);

  const badDef = base();
  badDef.party[0].traumas = [trauma({ definitionVersion: 2 })];
  bad(badDef, /有定义版本却没有定义 ID/);
});

test('创伤变更：动作和状态必须对得上，场次要存在', () => {
  const w = base(); w.records = [record()];
  w.traumaLedger = [traumaChange({ action: 'heal' })];
  bad(w, /对应的状态/);

  const noRecord = base();
  noRecord.traumaLedger = [traumaChange()];
  bad(noRecord, /找不到场次/);

  const good = base();
  good.records = [record()];
  good.traumaLedger = [traumaChange({ action: 'heal', status: 'healed' })];
  ok(good);

  const emptyReason = base(); emptyReason.records = [record()];
  emptyReason.traumaLedger = [traumaChange({ reason: '  ' })];
  bad(emptyReason, /不能为空/);
});

test('场次记录：参与者不能重复、上限 64、结束时间不能早于开场', () => {
  const w = base();
  w.records = [record({ participants: [{ pcId: 'pc1' }, { pcId: 'pc1' }] })];
  bad(w, /同一个角色重复/);

  const many = base();
  many.records = [record({
    participants: Array.from({ length: 65 }, (_, i) => ({ pcId: `p${i}` })),
  })];
  bad(many, /最多 64 位/);

  const badTime = base();
  badTime.records = [record({ startedAt: 10, endedAt: 5 })];
  bad(badTime, /结束时间早于开场时间/);

  const good = base();
  good.records = [record({ status: 'completed', startedAt: 10, endedAt: 20 })];
  ok(good);
});
