// 「素材索引」的 AI 接口：交给 AI 一份清单（贴图 + 元件，带 id、名字、尺寸、现在的分类），
// AI 交回一个 JSON：每件东西归到哪个分类。作者粘回来，按 id 应用。
// 和流程图那套一样：浏览器里不存 API Key，复制清单 / 贴回 JSON 都由作者经手。
import { getWorld, update } from '../core/store';
import type { MediaMeta, ObjectPrefab, World } from '../core/types';
import { normalizeCategory } from '../core/util';

export interface IndexAssignments {
  media: Record<string, string>;
  prefabs: Record<string, string>;
}

/** 现有的分类路径（含中间层），给输入框做候选。 */
export function collectCategoriesOf(media: readonly MediaMeta[], prefabs: readonly ObjectPrefab[]): string[] {
  const out = new Set<string>();
  const add = (cat?: string) => {
    if (!cat) return;
    const parts = cat.split('/');
    for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join('/'));
  };
  for (const m of media) add(m.category);
  for (const p of prefabs) add(p.category);
  return [...out].sort((a, b) => a.localeCompare(b, 'zh'));
}
export const collectCategories = (w: World) => collectCategoriesOf(w.media, w.prefabs ?? []);

/** 给 AI 的清单：纯文本说明 + 两段 JSON。本工程和全局库共用这一份。 */
export function buildIndexContextFor(mediaList: readonly MediaMeta[], prefabsList: readonly ObjectPrefab[]): string {
  const cats = collectCategoriesOf(mediaList, prefabsList);
  const media = mediaList
    .filter((m) => m.mime.startsWith('image/'))
    .map((m) => ({ id: m.id, name: m.name, role: m.role ?? null, size: m.w && m.h ? `${m.w}×${m.h}` : null, category: m.category ?? '' }));
  const prefabs = prefabsList.map((p) => ({ id: p.id, name: p.name, size: `${p.w}×${p.h}`, artHeight: p.artHeight ?? null, category: p.category ?? '' }));
  return `这是《奇点之后》地图编辑器的素材索引。请帮我给贴图和「成型的物件」分类。

规则：
- 分类用路径式，层级用 / 隔开，例如 "家具/卧室/床"、"墙面/墙皮"、"地面/砖"。最多三层。
- 只改 category，不要改名字；一件东西只能有一个分类。
- 尽量复用下面「已有分类」里的路径；确实没有合适的再新建，新建要短、具体。
- 不确定的留空字符串 ""（等于未分类），不要瞎猜。
- 交回一个 JSON，放在一个 \`\`\`json 代码块里，格式：
  { "media": { "贴图id": "分类路径" }, "prefabs": { "元件id": "分类路径" } }
  只写你有把握的条目；没提到的就保持原样。

## 已有分类
${cats.length ? cats.map((c) => `- ${c}`).join('\n') : '（还没有）'}

## 贴图（${media.length} 张）
\`\`\`json
${JSON.stringify(media, null, 2)}
\`\`\`

## 成型的物件（${prefabs.length} 件）
\`\`\`json
${JSON.stringify(prefabs, null, 2)}
\`\`\`
`;
}
export const buildIndexContext = (w: World) => buildIndexContextFor(w.media, w.prefabs ?? []);

/** 从回复里抠出 JSON。找不到就返回错误文本。 */
export function parseIndexReply(text: string): IndexAssignments | { error: string } {
  const raw = text?.trim() ?? '';
  if (!raw) return { error: '还没有内容。把 AI 交回的 JSON 贴进来。' };
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fence ? fence[1] : raw).trim();
  let data: unknown;
  try { data = JSON.parse(body); } catch { return { error: '这不是合法的 JSON（检查一下引号、逗号、代码块）。' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: '顶层要是一个对象：{ "media": {...}, "prefabs": {...} }。' };
  const src = data as { media?: unknown; prefabs?: unknown };
  const clean = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [id, cat] of Object.entries(v as Record<string, unknown>)) {
      if (typeof cat === 'string') out[id] = cat;
    }
    return out;
  };
  const media = clean(src.media);
  const prefabs = clean(src.prefabs);
  if (!Object.keys(media).length && !Object.keys(prefabs).length) return { error: '没读到任何分类：media / prefabs 里至少要有一条 { "id": "分类" }。' };
  return { media, prefabs };
}

