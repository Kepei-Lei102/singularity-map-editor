// 全局物件库：跨工程共用的一份元件目录，存在浏览器 localStorage 里。
// 图片文件本身走全局 IndexedDB（按内容哈希存，一份内容只存一次），这里只存元数据 + 元件。
// 放进工程时按 id 把缺的媒体补进 world.media，导出 zip 就能带走。
import { useSyncExternalStore } from 'react';
import type { MediaMeta, ObjectPrefab } from '../core/types';
import { normalizeCategory } from '../core/util';
import { mediaChanged, setGlobalMediaIndex } from './media';
import type { IndexAssignments } from './indexAI';

const KEY = 'ts-prefab-catalog';

export interface PrefabCatalog {
  version: 1;
  prefabs: ObjectPrefab[];
  media: MediaMeta[];
}

const empty = (): PrefabCatalog => ({ version: 1, prefabs: [], media: [] });

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function read(): PrefabCatalog {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data)) return empty();
    const prefabs = Array.isArray(data.prefabs)
      ? data.prefabs.filter((p): p is ObjectPrefab => isRecord(p) && typeof p.id === 'string' && typeof p.name === 'string'
        && typeof p.w === 'number' && typeof p.h === 'number' && typeof p.height === 'number' && typeof p.color === 'string')
      : [];
    const media = Array.isArray(data.media)
      ? data.media.filter((m): m is MediaMeta => isRecord(m) && typeof m.id === 'string' && typeof m.name === 'string' && typeof m.mime === 'string' && typeof m.size === 'number')
      : [];
    return { version: 1, prefabs, media };
  } catch { return empty(); }
}

let catalog = read();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function publish(next: PrefabCatalog, persist: boolean) {
  catalog = next;
  setGlobalMediaIndex(next.media);
  if (persist) {
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* 存不下就只在这次会话里用 */ }
  }
  emit();
}

/** 别处改了 localStorage（另一个标签页/导入）时重读一遍。 */
export function reloadPrefabCatalog() {
  const next = read();
  setGlobalMediaIndex(next.media);
  catalog = next;
  mediaChanged();
  emit();
}

export const getPrefabCatalog = () => catalog;

