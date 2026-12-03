import { objectEnabled } from '../core/objectData.js';
import { architectureGeometry, isArchitectureObject } from '../core/architectureData.js';
export { architectureGeometry, architectureWalls, architectureDoors, architectureObjectBounds, isArchitectureObject, openingIsOpen, migrateArchitecture, normalizeArchitectureBounds } from '../core/architectureData.js';
import type { ArchitectureFragment, GameMap, Point, Token, World } from '../core/types';
import { isSubdivided, terrainBlockers } from './terrain';
export { isSubdivided } from './terrain';

export const tokenPosition = (t: { x: number; y: number; subcell?: Point }): Point => t.subcell
  ? { x: (t.subcell.x + 0.5) / 3, y: (t.subcell.y + 0.5) / 3 }
  : { x: t.x + 0.5, y: t.y + 0.5 };

/** 物件的实际占位矩形：x/y 是整格，anchor 是 1/3 格的偏移（0/1/2）。尺寸仍按整格。 */
export const anchorOf = (o: { anchor?: Point }) => ({ x: o.anchor?.x ?? 0, y: o.anchor?.y ?? 0 });
export const objectRect = (o: { x: number; y: number; w: number; h: number; anchor?: Point }) => {
  const a = anchorOf(o);
  return { x: o.x + a.x / 3, y: o.y + a.y / 3, w: o.w, h: o.h };
};
/** 指针位置（小数格坐标）落在哪一格里的第几个小格。 */
export const anchorFromPoint = (p: Point): Point => {
  const cx = Math.floor(p.x), cy = Math.floor(p.y);
  return { x: Math.min(2, Math.max(0, Math.floor((p.x - cx) * 3 + 1e-8))), y: Math.min(2, Math.max(0, Math.floor((p.y - cy) * 3 + 1e-8))) };
};
export function fogAt(m: GameMap, L: { fog: number[] }, x: number, y: number) {
  return L.fog[Math.floor(y) * m.width + Math.floor(x)] ?? 0;
}
export function segmentHitsRect(a: Point, b: Point, r: { x: number; y: number; w: number; h: number }, pad = 0) {
  let lo = 0, hi = 1;
  for (const [p, delta, min, max] of [[a.x, b.x - a.x, r.x - pad, r.x + r.w + pad], [a.y, b.y - a.y, r.y - pad, r.y + r.h + pad]]) {
    if (Math.abs(delta) < 1e-12) { if (p < min || p > max) return false; }
    else { const t0 = (min - p) / delta, t1 = (max - p) / delta; lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1)); if (lo > hi) return false; }
  }
  return true;
}
export const architectureBlocksSight = (m: GameMap, a: Point, b: Point) => architectureGeometry(m).some(r => r.blocksSight && segmentHitsRect(a, b, r));
export function furnitureSweepBlocked(m: GameMap, o: { x: number; y: number; w: number; h: number; anchor?: Point }, x: number, y: number, anchor: Point | undefined = o.anchor) {
  // 目标点也要带 anchor：对齐会在整格里换 1/3 偏移，只拿 x/y 算会漏掉实际的斜移。
  const q = objectRect(o);
  const t = objectRect({ x, y, w: o.w, h: o.h, anchor });
  const dx = t.x - q.x, dy = t.y - q.y;
  return architectureGeometry(m).some(r => r.blocksMove && segmentHitsRect({ x: q.x + q.w / 2, y: q.y + q.h / 2 }, { x: q.x + dx + q.w / 2, y: q.y + dy + q.h / 2 }, { x: r.x - q.w / 2 + 1e-8, y: r.y - q.h / 2 + 1e-8, w: r.w + q.w - 2e-8, h: r.h + q.h - 2e-8 }));
}
/** 圆形人物沿整条线段扫掠。对轴对齐运动，矩形扩张+圆角精确距离。 */
function circleSweep(a: Point, b: Point, r: { x: number; y: number; w: number; h: number }, radius: number) {
  if (segmentHitsRect(a, b, r)) return true;
  const distPoint = (p: Point, u: Point, v: Point) => { const dx = v.x - u.x, dy = v.y - u.y, t = Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(p.x - u.x - t * dx, p.y - u.y - t * dy); };
  const corners = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  const distRect = (p: Point) => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
  return Math.min(distRect(a), distRect(b), ...corners.map(p => distPoint(p, a, b))) < radius - 1e-8;
}
/**
 * @param id 忽略这个棋子自己（它就在起点上）
 * @param opts.skipTerrain 跳过地形阻挡。只给「人已经在坑底、要横向走出坑」这一种情况用：
 *   有坑底的坑那格地形是「能跨过去的不可通行」，平时算坑，人站在坑底时算地面。
 */
