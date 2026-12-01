import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CS } from '../core/util';
import { setUI, useWorld } from '../core/store';
import { clearObjectTexture, setMapWallSkin, setObjectArtHeight, setObjectFrontTexture, setObjectShadow, setObjectTexture, setTokenArt, setTokenWalkSettings, setTokenWalkSheet } from '../runtime/actions';
import { useBlobUrl } from '../runtime/media';
import { fitsSlot, slotProblem, type MediaSlot } from '../runtime/mediaSlot';
import { subscribeTexture, textureImage, textureRevision } from '../scene/texture';
import { drawVolumeObject, drawWallFragment, isVolume, volumeGeom } from '../scene/volume';
import { drawObject } from '../scene/render';
import { isArchitectureObject } from '../scene/architecture';
import type { ArchitectureFragment, GameMap, MapObject, MediaMeta, TextureFit, Token, WallSkin } from '../core/types';

/** 美术台：物件配外观（顶视图 + 立面图 + 立面高），整张图配墙皮。左挑、中看、右填槽。 */

const WALL_ROW = '__wall__';
const TOKEN_PREFIX = '__tok__:';
type PickSlot = 'top' | 'front' | 'wall' | 'wall-top' | 'wall-door' | 'wall-window' | 'shadow' | 'tok-down' | 'tok-up' | 'tok-side' | 'tok-walk-down' | 'tok-walk-up' | 'tok-walk-side';

/** 图片条目就是媒体库的一条（用途可能没标）。 */
type PickImage = MediaMeta;

/** 每个槽位按「用途」判断哪些图能放——和检查器、写入那层用的是同一套规则。 */
const SLOT_OF: Record<PickSlot, MediaSlot> = {
  top: 'top', front: 'front', shadow: 'shadow',
  wall: 'wall', 'wall-top': 'wall', 'wall-door': 'wall', 'wall-window': 'wall',
  'tok-down': 'token', 'tok-up': 'token', 'tok-side': 'token',
  'tok-walk-down': 'token', 'tok-walk-up': 'token', 'tok-walk-side': 'token',
};

/**
 * 图墙：能用的排前面，不能用的照样列出来，但置灰、写清原因。
 * 直接把不合用的藏掉，人会以为图丢了。
 */
function MediaGrid({ images, slot, onPick }: { images: PickImage[]; slot: MediaSlot; onPick: (id: string) => void }) {
  const ok = images.filter((m) => fitsSlot(m, slot));
  const blocked = images.filter((m) => !fitsSlot(m, slot));
  return (
    <>
      {images.length === 0 && <div className="hint">媒体库里还没有图片。去「媒体库」标签上传。</div>}
      <div className="art-media-grid">
        {ok.map((m) => (
          <button key={m.id} className="art-media" title={`${m.name}｜${m.role ?? '没标用途'}`} onClick={() => onPick(m.id)}><Thumb id={m.id} /></button>
        ))}
        {blocked.map((m) => {
          const why = slotProblem(m, slot);
          return (
            <button key={m.id} className="art-media off" disabled title={`${m.name}｜${why ?? '用途不合'}`}><Thumb id={m.id} /></button>
          );
        })}
      </div>
      {blocked.length > 0 && <div className="hint">{blocked.length} 张图用途不合用，已置灰（鼠标停上去看原因）。</div>}
    </>
  );
}

function Thumb({ id }: { id: string }) {
  const url = useBlobUrl(id);
  if (!url) return <span className="art-thumb-empty" aria-hidden="true" />;
  return <img className="art-thumb" src={url} alt="" />;
}

function checker(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const s = 12;
  for (let y = 0; y < h; y += s)
    for (let x = 0; x < w; x += s) {
      ctx.fillStyle = (Math.round(x / s) + Math.round(y / s)) % 2 === 0 ? '#1e2029' : '#191b22';
      ctx.fillRect(x, y, s, s);
    }
}

