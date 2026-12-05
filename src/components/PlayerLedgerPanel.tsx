import type { PC, PlayerLedger, PlayerSessionEvent } from '../core/types';

const SESSION_STATUS = { scheduled: '进行中', completed: '已结束', cancelled: '已取消' } as const;
const TRAUMA_STATUS = { active: '未愈', healed: '已治愈', voided: '已撤销' } as const;
const TRAUMA_ACTION = { acquire: '获得', heal: '治愈', void: '撤销', restore: '恢复' } as const;
const CREDIT_SOURCE = { initialization: '初始发放', adjustment: '场外调整' } as const;

function amount(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

function when(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function FeedEvent({ event }: { event: PlayerSessionEvent }) {
  if (event.kind === 'credit') {
    return (
      <div className="player-ledger-event">
        <div className="player-ledger-event-head">
          <b>{event.pcName}</b>
          <span className={event.delta > 0 ? 'credit-plus' : 'credit-minus'}>{amount(event.delta)}</span>
          {event.reversalOfEntryId && <span className="badge">冲正</span>}
          {event.reversedByEntryId && <span className="badge warn">已冲正</span>}
          <span className="spacer" />
          <span className="muted">{when(event.occurredAt)}</span>
        </div>
        <div className="player-ledger-event-reason">{event.reason}</div>
      </div>
    );
  }
  return (
    <div className="player-ledger-event">
      <div className="player-ledger-event-head">
        <b>{event.pcName}</b>
        <span className="player-ledger-action">{TRAUMA_ACTION[event.action]}</span>
        <span className={`player-trauma-status ${event.status}`}>{TRAUMA_STATUS[event.status]}</span>
        <span className="spacer" />
        <span className="muted">{when(event.occurredAt)}</span>
      </div>
      <div className="player-ledger-event-reason">{event.description}</div>
      {event.reason && <div className="muted">{event.reason}</div>}
    </div>
  );
}

/** 玩家端只读账本：自己的余额/流水/创伤，加上本场公开事件。 */
export function PlayerLedgerPanel({ ledger, pc }: { ledger: PlayerLedger | null; pc: PC | null }) {
  if (!ledger) {
    return <div className="muted">主持人还没有发来账本。</div>;
  }

  const credits = pc?.credits ?? 0;
  const traumas = pc?.traumas ?? [];
  const active = traumas.filter((t) => t.status === 'active');
  const inactive = traumas.filter((t) => t.status !== 'active');
  const recent = [...ledger.history].slice(-8).reverse();

  return (
    <div className="player-ledger">
      <div className="player-ledger-summary">
        <span>信用点</span>
        <b className={credits < 0 ? 'debt' : ''}>{credits < 0 ? `负债 ${Math.abs(credits)}` : credits}</b>
        <span className="spacer" />
        <span className={active.length > 0 ? 'player-trauma-count active' : 'player-trauma-count'}>
          心理创伤 {active.length}
        </span>
      </div>

      <section className="player-ledger-section">
        <h4>小队</h4>
        {ledger.roster.length === 0 ? <div className="muted">队伍里还没有角色。</div> : ledger.roster.map((r) => (
          <div key={r.id} className={`player-roster-row ${r.id === pc?.id ? 'me' : ''}`}>
            <i className="dot" style={{ background: r.color }} />
            <b>{r.name}</b>
            {r.id === pc?.id && <span className="badge">你</span>}
            <span className="spacer" />
            <span className="player-roster-vitals">
              HP {r.hp ?? '—'}{r.hpMax !== undefined ? ` / ${r.hpMax}` : ''} · ME {r.me ?? '—'}{r.meMax !== undefined ? ` / ${r.meMax}` : ''}
            </span>
          </div>
        ))}
      </section>

      <section className="player-ledger-section">
        <h4>我的流水</h4>
        {recent.length === 0 ? <div className="muted">还没有记账。</div> : recent.map((e) => (
          <div key={e.id} className="ledger-row player-ledger-row">
            <span className={e.delta > 0 ? 'credit-plus' : 'credit-minus'}>{amount(e.delta)}</span>
            <span className="ledger-entry-text">{e.reason}</span>
            {e.source !== 'session' && <span className="badge">{CREDIT_SOURCE[e.source]}</span>}
            {e.kind === 'reversal' && <span className="badge">冲正</span>}
            <span className="spacer" />
            <span className="player-ledger-balance-after">余额 {e.balanceAfter}</span>
          </div>
        ))}
        {ledger.history.length > recent.length && (
          <div className="muted">这里显示最近 {recent.length} 条；更早的流水在主持人账本里。</div>
        )}
      </section>

      <section className="player-ledger-section">
        <h4>心理创伤</h4>
        {active.length === 0 && inactive.length === 0 && <div className="muted">还没有心理创伤。</div>}
        {active.map((t) => (
          <div key={t.id} className="player-trauma">
            <div className="player-trauma-head">
              <b>{t.description}</b>
              <span className="player-trauma-status active">未愈</span>
            </div>
            <div className="muted">获得于 {when(t.acquiredAt)}{t.acquiredReason ? ` · ${t.acquiredReason}` : ''}</div>
          </div>
        ))}
        {inactive.length > 0 && (
          <details className="player-trauma-history">
            <summary>已治愈 / 已撤销 {inactive.length}</summary>
            {inactive.map((t) => (
              <div key={t.id} className="player-trauma">
                <div className="player-trauma-head">
                  <b>{t.description}</b>
                  <span className={`player-trauma-status ${t.status}`}>{TRAUMA_STATUS[t.status]}</span>
                </div>
                {t.healedAt != null && <div className="muted">{TRAUMA_STATUS[t.status]}于 {when(t.healedAt)}{t.healingReason ? ` · ${t.healingReason}` : ''}</div>}
              </div>
            ))}
          </details>
        )}
      </section>

      <section className="player-ledger-section">
        <h4>本场事件</h4>
        {ledger.session ? (
          <div className="muted player-ledger-session">
            {ledger.session.title} · {SESSION_STATUS[ledger.session.status]}
          </div>
        ) : <div className="muted">还没有场次记录。</div>}
        {ledger.feed.length === 0
          ? <div className="muted">本场还没有记账。</div>
          : ledger.feed.map((e) => <FeedEvent key={`${e.kind}:${e.id}`} event={e} />)}
      </section>
    </div>
  );
}
