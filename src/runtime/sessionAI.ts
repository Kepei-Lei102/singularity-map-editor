import type { TokenStatus, World } from '../core/types';
import { log, setObjectState } from './actions';
import { isPlayerEntry } from '../core/deployment';
import { getWorld, projectContext, targetRevision, update, worldContext } from '../core/store';

export type AIProtocol = 'responses' | 'chat-completions';
export interface AdvisorSettings { protocol: AIProtocol; baseURL: string; model: string }
export interface AdvisorTurn { role: 'user' | 'assistant'; content: string }
/** 连接设置不是秘密，记在本机方便下次直接用；API Key 从来不存。 */
const SETTINGS_KEY = 'ts-ai-settings';
export const ADVISOR_DEFAULT_SETTINGS: AdvisorSettings = { protocol: 'responses', baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' };
export function loadAdvisorSettings(fallback: AdvisorSettings = ADVISOR_DEFAULT_SETTINGS): AdvisorSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return fallback;
    const r = v as Record<string, unknown>;
    if ((r.protocol !== 'responses' && r.protocol !== 'chat-completions') || typeof r.baseURL !== 'string' || typeof r.model !== 'string') return fallback;
    return { protocol: r.protocol, baseURL: r.baseURL.slice(0, 2048), model: r.model.slice(0, 200) };
  } catch { return fallback; }
}
export function saveAdvisorSettings(s: AdvisorSettings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* 存不了就算了 */ }
}
export type AdvisorChange =
  | { kind: 'object-state'; mapId: string; objectId: string; fromState: number; toState: number; reason: string }
  | { kind: 'token-status'; mapId: string; tokenId: string; fromStatus: TokenStatus | null; status: TokenStatus | null; reason: string };
export interface AdvisorReply { message: string; changes: AdvisorChange[] }
export const CONTEXT_LIMIT = 200_000;
export const HISTORY_LIMIT = 32_000;
export const TURN_LIMIT = 8_000;
export const REPLY_LIMIT = 24_000;

/** Host context only. Deliberately excludes fog grids, binary media, browser storage and credentials. */
export function buildSessionAIContext(w: World, activeMapId?: string): string {
  const judgments = (w as World & { judgments?: unknown }).judgments;
  return JSON.stringify({
    campaign: w.name, session: w.session, activeMapId, playerMapId: w.playerMapId,
    party: w.party, visionMode: w.visionMode, visionGroups: w.visionGroups,
    maps: w.maps.map(m => ({
      id: m.id, name: m.name, layer: m.layer, floor: m.floor, width: m.width, height: m.height, notes: m.notes,
      rooms: m.rooms.map(r => ({ id: r.id, name: r.name, note: r.note, tags: r.tags, activeLayoutId: r.activeLayoutId })),
      objects: m.objects.map(o => ({
        id: o.id, kind: o.kind, name: o.name, x: o.x, y: o.y, w: o.w, h: o.h, height: o.height,
        states: o.states, state: o.state, stateRev: o.stateRev ?? 0, enabled: o.enabled !== false,
        notes: o.notes, hidden: o.hidden, identity: o.identity ?? null, secrets: o.secrets,
        blocksWhen: o.blocksWhen, opening: o.opening, physical: o.physical, geometry: o.geometry,
      })),
      tokens: m.tokens.map(t => ({ ...t, status: t.status ?? null })),
      architecture: m.architecture, slidingPuzzles: m.slidingPuzzles,
    })),
    connections: w.connections,
    flows: w.flows.map(f => ({ id: f.id, name: f.name, mapId: f.mapId,
      nodes: f.nodes.map(n => ({ id: n.id, title: n.title, kind: n.kind, origin: n.origin, status: n.status,
        at: n.at, session: n.session, via: n.via, effect: n.effect, applied: n.applied })), edges: f.edges })),
    log: w.log, npcs: w.npcs, ...(judgments !== undefined ? { judgments } : {}),
  });
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function exact(value: Record<string, unknown>, keys: string[]) { return Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k)); }
function text(value: unknown, max: number): value is string { return typeof value === 'string' && !!value.trim() && value.length <= max; }
function status(value: unknown): value is TokenStatus | null {
  if (value === null) return true;
  if (!record(value) || !text(value.label, 120) || Object.keys(value).some(k => !['label', 'endsAt', 'roundsLeft'].includes(k))) return false;
  if (value.endsAt !== undefined && (typeof value.endsAt !== 'number' || !Number.isSafeInteger(value.endsAt) || value.endsAt < 0)) return false;
  if (value.roundsLeft !== undefined && (typeof value.roundsLeft !== 'number' || !Number.isInteger(value.roundsLeft) || value.roundsLeft < 1 || value.roundsLeft > 10000)) return false;
  return value.endsAt === undefined || value.roundsLeft === undefined;
}

