// 场次记录、信用点、心理创伤的唯一写入点。
//
// 对应 tts-mono 的三张表：campaign_play_sessions、character_credit_entries、character_traumas。
// 不搬那边的投影重建：这里的流水本身就是事实，PC 上只放余额和当前创伤，读取时直接扫流水。
//
// 三条约束：
//   1. 新写入只发生在「正在记录」的场次；已结束/已取消的场次只能纠错（冲正、撤销、恢复）。
//   2. 每条写入带 commandId，同号重试直接返回上一条，不会重复记账。
//   3. 每条写入把 PC.ledgerVersion 推到下一个版本，expectedVersion 对不上就拒。
import type { CreditEntry, ExternalSessionRef, PC, PlayRecord, TraumaChange, TraumaInstance, World } from '../core/types';
import { uid } from '../core/util';

/** 发卡时默认发放的信用点（跟 tts-mono 的 INITIAL_CHARACTER_CREDITS 一致）。 */
export const INITIAL_CREDITS = 50;
/** 跟 schema.js 的参与者上限对齐。 */
export const MAX_PARTICIPANTS = 64;

export interface LedgerCommand {
  /** 幂等号；不填就生成一个。同一个号重试返回同一条流水。 */
  commandId?: string;
  /** 乐观锁：给了就必须等于 PC.ledgerVersion。 */
  expectedVersion?: number;
  /** 流水 ID；不填就生成。测试里可以指定。 */
  id?: string;
  /** 当前时间（epoch ms）；不填用 Date.now()。 */
  now?: number;
  /** 主站流水 ID；同步落镜像时带上，冲正才能回主站。 */
  remoteEntryId?: string;
  /** 主站角色 revision；同步落镜像时带上。 */
  remoteVersion?: number;
}

export interface RecordStartInput {
  title: string;
  participantPcIds: readonly string[];
  id?: string;
  now?: number;
  /** 主站场次映射；纯本地场次不传。 */
  external?: ExternalSessionRef;
}

export interface RecordEndInput {
  now?: number;
}

export interface CreditPostInput extends LedgerCommand {
  recordId: string;
  pcId: string;
  /** 金额大小，必须是正整数；收入/支出由调用哪个函数决定。 */
  amount: number;
  reason: string;
  actor?: string;
  /** 实际发生时间；不填等于入账时间。 */
  occurredAt?: number;
}

export interface CreditInitializeInput extends LedgerCommand {
  pcId: string;
  reason?: string;
  actor?: string;
  occurredAt?: number;
  /** 只给测试或特殊规则用；不填就是 INITIAL_CREDITS。 */
  amount?: number;
}

export interface CreditReverseInput extends LedgerCommand {
  pcId: string;
  /** 被冲正的流水 ID。 */
  entryId: string;
  reason: string;
  actor?: string;
  occurredAt?: number;
}

export interface TraumaAcquireInput extends LedgerCommand {
  recordId: string;
  pcId: string;
  description: string;
  reason: string;
  definitionId?: string;
  definitionVersion?: number;
  occurredAt?: number;
  /** 主站创伤 ID；同步落镜像时用它，才能接着治愈/撤销。 */
  traumaId?: string;
}

export interface TraumaHealInput extends LedgerCommand {
  recordId: string;
  pcId: string;
  traumaId: string;
  reason: string;
  occurredAt?: number;
}

/** 纠错操作（撤销获得 / 恢复治愈）不需要传场次，场次从原记录上取。 */
export interface TraumaCorrectInput extends LedgerCommand {
  pcId: string;
  traumaId: string;
  reason: string;
  occurredAt?: number;
}

function fail(message: string): never {
  throw new Error(message);
}

/** 需要内容的文字：去掉首尾空白后不能为空，长度按字符数算。 */
function requiredText(value: string | undefined, label: string, max: number): string {
  const text = (value ?? '').trim();
  if (!text) fail(`${label}不能为空`);
  if ([...text].length > max) fail(`${label}最多 ${max} 字`);
  return text;
}

function stamp(value: number | undefined, fallback: number, label: string): number {
  const at = value ?? fallback;
  if (!Number.isFinite(at) || at < 0) fail(`${label}不合法`);
  return at;
}

function pcOf(w: World, pcId: string): PC {
  const pc = w.party.find((p) => p.id === pcId);
  if (!pc) fail(`角色不存在：${pcId}`);
  return pc;
}

function recordById(w: World, id: string): PlayRecord | undefined {
  return (w.records ?? []).find((r) => r.id === id);
}