export function characterPathClear(w: World, m: GameMap, a: Point, b: Point, id?: string, opts: { skipTerrain?: boolean } = {}) {
  const radius = 1 / 3; // 0.50m 直径 / 0.75m 主格
  if (Math.min(a.x, b.x) < radius || Math.min(a.y, b.y) < radius || Math.max(a.x, b.x) > m.width - radius || Math.max(a.y, b.y) > m.height - radius) return false;
  if (architectureGeometry(m).some(r => r.blocksMove && circleSweep(a, b, r, radius))) return false;
  const area = { x: Math.min(a.x, b.x) - radius, y: Math.min(a.y, b.y) - radius,
    w: Math.abs(b.x - a.x) + radius * 2, h: Math.abs(b.y - a.y) + radius * 2 };
  if (!opts.skipTerrain) for (const r of terrainBlockers(w, m, area)) if (circleSweep(a, b, r, radius)) return false;
  if (m.objects.some(o => o.enabled !== false && o.kind === 'object' && !isArchitectureObject(o) && (o.physical?.blocksMove ?? (o.blocksWhen ? o.blocksWhen.includes(o.state) : o.height >= 0.5)) && circleSweep(a, b, objectRect(o), radius))) return false;
  return !m.tokens.some(t => t.id !== id && circleSweep(a, b, { ...tokenPosition(t), w: 0, h: 0 }, radius * 2));
}
/**
 * 人走路一律整格走：人有那么大一块，一次方向就是一整格。
 * 细分格仍然留着给物件、建筑和碰撞判定用——那些才需要 1/3 的精度。
 *
 * cost 还是按细分格记（1 主格 = 3），因为下面的移动点数要按它扣。
 */
export function nextTokenStep(m: GameMap, t: Token, dx: number, dy: number) {
  const a = tokenPosition(t);
  // 从当前所在格的中心出发，走到相邻格的中心。
  const b = { x: Math.floor(a.x) + dx + 0.5, y: Math.floor(a.y) + dy + 0.5 };
  return { a, b, cost: 3 };
}
export function setTokenPosition(m: GameMap, t: Token, p: Point) {
  t.x = Math.floor(p.x); t.y = Math.floor(p.y);
  if (isSubdivided(m, p.x, p.y)) t.subcell = { x: Math.floor(p.x * 3 + 1e-8), y: Math.floor(p.y * 3 + 1e-8) };
  else delete t.subcell;
}
export function clipArchitecture(
  m: GameMap,
  L: { fog: number[] },
  value = 1,
  geometry: ArchitectureFragment[] = architectureGeometry(m, true).filter(r => !r.hidden),
  box?: { x0: number; y0: number; x1: number; y1: number },
): ArchitectureFragment[] {
  const out: ArchitectureFragment[] = [];
  const scale = 3;
  const x0 = box ? Math.max(0, box.x0 * scale) : 0;
  const x1 = box ? Math.min(m.width * scale, (box.x1 + 1) * scale) : m.width * scale;
  const y0 = box ? Math.max(0, box.y0 * scale) : 0;
  const y1 = box ? Math.min(m.height * scale, (box.y1 + 1) * scale) : m.height * scale;
  for (const r of geometry) {
    if (box && !(r.x < box.x1 + 1 && r.x + r.w > box.x0 && r.y < box.y1 + 1 && r.y + r.h > box.y0)) continue;
    for (let sy = Math.max(y0, Math.floor(r.y * scale)); sy < Math.min(y1, Math.ceil((r.y + r.h) * scale)); sy++)
      for (let sx = Math.max(x0, Math.floor(r.x * scale)); sx < Math.min(x1, Math.ceil((r.x + r.w) * scale)); sx++) {
        if (fogAt(m, L, (sx + 0.5) / 3, (sy + 0.5) / 3) !== value) continue;
        const x = Math.max(r.x, sx / 3), y = Math.max(r.y, sy / 3), right = Math.min(r.x + r.w, (sx + 1) / 3), bottom = Math.min(r.y + r.h, (sy + 1) / 3);
        // 浮点裁剪会在边界留出极小的碎片；按面积丢弃，避免两边长各过 1e-9 但乘起来仍是零面积的片。
        const w = right - x, h = bottom - y;
        if (w > 0 && h > 0 && w * h > 1e-12) out.push({ x, y, w, h, material: r.material });
      }
  }
  return out;
}