export function ArtStudio({ map }: { map: GameMap }) {
  const world = useWorld();
  const objects = map.objects.filter((o) => o.kind === 'object' && !isArchitectureObject(o));
  const [selId, setSelId] = useState<string | null>(null);
  const [pick, setPick] = useState<PickSlot | null>(null);
  const wallMode = selId === WALL_ROW;
  const tokenId = selId?.startsWith(TOKEN_PREFIX) ? selId.slice(TOKEN_PREFIX.length) : null;
  const token = tokenId ? map.tokens.find((t) => t.id === tokenId) ?? null : null;
  const obj = wallMode || token ? null : objects.find((o) => o.id === selId) ?? objects[0] ?? null;
  const group = obj ? map.groups?.find((g) => g.objectId === obj.id) : undefined;
  const tex = group?.texture;
  const images = world.media.filter((m) => m.mime.startsWith('image/'));
  // 图片是异步解码的：解码完成会推进 revision，预览靠它重画一次。
  const texRev = useSyncExternalStore(subscribeTexture, textureRevision);

  const choose = (mediaId: string) => {
    if (pick === 'wall') { setMapWallSkin(map.id, { mediaId }); setPick(null); return; }
    if (pick === 'wall-top') { setMapWallSkin(map.id, { topMediaId: mediaId }); setPick(null); return; }
    if (pick === 'wall-door') { setMapWallSkin(map.id, { doorMediaId: mediaId }); setPick(null); return; }
    if (pick === 'wall-window') { setMapWallSkin(map.id, { windowMediaId: mediaId }); setPick(null); return; }
    if (pick === 'shadow') { if (obj) setObjectShadow(map.id, obj.id, { mediaId }); setPick(null); return; }
    if (pick?.startsWith('tok-walk-') && token) {
      const dir = pick === 'tok-walk-down' ? 'down' : pick === 'tok-walk-up' ? 'up' : 'side';
      setTokenWalkSheet(map.id, token.id, dir, mediaId);
      setPick(null);
      return;
    }
    if (pick?.startsWith('tok-') && token) {
      const dir = pick === 'tok-down' ? 'down' : pick === 'tok-up' ? 'up' : 'side';
      setTokenArt(map.id, token.id, { [dir]: mediaId });
      setPick(null);
      return;
    }
    if (!obj || !pick) return;
    if (pick === 'top') setObjectTexture(map.id, obj.id, mediaId, tex?.fit ?? 'fill');
    else setObjectFrontTexture(map.id, obj.id, mediaId);
    setPick(null);
  };

  return (
    <div className="art-studio">
      <aside className="art-list">
        <div className="art-list-head">
          <select value={map.id} onChange={(e) => setUI({ mapId: e.target.value })} aria-label="选地图">
            {world.maps.map((m) => <option key={m.id} value={m.id}>{m.layer} · {m.name}</option>)}
          </select>
          <div className="muted">{objects.length} 件物件</div>
        </div>
        <button className={`art-row ${wallMode ? 'on' : ''}`} onClick={() => { setSelId(WALL_ROW); setPick(null); }}>
          <span className="art-row-name">🧱 墙面（整张图）</span>
          <span className="art-row-tags">{map.wallSkin ? <span className="tag">皮</span> : null}</span>
        </button>
        {map.tokens.map((t) => (
          <button key={t.id} className={`art-row ${token?.id === t.id ? 'on' : ''}`} onClick={() => { setSelId(TOKEN_PREFIX + t.id); setPick(null); }}>
            <span className="art-row-name">🧍 {t.name}</span>
            <span className="art-row-tags">
              {t.art?.down && <span className="tag">正</span>}
              {t.art?.up && <span className="tag">背</span>}
              {t.art?.side && <span className="tag tag-front">侧</span>}
              {t.art?.height ? <span className="muted">{t.art.height}格</span> : null}
            </span>
          </button>
        ))}
        {objects.map((o) => {
          const g = map.groups?.find((x) => x.objectId === o.id);
          return (
            <button key={o.id} className={`art-row ${obj?.id === o.id ? 'on' : ''}`} onClick={() => { setSelId(o.id); setPick(null); }}>
              <span className="art-row-name">{o.icon} {o.name}</span>
              <span className="art-row-tags">
                {g?.texture && <span className="tag">顶</span>}
                {g?.texture?.frontMediaId && <span className="tag tag-front">立</span>}
                {o.artHeight ? <span className="muted">{o.artHeight}格</span> : <span className="muted">{o.height}m</span>}
              </span>
            </button>
          );
        })}
        {objects.length === 0 && <div className="hint">这张图还没有物件。先在「编辑」里画点东西。</div>}
      </aside>

      <div className="art-center">
        {wallMode ? <WallShowcase skin={map.wallSkin} rev={texRev} />
          : token ? <TokenShowcase token={token} rev={texRev} />
          : obj ? <div className="art-showcase"><Showcase obj={obj} tex={tex} rev={texRev} /></div>
          : <div className="hint">选一件物件</div>}
        <div className="art-note">
          {wallMode
            ? '一段墙的预览。左右端头按像素裁切，中段横向拉伸——墙再长，端头的花纹也不会变形。'
            : token ? '脚底就是锚点：立绘底边对在脚印中心，高度按格算，朝西用侧面镜像。'
            : '左边是平面（对照），右边是假俯视，两张用同一个缩放。横向宽度两边必须一样——这就是「横向锁死脚印」。'}
        </div>
      </div>

      <aside className="art-slots">
        {wallMode ? (
          <WallSlots map={map} pick={pick} setPick={setPick} images={images} choose={choose} world={world} />
        ) : token ? (
          <TokenSlots map={map} token={token} pick={pick} setPick={setPick} images={images} choose={choose} world={world} />
        ) : obj && (
          <>
            <h3 className="art-title">{obj.icon} {obj.name}</h3>
            <div className="art-slot">
              <div className="art-slot-head">顶视图<span className="muted">{tex ? (world.media.find((m) => m.id === tex.mediaId)?.name ?? tex.mediaId) : '未设置'}</span></div>
              <div className="inline">
                <button className="small" onClick={() => setPick(pick === 'top' ? null : 'top')}>选图</button>
                {tex && <button className="danger small" onClick={() => { clearObjectTexture(map.id, obj.id); setPick(null); }}>清掉外观</button>}
              </div>
              {tex && (
                <label className="art-field">铺法
                  <select value={tex.fit ?? 'fill'} onChange={(e) => setObjectTexture(map.id, obj.id, tex.mediaId, e.target.value as TextureFit)}>
                    <option value="fill">拉伸铺满</option>
                    <option value="contain">保持比例</option>
                  </select>
                </label>
              )}
            </div>

            <div className="art-slot">
              <div className="art-slot-head">立面图<span className="muted">{tex?.frontMediaId ? (world.media.find((m) => m.id === tex.frontMediaId)?.name ?? tex.frontMediaId) : '未设置'}</span></div>
              <div className="inline">
                <button className="small" onClick={() => setPick(pick === 'front' ? null : 'front')}>选图</button>
                {tex?.frontMediaId && <button className="danger small" onClick={() => setObjectFrontTexture(map.id, obj.id, null)}>摘掉</button>}
              </div>
              <div className="hint">没有立面图就还是平面。给了才立起来：顶面铺上图，正面对着镜头。</div>
            </div>

            <div className="art-slot">
              <div className="art-slot-head">立面高（格）</div>
              <input className="art-num" type="number" step="0.1" min="0" max="6"
                value={obj.artHeight ?? ''} placeholder={String(Math.min(6, Math.round(obj.height * 0.75 * 10) / 10))}
                onChange={(e) => setObjectArtHeight(map.id, obj.id, e.target.value === '' ? null : Number(e.target.value))} />
              <div className="hint">物理高度 {obj.height}m。画出来多高由这里定，和物理高度脱钩，上限 6 格。</div>
            </div>

            <div className="art-slot">
              <div className="art-slot-head">影子层<span className="muted">{obj.shadow ? (world.media.find((m) => m.id === obj.shadow!.mediaId)?.name ?? obj.shadow.mediaId) : '未设置（画椭圆）'}</span></div>
              <div className="inline">
                <button className="small" onClick={() => setPick(pick === 'shadow' ? null : 'shadow')}>选图</button>
                {obj.shadow && <button className="danger small" onClick={() => setObjectShadow(map.id, obj.id, { mediaId: null })}>摘掉</button>}
              </div>
              {obj.shadow && (
                <div className="art-triple">
                  <label>横移<input className="art-num" type="number" step="0.01" value={obj.shadow.dx ?? 0}
                    onChange={(e) => setObjectShadow(map.id, obj.id, { dx: Number(e.target.value) })} /></label>
                  <label>下移<input className="art-num" type="number" step="0.01" value={obj.shadow.dy ?? 0.02}
                    onChange={(e) => setObjectShadow(map.id, obj.id, { dy: Number(e.target.value) })} /></label>
                  <label>高<input className="art-num" type="number" step="0.05" value={obj.shadow.h ?? 0.35}
                    onChange={(e) => setObjectShadow(map.id, obj.id, { h: Number(e.target.value) })} /></label>
                </div>
              )}
              <div className="hint">贴在脚底下的一条软影，比椭圆更贴地。没有就用引擎画的椭圆。</div>
            </div>

            {pick && pick !== 'wall' && !pick.startsWith('tok-') && (
              <div className="art-picker">
                <div className="art-slot-head">从媒体库选{pick === 'top' ? '顶视图' : pick === 'front' ? '立面图' : '影子层'}</div>
                <MediaGrid images={images} slot={SLOT_OF[pick]} onPick={choose} />
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

function WallSlots({ map, pick, setPick, images, choose, world }: {
  map: GameMap; pick: PickSlot | null;
  setPick: (v: PickSlot | null) => void;
  images: PickImage[];
  choose: (id: string) => void;
  world: { media: { id: string; name: string }[] };
}) {
  const skin = map.wallSkin;
  return (
    <>
      <h3 className="art-title">🧱 墙面（整张图）</h3>
      <div className="art-slot">
        <div className="art-slot-head">墙皮<span className="muted">{skin ? (world.media.find((m) => m.id === skin.mediaId)?.name ?? skin.mediaId) : '未设置（色块墙）'}</span></div>
        <div className="inline">
          <button className="small" onClick={() => setPick(pick === 'wall' ? null : 'wall')}>选图</button>
          {skin && <button className="danger small" onClick={() => setMapWallSkin(map.id, { mediaId: null })}>摘掉墙皮</button>}
        </div>
        <div className="hint">一张横条素材，贴在这张图所有墙上（玻璃和门也先铺它当底，再盖门扇/窗）。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">墙顶<span className="muted">{skin?.topMediaId ? (world.media.find((m) => m.id === skin.topMediaId)?.name ?? skin.topMediaId) : '未设置（深灰）'}</span></div>
        <div className="inline">
          <button className="small" onClick={() => setPick(pick === 'wall-top' ? null : 'wall-top')}>选图</button>
          {skin?.topMediaId && <button className="danger small" onClick={() => setMapWallSkin(map.id, { topMediaId: null })}>摘掉</button>}
        </div>
        <div className="hint">墙顶那条窄面——你看见的“墙厚”。素材横向一整条，按墙长拉伸。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">门扇<span className="muted">{skin?.doorMediaId ? (world.media.find((m) => m.id === skin.doorMediaId)?.name ?? skin.doorMediaId) : '未设置（木色块）'}</span></div>
        <div className="inline">
          <button className="small" onClick={() => setPick(pick === 'wall-door' ? null : 'wall-door')}>选图</button>
          {skin?.doorMediaId && <button className="danger small" onClick={() => setMapWallSkin(map.id, { doorMediaId: null })}>摘掉</button>}
        </div>
        <div className="hint">门这一格的立面：底边贴地、上方留过梁，竖向按素材比例，不拉满整段墙。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">窗<span className="muted">{skin?.windowMediaId ? (world.media.find((m) => m.id === skin.windowMediaId)?.name ?? skin.windowMediaId) : '未设置（青玻璃）'}</span></div>
        <div className="inline">
          <button className="small" onClick={() => setPick(pick === 'wall-window' ? null : 'wall-window')}>选图</button>
          {skin?.windowMediaId && <button className="danger small" onClick={() => setMapWallSkin(map.id, { windowMediaId: null })}>摘掉</button>}
        </div>
        <div className="hint">铺在「玻璃墙」那几段上，每格一扇，窗台抬高。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">端头宽（像素）</div>
        <input className="art-num" type="number" step="1" min="0" max="512"
          value={skin?.cap ?? 24}
          onChange={(e) => skin && setMapWallSkin(map.id, { mediaId: skin.mediaId, cap: Number(e.target.value) })} />
        <div className="hint">素材左右两边各多少像素是"转角细节"，这部分原样画；中间拉伸（填了下面的平铺宽就改平铺）。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">平铺宽（像素）</div>
        <input className="art-num" type="number" step="1" min="0" max="4096"
          value={skin?.tile ?? 0}
          onChange={(e) => skin && setMapWallSkin(map.id, { mediaId: skin.mediaId, tile: Number(e.target.value) })} />
        <div className="hint">填 0 = 中间拉伸（老做法）。填一个像素宽 = 中间按这块宽度横向平铺、保持比例——长墙上的砖才不会被拉宽。
          素材得能无缝接上（左右两边能拼），不然会露缝。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">立面高（格）</div>
        <input className="art-num" type="number" step="0.1" min="0.2" max="6"
          value={skin?.height ?? 1.6}
          onChange={(e) => skin && setMapWallSkin(map.id, { mediaId: skin.mediaId, height: Number(e.target.value) })} />
        <div className="hint">默认 1.6 格。墙皮比这个高或矮，改这里。</div>
      </div>

      {(pick === 'wall' || pick === 'wall-top' || pick === 'wall-door' || pick === 'wall-window') && (
        <div className="art-picker">
          <div className="art-slot-head">从媒体库选{pick === 'wall' ? '墙皮' : pick === 'wall-top' ? '墙顶' : pick === 'wall-door' ? '门扇' : '窗'}</div>
          <MediaGrid images={images} slot={SLOT_OF[pick]} onPick={choose} />
        </div>
      )}
    </>
  );
}

function TokenSlots({ map, token, pick, setPick, images, choose, world }: {
  map: GameMap; token: Token; pick: PickSlot | null;
  setPick: (v: PickSlot | null) => void;
  images: PickImage[];
  choose: (id: string) => void;
  world: { media: { id: string; name: string }[] };
}) {
  const art = token.art;
  const nameOf = (id?: string) => id ? (world.media.find((m) => m.id === id)?.name ?? id) : '未设置';
  const slot = (key: 'down' | 'up' | 'side', label: string, hint: string) => (
    <div className="art-slot">
      <div className="art-slot-head">{label}<span className="muted">{nameOf(art?.[key])}</span></div>
      <div className="inline">
        <button className="small" onClick={() => setPick(pick === `tok-${key}` ? null : (`tok-${key}` as PickSlot))}>选图</button>
        {art?.[key] && <button className="danger small" onClick={() => setTokenArt(map.id, token.id, { [key]: null })}>摘掉</button>}
      </div>
      <div className="hint">{hint}</div>
    </div>
  );
  return (
    <>
      <h3 className="art-title">🧍 {token.name}</h3>
      {slot('down', '正面（朝南）', '面对镜头。没有它，朝南也退回圆盘。')}
      {slot('up', '背面（朝北）', '背对镜头。')}
      {slot('side', '侧面（东/西）', '只画朝东一张，朝西自动水平镜像。')}
      <div className="art-slot">
        <div className="art-slot-head">走图（横向帧条）<span className="muted">{art?.walk?.cols ?? 4} 帧 / {art?.walk?.fps ?? 8} fps</span></div>
        {(['down', 'up', 'side'] as const).map((k) => (
          <div key={k} className="art-walk-row">
            <span>{k === 'down' ? '正面' : k === 'up' ? '背面' : '侧面'}</span>
            <span className="muted">{nameOf(art?.walk?.[k])}</span>
            <button className="small" onClick={() => setPick(pick === `tok-walk-${k}` ? null : (`tok-walk-${k}` as PickSlot))}>选图</button>
            {art?.walk?.[k] && <button className="danger small" onClick={() => setTokenWalkSheet(map.id, token.id, k, null)}>摘掉</button>}
          </div>
        ))}
        <div className="art-triple">
          <label>帧数<input className="art-num" type="number" step="1" min="1" max="12" value={art?.walk?.cols ?? 4}
            onChange={(e) => setTokenWalkSettings(map.id, token.id, { cols: Number(e.target.value) })} /></label>
          <label>fps<input className="art-num" type="number" step="1" min="1" max="30" value={art?.walk?.fps ?? 8}
            onChange={(e) => setTokenWalkSettings(map.id, token.id, { fps: Number(e.target.value) })} /></label>
        </div>
        <div className="hint">每个方向一张横条，引擎按帧数等分横切。没有走图时，走动只上下颠一颠。</div>
      </div>

      <div className="art-slot">
        <div className="art-slot-head">画出来多高（格）</div>
        <input className="art-num" type="number" step="0.1" min="0.5" max="6"
          value={art?.height ?? 2}
          onChange={(e) => setTokenArt(map.id, token.id, { height: Number(e.target.value) })} />
        <div className="hint">脚底锚点不动。默认 2 格，和人物身高无关。</div>
      </div>
      {pick?.startsWith('tok-') && (
        <div className="art-picker">
          <div className="art-slot-head">从媒体库选{pick?.startsWith('tok-walk-') ? '走图帧条' : '立绘'}</div>
          {images.length === 0 && <div className="hint">媒体库里还没有图片。去「媒体库」标签上传。</div>}
          <div className="art-media-grid">
            {images.map((m) => (
              <button key={m.id} className="art-media" title={m.name} onClick={() => choose(m.id)}><Thumb id={m.id} /></button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function TokenShowcase({ token, rev }: { token: Token; rev: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 320, H = 340;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    checker(ctx, W, H);
    const feetY = H - 50;
    // 脚底标记
    ctx.strokeStyle = 'rgba(255,209,102,.5)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.ellipse(W / 2, feetY, 28, 9, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    const art = token.art;
    const scale = 3;
    const h = Math.min(6, art?.height ?? 2) * CS * scale;
    const dirs: ['down' | 'up' | 'side', string][] = [['down', '正'], ['up', '背'], ['side', '侧']];
    const shown = dirs.filter(([k]) => art?.[k]);
    if (shown.length === 0) {
      ctx.fillStyle = '#8d8a82';
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('还没有立绘：现在画的是圆盘', W / 2, H - 70);
      return;
    }
    // 有几张就并排几张，方便看三面是否同一套
    const slotW = W / shown.length;
    shown.forEach(([k, label], i) => {
      const img = textureImage(art![k]!);
      const cx = slotW * i + slotW / 2;
      const iw = img?.naturalWidth ?? 0, ih = img?.naturalHeight ?? 0;
      if (iw && ih) {
        const w = (h * iw) / ih;
        ctx.drawImage(img!, cx - w / 2, feetY - h, w, h);
      }
      ctx.fillStyle = '#8d8a82';
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, cx, H - 14);
    });
  }, [token, token.art?.down, token.art?.up, token.art?.side, token.art?.height, rev]);
  return <div className="art-prev"><div className="art-prev-label">立绘（脚底锚点）</div><canvas ref={ref} /></div>;
}

function WallShowcase({ skin, rev }: { skin?: WallSkin; rev: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 640, H = 420;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    checker(ctx, W, H);
    const frag: ArchitectureFragment = { x: 0, y: 3, w: 6, h: 1, material: 'wall' };
    const scale = 2.6;
    ctx.save();
    ctx.translate(70, 40);
    ctx.scale(scale, scale);
    drawWallFragment(ctx, frag, scale, 1, skin, (id) => textureImage(id));
    ctx.restore();
    if (!skin) {
      ctx.fillStyle = '#8d8a82';
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('还没有墙皮：这是现在的色块墙', 24, H - 18);
    }
  }, [skin?.mediaId, skin?.cap, skin?.height, rev]);
  return <div className="art-prev art-prev-wide"><div className="art-prev-label">墙立面（6 格长）</div><canvas ref={ref} /></div>;
}

function Showcase({ obj, tex, rev }: { obj: MapObject; tex?: { mediaId: string; fit?: TextureFit; opacity?: number; frontMediaId?: string }; rev: number }) {
  const flatRef = useRef<HTMLCanvasElement>(null);
  const volRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    // 两张图用**同一个缩放**，这样横向宽度一眼能对上——「横向锁死脚印」才看得出来。
    const W = 320, H = 340, pad = 40;
    const g = isVolume(obj) ? volumeGeom(obj) : null;
    const bw = Math.max(1, obj.w * CS);
    const bh = g ? g.wallH + g.topH + CS * 0.25 : Math.max(1, obj.h * CS);
    const scale = Math.min(6, Math.max(0.4, Math.min((W - pad * 2) / bw, (H - pad * 2) / Math.max(1, bh))));

    const paint = (canvas: HTMLCanvasElement | null, draw: (ctx: CanvasRenderingContext2D) => void) => {
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      const ctx = canvas.getContext('2d'); if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      checker(ctx, W, H);
      draw(ctx);
    };
    const imageOf = (id: string) => textureImage(id);

    paint(flatRef.current, (ctx) => {
      ctx.save();
      ctx.translate((W - bw * scale) / 2, (H - Math.max(1, obj.h * CS) * scale) / 2);
      ctx.scale(scale, scale);
      ctx.translate(-obj.x * CS, -obj.y * CS);
      drawObject(ctx, obj, false, scale, scale, false, false, tex, imageOf);
      ctx.restore();
    });
    paint(volRef.current, (ctx) => {
      if (!g) {
        ctx.fillStyle = '#8d8a82';
        ctx.font = '13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('这件没有高度，先填立面高', W / 2, H / 2);
        return;
      }
      const x0 = g.L, x1 = g.R;
      const y0 = g.base - g.wallH - g.topH, y1 = g.base + CS * 0.2;
      ctx.save();
      ctx.translate(W / 2 - ((x0 + x1) / 2) * scale, H / 2 - ((y0 + y1) / 2) * scale);
      ctx.scale(scale, scale);
      ctx.strokeStyle = 'rgba(255,209,102,.35)';
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([3 / scale, 3 / scale]);
      ctx.strokeRect(obj.x * CS, obj.y * CS, obj.w * CS, obj.h * CS);
      ctx.setLineDash([]);
      drawVolumeObject(ctx, obj, false, scale, 1, tex, imageOf);
      ctx.restore();
    });
  }, [obj, tex?.mediaId, tex?.frontMediaId, tex?.fit, obj.artHeight, obj.height, obj.w, obj.h, rev]);

  return (
    <>
      <div className="art-prev">
        <div className="art-prev-label">平面</div>
        <canvas ref={flatRef} />
      </div>
      <div className="art-prev">
        <div className="art-prev-label">假俯视</div>
        <canvas ref={volRef} />
      </div>
    </>
  );
}
