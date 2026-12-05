// 主持人记账：场次开关 + 每个角色的信用点/创伤。写入全部走 src/rules/ledger.ts，
// 这里只管输入和展示；出错（比如场次已结束）会 toast，不会把半截状态写进存档。
import { useState } from 'react';
import type { PC, PlayRecord, World } from '../core/types';
import { toast, update, useWorld } from '../core/store';
import { fmtTime } from '../core/util';
import {
  acquireTrauma, cancelRecord, creditExpense, creditIncome, endRecord, healTrauma,
  initializeCredit, restoreTrauma, reverseCredit, startRecord, voidTrauma,
} from '../rules/ledger';
import { finishMainSession, readConfig, startMainSession } from '../runtime/singularity';
import {
  acquireTraumaToMain, correctTraumaToMain, healTraumaToMain, postCreditToMain,
  refreshPcToMain, reverseCreditToMain,
} from '../runtime/singularitySync';

const STATUS_LABEL: Record<PlayRecord['status'], string> = {
  scheduled: '进行中', completed: '已结束', cancelled: '已取消',
};
const STATUS_CLASS: Record<PlayRecord['status'], string> = {
  scheduled: 'badge rec', completed: 'badge', cancelled: 'badge warn',
};
const ACTION_LABEL = { heal: '治愈', void: '撤销', restore: '恢复' } as const;

/** 把领域错误变成提示；成功返回 true，方便调用方清空输入。 */
function apply(mutate: (w: World) => void): boolean {
  try {
    update((d) => mutate(d as unknown as World));
    return true;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
    return false;
  }
}

function recordTitle(w: World, sessionId: string | null | undefined): string {
  if (!sessionId) return '初始化';
  return (w.records ?? []).find((r) => r.id === sessionId)?.title ?? '未知场次';
}