/**
 * 画之前把细格碎片合回整段墙。
 * clipArchitecture 产出的记忆格式是 1/3 格的碎片（增量与全量要对得上），但斜投影里墙皮
 * 是一整段一次画的：碎片落到渲染就是一根根竖条——接缝、重复端头、边上那条黑杠都是这么来的。
 * 只在渲染前合，记忆里仍存碎片。
 */
export function mergeArchitectureRuns(fragments: ArchitectureFragment[]): ArchitectureFragment[] {
  const buckets = new Map<string, ArchitectureFragment[]>();
  for (const f of fragments) {
    const vertical = f.h > f.w;
    const key = vertical
      ? `v|${f.material}|${f.x.toFixed(6)}|${f.w.toFixed(6)}`
      : `h|${f.material}|${f.y.toFixed(6)}|${f.h.toFixed(6)}`;
    const list = buckets.get(key);
    if (list) list.push(f); else buckets.set(key, [f]);
  }
  const out: ArchitectureFragment[] = [];
  for (const list of buckets.values()) {
    const vertical = list[0].h > list[0].w;
    list.sort((a, b) => (vertical ? a.y - b.y : a.x - b.x));
    let cur: ArchitectureFragment | null = null;
    for (const f of list) {
      if (cur && (vertical ? f.y <= cur.y + cur.h + 1e-9 : f.x <= cur.x + cur.w + 1e-9)) {
        const end = vertical ? Math.max(cur.y + cur.h, f.y + f.h) : Math.max(cur.x + cur.w, f.x + f.w);
        if (vertical) cur.h = end - cur.y; else cur.w = end - cur.x;
      } else {
        cur = { ...f };
        out.push(cur);
      }
    }
  }
  return out;
}

/** 建筑记忆片段的稳定顺序，避免增量/全量两条路径只是数组顺序不同。 */
export function sortArchitecture(fragments: ArchitectureFragment[]): ArchitectureFragment[] {
  return fragments.slice().sort((a, b) => a.x - b.x || a.y - b.y || a.w - b.w || a.h - b.h    || (a.material < b.material ? -1 : a.material > b.material ? 1 : 0));
}

/** Reject newly solid geometry overlapping people or solid furniture; all state workflows use this. */
export function architectureTransitionError(before: GameMap, after: GameMap): string | null {
  const old = architectureGeometry(before).filter(r => r.blocksMove), next = architectureGeometry(after).filter(r => r.blocksMove);
  const added = next.filter(r => !old.some(b => b.x === r.x && b.y === r.y && b.w === r.w && b.h === r.h));
  if (added.some(r => after.tokens.some(t => circleSweep(tokenPosition(t), tokenPosition(t), r, 1 / 3)) || after.objects.some(o => { if (o.enabled === false || isArchitectureObject(o) || o.kind !== 'object' || !(o.physical?.blocksMove ?? (o.blocksWhen ? o.blocksWhen.includes(o.state) : o.height >= .5))) return false; const q = objectRect(o); return q.x < r.x + r.w - 1e-8 && q.x + q.w > r.x + 1e-8 && q.y < r.y + r.h - 1e-8 && q.y + q.h > r.y + 1e-8; }))) return '门洞中有人或家具，不能关门';
  return null;
}
export function objectStateError(map: GameMap, id: string, state: number): string | null {
  const o = map.objects.find(o => o.id === id);
  if (!o || !Number.isInteger(state) || state < 0 || state >= o.states.length) return '无效物件状态';
  if (!objectEnabled(map, o)) return '物件已停用';
  if (!isArchitectureObject(o)) return null;
  return architectureTransitionError(map, { ...map, objects: map.objects.map(o => o.id === id ? { ...o, state } : o) });
}
