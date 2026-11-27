// 假俯视（3/4 view）的体积画法。
//
// 三条判据（见 需求.md「假俯视」、docs/高清素材规范-v0.1.md）：
//   ① 地面格子不变形、不缩放；
//   ② 物件按脚印 + 高度画出正面墙和顶面；
//   ③ 按脚底排序，挡在棋子前面的物件淡出，棋子保持不透明。
//
// 这里只负责 ② 的单体画法；排序、淡出、缩放策略在 render.ts 里。
import { CS } from '../core/util';
import type { ArchitectureFragment, MapObject, TextureSpec } from '../core/types';

/** 俯角的正弦：地面不压缩，只压顶面的进深（≈60°）。 */
export const VIEW_SIN = 0.87;
/** 1 米画多高（zoom=1 的 px）：按 0.75 米/格折算成 0.75 格，不做物理换算。 */
const PX_PER_M = CS * 0.75;
const MIN_WALL = CS * 0.2;
const MAX_WALL = CS * 2.4;

export interface VolumeGeom {
  L: number; R: number;         // 脚印左右边（屏幕 px，未缩放）
  base: number;                 // 脚底：脚印底边
  wallH: number;                // 正面墙高度
  topH: number;                 // 顶面进深（已被 VIEW_SIN 压过）
  top: number;                  // 轮廓顶（base - wallH - topH）
}

/** 有高度、并且是普通物件才有体积；触发区、零高度贴花照旧平面画。 */
export function isVolume(o: MapObject): boolean {
  const art = o.artHeight;
  const hasArt = typeof art === 'number' && Number.isFinite(art) && art > 0;
  return o.kind === 'object' && (hasArt || (Number.isFinite(o.height) && o.height > 0));
}

export function volumeGeom(o: MapObject): VolumeGeom {
  const ax = (o.anchor?.x ?? 0) / 3, ay = (o.anchor?.y ?? 0) / 3;
  const L = (o.x + ax) * CS, R = L + o.w * CS;
  const base = (o.y + ay + o.h) * CS;
  // 美术高度优先；没有就按米数换算，并封顶（再高会把整张图盖住）。
  const art = o.artHeight;
  const wallH = art && art > 0
    ? Math.min(art, 6) * CS
    : Math.max(MIN_WALL, Math.min(MAX_WALL, Math.min(6, Math.max(0, o.height || 0)) * PX_PER_M));
  const topH = o.h * CS * VIEW_SIN;
  return { L, R, base, wallH, topH, top: base - wallH - topH };
}

/** 棋子按 Y 缩放：战斗页 0.88–1.12。只改画面，不改占位和距离。 */
export function tokenDepthScale(y: number, mapH: number): number {
  const t = mapH > 0 ? Math.max(0, Math.min(1, y / mapH)) : 0;
  return 0.88 + 0.24 * t;
}

function paintTexture(
  ctx: CanvasRenderingContext2D, img: CanvasImageSource, texture: TextureSpec,
  x: number, y: number, w: number, h: number,
) {
  const opacity = Math.max(0, Math.min(1, texture.opacity ?? 1));
  ctx.save();
  ctx.globalAlpha *= opacity;
  if (texture.fit === 'contain') {
    const nw = (img as HTMLImageElement).naturalWidth || 0;
    const nh = (img as HTMLImageElement).naturalHeight || 0;
    if (nw > 0 && nh > 0) {
      const s = Math.min(w / nw, h / nh);
      ctx.drawImage(img, x + (w - nw * s) / 2, y + (h - nh * s) / 2, nw * s, nh * s);
    } else ctx.drawImage(img, x, y, w, h);
  } else ctx.drawImage(img, x, y, w, h);
  ctx.restore();
}

/**
 * 画一个体积物件。
 * alpha 由 render.ts 传进来（遮挡淡出时 < 1）；hidden 的斜纹虚线仍只在主持人视角画。
 */