/** 新账只能记在正在进行的场次上。 */
function recordForWrite(w: World, id: string): PlayRecord {
  const record = recordById(w, id);
  if (!record) fail('场次记录不存在');
  if (record.status !== 'scheduled') fail('这场已经结束或取消，不能再记新账');
  return record;
}

/** 纠错只要求原场次还在；已取消/已结束的场次也要能冲正。 */
function recordForCorrection(w: World, id: string): PlayRecord {
  const record = recordById(w, id);
  if (!record) fail('原流水所属的场次已经不存在');
  return record;
}

function assertParticipant(record: PlayRecord, pcId: string): void {
  if (!record.participants.some((p) => p.pcId === pcId)) fail('角色不是本场参与角色');
}

function assertVersion(pc: PC, expected: number | undefined): void {
  if (expected === undefined) return;
  if (!Number.isSafeInteger(expected) || expected !== (pc.ledgerVersion ?? 0))
    fail('角色账本已经变化，请刷新后再试');
}

/** 下一个版本号：PC.ledgerVersion 和流水里见过的最大值取大。 */
function nextVersion(w: World, pc: PC): number {
  let version = pc.ledgerVersion ?? 0;
  for (const e of w.creditLedger ?? []) if (e.pcId === pc.id && e.pcVersion > version) version = e.pcVersion;
  for (const t of w.traumaLedger ?? []) if (t.pcId === pc.id && t.pcVersion > version) version = t.pcVersion;
  return version + 1;
}

function creditByCommand(w: World, pcId: string, commandId: string): CreditEntry | undefined {
  return (w.creditLedger ?? []).find((e) => e.pcId === pcId && e.commandId === commandId);
}

function traumaByCommand(w: World, pcId: string, commandId: string): TraumaChange | undefined {
  return (w.traumaLedger ?? []).find((t) => t.pcId === pcId && t.commandId === commandId);
}

/** 一个 commandId 只能落在一种账上；落到另一种说明调用方复用了号。 */
function assertCommandFree(w: World, pcId: string, commandId: string, kind: 'credit' | 'trauma'): void {
  const other = kind === 'credit' ? traumaByCommand(w, pcId, commandId) : creditByCommand(w, pcId, commandId);
  if (other) fail('这个命令号已经用于另一种记账');
}

function assertFreshLedgerId(w: World, id: string): void {
  if ((w.creditLedger ?? []).some((e) => e.id === id) || (w.traumaLedger ?? []).some((t) => t.id === id))
    fail(`流水 ID 重复：${id}`);
}

function lastTraumaChange(w: World, pcId: string, traumaId: string): TraumaChange | undefined {
  let last: TraumaChange | undefined;
  for (const t of w.traumaLedger ?? [])
    if (t.pcId === pcId && t.traumaId === traumaId && (!last || t.pcVersion > last.pcVersion)) last = t;
  return last;
}

function traumaOf(pc: PC, traumaId: string): TraumaInstance {
  const trauma = (pc.traumas ?? []).find((t) => t.id === traumaId);
  if (!trauma) fail('创伤实例不存在');
  return trauma;
}

function pushTraumaChange(w: World, change: TraumaChange): TraumaChange {
  (w.traumaLedger ??= []).push(change);
  return change;
}

function finishVersion(pc: PC, version: number): void {
  pc.ledgerVersion = version;
}

// ── 场次记录 ────────────────────────────────────────────────────────────────

export function startRecord(w: World, input: RecordStartInput): PlayRecord {
  const title = requiredText(input.title || '未命名场次', '场次标题', 200);
  const participants = [...new Set(input.participantPcIds)];
  if (!participants.length) fail('至少要有一位参与角色');
  if (participants.length > MAX_PARTICIPANTS) fail(`参与角色最多 ${MAX_PARTICIPANTS} 位`);
  for (const pcId of participants) pcOf(w, pcId);
  if ((w.records ?? []).some((r) => r.status === 'scheduled')) fail('已经有一场正在记录');
  const id = input.id ?? uid();
  if ((w.records ?? []).some((r) => r.id === id)) fail(`场次 ID 重复：${id}`);
  const now = input.now ?? Date.now();
  const record: PlayRecord = {
    id,
    title,
    status: 'scheduled',
    participants: participants.map((pcId) => ({ pcId })),
    version: 1,
    startedAt: now,
    ...(input.external ? { external: input.external } : {}),
  };
  (w.records ??= []).push(record);
  return record;
}