/** Untrusted model output is data. Unknown fields/actions and duplicate targets reject the whole reply. */
export function parseSessionAIReply(raw: string): AdvisorReply {
  if (raw.length > REPLY_LIMIT) throw new Error('AI 回复超过 24,000 字符上限');
  const body = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value: unknown;
  try { value = JSON.parse(body); } catch { throw new Error('AI 没有返回有效的建议 JSON；世界未改动'); }
  if (!record(value) || !exact(value, ['message', 'changes']) || !text(value.message, 12000) || !Array.isArray(value.changes) || value.changes.length > 30) throw new Error('AI 回复需要 message 和 changes（最多 30 条）');
  const targets = new Set<string>();
  for (const c of value.changes) {
    if (!record(c) || !text(c.mapId, 200) || !text(c.reason, 2000)) throw new Error('AI 建议的地图或理由无效');
    let id: unknown;
    if (c.kind === 'object-state' && exact(c, ['kind', 'mapId', 'objectId', 'fromState', 'toState', 'reason'])) {
      id = c.objectId;
      if (![c.fromState, c.toState].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0) || c.fromState === c.toState) throw new Error('AI 物件建议的状态序号无效');
    } else if (c.kind === 'token-status' && exact(c, ['kind', 'mapId', 'tokenId', 'fromStatus', 'status', 'reason'])) {
      id = c.tokenId;
      if (!status(c.fromStatus) || !status(c.status) || same(c.fromStatus, c.status)) throw new Error('AI 人物建议的状态无效');
    } else throw new Error('AI 建议包含不支持的变更');
    if (!text(id, 200)) throw new Error('AI 建议缺少稳定 ID');
    const key = JSON.stringify([c.kind, c.mapId, id]);
    if (targets.has(key)) throw new Error('AI 重复建议同一目标，请重新提问');
    targets.add(key);
  }
  return value as unknown as AdvisorReply;
}
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b); }
const sameStatus = (a: TokenStatus | null | undefined, b: TokenStatus | null | undefined) =>
  (a?.label ?? null) === (b?.label ?? null) && a?.endsAt === b?.endsAt && a?.roundsLeft === b?.roundsLeft;

export interface AdvisorSnapshot { world: World; project: number; context: string; revisions: WeakMap<object, number> }
export function captureAdvisorSnapshot(): AdvisorSnapshot {
  const world = getWorld(), revisions = new WeakMap<object, number>();
  for (const map of world.maps) for (const target of [...map.objects, ...map.tokens]) revisions.set(target, targetRevision(target));
  return { world, project: projectContext(), context: worldContext(), revisions };
}

export function advisorChangeError(c: AdvisorChange, snapshot: AdvisorSnapshot): string | null {
  if (isPlayerEntry()) return '玩家端不能应用主持人建议';
  if (snapshot.project !== projectContext() || snapshot.context !== worldContext()) return '工程或试玩上下文已切换，请重新提问';
  const oldMap = snapshot.world.maps.find(m => m.id === c.mapId), map = getWorld().maps.find(m => m.id === c.mapId);
  if (!oldMap || !map) return '地图已不存在';
  if (c.kind === 'object-state') {
    const old = oldMap.objects.find(o => o.id === c.objectId), current = map.objects.find(o => o.id === c.objectId);
    if (!old || !current || old !== current || snapshot.revisions.get(old) !== targetRevision(old)) return '物件已改动，请重新提问';
    if (old.state !== c.fromState || old.states[c.toState] === undefined) return '建议与请求时的物件状态不符';
    if (old.enabled === false) return '物件已停用';
  } else {
    const old = oldMap.tokens.find(t => t.id === c.tokenId), current = map.tokens.find(t => t.id === c.tokenId);
    if (!old || !current || old !== current || snapshot.revisions.get(old) !== targetRevision(old)) return '人物已改动，请重新提问';
    if (!sameStatus(old.status, c.fromStatus)) return '建议与请求时的人物状态不符';
  }
  return null;
}