// 同一个浏览器另开一个标签页改了库，这边跟着重读；没有 window（测试）就跳过。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => { if (e.key === KEY) reloadPrefabCatalog(); });
}
export const usePrefabCatalog = () => useSyncExternalStore(
  (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
  () => catalog,
);

/** 追加元件和媒体：同 id 的元件覆盖，同 id 的媒体保留已有的（不换 key）。 */
export function appendToGlobal(prefabs: ObjectPrefab[], media: MediaMeta[] = []): number {
  if (!prefabs.length && !media.length) return 0;
  const mediaMap = new Map(catalog.media.map((m) => [m.id, m]));
  for (const m of media) if (!mediaMap.has(m.id)) mediaMap.set(m.id, m);
  const prefabMap = new Map(catalog.prefabs.map((p) => [p.id, p]));
  let added = 0;
  for (const p of prefabs) { if (!prefabMap.has(p.id)) added++; prefabMap.set(p.id, p); }
  publish({ version: 1, prefabs: [...prefabMap.values()], media: [...mediaMap.values()] }, true);
  return added;
}

/** 覆盖导入：用文件里的目录整体替换全局库（先读完整文件，失败不会动旧的）。 */
export function replaceGlobalCatalog(next: { prefabs: ObjectPrefab[]; media: MediaMeta[] }) {
  publish({ version: 1, prefabs: next.prefabs, media: next.media }, true);
}

export function removeGlobalPrefab(id: string) {
  if (!catalog.prefabs.some((p) => p.id === id)) return;
  publish({ ...catalog, prefabs: catalog.prefabs.filter((p) => p.id !== id) }, true);
}

export function updateGlobalPrefab(id: string, patch: Partial<Pick<ObjectPrefab, 'name' | 'category' | 'w' | 'h' | 'height' | 'artHeight' | 'color' | 'icon'>>) {
  const p = catalog.prefabs.find((x) => x.id === id);
  if (!p) return;
  const next: ObjectPrefab = { ...p };
  if (patch.name !== undefined) next.name = patch.name.trim().slice(0, 60) || p.name;
  if (patch.category !== undefined) { const c = normalizeCategory(patch.category); if (c) next.category = c; else delete next.category; }
  if (patch.color !== undefined) next.color = patch.color;
  if (patch.icon !== undefined) next.icon = patch.icon;
  if (patch.w !== undefined) next.w = Math.min(200, Math.max(1, Math.round(patch.w)));
  if (patch.h !== undefined) next.h = Math.min(200, Math.max(1, Math.round(patch.h)));
  if (patch.height !== undefined) next.height = Math.max(0, patch.height);
  if (patch.artHeight !== undefined) next.artHeight = Math.max(0, patch.artHeight);
  publish({ ...catalog, prefabs: catalog.prefabs.map((x) => (x.id === id ? next : x)) }, true);
}

export function setGlobalMediaCategory(id: string, category?: string | null) {
  const m = catalog.media.find((x) => x.id === id);
  if (!m) return;
  const cat = normalizeCategory(category);
  const next = { ...m };
  if (cat) next.category = cat; else delete next.category;
  publish({ ...catalog, media: catalog.media.map((x) => (x.id === id ? next : x)) }, true);
}

/** AI 贴回的分类直接应用到全局库；不认识的 id 列出来。 */
export function applyGlobalAssignments(a: IndexAssignments): { media: number; prefabs: number; unknown: string[] } {
  const mediaIds = new Set(catalog.media.map((m) => m.id));
  const prefabIds = new Set(catalog.prefabs.map((p) => p.id));
  const unknown: string[] = [];
  for (const id of Object.keys(a.media)) if (!mediaIds.has(id)) unknown.push(`贴图 ${id}`);
  for (const id of Object.keys(a.prefabs)) if (!prefabIds.has(id)) unknown.push(`元件 ${id}`);
  const mediaMap = new Map(Object.entries(a.media).map(([id, cat]) => [id, normalizeCategory(cat)]));
  const prefabMap = new Map(Object.entries(a.prefabs).map(([id, cat]) => [id, normalizeCategory(cat)]));
  let media = 0, prefabs = 0;
  const nextMedia = catalog.media.map((m) => {
    if (!mediaMap.has(m.id)) return m;
    media++;
    const cat = mediaMap.get(m.id);
    const x = { ...m };
    if (cat) x.category = cat; else delete x.category;
    return x;
  });
  const nextPrefabs = catalog.prefabs.map((p) => {
    if (!prefabMap.has(p.id)) return p;
    prefabs++;
    const cat = prefabMap.get(p.id);
    const x = { ...p };
    if (cat) x.category = cat; else delete x.category;
    return x;
  });
  publish({ ...catalog, media: nextMedia, prefabs: nextPrefabs }, true);
  return { media, prefabs, unknown };
}

/** 用地图上这件物件的「外观快照」覆盖全局元件的外观/尺寸/属性；名字和分类保留库里的。 */
export function replaceGlobalLook(id: string, next: ObjectPrefab, media: MediaMeta[] = []): boolean {
  const cur = catalog.prefabs.find((p) => p.id === id);
  if (!cur) return false;
  const merged: ObjectPrefab = {
    id, name: cur.name, icon: next.icon || cur.icon, color: next.color,
    w: next.w, h: next.h, height: next.height, states: next.states ? [...next.states] : ['默认'],
  };
  if (cur.category) merged.category = cur.category;
  merged.createdAt = cur.createdAt ?? Date.now();
  if (next.artHeight != null) merged.artHeight = next.artHeight;
  if (next.texture) merged.texture = { ...next.texture };
  if (next.shadow) merged.shadow = { ...next.shadow };
  if (next.blocksWhen) merged.blocksWhen = [...next.blocksWhen];
  if (next.physical) merged.physical = { ...next.physical };
  if (next.pushable) merged.pushable = true;
  if (next.heavy) merged.heavy = true;
  if (next.notes) merged.notes = next.notes;
  const mediaMap = new Map(catalog.media.map((m) => [m.id, m]));
  for (const m of media) if (!mediaMap.has(m.id)) mediaMap.set(m.id, m);
  publish({ version: 1, prefabs: catalog.prefabs.map((p) => (p.id === id ? merged : p)), media: [...mediaMap.values()] }, true);
  return true;
}

/** 测试用：把内存里的库恢复成 localStorage 里的内容。 */
export function __resetPrefabCatalog() { reloadPrefabCatalog(); }
