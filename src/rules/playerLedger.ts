// 玩家端账本载荷：纯函数，不碰 store/transport。
// 私人部分只给本人；本场事件按 legacy 口径脱敏，不带余额、旧场次和记账命令。

import type {
  Id,
  PlayerCreditEntry,
  PlayerCreditEvent,
  PlayerLedger,
  PlayerRosterEntry,
  PlayerSessionEvent,
  PlayerTraumaEvent,
  PlayRecord,
  World,
} from '../core/types';

const HISTORY_LIMIT = 50;

/** 当前场次优先；没有正在进行的场次就退回最近一场，方便玩家看见刚才发生了什么。 */
function currentRecord(w: World): PlayRecord | null {
  const records = w.records ?? [];
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].status === 'scheduled') return records[i];
  }
  return records[records.length - 1] ?? null;
}

function nameOf(w: World, pcId: Id): string {
  return w.party.find((p) => p.id === pcId)?.name ?? '已离开的角色';
}

export function playerLedgerOf(w: World, pcId: Id): PlayerLedger {
  const pc = w.party.find((p) => p.id === pcId);
  if (!pc) return { history: [], roster: [], session: null, feed: [] };

  const record = currentRecord(w);
  const recordTitles = new Map((w.records ?? []).map((r) => [r.id, r.title]));

  // 自己的流水：余额可以给自己看，但命令号、版本和记账人不下发。
  const history: PlayerCreditEntry[] = (w.creditLedger ?? [])
    .filter((e) => e.pcId === pc.id)
    .slice(-HISTORY_LIMIT)
    .map((e) => ({
      id: e.id,
      kind: e.kind,
      source: e.source,
      delta: e.delta,
      reason: e.reason,
      occurredAt: e.occurredAt,
      recordedAt: e.recordedAt,
      ...(e.sessionId ? { sessionId: e.sessionId } : {}),
      ...(e.sessionId ? { sessionTitle: recordTitles.get(e.sessionId) ?? null } : {}),
      ...(e.reversalOfEntryId ? { reversalOfEntryId: e.reversalOfEntryId } : {}),
      balanceBefore: e.balanceBefore,
      balanceAfter: e.balanceAfter,
    }));

  // 小队栏只给身份和 HP/ME；别人的信用点和创伤不在这里出现。
  const roster: PlayerRosterEntry[] = w.party.map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    ...(p.hp !== undefined ? { hp: p.hp } : {}),
    ...(p.hpMax !== undefined ? { hpMax: p.hpMax } : {}),
    ...(p.me !== undefined ? { me: p.me } : {}),
    ...(p.meMax !== undefined ? { meMax: p.meMax } : {}),
  }));

  if (!record) return { history, roster, session: null, feed: [] };

  const creditEntries = w.creditLedger ?? [];
  const reversalBy = new Map<Id, Id>();
  for (const e of creditEntries) {
    if (e.kind === 'reversal' && e.reversalOfEntryId) reversalBy.set(e.reversalOfEntryId, e.id);
  }

  const creditEvents: PlayerCreditEvent[] = creditEntries
    .filter((e) => e.source === 'session' && e.sessionId === record.id)
    .map((e) => ({
      kind: 'credit',
      id: e.id,
      pcId: e.pcId,
      pcName: nameOf(w, e.pcId),
      creditKind: e.kind,
      delta: e.delta,
      reason: e.reason,
      occurredAt: e.occurredAt,
      ...(e.reversalOfEntryId ? { reversalOfEntryId: e.reversalOfEntryId } : {}),
      ...(reversalBy.has(e.id) ? { reversedByEntryId: reversalBy.get(e.id)! } : {}),
    }));

  const traumaEvents: PlayerTraumaEvent[] = (w.traumaLedger ?? [])
    .filter((t) => t.sessionId === record.id)
    .map((t) => ({
      kind: 'trauma',
      id: t.id,
      pcId: t.pcId,
      pcName: nameOf(w, t.pcId),
      traumaId: t.traumaId,
      action: t.action,
      description: t.description,
      status: t.status,
      reason: t.reason,
      occurredAt: t.occurredAt,
    }));

  const feed: PlayerSessionEvent[] = [...creditEvents, ...traumaEvents].sort((a, b) => {
    if (b.occurredAt !== a.occurredAt) return b.occurredAt - a.occurredAt;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });

  return {
    history,
    roster,
    session: { id: record.id, title: record.title, status: record.status },
    feed,
  };
}