/** One explicit host click, one existing undoable update. Never applies a reply automatically. */
export function applyAdvisorChange(c: AdvisorChange, snapshot: AdvisorSnapshot): string | null {
  // Validate even direct callers, not only the network parser.
  try { parseSessionAIReply(JSON.stringify({ message: 'review', changes: [c] })); } catch { return '建议格式无效'; }
  const error = advisorChangeError(c, snapshot);
  if (error) return error;
  if (c.kind === 'object-state') {
    const failure = setObjectState(c.mapId, c.objectId, c.toState);
    if (failure) return failure;
    return getWorld().maps.find(m => m.id === c.mapId)?.objects.find(o => o.id === c.objectId)?.state === c.toState ? null : '已有碰撞规则阻止了这次变更';
  }
  update(d => {
    const t = d.maps.find(m => m.id === c.mapId)!.tokens.find(t => t.id === c.tokenId)!;
    if (c.status === null) delete t.status; else t.status = { ...c.status };
    log(d, 'note', `主持人采用 AI 建议：${t.name} → ${c.status?.label ?? '解除状态'}（${c.reason}）`, c.mapId);
  });
  return null;
}

export async function requestSessionAI(settings: AdvisorSettings, context: string, messages: AdvisorTurn[], apiKey: string, signal: AbortSignal): Promise<AdvisorReply> {
  if (isPlayerEntry()) throw new Error('仅主持人可使用 AI 顾问');
  if (context.length > CONTEXT_LIMIT || JSON.stringify(messages).length > HISTORY_LIMIT || messages.some(m => m.content.length > REPLY_LIMIT)) throw new Error('上下文或对话超过预算，请缩小工程或清空对话');
  let bootstrap: Response;
  try { bootstrap = await fetch('/__ai-session', { cache: 'no-store', credentials: 'same-origin', signal }); }
  catch { throw new Error('无法连接 AI 网关，请从「启动线上带团」打开的本机地址进'); }
  if (!bootstrap.ok) throw new Error('AI 网关未启用，请从「启动线上带团」打开的本机地址进');
  const { token } = await bootstrap.json();
  if (typeof token !== 'string' || !token) throw new Error('AI 网关会话无效');
  const res = await fetch('/__ai', { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', 'X-AI-Token': token },
    body: JSON.stringify({ ...settings, context, messages, apiKey }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'AI 网关请求失败');
  if (typeof data.text !== 'string') throw new Error('AI 网关没有返回文本');
  return parseSessionAIReply(data.text);
}

// ---------- 意图匹配：白卡交流动作交给本机模型猜 ----------

/** 模型这层的开关存在本机；关掉就只用正则。 */
export const INTENT_ENABLED_KEY = 'ts-ai-intent';

export function intentEnabled(): boolean {
  try { return localStorage.getItem(INTENT_ENABLED_KEY) !== 'off'; } catch { return true; }
}

export function setIntentEnabled(on: boolean): void {
  try { localStorage.setItem(INTENT_ENABLED_KEY, on ? 'on' : 'off'); } catch { /* 存不了就用默认值 */ }
}

/**
 * 问本机网关：这句话属于哪个交流动作。
 *
 * 只在主持人端用。玩家窗口没有网关，也不该有——发给别人的发布包里根本没有这层。
 * 任何失败都返回 error 而不是抛出：猜动作只是锦上添花，猜不出来就让见证者自己点。
 * 所以这里不重试、不纠缠，一次不成就算了。
 */
export async function requestTalkIntent(
  text: string,
  settings: AdvisorSettings,
  apiKey = '',
  signal?: AbortSignal,
  /** 换掉 fetch 用。测试里传一个假的，就不必去动全局对象。 */
  fetchImpl: typeof fetch = fetch,
): Promise<{ action: string | null } | { error: string }> {
  if (!intentEnabled()) return { error: '意图匹配已关闭' };
  if (!text.trim() || text.length > 1000) return { error: '原话为空或太长' };
  try {
    const boot = await fetchImpl('/__ai-session', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!boot.ok) return { error: '没有本机 AI 网关' };
    const { token } = await boot.json();
    if (typeof token !== 'string' || !token) return { error: '网关会话无效' };
    const res = await fetchImpl('/__ai-intent', { method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json', 'X-AI-Token': token },
      body: JSON.stringify({ ...settings, text, apiKey }),
    });
    const data = await res.json();
    if (!res.ok) return { error: typeof data.error === 'string' ? data.error : '网关请求失败' };
    const action = data.action === null ? null : typeof data.action === 'string' ? data.action : undefined;
    if (action === undefined) return { error: '网关没给出 action' };
    // 只认白卡那 10 个；模型编了个不存在的名字就当没猜出来
    if (action !== null && !TALK_ACTION_NAMES.has(action)) return { action: null };
    return { action };
  } catch (e) {
    return { error: e instanceof Error ? e.message : '连不上网关' };
  }
}

/** 白卡交流动作的名字，用来挡掉模型编造的名字。 */
const TALK_ACTION_NAMES = new Set([
  '【攀谈】', '【私聊】', '【喊话】', '【示意】', '【倾听】',
  '【对线】', '【求助】', '【微笑】', '【拥抱】', '【亲吻】',
]);
