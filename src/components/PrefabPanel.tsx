import { useEffect, useMemo, useRef, useState } from 'react';
import { canEditMap, getUI, setUI, toast, useUI, useWorld } from '../core/store';
import {
  copyGlobalPrefabToProject, copyPrefabToGlobal, deletePrefab, exportGlobalLibrary, importGlobalLibrary, refreshGlobalFromObject, refreshPrefabFromObject,
  renamePrefab, saveObjectToGlobal, savePrefabFromObject, setMediaCategory, setPrefabCategory,
} from '../runtime/actions';
import { applyGlobalAssignments, removeGlobalPrefab, setGlobalMediaCategory, updateGlobalPrefab, usePrefabCatalog } from '../runtime/prefabLib';
import { assignImportRole, commitImport, draftPaths, makeThumbnail, parseImportFiles, ROLE_LABEL, type ImportDraft, type ImportFile, type ImportRole } from '../runtime/prefabImport';
import { inspectLibraryZip, type LibraryInfo } from '../runtime/prefabFile';
import { applyIndexReply, buildIndexContext, buildIndexContextFor, collectCategories, collectCategoriesOf, mergeDraftSuggestion, parseIndexReply, requestDraftClassify, requestIndexAI, type DraftGuessItem } from '../runtime/indexAI';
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

