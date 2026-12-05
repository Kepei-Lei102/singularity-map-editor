// 主站字段和本地账本的交界：来源字段、场次映射、追加参与者、导入旧创伤的纠错。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-singularity-domain-'));
const bundle = join(temp, 'domain.cjs');
await build({
  stdin: { contents: `export * from './src/rules/ledger'; export * from './src/core/defaults'; export * from './src/core/schema.js';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

const SOURCE = {
  provider: 'singularity',
  characterId: '11111111-1111-4111-8111-111111111111',
  playerId: '22222222-2222-4222-8222-222222222222',
  version: 7,
  fetchedAt: 1000,
};
const EXTERNAL = {
  provider: 'singularity',
  sessionId: '77777777-7777-4777-8777-777777777777',
  version: 3,
};

const fixture = () => {
  const w = api.emptyWorld();
  w.party = [
    { id: 'a', name: '甲', color: '#fff', tags: [], credits: 50, ledgerVersion: 0, source: SOURCE },
    { id: 'b', name: '乙', color: '#0f0', tags: [] },
  ];
  return w;
};

test('场次映射和来源字段能通过 schema；追加参与者幂等且推版本', () => {
  const w = fixture();
  const r = api.startRecord(w, {
    title: '第一场', participantPcIds: ['a'], id: 's1', now: 10, external: EXTERNAL,
  });
  assert.deepEqual(r.external, EXTERNAL);
  assert.equal(r.version, 1);
  api.addRecordParticipants(w, 's1', ['b']);
  assert.deepEqual(r.participants.map((p) => p.pcId), ['a', 'b']);
  assert.equal(r.version, 2);
  api.addRecordParticipants(w, 's1', ['b', 'a']);
  assert.equal(r.version, 2);
  assert.doesNotThrow(() => api.checkWorld(w));
  assert.throws(() => api.addRecordParticipants(w, 's1', ['z']), /角色不存在/);
});

test('已结束场次不能再追加角色', () => {
  const w = fixture();
  api.startRecord(w, { title: '第一场', participantPcIds: ['a'], id: 's1', now: 10 });
  api.endRecord(w, 's1', { now: 20 });
  assert.throws(() => api.addRecordParticipants(w, 's1', ['b']), /已经结束或取消/);
});

test('主站导入的旧创伤：没有本地 acquire 流水也能撤销，流水不挂不存在的本地场次', () => {
  const w = fixture();
  w.party[0].traumas = [{
    id: '33333333-3333-4333-8333-333333333333',
    definitionId: '44444444-4444-4444-8444-444444444444',
    definitionVersion: 1,
    description: '手抖',
    status: 'active',
    acquiredSessionId: '55555555-5555-4555-8555-555555555555',
    acquiredAt: 100,
    acquiredReason: '目睹事故',
    healedSessionId: null,
    healedAt: null,
    healingReason: null,
  }];
  api.startRecord(w, {
    title: '第一场', participantPcIds: ['a'], id: 's1', now: 10, external: EXTERNAL,
  });
  const change = api.voidTrauma(w, {
    pcId: 'a', traumaId: '33333333-3333-4333-8333-333333333333', reason: '主站撤销', remoteVersion: 8,
  });
  assert.equal(change.action, 'void');
  assert.equal(change.sessionId, null);
  assert.equal(w.party[0].traumas[0].status, 'voided');
  assert.equal(w.party[0].traumas[0].acquiredSessionId, '55555555-5555-4555-8555-555555555555');
  assert.doesNotThrow(() => api.checkWorld(w));
});

test('主站镜像流水：remoteEntryId / remoteVersion 进 schema，冲正仍走原流水', () => {
  const w = fixture();
  api.startRecord(w, {
    title: '第一场', participantPcIds: ['a'], id: 's1', now: 10, external: EXTERNAL,
  });
  const entry = api.creditIncome(w, {
    recordId: 's1', pcId: 'a', amount: 10, reason: '报酬',
    commandId: '88888888-8888-4888-8888-888888888888',
    id: '99999999-9999-4999-8999-999999999999',
    remoteEntryId: '99999999-9999-4999-8999-999999999999',
    remoteVersion: 8,
  });
  assert.equal(entry.balanceBefore, 50);
  assert.equal(entry.balanceAfter, 60);
  const reversal = api.reverseCredit(w, {
    pcId: 'a', entryId: entry.id, reason: '主站冲正',
    commandId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    remoteEntryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    remoteVersion: 9,
  });
  assert.equal(reversal.reversalOfEntryId, entry.id);
  assert.equal(w.party[0].credits, 50);
  assert.doesNotThrow(() => api.checkWorld(w));
});
