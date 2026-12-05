// 正式带团的玩家自由移动（方案 A）：走一格、转身、碰撞、触发区/自动浮现。
//
// 这一版刻意不接推箱、跳跃、攀爬、摔伤和战斗回合；遇到这些情况让主持人处理。
// 真正的规则引擎以后再把 trialMoveStep 抽出来共用，避免两套规则各写一遍。
import type { Facing, Token, World } from '../core/types';
import { getRealWorld, update } from '../core/store';
import { statusBlocksAction } from '../rules/combat';
import { appendEvent, newEvent } from '../rules/events';
import { characterPathClear, nextTokenStep, setTokenPosition, tokenPosition } from '../scene/architecture';
import { heightDiff } from '../scene/height';
import { cellFloor } from '../scene/terrain';
import { checkEnterTriggers } from './actions';
import { liveMoveFlagsFor, registerLiveMove } from './sync';
import type { MoveOutcome } from './messages';

const fail = (msg: string): MoveOutcome => ({ ok: false, msg, kind: 'failed' });

/** 回执只带玩家端马上要用的字段，不把棋子卡、状态、弱点之类带出去。 */
const snapshot = (t: Token): NonNullable<MoveOutcome['token']> => ({
  id: t.id, x: t.x, y: t.y,
  ...(t.subcell ? { subcell: { x: t.subcell.x, y: t.subcell.y } } : {}),
  ...(t.facing ? { facing: t.facing } : {}),
});

/** 方向键 → 四向朝向。 */
function dirOf(dx: number, dy: number): Facing {
  if (dy < 0) return '北';
  if (dy > 0) return '南';
  if (dx > 0) return '东';
  return '西';
}

const gridOf = (p: { x: number; y: number }) => ({ x: Math.floor(p.x), y: Math.floor(p.y) });

/** 正式带团里按 pcId 找当前玩家地图上的那个棋子；0 个/多个都在 flags 里先拦掉了。 */
function tokenOf(w: World, pcId: string): Token | null {
  const m = w.maps.find((x) => x.id === w.playerMapId);
  const tokens = m?.tokens.filter((t) => t.pcId === pcId) ?? [];
  return tokens.length === 1 ? tokens[0] : null;
}

/**
 * 走一步。返回和试玩一致的回执口径：turn / move / failed。
 * 正式带团是主持人权威，玩家端只发方向，不自己改世界。
 */
export function liveMove(pcId: string, dx: number, dy: number): MoveOutcome {
  const flags = liveMoveFlagsFor(pcId);
  if (!flags.allowed) return fail(flags.reason ?? '现在不能移动');
  if (!Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) + Math.abs(dy) !== 1) {
    return fail('只认一格一步');
  }
  const w = getRealWorld();
  const mapId = w.playerMapId;
  if (!mapId) return fail('当前没有玩家地图');
  const m = w.maps.find((x) => x.id === mapId);
  if (!m) return fail('当前没有玩家地图');
  const tok = tokenOf(w, pcId);
  if (!tok) return fail('你的棋子不在当前地图上');
  // flags 已经拦过；这里再收一次，防止引擎被别处直接调用时漏掉状态。
  if (tok.corpse || tok.down || statusBlocksAction(tok.status)) return fail('你现在不能行动');
  if (tok.stance === '躺' || tok.stance === '趴') return fail(`你正${tok.stance}着，先让主持人处理起身/翻身`);

  const dir = dirOf(dx, dy);
  // 线上自由移动不再拿一整步去换朝向：按方向就同时转身并尝试走一格。
  // 走不过去时也先把脸转过去，让玩家知道按键收到了；否则没有立绘的棋子看起来完全没反应。
  const refuse = (msg: string): MoveOutcome => {
    if (tok.facing === dir) return fail(msg);
    let face: MoveOutcome['token'] = undefined;
    update((d) => {
      const dm = d.maps.find((x) => x.id === mapId);
      const dt = dm?.tokens.find((x) => x.id === tok.id);
      if (!dt) return;
      dt.facing = dir;
      face = snapshot(dt);
    }, { history: false });
    return { ...fail(msg), ...(face ? { token: face } : {}) };
  };

  const step = nextTokenStep(m, tok, dx, dy);
  const from = gridOf(step.a);
  const to = gridOf(step.b);
  if (to.x < 0 || to.y < 0 || to.x >= m.width || to.y >= m.height) return refuse('已经到地图边缘了');

  const floor = cellFloor(w, m, to.x, to.y);
  if (floor === 'wall') return refuse('前面走不通');
  if (floor === 'gap') return refuse('前面是坑；跳过去或掉下去要让主持人处理');
  const drop = heightDiff(m, from, to);
  if (Math.abs(drop) > 1e-9) return refuse('有高低差；攀爬、跳下要让主持人处理');

  // 人和人不能停在同一个格子上；characterPathClear 还会管墙、家具、地形和细格碰撞。
  if (m.tokens.some((t) => t.id !== tok.id && gridOf(tokenPosition(t)).x === to.x && gridOf(tokenPosition(t)).y === to.y)) {
    return refuse('那里已经有人了');
  }
  if (!characterPathClear(w, m, step.a, step.b, tok.id)) return refuse('人物、墙或家具挡住了路径');

  let moved = false;
  let movedToken: MoveOutcome['token'] = undefined;
  update((d) => {
    const dm = d.maps.find((x) => x.id === mapId);
    const dt = dm?.tokens.find((x) => x.id === tok.id);
    if (!dm || !dt) return;
    const eventFrom = gridOf(tokenPosition(dt));
    setTokenPosition(dm, dt, step.b);
    dt.facing = dir;
    movedToken = snapshot(dt);
    appendEvent(d, newEvent(d, Date.now(), { kind: 'pc', id: pcId, name: dt.name },
      { name: '移动', source: '临场' },
      { deltas: [{ kind: 'moved', id: dt.pcId ?? dt.id, name: dt.name, from: eventFrom, to }] },
    ));
    moved = true;
  }, { coalesce: `live-move:${tok.id}` });
  if (!moved) return fail('棋子不在了');

  // checkEnterTriggers 在带团模式下已经会跑 autoReveal；这里不再重复扫一遍。
  checkEnterTriggers(mapId, tok.id, step.a.x, step.a.y);
  return { ok: true, msg: '', kind: 'move', ...(movedToken ? { token: movedToken } : {}) };
}

// 主持端 App 会 import 这个模块；注册后 sync.onMove 才能走到正式带团分支。
registerLiveMove(liveMove);