function PrefabTile({ p, armed, global, onPick, onEdit }: {
  p: ObjectPrefab; armed: boolean; global?: boolean; onPick: () => void; onEdit: () => void;
}) {
  return (
    <div className={`pf-tile ${armed ? 'on' : ''}`}>
      <button className="pf-main" draggable
        title={`拖到地图上，或点一下再点地图：${p.name} · ${p.w}×${p.h}${p.artHeight ? ` · 立面 ${p.artHeight} 格` : ''}`}
        onDragStart={(e) => {
          e.dataTransfer.setData(global ? 'application/x-ts-prefab-global' : 'application/x-ts-prefab', p.id);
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
  const [scope, setScope] = useState<'project' | 'global'>('project');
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
  const [impOpen, setImpOpen] = useState(false);
  const [drafts, setDrafts] = useState<ImportDraft[]>([]);
  const [impTarget, setImpTarget] = useState<'project' | 'global'>('project');
  const [impW, setImpW] = useState(1);
  const [impH, setImpH] = useState(1);
  const [impHeight, setImpHeight] = useState(1);
  const [impBusy, setImpBusy] = useState(false);
  const [impNote, setImpNote] = useState('');
  const [impSkipped, setImpSkipped] = useState<Set<string>>(new Set());
  const [libBusy, setLibBusy] = useState(false);
  const [libNote, setLibNote] = useState('');
  const [libFile, setLibFile] = useState<{ file: File; info: LibraryInfo } | null>(null);
  const [libConfirmOverwrite, setLibConfirmOverwrite] = useState(false);
  const [impAiKey, setImpAiKey] = useState('');
  const [impAiBusy, setImpAiBusy] = useState(false);
  const impAiAbort = useRef<AbortController | null>(null);
  const libInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const aiKey = useRef<HTMLInputElement>(null);
  const aiAbort = useRef<AbortController | null>(null);

  useEffect(() => () => { aiAbort.current?.abort(); impAiAbort.current?.abort(); }, []);
  useEffect(() => { folderInput.current?.setAttribute('webkitdirectory', ''); }, [impOpen]);

  const global = usePrefabCatalog();
  const prefabs = scope === 'project' ? (w.prefabs ?? []) : global.prefabs;
  const images = useMemo(() => (scope === 'project' ? w.media : global.media).filter((m) => m.mime.startsWith('image/')), [scope, w, global]);
  const cats = useMemo(() => scope === 'project'
    ? collectCategories(w)
    : collectCategoriesOf(global.media, global.prefabs), [scope, w, global]);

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

  const armedId = scope === 'project' ? (ui.pendingPrefab ?? null) : (ui.pendingGlobalPrefab ?? null);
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
    if (scope === 'project') {
      renamePrefab(editingPrefab.id, draftName);
      setPrefabCategory(editingPrefab.id, draftCat);
    } else {
      updateGlobalPrefab(editingPrefab.id, { name: draftName, category: draftCat });
    }
    setEditing(null);
    toast('已保存');
  }

  function saveCurrentObject() {
    if (!selected) { toast('先在地图上选中一件物件'); return; }
    const id = scope === 'project'
      ? savePrefabFromObject(selected.mapId, selected.id, { category: cat || undefined })
      : saveObjectToGlobal(selected.mapId, selected.id, { category: cat || undefined });
    if (id) toast(scope === 'project' ? '已存进物件库' : '已存进全局库');
  }

  const indexContext = scope === 'project' ? buildIndexContext(w) : buildIndexContextFor(global.media, global.prefabs);

  function copyContext() {
    navigator.clipboard?.writeText(indexContext).then(
      () => setAiNote('清单已复制。交给 AI 后，把它回的分类 JSON 贴到下面。'),
      () => setAiNote('浏览器没让复制，手动全选上面的文本框复制也一样。'),
    );
  }

  function applyParsed(text: string, source: string) {
    const parsed = parseIndexReply(text);
    if ('error' in parsed) { setAiNote(`${source}：${parsed.error}`); return; }
    const r = scope === 'project' ? applyIndexReply(parsed) : applyGlobalAssignments(parsed);
    setAiNote(`${source}：应用了 ${r.media} 张贴图、${r.prefabs} 件元件${r.unknown.length ? `；有 ${r.unknown.length} 个 id 没对上：${r.unknown.slice(0, 3).join('、')}${r.unknown.length > 3 ? '…' : ''}` : ''}。`);
  }

  function applyReply() {
    applyParsed(reply, '贴回的 JSON');
    setReply('');
  }

  function openImporter() {
    setImpOpen(true); setDrafts([]); setImpNote(''); setImpSkipped(new Set());
    setImpTarget(scope === 'project' && !edit ? 'global' : scope); setImpW(1); setImpH(1); setImpHeight(1);
  }

  function useFiles(files: ImportFile[], stripRoot: boolean): string | undefined {
    const LIMIT = 400;
    if (files.length > LIMIT) { const err = `一次最多 ${LIMIT} 张，这次有 ${files.length} 张；先挑一个更小的文件夹。`; setImpNote(err); return err; }
    if (!files.length) { const err = '这个文件夹/zip 里没有图片。'; setImpNote(err); return err; }
    setDrafts(parseImportFiles(files, { stripRoot }));
    setImpNote('');
    return undefined;
  }

  function pickFolder(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    useFiles(list.map((f) => ({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, file: f })), true);
  }

  async function readZipImages(file: File): Promise<ImportFile[]> {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(file);
    const entries = Object.values(zip.files).filter((x) => !x.dir && /\.(png|jpe?g|webp|gif|avif)$/i.test(x.name) && !x.name.includes('__MACOSX'));
    const files: ImportFile[] = [];
    for (const entry of entries.slice(0, 401)) files.push({ path: entry.name, file: await entry.async('blob') });
    return files;
  }

  async function pickZip(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImpBusy(true); setImpNote('正在读 zip…');
    try { useFiles(await readZipImages(file), false); }
    catch (err) { setImpNote(`zip 读不了：${err instanceof Error ? err.message : '格式不对'}`); }
    finally { setImpBusy(false); }
  }

  /** 全局库的「导入库」：先看有没有 library.json。没有就转成散图批量导入。 */
  async function pickLibrary(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLibBusy(true); setLibNote('正在看是不是库文件…');
    try {
      const info = await inspectLibraryZip(file);
      if (!info) {
        // 没有 library.json：这是普通图片 zip，走批量导入，不再要求作者手动拆。
        const files = await readZipImages(file);
        const err = useFiles(files, false);
        if (err) { setLibNote(err); return; }
        setImpOpen(true); setImpTarget('global'); setImpW(1); setImpH(1); setImpHeight(1);
        setImpSkipped(new Set());
        setImpNote('这个 zip 里没有 library.json：已按散图批量导入，AI 会先读文件夹和命名再补分类。');
        setLibNote('');
        return;
      }
      setLibFile({ file, info });
      setLibConfirmOverwrite(false);
      setLibNote('');
    } catch (err) {
      setLibNote(`读不了这个文件：${err instanceof Error ? err.message : '格式不对'}`);
    } finally {
      setLibBusy(false);
    }
  }

  async function runLibraryImport(mode: 'merge' | 'overwrite') {
    if (!libFile) return;
    setLibBusy(true);
    setLibNote(mode === 'overwrite' ? '正在覆盖导入…' : '正在合并导入…');
    const before = global.prefabs.length;
    try {
      const r = await importGlobalLibrary(libFile.file, mode);
      const tail = `${r.dropped ? `；跳过 ${r.dropped} 件缺图的元件` : ''}${r.missing.length ? `；缺 ${r.missing.length} 张图（${r.missing.slice(0, 3).join('、')}）` : ''}`;
      setLibNote(mode === 'overwrite'
        ? `覆盖导入：${r.prefabs} 件、${r.media} 张图；原有 ${before} 件已清空${tail}。`
        : `合并导入：${r.prefabs} 件、${r.media} 张图${tail}。同 id 的按文件里的覆盖。`);
      setLibFile(null); setLibConfirmOverwrite(false);
      if (mode === 'overwrite') { setEditing(null); setUI({ pendingGlobalPrefab: null }); }
      toast(mode === 'overwrite' ? '已覆盖全局库' : '已合并到全局库');
    } catch (err) {
      setLibNote(`${mode === 'overwrite' ? '覆盖' : '合并'}导入失败：${err instanceof Error ? err.message : '文件不对'}`);
    } finally {
      setLibBusy(false);
    }
  }

  function patchDraft(key: string, patch: Partial<ImportDraft>) {
    setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  }

  function setDraftRole(key: string, file: ImportFile, role: ImportRole | null) {
    setDrafts((list) => list.map((d) => (d.key === key ? assignImportRole(d, file, role) : d)));
  }

  async function runImport() {
    if (impTarget === 'project' && !canEditMap(getUI())) { setImpNote('当前是只读状态，不能改本工程；可以导入到全局库。'); return; }
    const selected = drafts.filter((d) => !impSkipped.has(d.key));
    if (!selected.length) { setImpNote('没有勾选要导入的物件。'); return; }
    setImpBusy(true); setImpNote('正在导入…');
    const r = await commitImport(selected, { w: impW, h: impH, height: impHeight }, impTarget);
    setImpBusy(false);
    setImpNote(`导入了 ${r.prefabs} 件物件、${r.media} 张图${r.skipped.length ? `；跳过 ${r.skipped.length} 件：${r.skipped.slice(0, 3).join('、')}${r.skipped.length > 3 ? '…' : ''}` : ''}${r.errors.length ? `；出错：${r.errors.slice(0, 2).join('；')}` : ''}。`);
    if (r.prefabs) toast(impTarget === 'global' ? '已导入全局库' : '已导入本工程');
  }

  async function exportLib() {
    setLibBusy(true); setLibNote('正在打包库…');
    try {
      const r = await exportGlobalLibrary();
      setLibNote(`已导出 ${r.prefabs} 件、${r.media} 张图（${Math.round(r.bytes / 1024)} KB）${r.missing ? `；缺 ${r.missing} 张图，跳过 ${r.dropped} 件坏元件` : ''}。`);
      toast('素材库已导出');
    } catch (e) {
      setLibNote(`导出失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setLibBusy(false);
    }
  }

  async function aiOrganizeAll() {
    const candidates = drafts.filter((d) => !impSkipped.has(d.key) && !!(d.top || d.front || d.shadow || d.extras.length));
    if (!candidates.length) { setImpNote('没有可看的图。'); return; }
    setImpAiBusy(true); setImpNote('正在读文件夹和命名，准备缩略图…');
    const controller = new AbortController();
    impAiAbort.current = controller;
    let done = 0, catChanged = 0, nameChanged = 0;
    try {
      // 每批 12 件：网关一次最多看 16 张，留一点余量。
      for (let start = 0; start < candidates.length; start += 12) {
        const chunk = candidates.slice(start, start + 12);
        const items: DraftGuessItem[] = [];
        const keyById = new Map<string, string>();
        for (const d of chunk) {
          const file = d.top ?? d.front ?? d.shadow ?? d.extras[0];
          if (!file) continue;
          try {
            const image = await makeThumbnail(file.file);
            const id = `d${items.length}`;
            items.push({
              id, name: d.name, category: d.category, image,
              folder: d.category || '',
              paths: draftPaths(d),
              roles: [d.top ? '顶视' : '', d.front ? '立面' : '', d.shadow ? '影子' : ''].filter(Boolean),
              hasTop: !!d.top,
            });
            keyById.set(id, d.key);
          } catch { /* 这张读不出来，跳过 */ }
        }
        if (!items.length) continue;
        setImpNote(`AI 正在整理 ${Math.min(start + chunk.length, candidates.length)}/${candidates.length} 件…`);
        const r = await requestDraftClassify(aiSettings, items, impAiKey, controller.signal, cats);
        if ('error' in r && typeof r.error === 'string') throw new Error(r.error);
        const suggestions = r as Record<string, { name?: string; category?: string }>;
        const updates = new Map<string, { name: string; category: string }>();
        for (const [id, suggestion] of Object.entries(suggestions)) {
          const key = keyById.get(id);
          const draft = key ? chunk.find((d) => d.key === key) : null;
          if (!key || !draft) continue;
          const merged = mergeDraftSuggestion(draft, suggestion);
          if (merged.changedCategory) catChanged++;
          if (merged.changedName) nameChanged++;
          updates.set(key, { name: merged.name, category: merged.category });
        }
        if (updates.size) {
          setDrafts((list) => list.map((d) => {
            const u = updates.get(d.key);
            return u ? { ...d, name: u.name, category: u.category } : d;
          }));
        }
        done += items.length;
      }
      const noTop = drafts.filter((d) => !impSkipped.has(d.key) && !d.top).length;
      setImpNote(`AI 看了 ${done} 件：${catChanged} 件补/细化分类，${nameChanged} 件改了默认名${noTop ? `；${noTop} 件缺顶视，仍需在下面指定` : ''}。确认名字/分类/尺寸后点「导入」。`);
    } catch (err) {
      if (!controller.signal.aborted) {
        setImpNote(`AI 自动整理失败：${err instanceof Error ? err.message : '未知错误'}${done ? `（已整理 ${done} 件，可继续确认）` : ''}`);
      }
    } finally {
      setImpAiBusy(false); impAiAbort.current = null; setImpAiKey('');
    }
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
      const text = await requestIndexAI(aiSettings, indexContext, key, controller.signal);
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
      <div className="pf-scope">
        <button className={`pf-scope-btn ${scope === 'project' ? 'on' : ''}`}
          onClick={() => { setScope('project'); setCat(''); setEditing(null); setUI({ pendingPrefab: null, pendingGlobalPrefab: null }); }}>
          本工程 <span className="pf-count">{w.prefabs?.length ?? 0}</span>
        </button>
        <button className={`pf-scope-btn ${scope === 'global' ? 'on' : ''}`}
          onClick={() => { setScope('global'); setCat(''); setEditing(null); setUI({ pendingPrefab: null, pendingGlobalPrefab: null }); }}>
          全局库 <span className="pf-count">{global.prefabs.length}</span>
        </button>
      </div>
      <div className="pf-lib-row">
        {scope === 'global' && (
          <>
            <button className="small" disabled={libBusy || (!global.prefabs.length && !global.media.length)} onClick={exportLib} title="把全局库打成 .tslib.zip，给另一台机器导入">导出库</button>
            <button className="small" disabled={libBusy} onClick={() => libInput.current?.click()} title="导入另一台机器的素材库；没有 library.json 的普通 zip 会转到批量导入">导入库…</button>
            <input ref={libInput} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={pickLibrary} />
          </>
        )}
        {(edit || scope === 'global') && tab === 'object' && (
          <button className="small" onClick={openImporter} title="从一个文件夹或 zip 批量导入散图：名字-顶视 / -立面 / -影子">批量导入图片</button>
        )}
        <span className="pf-lib-note">{libNote}</span>
      </div>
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
              <PrefabTile key={p.id} p={p} armed={p.id === armedId} global={scope === 'global'}
                onPick={() => {
                  setEditing(null);
                  const next = armedId === p.id ? null : p.id;
                  if (scope === 'project') setUI({ pendingPrefab: next, pendingGlobalPrefab: null, tool: 'select' });
                  else setUI({ pendingGlobalPrefab: next, pendingPrefab: null, tool: 'select' });
                }}
                onEdit={() => beginEdit(p)} />
            ))}
          </div>
          {objects.length === 0 && (
            <div className="hint">{prefabs.length ? '这个分类下没有物件。' : scope === 'global'
              ? '全局库还是空的：把本工程里的元件「存到全局」，或者批量导入。'
              : '摆好一件家具，选中它，再点「＋ 存当前物件」。以后就能从这里拖出来。'}</div>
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
                  onClick={() => {
                    if (!selected) return;
                    const ok = scope === 'project'
                      ? refreshPrefabFromObject(editingPrefab.id, selected.mapId, selected.id)
                      : refreshGlobalFromObject(editingPrefab.id, selected.mapId, selected.id);
                    if (ok) toast('外观已按当前物件更新（已放下的不会变）');
                  }}>用选中物件刷新</button>
                {scope === 'project' ? (
                  <button className="small" onClick={() => { if (copyPrefabToGlobal(editingPrefab.id)) toast('已复制到全局库'); }}>存到全局</button>
                ) : (
                  <button className="small" onClick={() => { if (copyGlobalPrefabToProject(editingPrefab.id)) toast('已复制到本工程'); }}>存到本工程</button>
                )}
                <button className="danger small" onClick={() => {
                  if (scope === 'project') deletePrefab(editingPrefab.id); else removeGlobalPrefab(editingPrefab.id);
                  setEditing(null);
                }}>删除</button>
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
          {mediaList.length === 0 && <div className="hint">{images.length ? '这个分类下没有贴图。' : scope === 'global'
            ? '全局库还没有贴图；导入元件时图片会一起带进来。'
            : '媒体库还没有图片；先在「媒体库」上传。'}</div>}
          {mediaList.length > CAP && <div className="hint">只画前 {CAP} 张（共 {mediaList.length} 张）：用搜索或上面的分类缩小范围。</div>}
          {mediaEditing && (
            <div className="pf-editor">
              <div className="pf-editor-title">{mediaEditing.name} <span className="muted">{mediaEditing.w && mediaEditing.h ? `${mediaEditing.w}×${mediaEditing.h}` : ''}</span></div>
              <Row label="分类"><input list="pf-cat-list" value={mediaCat} placeholder="墙面/墙皮"
                onChange={(e) => setMediaCat(e.target.value)} /></Row>
              <div className="inline">
                <button className="small" onClick={() => {
                  if (scope === 'project') setMediaCategory(mediaEditing.id, mediaCat); else setGlobalMediaCategory(mediaEditing.id, mediaCat);
                  toast('已归类');
                }}>保存</button>
                <button className="small" onClick={() => {
                  if (scope === 'project') setMediaCategory(mediaEditing.id, null); else setGlobalMediaCategory(mediaEditing.id, null);
                  setMediaCat(''); toast('已移到未分类');
                }}>清空分类</button>
              </div>
            </div>
          )}
        </>
      )}

      <datalist id="pf-cat-list">{cats.map((c) => <option key={c} value={c} />)}</datalist>

      {aiOpen && (
        <div className="modal-back" onClick={() => setAiOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="pf-ai-title">素材索引 · 让 AI 分类（{scope === 'project' ? '本工程' : '全局库'}）</div>
            <div className="hint">两种办法：用本场 AI 直接分（从「启动线上带团」打开的本机地址进），或者把清单复制给任意 AI、把 JSON 贴回来。单文件版没有本机网关，只能用后者。</div>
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
            <textarea className="pf-ai-context" readOnly value={indexContext} onFocus={(e) => e.target.select()} />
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

      {libFile && (
        <div className="modal-back" onClick={() => { if (!libBusy) { setLibFile(null); setLibConfirmOverwrite(false); } }}>
          <div className="modal pf-lib-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pf-ai-title">导入库文件</div>
            <div className="hint">「{libFile.file.name}」：{libFile.info.prefabs} 件元件、{libFile.info.media} 张图。</div>
            {!libConfirmOverwrite ? (
              <>
                <div className="hint">合并导入：保留现在的库，同 id 的按文件覆盖。覆盖导入：清空现在这个全局库，只留文件里的东西。</div>
                <div className="inline">
                  <button className="small" disabled={libBusy} onClick={() => runLibraryImport('merge')}>合并导入</button>
                  <button className="danger small" disabled={libBusy} onClick={() => setLibConfirmOverwrite(true)}>覆盖导入</button>
                  <button className="small" disabled={libBusy} onClick={() => { setLibFile(null); setLibConfirmOverwrite(false); }}>取消</button>
                </div>
              </>
            ) : (
              <>
                <div className="hint" style={{ color: '#c66' }}>覆盖会先清空当前全局库（{global.prefabs.length} 件、{global.media.length} 张图）。文件会先完整读一遍，读失败不会动旧的。</div>
                <div className="inline">
                  <button className="danger small" disabled={libBusy} onClick={() => runLibraryImport('overwrite')}>确认覆盖导入</button>
                  <button className="small" disabled={libBusy} onClick={() => setLibConfirmOverwrite(false)}>返回</button>
                </div>
              </>
            )}
            {libNote && <div className="hint">{libNote}</div>}
          </div>
        </div>
      )}

      {impOpen && (
        <div className="modal-back" onClick={() => { if (!impBusy) setImpOpen(false); }}>
          <div className="modal pf-import-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pf-ai-title">批量导入物件</div>
            <div className="hint">
              命名约定：<code>家具/卧室/床-顶视.png</code>、<code>床-立面.png</code>、<code>床-影子.png</code>。
              文件夹名就是分类；只有一张又没标用途的默认当顶视，多张都没标的会在下面问。
            </div>
            <div className="inline">
              <button className="small" disabled={impBusy} onClick={() => folderInput.current?.click()}>选文件夹</button>
              <button className="small" disabled={impBusy} onClick={() => zipInput.current?.click()}>选 zip</button>
              <span className="hint">{drafts.length ? `${drafts.length} 件` : '还没选'}</span>
            </div>
            <input ref={folderInput} type="file" multiple style={{ display: 'none' }} onChange={pickFolder} />
            <input ref={zipInput} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={pickZip} />
            <div className="inline">
              <label>脚印 <input type="number" min={1} max={200} value={impW} style={{ width: 54 }}
                onChange={(e) => setImpW(Math.max(1, Math.round(Number(e.target.value) || 1)))} /> × <input type="number" min={1} max={200} value={impH} style={{ width: 54 }}
                onChange={(e) => setImpH(Math.max(1, Math.round(Number(e.target.value) || 1)))} /></label>
              <label>高度 m <input type="number" min={0} step={0.1} value={impHeight} style={{ width: 64 }}
                onChange={(e) => setImpHeight(Math.max(0, Number(e.target.value) || 0))} /></label>
            </div>
            <div className="inline">
              <input type="password" style={{ flex: 1 }} placeholder="API Key（AI 自动整理用；只用于这次请求）"
                value={impAiKey} onChange={(e) => setImpAiKey(e.target.value)} autoComplete="off" />
              <button className="small" disabled={impAiBusy || !drafts.some((d) => d.top || d.front || d.shadow || d.extras.length)} onClick={aiOrganizeAll}>{impAiBusy ? '正在整理…' : 'AI 自动整理'}</button>
            </div>
            <div className="hint">AI 先读文件夹和 <code>-顶视 / -立面 / -影子</code> 命名，再整批补分类和名字；整批分多次请求，每批 12 件；只发 160px 缩略图。整理完你确认名字/分类/尺寸，再点导入。</div>
            {drafts.length > 0 && (
              <div className="pf-import-list">
                {drafts.slice(0, 120).map((d) => {
                  const skipped = impSkipped.has(d.key);
                  return (
                    <div className={`pf-import-row ${skipped ? 'off' : ''}`} key={d.key}>
                      <input type="checkbox" checked={!skipped} title="不勾就不导入这件"
                        onChange={(e) => setImpSkipped((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.delete(d.key); else next.add(d.key);
                          return next;
                        })} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="inline">
                          <input className="pf-import-name" value={d.name} onChange={(e) => patchDraft(d.key, { name: e.target.value })} />
                          <input list="pf-cat-list" className="pf-import-cat" value={d.category} placeholder="分类"
                            onChange={(e) => patchDraft(d.key, { category: e.target.value })} />
                        </div>
                        <div className="pf-roles">
                          {(['top', 'front', 'shadow'] as ImportRole[]).map((role) => (
                            <span key={role} className={`pf-role ${d[role] ? 'on' : ''}`}>{d[role] ? ROLE_LABEL[role] : `缺${ROLE_LABEL[role]}`}</span>
                          ))}
                        </div>
                        {!d.top && <div className="hint" style={{ color: '#c66' }}>没有顶视图：这件会跳过；或者在下面把一张图指定成顶视图。</div>}
                        {d.extras.map((f) => (
                          <div className="pf-import-extra" key={f.path}>
                            <span className="pf-import-file" title={f.path}>{f.path.split('/').pop()}</span>
                            <select defaultValue="" onChange={(e) => {
                              const role = e.target.value as ImportRole | '';
                              if (role) setDraftRole(d.key, f, role);
                            }}>
                              <option value="">这是什么？</option>
                              <option value="top">顶视图</option>
                              <option value="front">立面图</option>
                              <option value="shadow">影子图</option>
                            </select>
                            <button className="pf-edit-btn" title="不用这张"
                              onClick={() => setDrafts((list) => list.map((x) => (x.key === d.key ? { ...x, extras: x.extras.filter((y) => y.path !== f.path) } : x)))}>×</button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {drafts.length > 120 && <div className="hint">只画前 120 件（共 {drafts.length} 件），导入仍会带上其余已识别的。</div>}
            {impNote && <div className="hint">{impNote}</div>}
            <div className="inline">
              <label>导入到 <select value={impTarget} onChange={(e) => setImpTarget(e.target.value as 'project' | 'global')}>
                <option value="project" disabled={!edit}>本工程{edit ? '' : '（只读时不可）'}</option>
                <option value="global">全局库（跨工程）</option>
              </select></label>
              <button className="small" disabled={impBusy || !drafts.length} onClick={runImport}>{impBusy ? '正在…' : '导入'}</button>
              <button className="small" disabled={impBusy} onClick={() => setImpOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}