export function SessionBar() {
  const w = useWorld();
  const records = w.records ?? [];
  const active = records.find((r) => r.status === 'scheduled');
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<string[] | null>(null); // null = 默认选主站角色，没有主站角色就全队
  const [busy, setBusy] = useState(false);
  const defaultSelected = w.party.some((p) => p.source)
    ? w.party.filter((p) => p.source).map((p) => p.id)
    : w.party.map((p) => p.id);
  const selected = picked ?? defaultSelected;

  const toggle = (id: string) => setPicked((prev) => {
    const base = prev ?? defaultSelected;
    return base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
  });

  const start = async () => {
    const fallback = `第 ${records.length + 1} 场`;
    const selectedPcs = w.party.filter((p) => selected.includes(p.id));
    if (!selectedPcs.length) return toast('至少选一个角色');
    const imported = selectedPcs.filter((p) => p.source);
    if (imported.length && imported.length !== selectedPcs.length)
      return toast('绑定主站时，本场只能选从主站导入的角色');
    if (imported.length) {
      const players = new Set(imported.map((p) => p.source!.playerId));
      if (players.size !== imported.length) return toast('同一玩家在同一场只能有一个 PC');
      if (!readConfig()) return toast('先在「主站导入」里配置地址和 PAT');
    }
    setBusy(true);
    let external: Awaited<ReturnType<typeof startMainSession>> | undefined;
    try {
      if (imported.length) external = await startMainSession(title.trim() || fallback, imported);
      if (apply((world) => startRecord(world, {
        title: title.trim() || fallback,
        participantPcIds: selected,
        ...(external ? { external } : {}),
      }))) {
        setTitle('');
        setPicked(null);
      } else if (external) {
        await finishMainSession(external.sessionId, 'cancelled').catch(() => undefined);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const finish = async () => {
    if (!active) return;
    if (!confirm(`结束「${active.title}」？结束后只能冲正或纠错，不能再记新账。`)) return;
    setBusy(true);
    try {
      if (active.external) await finishMainSession(active.external.sessionId, 'completed');
      apply((world) => endRecord(world, active.id));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!active) return;
    if (!confirm(`取消「${active.title}」？已经记下的账会保留，之后只能冲正或纠错。`)) return;
    setBusy(true);
    try {
      if (active.external) await finishMainSession(active.external.sessionId, 'cancelled');
      apply((world) => cancelRecord(world, active.id));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="card-title">本场记账 <span className={active ? STATUS_CLASS.scheduled : STATUS_CLASS.completed}>{active ? STATUS_LABEL.scheduled : '未开始'}</span></div>
      {active ? (
        <>
          <div><b>{active.title}</b> <span className="muted">· {active.startedAt ? fmtTime(active.startedAt) : ''} 开始</span></div>
          {active.external && <div className="hint">主站场次 {active.external.sessionId.slice(0, 8)}… · 本场收支和创伤会同步到主站</div>}
          <div className="chips">
            {active.participants.map((p) => {
              const name = w.party.find((x) => x.id === p.pcId)?.name ?? `已删除角色 ${p.pcId}`;
              return <span key={p.pcId} className="chip on">{name}</span>;
            })}
          </div>
          <div className="hint">只有参与角色能记收支和新创伤；冲正、撤销获得、恢复治愈随时可以做。</div>
          <div className="btns">
            <button className="small" disabled={busy} onClick={() => void finish()}>结束本场</button>
            <button className="small danger" disabled={busy} onClick={() => void cancel()}>取消本场</button>
          </div>
        </>
      ) : (
        <>
          <div className="hint">开一场后，参与的角色才能记收支和创伤。账本跟工程一起保存，随存档/导出带走。</div>
          {w.party.some((p) => p.source) && <div className="hint">队伍里有主站角色：选主站角色开场时，会按约定空模组 O-000 自动建主站场次；需要先在「主站导入」里配置 GM PAT。</div>}
          {w.party.length === 0 ? <div className="hint">队伍里还没有角色。</div> : (
            <>
              <div className="inline">
                <input aria-label="场次标题" value={title} placeholder={`第 ${records.length + 1} 场（不填就用这个）`} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="chips">
                {w.party.map((p) => (
                  <button key={p.id} type="button" className={`chip ${selected.includes(p.id) ? 'on' : ''}`} onClick={() => toggle(p.id)}>{p.name}</button>
                ))}
              </div>
              <div className="btns">
                <button className="small" disabled={selected.length === 0 || busy} onClick={() => void start()}>开始本场</button>
                <button className="small" onClick={() => setPicked(w.party.map((p) => p.id))}>全选</button>
                <button className="small" onClick={() => setPicked([])}>全不选</button>
              </div>
            </>
          )}
        </>
      )}
      {records.length > 0 && (
        <details className="sub">
          <summary className="sub-title">历次场次（{records.length}）</summary>
          {records.map((r) => (
            <div key={r.id} className="list-row">
              <span>{r.title}</span>
              <span className="inline">
                <span className="muted">{r.startedAt ? new Date(r.startedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}</span>
                <span className={STATUS_CLASS[r.status]}>{STATUS_LABEL[r.status]}</span>
              </span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

export function PcLedger({ pc }: { pc: PC }) {
  const w = useWorld();
  const active = (w.records ?? []).find((r) => r.status === 'scheduled');
  const canWrite = !!active && active.participants.some((p) => p.pcId === pc.id);
  const entries = (w.creditLedger ?? []).filter((e) => e.pcId === pc.id);
  const latest = [...entries].reverse();
  const reversed = new Set(entries.map((e) => e.reversalOfEntryId).filter((id): id is string => !!id));
  const initialized = entries.some((e) => e.source === 'initialization' && e.kind === 'income');
  const traumas = pc.traumas ?? [];

  const [amount, setAmount] = useState('10');
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [acquireReason, setAcquireReason] = useState('');
  const [action, setAction] = useState<{ traumaId: string; kind: keyof typeof ACTION_LABEL } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [reversing, setReversing] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [busy, setBusy] = useState(false);

  const runRemote = async (task: () => Promise<void>, done?: () => void) => {
    setBusy(true);
    try { await task(); done?.(); }
    catch (e) { toast(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const post = (kind: 'income' | 'expense') => {
    const value = Number(amount);
    if (!Number.isSafeInteger(value) || value <= 0) return toast('金额要是正整数');
    if (!reason.trim()) return toast('写个收支原因');
    if (!active || !canWrite) return;
    if (pc.source) {
      void runRemote(() => postCreditToMain(pc, active, kind, value, reason.trim()), () => setReason(''));
      return;
    }
    const recordId = active.id;
    const ok = apply((world) => (kind === 'income' ? creditIncome : creditExpense)(world, {
      recordId, pcId: pc.id, amount: value, reason: reason.trim(),
    }));
    if (ok) setReason('');
  };

  const grantInitial = () => {
    if (pc.source) return toast('主站角色已经发过初始信用点，余额以主站为准');
    apply((world) => initializeCredit(world, { pcId: pc.id }));
  };

  const acquire = () => {
    if (!active || !canWrite) return;
    const text = description.trim();
    if (!text) return toast('写一条创伤描述');
    const acquireReasonText = acquireReason.trim() || text;
    if (pc.source) {
      void runRemote(() => acquireTraumaToMain(pc, active, text, acquireReasonText), () => {
        setDescription(''); setAcquireReason('');
      });
      return;
    }
    const ok = apply((world) => acquireTrauma(world, {
      recordId: active.id, pcId: pc.id, description: text, reason: acquireReasonText,
    }));
    if (ok) { setDescription(''); setAcquireReason(''); }
  };

  const runAction = () => {
    if (!action) return;
    const reason = actionReason.trim() || ACTION_LABEL[action.kind];
    if (pc.source) {
      void runRemote(() => {
        if (action.kind === 'heal') {
          if (!active) throw new Error('这场已经结束或取消，不能再记新账');
          return healTraumaToMain(pc, active, action.traumaId, reason);
        }
        return correctTraumaToMain(pc, action.traumaId, action.kind, reason);
      }, () => { setAction(null); setActionReason(''); });
      return;
    }
    const ok = apply((world) => {
      if (action.kind === 'heal') {
        if (!active) throw new Error('这场已经结束或取消，不能再记新账');
        healTrauma(world, { recordId: active.id, pcId: pc.id, traumaId: action.traumaId, reason });
      } else if (action.kind === 'void') {
        voidTrauma(world, { pcId: pc.id, traumaId: action.traumaId, reason });
      } else {
        restoreTrauma(world, { pcId: pc.id, traumaId: action.traumaId, reason });
      }
    });
    if (ok) { setAction(null); setActionReason(''); }
  };

  const reverse = (entryId: string) => {
    const text = reverseReason.trim();
    if (!text) return toast('写个冲正原因');
    if (pc.source) {
      void runRemote(() => reverseCreditToMain(pc, entryId, text), () => {
        setReversing(null); setReverseReason('');
      });
      return;
    }
    const ok = apply((world) => reverseCredit(world, { pcId: pc.id, entryId, reason: text }));
    if (ok) { setReversing(null); setReverseReason(''); }
  };

  const balance = pc.credits ?? 0;
  return (
    <div className="pc-ledger">
      <div className="sub-title inline">
        <span>信用点与创伤</span>
        <span className={`badge ${balance < 0 ? 'warn' : ''}`} title="当前余额">{balance}</span>
        {pc.source && <span className="badge rec" title="余额以主站为准">主站同步</span>}
        {pc.ledgerVersion !== undefined && <span className="muted small-text">账本 v{pc.ledgerVersion}</span>}
        {pc.source && (
          <button className="small" disabled={busy} onClick={() => void runRemote(() => refreshPcToMain(pc.id), () => toast('已从主站刷新余额和创伤'))}>同步主站</button>
        )}
        {!pc.source && !initialized && <button className="small" onClick={grantInitial}>发放初始 50</button>}
      </div>
      {!active && <div className="hint">还没有正在记录的场次：先在「本场记账」里开一场。</div>}
      {active && !canWrite && <div className="hint">这个角色不是本场参与角色，只能查看、冲正和纠错。</div>}
      {pc.source && active && !active.external && <div className="hint">本场没有绑定主站场次，主站角色不能记账；请先结束本场，再从主站场次开场。</div>}
      {canWrite && (
        <div className="inline">
          <input aria-label="信用点金额" className="num-small" type="number" min={1} value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value)} />
          <input aria-label="信用点原因" value={reason} placeholder="收支原因（必填）" disabled={busy} onChange={(e) => setReason(e.target.value)} />
          <button className="small" disabled={busy} onClick={() => post('income')}>＋ 收入</button>
          <button className="small" disabled={busy} onClick={() => post('expense')}>− 支出</button>
        </div>
      )}
      <details className="sub">
        <summary className="sub-title">信用点流水（{entries.length}）</summary>
        {latest.length === 0 && <div className="hint">还没有流水。</div>}
        {latest.map((e) => (
          <div key={e.id} className="ledger-row">
            <span className="ledger-entry-text">
              <span className={e.delta >= 0 ? 'credit-plus' : 'credit-minus'}>{e.delta > 0 ? '+' : ''}{e.delta}</span>
              {' '}{e.reason}
              <span className="muted"> · {recordTitle(w, e.sessionId)} · {fmtTime(e.recordedAt)} · 余额 {e.balanceAfter}</span>
              {e.kind === 'reversal' && <span className="badge">冲正</span>}
            </span>
            {e.kind !== 'reversal' && !reversed.has(e.id) && (
              pc.source && !e.remoteEntryId ? <span className="muted small-text">旧本地流水，不能回主站冲正</span>
              : reversing === e.id ? (
                <span className="inline">
                  <input aria-label="冲正原因" className="ledger-reason-input" value={reverseReason} placeholder="冲正原因" disabled={busy} onChange={(ev) => setReverseReason(ev.target.value)} />
                  <button className="small" disabled={busy} onClick={() => reverse(e.id)}>确认</button>
                  <button className="small" disabled={busy} onClick={() => { setReversing(null); setReverseReason(''); }}>取消</button>
                </span>
              ) : <button className="small" disabled={busy} onClick={() => { setReversing(e.id); setReverseReason(''); }}>冲正</button>
            )}
          </div>
        ))}
      </details>
      <details className="sub">
        <summary className="sub-title">心理创伤（{traumas.length}）</summary>
        {traumas.length === 0 && <div className="hint">还没有创伤。</div>}
        {traumas.map((t) => (
          <div key={t.id} className="ledger-row">
            <span className="ledger-entry-text">
              <span className={`badge ${t.status === 'active' ? 'rec' : t.status === 'healed' ? 'ok' : ''}`}>
                {t.status === 'active' ? '有效' : t.status === 'healed' ? '已治愈' : '已撤销'}
              </span>
              {' '}{t.description}
              <span className="muted"> · 获得：{t.acquiredReason}{t.healingReason ? ` · 治愈：${t.healingReason}` : ''}</span>
            </span>
            <span className="inline">
              {t.status === 'active' && <button className="small" disabled={!canWrite || busy} onClick={() => { setAction({ traumaId: t.id, kind: 'heal' }); setActionReason(''); }}>治愈</button>}
              {t.status === 'active' && <button className="small" disabled={busy} onClick={() => { setAction({ traumaId: t.id, kind: 'void' }); setActionReason(''); }}>撤销获得</button>}
              {t.status === 'healed' && <button className="small" disabled={busy} onClick={() => { setAction({ traumaId: t.id, kind: 'restore' }); setActionReason(''); }}>恢复</button>}
            </span>
          </div>
        ))}
        {action && (
          <div className="inline">
            <input aria-label="纠错原因" className="ledger-reason-input" value={actionReason} placeholder={`${ACTION_LABEL[action.kind]}原因（可不填）`} disabled={busy} onChange={(e) => setActionReason(e.target.value)} />
            <button className="small" disabled={busy} onClick={runAction}>确认{ACTION_LABEL[action.kind]}</button>
            <button className="small" disabled={busy} onClick={() => { setAction(null); setActionReason(''); }}>取消</button>
          </div>
        )}
        {canWrite && (
          <div className="sub">
            <div className="inline">
              <input aria-label="创伤描述" value={description} placeholder="创伤描述（必填）" disabled={busy} onChange={(e) => setDescription(e.target.value)} />
              <input aria-label="创伤获得原因" value={acquireReason} placeholder="获得原因（可不填）" disabled={busy} onChange={(e) => setAcquireReason(e.target.value)} />
            </div>
            <button className="small" disabled={busy} onClick={acquire}>记一条创伤</button>
          </div>
        )}
      </details>
    </div>
  );
}