/** 按 id 应用分类；不认识的 id 会列出来，不动世界。 */
export function applyIndexReply(a: IndexAssignments): { media: number; prefabs: number; unknown: string[] } {
  const known = getWorld();
  const mediaIds = new Set(known.media.map((m) => m.id));
  const prefabIds = new Set((known.prefabs ?? []).map((p) => p.id));
  const unknown: string[] = [];
  for (const id of Object.keys(a.media)) if (!mediaIds.has(id)) unknown.push(`贴图 ${id}`);
  for (const id of Object.keys(a.prefabs)) if (!prefabIds.has(id)) unknown.push(`元件 ${id}`);
  const mediaMap = new Map(Object.entries(a.media).map(([id, cat]) => [id, normalizeCategory(cat)]));
  const prefabMap = new Map(Object.entries(a.prefabs).map(([id, cat]) => [id, normalizeCategory(cat)]));
  let media = 0, prefabs = 0;
  update((d) => {
    for (const m of d.media) {
      if (!mediaMap.has(m.id)) continue;
      media++;
      const cat = mediaMap.get(m.id);
      if (cat) m.category = cat; else delete m.category;
    }
    for (const p of d.prefabs ?? []) {
      if (!prefabMap.has(p.id)) continue;
      prefabs++;
      const cat = prefabMap.get(p.id);
      if (cat) p.category = cat; else delete p.category;
    }
  });
  return { media, prefabs, unknown };
}

/** 直连「本场 AI」网关做分类：和顾问共用 /__ai-session 鉴权，走 /__ai-index。密钥只用于这一次请求。 */
export interface IndexAISettings { protocol: 'responses' | 'chat-completions'; baseURL: string; model: string }
export interface IndexImage { name?: string; dataUrl: string }

export async function requestIndexAI(settings: IndexAISettings, context: string, apiKey: string, signal: AbortSignal, images: IndexImage[] = []): Promise<string> {
  if (context.length > 200_000) throw new Error('素材清单超过 200,000 字符，先按分类缩小范围');
  if (images.length > 16) throw new Error('一次最多让 AI 看 16 张缩略图');
  let boot: Response;
  try { boot = await fetch('/__ai-session', { cache: 'no-store', credentials: 'same-origin', signal }); }
  catch { throw new Error('连不上本机 AI 网关：要用「启动线上带团」打开的本机地址，单文件版没有网关'); }
  if (!boot.ok) throw new Error('AI 网关未启用：请从「启动线上带团」打开的本机地址进');
  const { token } = await boot.json();
  if (typeof token !== 'string' || !token) throw new Error('AI 网关会话无效');
  const res = await fetch('/__ai-index', { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', 'X-AI-Token': token },
    body: JSON.stringify({ ...settings, context, apiKey, ...(images.length ? { images } : {}) }) });
  const data = await res.json().catch(() => ({} as Record<string, unknown>));
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'AI 网关请求失败');
  if (typeof data.text !== 'string') throw new Error('AI 网关没有返回文本');
  return data.text;
}

/** 批量导入时让 AI 看缩略图整理：每条候选带一个短 id（d0…），图片按同样顺序发过去。 */
export interface DraftGuessItem {
  id: string; name: string; category: string; image: string;
  /** 文件夹路径（作者已经分好的类），AI 要优先沿用。 */
  folder?: string;
  /** 这一件的全部文件路径，用来让 AI 读命名结构。 */
  paths?: string[];
  /** 已经认出来的用途，例如 ['顶视','立面']。 */
  roles?: string[];
  hasTop?: boolean;
}

/** AI 对一件东西的建议：可以只给分类，也可以顺带给名字。 */
export interface DraftSuggestion { name?: string; category?: string }

export function buildDraftContext(items: readonly DraftGuessItem[], existing: readonly string[] = []): string {
  const lines = items.map((it, i) => {
    const files = it.paths?.length ? it.paths.join('、') : '（未读）';
    const roles = it.roles?.length ? it.roles.join('、') : '（没认出来）';
    return `${i + 1}. id=${it.id} 名字=${it.name} 文件夹=${it.folder || '（根目录）'} 现有分类=${it.category || '（空）'} 已认用途=${roles} 文件=${files}`;
  });
  return `这是《奇点之后》地图编辑器「批量导入」的物件缩略图。图 1 对应下面第 1 条，依次对应。

作者很可能已经用文件夹和文件名分好了一部分。请你**先仔细读文件和文件夹结构**，再补空缺：
- 文件夹路径就是作者给的分类。它够具体就沿用；可以在它下面补更具体的一层，但不要换到无关的大类。
- 后缀 -顶视 / -立面 / -影子（或 -top / -front / -shadow）是已经确定的用途，不要改。
- 名字清楚就保留；只有 IMG_1234、1.png、截图 这类名字才改成具体的中文名。
- 图片只是补充判断；结构和名字比图片更可信。拿不准的分类写 ""，不要瞎猜。
- 一件东西只能有一个分类路径，最多三层，用 / 隔开。

只返回一个 JSON，不要解释：
{"drafts":{"物件id":{"name":"名字","category":"分类路径"}}}
只写下面出现过的 id；可以只写 category。

## 清单
${lines.join('\n')}

## 已有分类
${existing.length ? existing.map((c) => `- ${c}`).join('\n') : '（还没有）'}
`;
}

