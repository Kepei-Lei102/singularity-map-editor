import { useEffect, useMemo, useRef, useState } from 'react';
import { canEditMap, setUI, toast, useUI, useWorld } from '../core/store';
import {
  deletePrefab, refreshPrefabFromObject, renamePrefab, savePrefabFromObject, setMediaCategory, setPrefabCategory,
} from '../runtime/actions';
import { applyIndexReply, buildIndexContext, collectCategories, parseIndexReply, requestIndexAI } from '../runtime/indexAI';
import { loadAdvisorSettings, saveAdvisorSettings, type AdvisorSettings } from '../runtime/sessionAI';
import { useBlobUrl } from '../runtime/media';
import type { ObjectPrefab } from '../core/types';
import { Row, Section } from './fields';

/** 左栏「素材索引」：成型的物件（拖到地图上）+ 贴图归类 + 交给 AI 分类。 */

function Thumb({ mediaId, icon, color }: { mediaId?: string; icon?: string; color?: string }) {
  const url = useBlobUrl(mediaId);
  if (url) return <img className="pf-thumb" src={url} alt="" draggable={false} />;
  return <span className="pf-thumb pf-thumb-empty" style={{ borderColor: color ?? undefined }}>{icon || '□'}</span>;
}

function depthOf(path: string) { return path.split('/').length; }

function PrefabTile({ p, armed, onPick, onEdit }: {
  p: ObjectPrefab; armed: boolean; onPick: () => void; onEdit: () => void;
}) {
  return (
    <div className={`pf-tile ${armed ? 'on' : ''}`}>
      <button className="pf-main" draggable
        title={`拖到地图上，或点一下再点地图：${p.name} · ${p.w}×${p.h}${p.artHeight ? ` · 立面 ${p.artHeight} 格` : ''}`}
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-ts-prefab', p.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={onPick}>
        <Thumb mediaId={p.texture?.mediaId} icon={p.icon} color={p.color} />
        <span className="pf-name">{p.name}</span>
        <span className="pf-meta">{p.w}×{p.h}{p.category ? ` · ${p.category}` : ''}</span>
      </button>
      <button className="pf-edit-btn" title="改名字 / 分类 / 删除" onClick={onEdit}>⋯</button>
    </div>
  );
}

