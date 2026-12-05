// 只把棋子位置/朝向打到玩家已经拿到的那份 world 上。
// 主持端在连续移动时用 world-patch 抢时间；迷雾、物件、线索仍由完整 world 补。
import type { Token, World } from '../core/types';
import type { MoveToken } from './messages';

const sameSubcell = (a: MoveToken['subcell'], b: MoveToken['subcell']) =>
  (a?.x ?? null) === (b?.x ?? null) && (a?.y ?? null) === (b?.y ?? null);

/** 不修改原世界；没有匹配或没有变化时原样返回。 */
export function applyMoveTokens(world: World | null, moves: readonly MoveToken[]): World | null {
  if (!world || !moves.length) return world;
  const byId = new Map(moves.map((m) => [m.id, m]));
  let changed = false;
  const maps = world.maps.map((m) => {
    let tokens: Token[] | null = null;
    m.tokens.forEach((t, i) => {
      const move = byId.get(t.id);
      if (!move) return;
      const facing = move.facing ?? t.facing;
      if (t.x === move.x && t.y === move.y && t.facing === facing && sameSubcell(t.subcell, move.subcell)) return;
      tokens ??= m.tokens.slice();
      const next: Token = { ...t, x: move.x, y: move.y };
      if (facing) next.facing = facing;
      if (move.subcell) next.subcell = { x: move.subcell.x, y: move.subcell.y };
      else delete next.subcell;
      tokens[i] = next;
      changed = true;
    });
    return tokens ? { ...m, tokens } : m;
  });
  return changed ? { ...world, maps } : world;
}