/** 解析看图分类的回复。兼容老的字符串值，也认 {name, category}。 */
export function parseDraftReply(text: string): Record<string, DraftSuggestion> | { error: string } {
  const raw = text?.trim() ?? '';
  if (!raw) return { error: 'AI 没有返回内容。' };
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fence ? fence[1] : raw).trim();
  let data: unknown;
  try { data = JSON.parse(body); } catch { return { error: 'AI 的回复不是合法 JSON。' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'AI 的回复顶层要是对象。' };
  const drafts = (data as { drafts?: unknown }).drafts;
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) return { error: 'AI 的回复里没有 drafts。' };
  const out: Record<string, DraftSuggestion> = {};
  for (const [id, value] of Object.entries(drafts as Record<string, unknown>)) {
    if (!/^d\d+$/.test(id)) continue;
    if (typeof value === 'string') { if (value.trim()) out[id] = { category: value.trim() }; continue; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const v = value as { name?: unknown; category?: unknown };
    const suggestion: DraftSuggestion = {};
    if (typeof v.name === 'string' && v.name.trim()) suggestion.name = v.name.trim().slice(0, 60);
    if (typeof v.category === 'string' && v.category.trim()) suggestion.category = v.category.trim();
    if (suggestion.name || suggestion.category) out[id] = suggestion;
  }
  if (!Object.keys(out).length) return { error: 'AI 没给出任何分类或名字。' };
  return out;
}

/** 只有相机默认名/纯编号才让 AI 改名；作者起好的名字不动。 */
export function isGenericDraftName(name: string): boolean {
  const n = name.trim();
  return !n || /^\d+$/.test(n) || /^(?:img|dsc|dscn|image|photo|pic|screenshot|screen[-_ ]?shot|untitled|mmexport|wx_camera|微信图片|截图|屏幕截图|未命名|新图片|新建图片)[\s_-]*\d*$/i.test(n);
}

// AI 只能在现有文件夹分类下面细化，或给同一条；不能把「家具/卧室」降成「家具」。
const categoryRelated = (cur: string, next: string) => next === cur || next.startsWith(`${cur}/`);
// 「素材 / 新建文件夹 / 未分类」这种不是作者真正分的类，允许 AI 换掉。
const weakCategory = (cur: string) => /^(?:新建文件夹|新建|未命名|未分类|待分类|素材|图片|图像|assets?|images?|pictures?)$/i.test(cur);

/** 把 AI 建议合进一条草稿：文件夹分类优先，AI 只能在它下面细化；名字只补默认名。 */
export function mergeDraftSuggestion(
  current: { name: string; category: string }, suggestion: DraftSuggestion,
): { name: string; category: string; changedName: boolean; changedCategory: boolean } {
  const curCat = normalizeCategory(current.category) ?? '';
  const aiCat = normalizeCategory(suggestion.category)?.split('/').slice(0, 3).join('/');
  let category = curCat;
  if (aiCat) {
    if (!curCat || weakCategory(curCat) || categoryRelated(curCat, aiCat)) category = aiCat;
  }
  const name = suggestion.name?.trim().slice(0, 60) ?? '';
  const nextName = name && (isGenericDraftName(current.name) || !current.name.trim()) ? name : current.name;
  return {
    name: nextName,
    category,
    changedName: nextName !== current.name,
    changedCategory: category !== current.category,
  };
}

export async function requestDraftClassify(
  settings: IndexAISettings, items: readonly DraftGuessItem[], apiKey: string, signal: AbortSignal,
  existing: readonly string[] = [],
): Promise<Record<string, DraftSuggestion> | { error: string }> {
  if (!items.length) return { error: '没有可看的图。' };
  if (items.length > 16) return { error: '一次最多看 16 张。' };
  const text = await requestIndexAI(settings, buildDraftContext(items, existing), apiKey, signal,
    items.map((it) => ({ name: it.id, dataUrl: it.image })));
  const parsed = parseDraftReply(text);
  if ('error' in parsed) return parsed;
  const allowed = new Set(items.map((it) => it.id));
  const known = Object.fromEntries(Object.entries(parsed).filter(([id]) => allowed.has(id)));
  return Object.keys(known).length ? known : { error: 'AI 没给出清单里的分类。' };
}
