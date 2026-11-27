import { useWorld } from '../core/store';
import { FlowPanel } from './FlowPanel';
import { RecordPanel } from './RecordPanel';

/** 复盘：跑完一场之后回头看的只读界面。左边这次的记录，右边流程图（预测 vs 实际）。 */
export function RecapView() {
  const w = useWorld();
  return (
    <div className="recap">
      <aside className="recap-log">
        <div className="recap-head">复盘 · 第 {w.session} 场</div>
        <div className="muted recap-sub">只读。复盘里改不了地图和流程，要改回「备团」。</div>
        <RecordPanel readOnly />
      </aside>
      <div className="recap-flow">
        <FlowPanel />
      </div>
    </div>
  );
}
