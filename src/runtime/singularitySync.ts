// 主站同步的本地提交层：先写主站，成功后才把返回值镜像进 world。
// 任何主站错误都在这里抛给 UI；不会留下“本地记了、主站没记”的半截账。
import type { PC, PlayRecord, World } from '../core/types';
import { getWorld, update } from '../core/store';
import {
  acquireTrauma, addRecordParticipants, creditExpense, creditIncome, healTrauma,
  restoreTrauma, reverseCredit, voidTrauma,
} from '../rules/ledger';
import {
  acquireSessionTrauma, addPcToMainSession, correctTrauma, healSessionTrauma, newCommandId,
  postSessionCredit, refreshPcFromMain, reverseSessionCredit,
} from './singularity';

function fail(message: string): never {
  throw new Error(message);
}

function pcOf(w: World, pcId: string): PC {
  const pc = w.party.find((p) => p.id === pcId);
  if (!pc) fail('角色不存在');
  return pc;
}

function recordOf(w: World, recordId: string): PlayRecord {
  const record = (w.records ?? []).find((r) => r.id === recordId);
  if (!record) fail('场次记录不存在');
  return record;
}

function requireSource(pc: PC): NonNullable<PC['source']> {
  if (!pc.source) fail('这个角色不是从主站导入的，不能同步记账');
  return pc.source;
}

function requireExternal(record: PlayRecord): NonNullable<PlayRecord['external']> {
  if (!record.external) fail('本场没有绑定主站场次，不能同步记账');
  return record.external;
}

function requireLocalParticipant(record: PlayRecord, pc: PC): void {
  if (!record.participants.some((p) => p.pcId === pc.id)) fail('这个角色不在本场参与名单里');
}