/** 把角色追加到正在记录的场次；不会重复添加，已结束/已取消的场次不能追加。 */
export function addRecordParticipants(
  w: World,
  recordId: string,
  pcIds: readonly string[],
): PlayRecord {
  const record = recordById(w, recordId);
  if (!record) fail('场次记录不存在');
  if (record.status !== 'scheduled') fail('这场已经结束或取消，不能再追加角色');
  const incoming = [...new Set(pcIds)];
  for (const pcId of incoming) pcOf(w, pcId);
  const present = new Set(record.participants.map((p) => p.pcId));
  const add = incoming.filter((pcId) => !present.has(pcId));
  if (present.size + add.length > MAX_PARTICIPANTS) fail(`参与角色最多 ${MAX_PARTICIPANTS} 位`);
  if (add.length) {
    record.participants.push(...add.map((pcId) => ({ pcId })));
    record.version += 1;
  }
  return record;
}

/** 正常结束一场；重复调用返回同一条，不会重复改时间。 */
export function endRecord(w: World, recordId: string, input: RecordEndInput = {}): PlayRecord {
  const record = recordById(w, recordId);
  if (!record) fail('场次记录不存在');
  if (record.status === 'completed') return record;
  if (record.status !== 'scheduled') fail('这场已经取消，不能结束');
  record.status = 'completed';
  record.endedAt = input.now ?? Date.now();
  record.version += 1;
  return record;
}

/** 取消一场；已经记过的账不会消失，之后只能冲正/纠错。 */
export function cancelRecord(w: World, recordId: string, input: RecordEndInput = {}): PlayRecord {
  const record = recordById(w, recordId);
  if (!record) fail('场次记录不存在');
  if (record.status === 'cancelled') return record;
  if (record.status !== 'scheduled') fail('这场已经结束，不能取消');
  record.status = 'cancelled';
  record.endedAt = input.now ?? Date.now();
  record.version += 1;
  return record;
}

// ── 信用点 ──────────────────────────────────────────────────────────────────

function postCredit(w: World, input: CreditPostInput, kind: 'income' | 'expense'): CreditEntry {
  const commandId = input.commandId ?? uid();
  const reused = creditByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'credit');

  const pc = pcOf(w, input.pcId);
  const record = recordForWrite(w, input.recordId);
  assertParticipant(record, input.pcId);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('金额必须是正整数');
  const reason = requiredText(input.reason, '原因', 1000);
  const actor = (input.actor ?? '').trim() || undefined;
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const before = pc.credits ?? 0;
  const delta = kind === 'income' ? input.amount : -input.amount;
  const after = before + delta;
  if (!Number.isSafeInteger(after)) fail('信用点余额超出范围');
  const version = nextVersion(w, pc);
  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  const entry: CreditEntry = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    kind,
    source: 'session',
    sessionId: record.id,
    reversalOfEntryId: null,
    delta,
    balanceBefore: before,
    balanceAfter: after,
    reason,
    actor,
    occurredAt,
    recordedAt: now,
    ...(input.remoteEntryId ? { remoteEntryId: input.remoteEntryId } : {}),
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  (w.creditLedger ??= []).push(entry);
  pc.credits = after;
  finishVersion(pc, version);
  return entry;
}

export function creditIncome(w: World, input: CreditPostInput): CreditEntry {
  return postCredit(w, input, 'income');
}

export function creditExpense(w: World, input: CreditPostInput): CreditEntry {
  return postCredit(w, input, 'expense');
}

/** 发卡时的一次性初始信用点；不挂在任何场次上。 */
export function initializeCredit(w: World, input: CreditInitializeInput): CreditEntry {
  const commandId = input.commandId ?? uid();
  const reused = creditByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'credit');

  const pc = pcOf(w, input.pcId);
  const amount = input.amount ?? INITIAL_CREDITS;
  if (!Number.isSafeInteger(amount) || amount <= 0) fail('金额必须是正整数');
  if ((w.creditLedger ?? []).some((e) => e.pcId === pc.id && e.source === 'initialization' && e.kind === 'income'))
    fail('这个角色已经发放过初始信用点');
  const reason = requiredText(input.reason ?? '初始信用点', '原因', 1000);
  const actor = (input.actor ?? '').trim() || undefined;
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const before = pc.credits ?? 0;
  const after = before + amount;
  if (!Number.isSafeInteger(after)) fail('信用点余额超出范围');
  const version = nextVersion(w, pc);
  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  const entry: CreditEntry = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    kind: 'income',
    source: 'initialization',
    sessionId: null,
    reversalOfEntryId: null,
    delta: amount,
    balanceBefore: before,
    balanceAfter: after,
    reason,
    actor,
    occurredAt,
    recordedAt: now,
    ...(input.remoteEntryId ? { remoteEntryId: input.remoteEntryId } : {}),
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  (w.creditLedger ??= []).push(entry);
  pc.credits = after;
  finishVersion(pc, version);
  return entry;
}