export function drawVolumeObject(
  ctx: CanvasRenderingContext2D, o: MapObject, player: boolean, zoom: number,
  alpha: number, texture?: TextureSpec, imageOf?: (mediaId: string) => CanvasImageSource | null,
): void {
  if (player && o.hidden) return; // 第二道防线：上游也过滤，但这里必须 fail-closed
  const g = volumeGeom(o);
  const ghost = player
    ? (o.ghost ?? (!!o.blocksWhen && !o.blocksWhen.includes(o.state)))
    : (!!o.blocksWhen && !o.blocksWhen.includes(o.state));
  const img = texture && imageOf ? imageOf(texture.mediaId) : null;
  const w = g.R - g.L;
  const cx = (g.L + g.R) / 2;

  ctx.save();
  ctx.globalAlpha *= alpha * (player ? 1 : (o.hidden ? 0.55 : 1));

  // 收起状态：只画虚线轮廓，不画贴图也不画底色（和平面画法的约定一致）。
  if (ghost) {
    ctx.lineWidth = 2 / Math.max(zoom, 0.2);
    ctx.strokeStyle = o.color;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(g.L + 2, g.base - o.h * CS + 2, w - 4, o.h * CS - 4);
    ctx.setLineDash([]);
    ctx.restore();
    return;
  }
  // 零高度：没有体积，退回平面色块。
  if (!isVolume(o)) {
    ctx.fillStyle = o.color;
    ctx.fillRect(g.L + 2, g.base - o.h * CS + 2, w - 4, o.h * CS - 4);
    ctx.lineWidth = 1.5 / Math.max(zoom, 0.2);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeRect(g.L + 2, g.base - o.h * CS + 2, w - 4, o.h * CS - 4);
    ctx.restore();
    return;
  }

  // 落地影：光从左上，影往右下。不用 shadowBlur（300 物件每帧模糊会掉帧）。
  ctx.fillStyle = 'rgba(0,0,0,0.26)';
  ctx.beginPath();
  ctx.ellipse(cx + g.wallH * 0.14, g.base + 1, w * 0.52, Math.max(3, CS * 0.16 + g.wallH * 0.04), 0, 0, Math.PI * 2);
  ctx.fill();

  // 顶面：脚印在俯角下压扁后整体抬高 wallH
  const topY = g.base - g.wallH - g.topH;
  ctx.fillStyle = o.color;
  ctx.fillRect(g.L, topY, w, g.topH);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(g.L, topY, w, g.topH);
  if (img && texture) paintTexture(ctx, img, texture, g.L + 1, topY + 1, w - 2, g.topH - 2);

  // 正面墙：有立面图就铺图，没有才用色块+渐变
  const wallY = g.base - g.wallH;
  const frontImg = texture?.frontMediaId && imageOf ? imageOf(texture.frontMediaId) : null;
  if (frontImg) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.L, wallY, w, g.wallH);
    ctx.clip();
    ctx.drawImage(frontImg, g.L, wallY, w, g.wallH);
    ctx.restore();
  } else {
    ctx.fillStyle = o.color;
    ctx.fillRect(g.L, wallY, w, g.wallH);
    // 测试用的假 ctx 没有渐变，退回纯色。
    const shade = typeof ctx.createLinearGradient === 'function'
      ? ctx.createLinearGradient(0, wallY, 0, g.base) as CanvasGradient | undefined
      : undefined;
    if (shade && typeof shade.addColorStop === 'function') {
      shade.addColorStop(0, 'rgba(255,255,255,0.12)');
      shade.addColorStop(0.55, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(0,0,0,0.30)');
      ctx.fillStyle = shade;
      ctx.fillRect(g.L, wallY, w, g.wallH);
    }
  }

  // 轮廓：让相邻体积分得开
  ctx.lineWidth = 1 / Math.max(zoom, 0.2);
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.strokeRect(g.L, topY, w, g.topH);
  ctx.strokeRect(g.L, wallY, w, g.wallH);

  // 主持人视角：隐藏物件仍是虚线框（画在轮廓上，不改体积）
  if (!player && o.hidden) {
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeRect(g.L, topY, w, g.wallH + g.topH);
    ctx.setLineDash([]);
  }

  ctx.restore();
}

/** 墙立面带的高度（格）。整段墙一次给，不按物理高度换算。 */
export const WALL_CELLS = 1.6;

/**
 * 画一段墙：横向锁死片段宽度，纵向抬起一个固定墙高，顶面按俯角压进深。
 * 玻璃半透、门用木色、门洞只画虚线。
 */
export function drawWallFragment(
  ctx: CanvasRenderingContext2D, r: ArchitectureFragment, zoom: number, alpha: number,
): void {
  const L = r.x * CS, R = (r.x + r.w) * CS, base = (r.y + r.h) * CS;
  const w = R - L;
  if (r.material === 'opening') {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.strokeStyle = '#a98c62';
    ctx.lineWidth = 0.7 / Math.max(zoom, 0.2);
    ctx.setLineDash([2, 2]);
    ctx.strokeRect(L, r.y * CS, w, r.h * CS);
    ctx.setLineDash([]);
    ctx.restore();
    return;
  }
  const glass = r.material === 'glass';
  const door = r.material === 'door';
  const wallH = WALL_CELLS * CS;
  const topH = r.h * CS * VIEW_SIN;
  const topY = base - wallH - topH;

  ctx.save();
  ctx.globalAlpha *= alpha * (glass ? 0.55 : 1);

  // 顶面（墙顶），比正面亮一档
  ctx.fillStyle = glass ? '#9fe4f5' : door ? '#a37c4c' : '#5a5d66';
  ctx.fillRect(L, topY, w, topH);
  // 正面
  ctx.fillStyle = glass ? '#70c6dd' : door ? '#966c41' : '#41434a';
  ctx.fillRect(L, base - wallH, w, wallH);
  // 压暗底部，按住地面
  ctx.fillStyle = 'rgba(0,0,0,0.26)';
  ctx.fillRect(L, base - Math.max(2, CS * 0.08), w, Math.max(2, CS * 0.08));

  // 不描边：墙按片段逐段画，描边会在拼缝处露出竖线；靠明暗差读轮廓。
  ctx.restore();
}
