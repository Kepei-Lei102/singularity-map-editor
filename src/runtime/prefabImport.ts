// 批量导入「成型的物件」：把一个文件夹或 zip 里的图片按命名约定配成一件件元件。
//   <分类目录>/<名字>-顶视.png   → 顶视图（必须有）
//   <分类目录>/<名字>-立面.png   → 立面图
//   <分类目录>/<名字>-影子.png   → 影子图
// 认不出用途的图片留在 extras 里，由导入窗口问用户「这是什么」，再合并进同一件。
import type { MediaMeta, ObjectPrefab } from '../core/types';
import { normalizeCategory, uid } from '../core/util';
import { storeBlobStatus } from './media';
import { imageDims } from './mediaSlot';
import { appendToGlobal } from './prefabLib';
import { addPrefabsToProject } from './actions';
import { isGenericDraftName, isWeakCategory } from './indexAI';

export type ImportRole = 'top' | 'front' | 'shadow';
export interface ImportFile { path: string; file: Blob }
export interface ImportDraft {
  key: string;
  name: string;
  category: string;
  top?: ImportFile;
  front?: ImportFile;
  shadow?: ImportFile;
  /** 没认出用途、或同一用途重复的图片；导入窗口里让用户挑。 */
  extras: ImportFile[];
}
export interface ImportDefaults { w: number; h: number; height: number }

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif)$/i;
const ROLE_SUFFIX: Array<{ role: ImportRole; re: RegExp }> = [
  { role: 'top', re: /[-_\s](?:顶视|顶图|俯视|top)$/i },
  { role: 'front', re: /[-_\s](?:立面|正面|front)$/i },
  { role: 'shadow', re: /[-_\s](?:影子|阴影|shadow)$/i },
];
export const ROLE_LABEL: Record<ImportRole, string> = { top: '顶视', front: '立面', shadow: '影子' };

/** 把图片缩成小 JPEG data URL，给「看图分类」用；透明底铺白，避免看成黑块。 */
export async function makeThumbnail(file: Blob, max = 160): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片读不出来'));
      img.src = url;
    });
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error('图片尺寸是空的');
    const scale = Math.min(1, max / Math.max(w0, h0));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('画不了缩略图');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.7);
    if (data.length > 65_000) throw new Error('缩略图太大');
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const dirsOf = (path: string) => path.replace(/\\/g, '/').split('/').slice(0, -1).filter((s) => s && !s.startsWith('.'));
const baseNameOf = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? '';

function splitStem(stem: string): { base: string; role: ImportRole | null } {
  for (const { role, re } of ROLE_SUFFIX) {
    if (re.test(stem)) return { base: stem.replace(re, '').trim(), role };
  }
  return { base: stem.trim(), role: null };
}

/** 文件列表 → 草稿。stripRoot=true 时去掉所有文件共有的第一层目录（选文件夹时那层是根，不是分类）。 */
export function parseImportFiles(files: readonly ImportFile[], opts: { stripRoot?: boolean } = {}): ImportDraft[] {
  const items = files.filter((f) => IMAGE_EXT.test(baseNameOf(f.path)));
  const roots = new Set(items.map((f) => (f.path.replace(/\\/g, '/').includes('/') ? f.path.split('/')[0] : '')));
  const strip = opts.stripRoot && roots.size === 1 && !roots.has('');
  const map = new Map<string, ImportDraft>();
  for (const f of items) {
    let dirs = dirsOf(f.path);
    if (strip && dirs.length) dirs = dirs.slice(1);
    const category = normalizeCategory(dirs.join('/')) ?? '';
    const stem = baseNameOf(f.path).replace(IMAGE_EXT, '');
    const { base, role } = splitStem(stem);
    const name = base || stem;
    const key = `${category}\u0000${name}`;
    let d = map.get(key);
    if (!d) { d = { key, name, category, extras: [] }; map.set(key, d); }
    if (!role) { d.extras.push(f); continue; }
    const slot = role;
    if (!d[slot]) d[slot] = f;
    else d.extras.push(f); // 同用途重复：也交给用户挑
  }
  const drafts = [...map.values()];
  // 没有用途后缀、整件只有一张图的，默认当顶视图：批量导入里绝大多数就是这种。
  // 多张都没标用途的仍留在 extras，交给窗口问（不会随便把立面当顶视）。
  for (const d of drafts) {
    if (!d.top && !d.front && !d.shadow && d.extras.length === 1) {
      d.top = d.extras[0];
      d.extras = [];
    }
  }
  return drafts.sort((a, b) => `${a.category}/${a.name}`.localeCompare(`${b.category}/${b.name}`, 'zh'));
}