/** 冲正一条流水；冲正继承原流水的 source / sessionId，所以场次事件按原场次归。 */
export function reverseCredit(w: World, input: CreditReverseInput): CreditEntry {
  const commandId = input.commandId ?? uid();
  const reused = creditByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'credit');

  const pc = pcOf(w, input.pcId);
  const ledger = w.creditLedger ?? [];
  const original = ledger.find((e) => e.id === input.entryId);
  if (!original) fail('原流水不存在');
  if (original.pcId !== pc.id) fail('原流水不属于这个角色');
  if (original.kind === 'reversal') fail('不能冲正冲正流水');
  if (ledger.some((e) => e.reversalOfEntryId === original.id)) fail('这条流水已经冲正过');
  if (original.source === 'session') {
    if (!original.sessionId) fail('原流水缺少场次信息');
    recordForCorrection(w, original.sessionId);
  }
  const reason = requiredText(input.reason, '冲正原因', 1000);
  const actor = (input.actor ?? '').trim() || undefined;
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const before = pc.credits ?? 0;
  const delta = -original.delta;
  const after = before + delta;
  if (!Number.isSafeInteger(after)) fail('信用点余额超出范围');
  const version = nextVersion(w, pc);
  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  const entry: CreditEntry = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    kind: 'reversal',
    source: original.source,
    sessionId: original.sessionId ?? null,
    reversalOfEntryId: original.id,
    delta,
    balanceBefore: before,
    balanceAfter: after,
    reason,
    actor,
    occurredAt,
    recordedAt: now,
    ...(input.remoteEntryId ? { remoteEntryId: input.remoteEntryId } : {}),
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  (w.creditLedger ??= []).push(entry);
  pc.credits = after;
  finishVersion(pc, version);
  return entry;
}

// ── 心理创伤 ────────────────────────────────────────────────────────────────

/** 新获得一条创伤；描述在写入时冻结，之后不改定义也能读懂旧记录。 */
export function acquireTrauma(w: World, input: TraumaAcquireInput): TraumaChange {
  const commandId = input.commandId ?? uid();
  const reused = traumaByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'trauma');

  const pc = pcOf(w, input.pcId);
  const record = recordForWrite(w, input.recordId);
  assertParticipant(record, input.pcId);
  const description = requiredText(input.description, '创伤描述', 2000);
  const reason = requiredText(input.reason, '获得原因', 1000);
  if (input.definitionId !== undefined && input.definitionId !== null) {
    if (typeof input.definitionId !== 'string' || !input.definitionId.trim()) fail('创伤定义 ID 不合法');
    if (!Number.isSafeInteger(input.definitionVersion) || (input.definitionVersion ?? 0) < 1)
      fail('创伤定义版本不合法');
  } else if (input.definitionVersion !== undefined && input.definitionVersion !== null) {
    fail('有定义版本却没有定义 ID');
  }
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const traumaId = input.traumaId ?? uid();
  if ((pc.traumas ?? []).some((t) => t.id === traumaId)) fail(`创伤 ID 重复：${traumaId}`);
  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  const trauma: TraumaInstance = {
    id: traumaId,
    definitionId: input.definitionId ?? null,
    definitionVersion: input.definitionVersion ?? null,
    description,
    status: 'active',
    acquiredSessionId: record.id,
    acquiredAt: occurredAt,
    acquiredReason: reason,
    healedSessionId: null,
    healedAt: null,
    healingReason: null,
  };
  (pc.traumas ??= []).push(trauma);
  const version = nextVersion(w, pc);
  const change: TraumaChange = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    traumaId: trauma.id,
    action: 'acquire',
    description,
    status: 'active',
    reason,
    sessionId: record.id,
    occurredAt,
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  finishVersion(pc, version);
  return pushTraumaChange(w, change);
}