export function PrefabPanel() {
  const w = useWorld();
  const ui = useUI();
  const edit = canEditMap(ui);
  const [tab, setTab] = useState<'object' | 'media'>('object');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftCat, setDraftCat] = useState('');
  const [mediaSel, setMediaSel] = useState<string | null>(null);
  const [mediaCat, setMediaCat] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [reply, setReply] = useState('');
  const [aiNote, setAiNote] = useState('');
  const [aiSettings, setAiSettings] = useState<AdvisorSettings>(() => loadAdvisorSettings());
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState('');
  const aiKey = useRef<HTMLInputElement>(null);
  const aiAbort = useRef<AbortController | null>(null);

  useEffect(() => () => { aiAbort.current?.abort(); }, []);

  const prefabs = w.prefabs ?? [];
  const cats = useMemo(() => collectCategories(w), [w]);
  const images = useMemo(() => w.media.filter((m) => m.mime.startsWith('image/')), [w]);

  const objects = useMemo(() => prefabs.filter((p) => {
    if (cat && !(p.category ?? '').startsWith(cat)) return false;
    const needle = q.trim().toLowerCase();
    return !needle || p.name.toLowerCase().includes(needle) || (p.category ?? '').toLowerCase().includes(needle);
  }), [prefabs, cat, q]);
  const mediaList = useMemo(() => images.filter((m) => {
    if (cat && !(m.category ?? '').startsWith(cat)) return false;
    const needle = q.trim().toLowerCase();
    return !needle || m.name.toLowerCase().includes(needle) || (m.category ?? '').toLowerCase().includes(needle);
  }), [images, cat, q]);

  // 上千件时不全画：只渲染前 240 个，搜索/分类缩小范围。DOM 再多大就会卡滚动。
  const CAP = 240;
  const shownObjects = objects.slice(0, CAP);
  const shownMedia = mediaList.slice(0, CAP);

  const countOf = (prefix: string) => tab === 'object'
    ? prefabs.filter((p) => (p.category ?? '').startsWith(prefix)).length
    : images.filter((m) => (m.category ?? '').startsWith(prefix)).length;

  const armedId = ui.pendingPrefab ?? null;
  const armed = prefabs.find((p) => p.id === armedId);
  const selected = ui.selection?.type === 'object' ? ui.selection : null;
  const editingPrefab = prefabs.find((p) => p.id === editing) ?? null;
  const mediaEditing = images.find((m) => m.id === mediaSel) ?? null;

  useEffect(() => {
    if (mediaEditing) setMediaCat(mediaEditing.category ?? '');
  }, [mediaEditing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function beginEdit(p: ObjectPrefab) {
    setEditing(p.id); setDraftName(p.name); setDraftCat(p.category ?? '');
  }

  function saveEdit() {
    if (!editingPrefab) return;
    renamePrefab(editingPrefab.id, draftName);
    setPrefabCategory(editingPrefab.id, draftCat);
    setEditing(null);
    toast('已保存');
  }

  function saveCurrentObject() {
    if (!selected) { toast('先在地图上选中一件物件'); return; }
    const id = savePrefabFromObject(selected.mapId, selected.id, { category: cat || undefined });
    if (id) toast('已存进物件库');
  }

  function copyContext() {
    navigator.clipboard?.writeText(buildIndexContext(w)).then(
      () => setAiNote('清单已复制。交给 AI 后，把它回的分类 JSON 贴到下面。'),
      () => setAiNote('浏览器没让复制，手动全选上面的文本框复制也一样。'),
    );
  }

  function applyParsed(text: string, source: string) {
    const parsed = parseIndexReply(text);
    if ('error' in parsed) { setAiNote(`${source}：${parsed.error}`); return; }
    const r = applyIndexReply(parsed);
    setAiNote(`${source}：应用了 ${r.media} 张贴图、${r.prefabs} 件元件${r.unknown.length ? `；有 ${r.unknown.length} 个 id 没对上：${r.unknown.slice(0, 3).join('、')}${r.unknown.length > 3 ? '…' : ''}` : ''}。`);
  }

  function applyReply() {
    applyParsed(reply, '贴回的 JSON');
    setReply('');
  }

  function changeAISettings(patch: Partial<AdvisorSettings>) {
    const next = { ...aiSettings, ...patch };
    setAiSettings(next);
    saveAdvisorSettings(next);
  }

  async function classifyDirect() {
    if (aiBusy) return;
    const controller = new AbortController();
    aiAbort.current = controller;
    setAiBusy(true); setAiErr(''); setAiNote('');
    const key = aiKey.current?.value ?? '';
    if (aiKey.current) aiKey.current.value = '';
    try {
      const text = await requestIndexAI(aiSettings, buildIndexContext(w), key, controller.signal);
      applyParsed(text, '本场 AI');
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : 'AI 分类失败');
    } finally {
      setAiBusy(false);
      aiAbort.current = null;
    }
  }

  return (
    <Section title="素材索引" extra={
      <button className="small" onClick={() => { setAiOpen(true); setAiNote(''); setReply(''); }} title="把清单交给 AI，把它回的分类 JSON 贴回来">
        AI 分类
      </button>
    }>
      <div className="pf-tabs">
        <button className={tab === 'object' ? 'on' : ''} onClick={() => { setTab('object'); setMediaSel(null); }}>物件</button>
        <button className={tab === 'media' ? 'on' : ''} onClick={() => { setTab('media'); setEditing(null); }}>贴图</button>
      </div>

      <div className="pf-head">
        <input className="pf-search" value={q} placeholder="搜名字 / 分类" onChange={(e) => setQ(e.target.value)} />
        {edit && tab === 'object' && (
          <button className="small" disabled={!selected} title={selected ? '把当前选中的物件存成元件' : '先在地图上选中一件物件'}
            onClick={saveCurrentObject}>＋ 存当前物件</button>
        )}
      </div>

      <div className="pf-cats">
        <button className={`pf-cat ${cat === '' ? 'on' : ''}`} onClick={() => setCat('')}>
          全部 <span className="pf-count">{tab === 'object' ? prefabs.length : images.length}</span>
        </button>
        {cats.map((c) => (
          <button key={c} className={`pf-cat ${cat === c ? 'on' : ''}`} style={{ paddingLeft: 8 + depthOf(c) * 11 }}
            onClick={() => setCat(cat === c ? '' : c)} title={c}>
            {c.split('/')[c.split('/').length - 1]} <span className="pf-count">{countOf(c)}</span>
          </button>
        ))}
        {cats.length === 0 && <div className="hint">还没分类。在物件上点 ⋯ 填一个，试试 `家具/卧室` 这种路径。</div>}
      </div>

      {armed && <div className="pf-armed">正在放置「{armed.name}」{armed.w}×{armed.h}：点地图放一件，Esc 退出。</div>}

      {tab === 'object' ? (
        <>
          <div className="pf-grid">
            {shownObjects.map((p) => (
              <PrefabTile key={p.id} p={p} armed={p.id === armedId}
                onPick={() => { setEditing(null); setUI({ pendingPrefab: armedId === p.id ? null : p.id, tool: 'select' }); }}
                onEdit={() => beginEdit(p)} />
            ))}
          </div>
          {objects.length === 0 && (
            <div className="hint">{prefabs.length ? '这个分类下没有物件。' : '摆好一件家具，选中它，再点「＋ 存当前物件」。以后就能从这里拖出来。'}</div>
          )}
          {objects.length > CAP && <div className="hint">只画前 {CAP} 件（共 {objects.length} 件）：用搜索或上面的分类缩小范围。</div>}
          {editingPrefab && (
            <div className="pf-editor">
              <div className="pf-editor-title">{editingPrefab.icon} {editingPrefab.name} <span className="muted">{editingPrefab.w}×{editingPrefab.h}</span></div>
              <Row label="名字"><input value={draftName} onChange={(e) => setDraftName(e.target.value)} /></Row>
              <Row label="分类"><input list="pf-cat-list" value={draftCat} placeholder="家具/卧室/床"
                onChange={(e) => setDraftCat(e.target.value)} /></Row>
              <div className="inline">
                <button className="small" onClick={saveEdit}>保存</button>
                <button className="small" disabled={!selected}
                  title={selected ? '用地图上选中的这件，覆盖元件的外观和尺寸' : '先在地图上选中一件物件'}
                  onClick={() => { if (selected && refreshPrefabFromObject(editingPrefab.id, selected.mapId, selected.id)) toast('外观已按当前物件更新（已放下的不会变）'); }}>用选中物件刷新</button>
                <button className="danger small" onClick={() => { deletePrefab(editingPrefab.id); setEditing(null); }}>删除</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="pf-grid">
            {shownMedia.map((m) => (
              <button key={m.id} className={`pf-tile pf-media-tile ${m.id === mediaSel ? 'on' : ''}`}
                title={`${m.name}${m.w && m.h ? ` · ${m.w}×${m.h}` : ''}${m.category ? ` · ${m.category}` : ' · 未分类'}`}
                onClick={() => setMediaSel(m.id)}>
                <Thumb mediaId={m.id} />
                <span className="pf-name">{m.name}</span>
                <span className="pf-meta">{m.w && m.h ? `${m.w}×${m.h}` : ''}{m.category ? ` · ${m.category}` : ''}</span>
              </button>
            ))}
          </div>
          {mediaList.length === 0 && <div className="hint">{images.length ? '这个分类下没有贴图。' : '媒体库还没有图片；先在「媒体库」上传。'}</div>}
          {mediaList.length > CAP && <div className="hint">只画前 {CAP} 张（共 {mediaList.length} 张）：用搜索或上面的分类缩小范围。</div>}
          {mediaEditing && (
            <div className="pf-editor">
              <div className="pf-editor-title">{mediaEditing.name} <span className="muted">{mediaEditing.w && mediaEditing.h ? `${mediaEditing.w}×${mediaEditing.h}` : ''}</span></div>
              <Row label="分类"><input list="pf-cat-list" value={mediaCat} placeholder="墙面/墙皮"
                onChange={(e) => setMediaCat(e.target.value)} /></Row>
              <div className="inline">
                <button className="small" onClick={() => { setMediaCategory(mediaEditing.id, mediaCat); toast('已归类'); }}>保存</button>
                <button className="small" onClick={() => { setMediaCategory(mediaEditing.id, null); setMediaCat(''); toast('已移到未分类'); }}>清空分类</button>
              </div>
            </div>
          )}
        </>
      )}

      <datalist id="pf-cat-list">{cats.map((c) => <option key={c} value={c} />)}</datalist>

      {aiOpen && (
        <div className="modal-back" onClick={() => setAiOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="pf-ai-title">素材索引 · 让 AI 分类</div>
            <div className="hint">两种办法：用本场 AI 直接分（要用主持人启动器打开），或者把清单复制给任意 AI、把 JSON 贴回来。单文件版没有本机网关，只能用后者。</div>
            <div className="pf-ai-sub">① 直接用本场 AI</div>
            <div className="inline">
              <select style={{ flex: '0 0 150px' }} value={aiSettings.protocol} onChange={(e) => changeAISettings({ protocol: e.target.value as AdvisorSettings['protocol'] })}>
                <option value="responses">Responses</option>
                <option value="chat-completions">Chat Completions</option>
              </select>
              <input style={{ flex: '1 1 160px', minWidth: 0 }} value={aiSettings.model} spellCheck={false}
                onChange={(e) => changeAISettings({ model: e.target.value })} placeholder="模型（如 gpt-4.1-mini）" />
            </div>
            <input style={{ width: '100%', boxSizing: 'border-box', marginTop: 6 }} value={aiSettings.baseURL} spellCheck={false}
              onChange={(e) => changeAISettings({ baseURL: e.target.value })} placeholder="Base URL：https://api.openai.com/v1" />
            <input ref={aiKey} type="password" autoComplete="off" placeholder="API Key（只用于这次请求；留空用启动器的 OPENAI_API_KEY）"
              style={{ width: '100%', boxSizing: 'border-box', marginTop: 6 }} />
            <div className="inline" style={{ marginTop: 6 }}>
              <button className="small" onClick={classifyDirect} disabled={aiBusy}>{aiBusy ? '正在分类…' : '让 AI 分类'}</button>
              {aiErr && <span className="hint" style={{ color: '#c66' }}>{aiErr}</span>}
            </div>
            <div className="pf-ai-sub">② 或者复制清单，贴回 JSON</div>
            <textarea className="pf-ai-context" readOnly value={buildIndexContext(w)} onFocus={(e) => e.target.select()} />
            <div className="inline">
              <button className="small" onClick={copyContext}>复制清单</button>
              <button className="small" onClick={() => setAiOpen(false)}>关闭</button>
            </div>
            <textarea className="pf-ai-reply" value={reply} onChange={(e) => setReply(e.target.value)}
              placeholder={'把 AI 回的 JSON 贴在这里，例如：\n{ "media": { "art-brick": "地面/砖" }, "prefabs": { "pf-bed": "家具/卧室/床" } }'} />
            <div className="inline">
              <button className="small" onClick={applyReply} disabled={!reply.trim()}>应用分类</button>
            </div>
            {aiNote && <div className="hint">{aiNote}</div>}
          </div>
        </div>
      )}
    </Section>
  );
}