/** 草稿涉及的所有文件（给 AI 读结构用）。 */
export function draftPaths(d: ImportDraft): string[] {
  return [d.top, d.front, d.shadow, ...d.extras].filter((f): f is ImportFile => !!f).map((f) => f.path);
}

/** 分类是空的，或者只是「素材 / 新建文件夹」这种弱目录。 */
export function draftNeedsCategory(d: ImportDraft): boolean {
  return !d.category.trim() || isWeakCategory(d.category);
}
export function draftNeedsName(d: ImportDraft): boolean {
  return isGenericDraftName(d.name);
}
/** 不需要 AI 也能直接确认：有顶视、没有待定图、分类具体、名字不是相机默认名。 */
export function draftIsComplete(d: ImportDraft): boolean {
  return !!d.top && !d.extras.length && !draftNeedsCategory(d) && !draftNeedsName(d);
}

export interface DraftAIPlan {
  total: number;
  complete: number;
  needs: number;
  /** 弱目录组数，一组发一张代表图。 */
  folderGroups: number;
  folderRequests: number;
  /** 需要逐件补分类/名字的件数。 */
  itemNeeds: number;
  itemRequests: number;
  /** 有未标用途图的件数，这些要判 top/front/shadow。 */
  roleGroups: number;
  roleRequests: number;
  requests: number;
}

/** 预估 AI 要做多少事：已经完整的直接沿用，弱目录先按组认，剩下才逐件看。 */
export function planDraftAI(drafts: readonly ImportDraft[], skipped: ReadonlySet<string> = new Set()): DraftAIPlan {
  const active = drafts.filter((d) => !skipped.has(d.key) && !!(d.top || d.front || d.shadow || d.extras.length));
  const complete = active.filter(draftIsComplete).length;
  const weakFolders = new Map<string, ImportDraft[]>();
  for (const d of active) {
    if (d.category && isWeakCategory(d.category)) {
      const list = weakFolders.get(d.category) ?? [];
      list.push(d);
      weakFolders.set(d.category, list);
    }
  }
  const itemCandidates = active.filter((d) => {
    if (draftIsComplete(d)) return false;
    if (d.category && isWeakCategory(d.category)) return draftNeedsName(d);
    return draftNeedsCategory(d) || draftNeedsName(d);
  });
  const roleGroups = active.filter((d) => d.extras.length > 0).length;
  const folderRequests = Math.ceil(weakFolders.size / 12);
  const itemRequests = Math.ceil(itemCandidates.length / 12);
  const roleRequests = Math.ceil(roleGroups / 4);
  return {
    total: active.length,
    complete,
    needs: active.length - complete,
    folderGroups: weakFolders.size,
    folderRequests,
    itemNeeds: itemCandidates.length,
    itemRequests,
    roleGroups,
    roleRequests,
    requests: folderRequests + itemRequests + roleRequests,
  };
}

export interface ImportStats {
  total: number;
  ready: number;
  needConfirm: number;
  missingTop: number;
  unresolved: number;
}

/** 导入确认摘要：多少件已经完整、多少件还要看、多少件缺顶视。 */
export function importStats(drafts: readonly ImportDraft[], skipped: ReadonlySet<string> = new Set()): ImportStats {
  const active = drafts.filter((d) => !skipped.has(d.key));
  const ready = active.filter((d) => !!d.top && !d.extras.length && !draftNeedsCategory(d) && !draftNeedsName(d)).length;
  return {
    total: active.length,
    ready,
    needConfirm: active.length - ready,
    missingTop: active.filter((d) => !d.top).length,
    unresolved: active.reduce((n, d) => n + d.extras.length, 0),
  };
}

