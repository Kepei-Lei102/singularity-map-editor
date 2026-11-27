// 假俯视（3/4 view）的体积画法。
//
// 三条判据（见 需求.md「假俯视」、docs/高清素材规范-v0.1.md）：
//   ① 地面格子不变形、不缩放；
//   ② 物件按脚印 + 高度画出正面墙和顶面；
//   ③ 按脚底排序，挡在棋子前面的物件淡出，棋子保持不透明。
//
// 这里只负责 ② 的单体画法；排序、淡出、缩放策略在 render.ts 里。
import { CS } from '../core/util';
import type { MapObject, TextureSpec } from '../core/types';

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
  return o.kind === 'object' && Number.isFinite(o.height) && o.height > 0;
}

export function volumeGeom(o: MapObject): VolumeGeom {
  const ax = (o.anchor?.x ?? 0) / 3, ay = (o.anchor?.y ?? 0) / 3;
  const L = (o.x + ax) * CS, R = L + o.w * CS;
  const base = (o.y + ay + o.h) * CS;
  // 6 米封顶：再高就把整张图盖住了，物理高度只管跳跃和视线。
  const meters = Math.min(6, Math.max(0, o.height || 0));
  const wallH = Math.max(MIN_WALL, Math.min(MAX_WALL, meters * PX_PER_M));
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

  // 正面墙
  const wallY = g.base - g.wallH;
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
