import { useEffect, useRef, useState } from 'react';
import { CS } from '../core/util';
import { setUI, useWorld } from '../core/store';
import { clearObjectTexture, setObjectArtHeight, setObjectFrontTexture, setObjectTexture } from '../runtime/actions';
import { useBlobUrl } from '../runtime/media';
import { textureImage } from '../scene/texture';
import { drawVolumeObject, isVolume, volumeGeom } from '../scene/volume';
import { drawObject } from '../scene/render';
import { isArchitectureObject } from '../scene/architecture';
import type { GameMap, MapObject, TextureFit } from '../core/types';

/** 美术台：一件一件给物件配外观（顶视图 + 立面图 + 立面高），左边挑物件、中间看图、右边填槽。 */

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
  const [pick, setPick] = useState<'top' | 'front' | null>(null);
  const obj = objects.find((o) => o.id === selId) ?? objects[0] ?? null;
  const group = obj ? map.groups?.find((g) => g.objectId === obj.id) : undefined;
  const tex = group?.texture;
  const images = world.media.filter((m) => m.mime.startsWith('image/'));

  const choose = (mediaId: string) => {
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
        {objects.length === 0 && <div className="hint">这张图还没有物件。先在「编辑」里画点东西。</div>}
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
      </aside>

      <div className="art-center">
        {obj ? <div className="art-showcase"><ShowcaseImpl obj={obj} tex={tex} /></div> : <div className="hint">选一件物件</div>}
        <div className="art-note">
          左边是平面（对照），右边是假俯视。横向宽度两边必须一样——这就是「横向锁死脚印」。
        </div>
      </div>

      <aside className="art-slots">
        {obj && (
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

            {pick && (
              <div className="art-picker">
                <div className="art-slot-head">从媒体库选{pick === 'top' ? '顶视图' : '立面图'}</div>
                {images.length === 0 && <div className="hint">媒体库里还没有图片。去「媒体库」标签上传。</div>}
                <div className="art-media-grid">
                  {images.map((m) => (
                    <button key={m.id} className="art-media" title={m.name} onClick={() => choose(m.id)}><Thumb id={m.id} /></button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

function ShowcaseImpl({ obj, tex }: { obj: MapObject; tex?: { mediaId: string; fit?: TextureFit; opacity?: number; frontMediaId?: string } }) {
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
  }, [obj, tex?.mediaId, tex?.frontMediaId, tex?.fit, obj.artHeight, obj.height, obj.w, obj.h]);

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