/** 治愈一条有效创伤；必须挂在本场。 */
export function healTrauma(w: World, input: TraumaHealInput): TraumaChange {
  const commandId = input.commandId ?? uid();
  const reused = traumaByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'trauma');

  const pc = pcOf(w, input.pcId);
  const record = recordForWrite(w, input.recordId);
  assertParticipant(record, input.pcId);
  const trauma = traumaOf(pc, input.traumaId);
  if (trauma.status !== 'active') fail('只有有效创伤可以治愈');
  const reason = requiredText(input.reason, '治愈原因', 1000);
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  trauma.status = 'healed';
  trauma.healedAt = occurredAt;
  trauma.healedSessionId = record.id;
  trauma.healingReason = reason;
  const version = nextVersion(w, pc);
  const change: TraumaChange = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    traumaId: trauma.id,
    action: 'heal',
    description: trauma.description,
    status: 'healed',
    reason,
    sessionId: record.id,
    occurredAt,
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  finishVersion(pc, version);
  return pushTraumaChange(w, change);
}

/** 撤销「获得」：必须还是最后一条记录，并且归到原来获得的那一场。 */
export function voidTrauma(w: World, input: TraumaCorrectInput): TraumaChange {
  const commandId = input.commandId ?? uid();
  const reused = traumaByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'trauma');

  const pc = pcOf(w, input.pcId);
  const trauma = traumaOf(pc, input.traumaId);
  if (trauma.status !== 'active') fail('只有有效创伤可以撤销获得');
  const last = lastTraumaChange(w, pc.id, trauma.id);
  // 主站导入的旧创伤没有本地流水；主站已经校验过它的最后一条事件，这里不再要求本地有 acquire。
  if (!last && !pc.source) fail('这条创伤已经有后续记录，不能撤销获得');
  if (last && last.action !== 'acquire') fail('这条创伤已经有后续记录，不能撤销获得');
  const originalSessionId = trauma.acquiredSessionId ?? null;
  // 主站导入的旧创伤可能来自别的 fork 工程：本地没有这场记录时，流水不挂本地场次。
  const sessionId = originalSessionId !== null && recordById(w, originalSessionId) ? originalSessionId : null;
  if (sessionId !== null) recordForCorrection(w, sessionId);
  const reason = requiredText(input.reason, '撤销原因', 1000);
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  trauma.status = 'voided';
  const version = nextVersion(w, pc);
  const change: TraumaChange = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    traumaId: trauma.id,
    action: 'void',
    description: trauma.description,
    status: 'voided',
    reason,
    sessionId,
    occurredAt,
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  finishVersion(pc, version);
  return pushTraumaChange(w, change);
}

/** 恢复「治愈」：必须还是最后一条记录，并且归到原来治愈的那一场。 */
export function restoreTrauma(w: World, input: TraumaCorrectInput): TraumaChange {
  const commandId = input.commandId ?? uid();
  const reused = traumaByCommand(w, input.pcId, commandId);
  if (reused) return reused;
  assertCommandFree(w, input.pcId, commandId, 'trauma');

  const pc = pcOf(w, input.pcId);
  const trauma = traumaOf(pc, input.traumaId);
  if (trauma.status !== 'healed') fail('只有已治愈的创伤可以恢复');
  const last = lastTraumaChange(w, pc.id, trauma.id);
  // 主站导入的旧创伤没有本地流水；主站已经校验过它的最后一条事件，这里不再要求本地有 heal。
  if (!last && !pc.source) fail('这条创伤已经有后续记录，不能恢复');
  if (last && last.action !== 'heal') fail('这条创伤已经有后续记录，不能恢复');
  const originalSessionId = trauma.healedSessionId ?? null;
  // 主站导入的旧创伤可能来自别的 fork 工程：本地没有这场记录时，流水不挂本地场次。
  const sessionId = originalSessionId !== null && recordById(w, originalSessionId) ? originalSessionId : null;
  if (sessionId !== null) recordForCorrection(w, sessionId);
  const reason = requiredText(input.reason, '恢复原因', 1000);
  const now = input.now ?? Date.now();
  const occurredAt = stamp(input.occurredAt, now, '发生时间');
  assertVersion(pc, input.expectedVersion);

  const id = input.id ?? uid();
  assertFreshLedgerId(w, id);

  trauma.status = 'active';
  trauma.healedAt = null;
  trauma.healedSessionId = null;
  trauma.healingReason = null;
  const version = nextVersion(w, pc);
  const change: TraumaChange = {
    id,
    commandId,
    pcId: pc.id,
    pcVersion: version,
    traumaId: trauma.id,
    action: 'restore',
    description: trauma.description,
    status: 'active',
    reason,
    sessionId,
    occurredAt,
    ...(input.remoteVersion !== undefined ? { remoteVersion: input.remoteVersion } : {}),
  };
  finishVersion(pc, version);
  return pushTraumaChange(w, change);
}
