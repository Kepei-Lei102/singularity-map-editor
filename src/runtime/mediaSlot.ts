// 素材的「用途」标注，和按用途选图的判断都放这里。
// 一句话：导入时猜一次用途，选图时把不合适的挡掉，别让人套上去才发现画歪。
import type { MediaMeta, MediaRole } from '../core/types';

/** 图要用在哪个位置。和 MediaRole 是同一套名字，读起来是「塞到哪儿」。 */
export type MediaSlot = MediaRole;

export const SLOT_LABEL: Record<MediaSlot, string> = {
  top: '顶图', front: '立面', shadow: '影子', wall: '墙皮', floor: '地面贴图', token: '立绘',
};

export const ROLE_LABEL: Record<MediaRole, string> = {
  top: '俯视图', front: '立面图', shadow: '影子图', wall: '墙皮/墙件图', floor: '地面图', token: '立绘/走图',
};

export const ROLE_OPTIONS: MediaRole[] = ['top', 'front', 'shadow', 'wall', 'floor', 'token'];

// 顺序有讲究：先认「立绘/走图」再认「立面」，不然「阿元-走图正面」会被认成立面。
// 同理「墙顶-灰泥压顶」要走到 wall，不能先被 top 认走（所以顶视的规则只认「顶视/俯视/顶图」）。
const GUESS: [MediaRole, RegExp][] = [
  ['token', /立绘|走图|肖像|portrait|sprite/i],
  ['front', /立面|正面|侧面|背面|front|face/i],
  ['shadow', /影子|阴影|shadow/i],
  ['top', /顶视|俯视|顶图|\bplan\b|\btop\b/i],
  ['wall', /墙皮|墙顶|墙件|门扇|窗|wall/i],
  ['floor', /地板|地面|地砖|floor|tile/i],
];

/** 按文件名猜用途；猜不出就是 undefined（不拦）。 */
export function guessRole(name: string): MediaRole | undefined {
  for (const [role, re] of GUESS) if (re.test(name ?? '')) return role;
  return undefined;
}

// 哪些用途的图能塞进哪个位置。不是一一对应：墙皮本质就是一张立面，
// 地面图本质就是一张俯视图（只是要拼缝），立绘本质也是正面像。
const ACCEPT: Record<MediaSlot, MediaRole[]> = {
  top: ['top', 'floor'], // 地面图就是俯视图，铺到物件顶上顶多难看，不会画歪
  front: ['front'],
  shadow: ['shadow'],
  wall: ['wall', 'front'],
  floor: ['floor', 'top'],
  token: ['token', 'front'],
};

/** 这张图能不能塞进这个位置。没标用途的一律放行，免得老工程全被卡住。 */
/**
 * 把媒体库按「能不能放进这个位置」分成两组。选图的下拉和美术台的图墙都用它——
 * 能用的排前面，不能用的照样列出来（置灰 + 写明原因），不然人以为图丢了。
 */
export function splitPickable<T extends Pick<MediaMeta, 'role'>>(items: readonly T[], slot: MediaSlot): { ok: T[]; blocked: T[] } {
  const ok: T[] = [], blocked: T[] = [];
  for (const item of items) (fitsSlot(item, slot) ? ok : blocked).push(item);
  return { ok, blocked };
}

export function fitsSlot(media: Pick<MediaMeta, 'role'> | undefined, slot: MediaSlot): boolean {
  const role = media?.role;
  return !role || ACCEPT[slot].includes(role);
}

/** 读图片像素尺寸（导入那一刻用）。解不出来就返回空，不影响导入。 */
export async function imageDims(file: Blob): Promise<{ w?: number; h?: number }> {
  if (!file.type.startsWith('image/')) return {};
  try {
    const bmp = await createImageBitmap(file);
    const d = { w: bmp.width, h: bmp.height };
    if ('close' in bmp) bmp.close();
    return d;
  } catch { return {}; }
}

/** 不能用的理由（直接给用户看）；能用返回 null。 */
export function slotProblem(media: MediaMeta | undefined, slot: MediaSlot): string | null {
  if (!media || fitsSlot(media, slot)) return null;
  const role = media.role as MediaRole;
  return `「${media.name}」标的是${ROLE_LABEL[role]}，不是${SLOT_LABEL[slot]}——套上去会画歪。换一张，或者到媒体库把它的用途改成「${SLOT_LABEL[slot]}」。`;
}

/** 「1920×640」这种尺寸说明，没有尺寸就不显示。 */
export function dimsLabel(media: Pick<MediaMeta, 'w' | 'h'>): string | undefined {
  return media.w && media.h ? `${media.w}×${media.h}` : undefined;
}
