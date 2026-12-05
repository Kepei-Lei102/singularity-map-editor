// 主持台的小队面板入口：和玩家端共用 SquadPanel，只是数据来自真实 world。
import { useWorld } from '../core/store';
import { publicSquadOf } from '../runtime/sync';
import { SquadPanel } from './SquadPanel';

export function HostSquadPanel() {
  const world = useWorld();
  const cards = publicSquadOf(world);
  return (
    <div className="host-squad-panel">
      <div className="hint">小队资料与技能：点选角色查看完整角色卡；技能可展开说明。</div>
      {cards.length === 0
        ? <div className="muted">队伍里还没有角色。</div>
        : <SquadPanel cards={cards} />}
    </div>
  );
}