/** 收入/支出：主站返回 entryId 和余额后，本地用同一个 commandId 落镜像。 */
export async function postCreditToMain(
  pc: PC,
  record: PlayRecord,
  kind: 'income' | 'expense',
  amount: number,
  reason: string,
): Promise<void> {
  requireSource(pc);
  const external = requireExternal(record);
  if (record.status !== 'scheduled') fail('这场已经结束或取消，不能再记新账');
  requireLocalParticipant(record, pc);
  const commandId = newCommandId();
  const occurredAt = Date.now();
  const remote = await postSessionCredit({
    pc, sessionId: external.sessionId, kind, amount, reason, commandId, occurredAt,
  });
  const expectedAfter = kind === 'income' ? remote.before + amount : remote.before - amount;
  if (remote.credits !== expectedAfter) fail('主站余额和本次记账不一致，请先同步主站后重试');
  const before = remote.before;
  if (!Number.isSafeInteger(before)) fail('主站返回的余额超出范围');
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    target.credits = before;
    (kind === 'income' ? creditIncome : creditExpense)(w, {
      recordId: record.id,
      pcId: target.id,
      amount,
      reason,
      commandId,
      occurredAt,
      id: remote.entryId,
      remoteEntryId: remote.entryId,
      remoteVersion: remote.version,
    });
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

/** 冲正：先找本地原流水的主站 entryId，再让主站冲；本地冲正条目也用主站返回的 entryId。 */
export async function reverseCreditToMain(pc: PC, entryId: string, reason: string): Promise<void> {
  requireSource(pc);
  const original = (getWorld().creditLedger ?? []).find((e) => e.id === entryId && e.pcId === pc.id);
  if (!original) fail('本地没有这条流水');
  if (original.kind === 'reversal') fail('不能冲正冲正流水');
  if (!original.remoteEntryId) fail('这条流水没有主站记录，不能回主站冲正');
  if ((getWorld().creditLedger ?? []).some((e) => e.reversalOfEntryId === original.id))
    fail('这条流水已经冲正过');
  const commandId = newCommandId();
  const occurredAt = Date.now();
  const remote = await reverseSessionCredit({
    pc, remoteEntryId: original.remoteEntryId, reason, commandId, occurredAt,
  });
  if (remote.credits !== remote.before - original.delta) fail('主站冲正后的余额和本地原流水不一致，请先同步主站');
  const before = remote.before;
  if (!Number.isSafeInteger(before)) fail('主站返回的余额超出范围');
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    target.credits = before;
    reverseCredit(w, {
      pcId: target.id,
      entryId: original.id,
      reason,
      commandId,
      occurredAt,
      id: remote.entryId,
      remoteEntryId: remote.entryId,
      remoteVersion: remote.version,
    });
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

/** 获得创伤：主站先建，本地用主站 traumaId/definitionId 冻结同一条描述。 */
export async function acquireTraumaToMain(
  pc: PC,
  record: PlayRecord,
  description: string,
  reason: string,
): Promise<void> {
  requireSource(pc);
  const external = requireExternal(record);
  if (record.status !== 'scheduled') fail('这场已经结束或取消，不能再记新创伤');
  requireLocalParticipant(record, pc);
  const commandId = newCommandId();
  const occurredAt = Date.now();
  const remote = await acquireSessionTrauma({
    pc, sessionId: external.sessionId, description, reason, commandId, occurredAt,
  });
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    acquireTrauma(w, {
      recordId: record.id,
      pcId: target.id,
      description,
      reason,
      traumaId: remote.traumaId,
      // 主站 mode:"new" 每次都是 v1 定义；主站响应已经带回 definitionId。
      ...(remote.definitionId ? { definitionId: remote.definitionId, definitionVersion: 1 } : {}),
      commandId,
      occurredAt,
      remoteVersion: remote.version,
    });
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

export async function healTraumaToMain(
  pc: PC,
  record: PlayRecord,
  traumaId: string,
  reason: string,
): Promise<void> {
  requireSource(pc);
  const external = requireExternal(record);
  if (record.status !== 'scheduled') fail('这场已经结束或取消，不能再记新账');
  requireLocalParticipant(record, pc);
  const trauma = (pc.traumas ?? []).find((t) => t.id === traumaId);
  if (!trauma) fail('创伤不存在');
  if (trauma.status !== 'active') fail('只有有效创伤可以治愈');
  const commandId = newCommandId();
  const occurredAt = Date.now();
  const remote = await healSessionTrauma({
    pc, sessionId: external.sessionId, traumaId, reason, commandId, occurredAt,
  });
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    healTrauma(w, {
      recordId: record.id, pcId: target.id, traumaId, reason, commandId, occurredAt,
      remoteVersion: remote.version,
    });
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

export async function correctTraumaToMain(
  pc: PC,
  traumaId: string,
  action: 'void' | 'restore',
  reason: string,
): Promise<void> {
  requireSource(pc);
  const trauma = (pc.traumas ?? []).find((t) => t.id === traumaId);
  if (!trauma) fail('创伤不存在');
  if (action === 'void' && trauma.status !== 'active') fail('只有有效创伤可以撤销获得');
  if (action === 'restore' && trauma.status !== 'healed') fail('只有已治愈的创伤可以恢复');
  const commandId = newCommandId();
  const occurredAt = Date.now();
  const remote = await correctTrauma({ pc, traumaId, action, reason, commandId, occurredAt });
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    if (action === 'void') {
      voidTrauma(w, { pcId: target.id, traumaId, reason, commandId, occurredAt, remoteVersion: remote.version });
    } else {
      restoreTrauma(w, { pcId: target.id, traumaId, reason, commandId, occurredAt, remoteVersion: remote.version });
    }
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

/** 拉一次主站余额和创伤，覆盖本地当前值；本地历史流水保留不动。 */
export async function refreshPcToMain(pcId: string): Promise<void> {
  const pc = pcOf(getWorld(), pcId);
  const remote = await refreshPcFromMain(pc);
  update((draft) => {
    const w = draft as unknown as World;
    const target = pcOf(w, pc.id);
    if (!target.source) fail('角色主站来源已丢失');
    target.credits = remote.credits;
    target.traumas = remote.traumas;
    target.source.version = remote.version;
    target.source.fetchedAt = Date.now();
  });
}

/** 开场后追加 PC：先加主站参与者/角色，再把本地场次参与者和版本补上。 */
export async function appendPcToActiveSession(pcId: string): Promise<void> {
  const w = getWorld();
  const pc = pcOf(w, pcId);
  const active = (w.records ?? []).find((r) => r.status === 'scheduled');
  if (!active) return;
  if (active.status !== 'scheduled') fail('这场已经结束或取消，不能再追加角色');
  if (pc.source) {
    const external = requireExternal(active);
    for (const p of active.participants) {
      const other = w.party.find((x) => x.id === p.pcId);
      if (other?.source?.playerId === pc.source.playerId && other.id !== pc.id)
        fail('同一玩家在本场只能有一个 PC，不能再追加');
    }
    const version = await addPcToMainSession(pc, external.sessionId);
    update((draft) => {
      const world = draft as unknown as World;
      const record = recordOf(world, active.id);
      if (record.external) record.external.version = version;
      addRecordParticipants(world, active.id, [pc.id]);
    });
  } else {
    update((draft) => addRecordParticipants(draft as unknown as World, active.id, [pc.id]));
  }
}