/** zip 里所有图片共有的最外层目录；没有就 null。 */
export function commonRootOf(files: readonly ImportFile[]): string | null {
  const roots = new Set(files
    .filter((f) => IMAGE_EXT.test(baseNameOf(f.path)))
    .map((f) => {
      const path = f.path.replace(/\\/g, '/');
      return path.includes('/') ? path.split('/')[0] : '';
    }));
  if (roots.size !== 1) return null;
  const root = [...roots][0];
  return root || null;
}

/** zip 默认要不要去根：只有「素材/图片/新建文件夹」这种壳才自动去掉；真正的分类根保留，作者可在窗口里改。 */
export function suggestStripRoot(fileName: string, files: readonly ImportFile[]): boolean {
  const root = commonRootOf(files);
  if (!root) return false;
  return isWeakCategory(root);
}

/** 把一条 extras 指定成某用途。原来占着这个位置的文件退回 extras。 */
export function assignImportRole(draft: ImportDraft, file: ImportFile, role: ImportRole | null): ImportDraft {
  const extras = draft.extras.filter((x) => x.path !== file.path);
  const next: ImportDraft = { ...draft, top: draft.top, front: draft.front, shadow: draft.shadow, extras };
  if (!role) { extras.push(file); return next; }
  if (next[role] && next[role]!.path !== file.path) extras.push(next[role]!);
  next[role] = file;
  return next;
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
function mimeOf(path: string, blob: Blob): string {
  if (blob.type?.startsWith('image/')) return blob.type;
  const ext = baseNameOf(path).split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? 'image/png';
}

/**
 * 真正落库：存图片、建媒体条目、建元件快照，再一次性加到本工程或全局库。
 * 返回数量；没有顶视图的草稿会被跳过并写进 skipped。
 */
export async function commitImport(
  drafts: readonly ImportDraft[],
  defaults: ImportDefaults,
  target: 'project' | 'global',
): Promise<{ prefabs: number; media: number; skipped: string[]; errors: string[] }> {
  const media: MediaMeta[] = [];
  const prefabs: ObjectPrefab[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const w = Math.min(200, Math.max(1, Math.round(defaults.w))), h = Math.min(200, Math.max(1, Math.round(defaults.h)));
  const height = Math.max(0, defaults.height);
  for (const d of drafts) {
    if (!d.top) { skipped.push(`${d.name}（没有顶视图）`); continue; }
    try {
      const make = async (f: ImportFile, role: ImportRole): Promise<MediaMeta> => {
        const { key } = await storeBlobStatus(f.file);
        const dims = await imageDims(f.file);
        const m: MediaMeta = {
          id: uid(), name: `${d.name}-${ROLE_LABEL[role]}.${(baseNameOf(f.path).split('.').pop() ?? 'png').toLowerCase()}`,
          mime: mimeOf(f.path, f.file), size: f.file.size, key, role, category: d.category || undefined,
        };
        if (dims.w) m.w = dims.w;
        if (dims.h) m.h = dims.h;
        media.push(m);
        return m;
      };
      const top = await make(d.top, 'top');
      const front = d.front ? await make(d.front, 'front') : undefined;
      const shadow = d.shadow ? await make(d.shadow, 'shadow') : undefined;
      const prefab: ObjectPrefab = {
        id: uid(), name: d.name, icon: '', color: '#b08968', w, h, height,
        category: d.category || undefined, createdAt: Date.now(), states: ['默认'],
        texture: { mediaId: top.id, fit: 'fill', ...(front ? { frontMediaId: front.id } : {}) },
        ...(shadow ? { shadow: { mediaId: shadow.id, dx: 0, dy: 0.02, h: 0.35 } } : {}),
      };
      prefabs.push(prefab);
    } catch (e) {
      errors.push(`${d.name}：${e instanceof Error ? e.message : '导入失败'}`);
    }
  }
  if (prefabs.length) {
    if (target === 'project') addPrefabsToProject(prefabs, media);
    else appendToGlobal(prefabs, media);
  }
  return { prefabs: prefabs.length, media: media.length, skipped, errors };
}
