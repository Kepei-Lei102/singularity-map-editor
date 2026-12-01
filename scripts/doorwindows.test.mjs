import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-doorwindow-'));
const bundle = join(temp, 'editor.cjs');
await build({
  stdin: { contents: `export * from './src/scene/volume'; export * from './src/scene/architecture'; export * from './src/scene/render'; export * from './src/runtime/actions'; export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const storage = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { moveTo() {} lineTo() {} rect() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

const img = (w, h) => ({ naturalWidth: w, naturalHeight: h, width: w, height: h });

function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get(_t, k) {
      if (k === 'canvas') return undefined;
      if (k === 'drawImage') return (...a) => calls.push({ op: 'drawImage', img: a[0], rect: a.slice(1) });
      if (k === 'fillRect') return (...a) => calls.push({ op: 'fillRect', rect: a });
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (k === 'measureText') return () => ({ width: 10 });
      return (...a) => calls.push({ op: String(k), args: a });
    },
    set() { return true; },
  });
  return { ctx, calls };
}

function fixture() {
  const world = api.emptyWorld();
  const map = api.newMap('门窗户', '门窗户', 0, 8, 8, 'floor', false);
  world.maps = [map];
  api.replaceWorld(world);
  return { world, map };
}

test('墙皮记住门扇和窗，可以单独摘掉', () => {
  const { map } = fixture();
  api.setMapWallSkin(map.id, { mediaId: 'w1', doorMediaId: 'd1', windowMediaId: 'n1' });
  let skin = api.getWorld().maps[0].wallSkin;
  assert.equal(skin.doorMediaId, 'd1');
  assert.equal(skin.windowMediaId, 'n1');
  api.setMapWallSkin(map.id, { doorMediaId: null });
  skin = api.getWorld().maps[0].wallSkin;
  assert.equal(skin.doorMediaId, undefined);
  assert.equal(skin.windowMediaId, 'n1');
  assert.equal(skin.mediaId, 'w1');
});

test('门扇只画在 door 墙段上，并留过梁', () => {
  const door = img(100, 240), wall = img(256, 96);
  const { ctx, calls } = recorder();
  const frag = { x: 0, y: 9, w: 1, h: 1, material: 'door' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', doorMediaId: 'door', height: 3.2 },
    (id) => (id === 'door' ? door : id === 'wall' ? wall : null));
  const drawn = calls.filter((c) => c.op === 'drawImage' && c.img === door);
  assert.equal(drawn.length, 1);
  const [, , , , , , dw, dh] = drawn[0].rect;
  assert.ok(dh < 3.2 * 32, '门扇高度应小于墙高（上方留过梁）');
  assert.ok(dw <= 32 * 0.96 + 1e-6, '门扇不超出墙段宽度');
});

test('窗按格铺：两格玻璃墙画两扇', () => {
  const win = img(100, 112), wall = img(256, 96);
  const { ctx, calls } = recorder();
  const frag = { x: 2, y: 9, w: 2, h: 1, material: 'glass' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', windowMediaId: 'win', height: 3.2 },
    (id) => (id === 'win' ? win : id === 'wall' ? wall : null));
  assert.equal(calls.filter((c) => c.op === 'drawImage' && c.img === win).length, 2);
});

test('地板 tile：一张 4×4 砖贴图按 4 格重复', () => {
  const floor = img(400, 400);
  const { ctx, calls } = recorder();
  const map = api.newMap('地板', '地板', 0, 8, 8, 'floor', false);
  const cells = [];
  for (let y3 = 0; y3 < 24; y3++) for (let x3 = 0; x3 < 24; x3++) cells.push(y3 * 24 + x3);
  map.groups = [{ id: 'g', cells, texture: { mediaId: 'floor', tile: 4 }, bounds: { x0: 0, y0: 0, x1: 24, y1: 24 } }];
  map.seen = { cells: map.cells.slice(), groups: [] };
  api.drawCellGroups(ctx, map, (id) => (id === 'floor' ? floor : null));
  const drawn = calls.filter((c) => c.op === 'drawImage' && c.img === floor);
  assert.equal(drawn.length, 4, '8×8 格 / 4 格一块 = 2×2 次');
  assert.equal(drawn[0].rect[2], 4 * 32);
});

test('setCellGroupTile 可以清回拉伸', () => {
  const { map } = fixture();
  api.addCellGroup(map.id, '地面');
  const g = api.getWorld().maps[0].groups?.at(-1);
  api.setCellGroupTexture(map.id, g.id, 'floor');
  api.setCellGroupTile(map.id, g.id, 4);
  assert.equal(api.getWorld().maps[0].groups.at(-1).texture.tile, 4);
  api.setCellGroupTile(map.id, g.id, 0);
  assert.equal(api.getWorld().maps[0].groups.at(-1).texture.tile, undefined);
});

test('南北走向的墙：正面墙皮不挤进去，墙顶素材转 90° 顺着墙长铺', () => {
  const face = img(256, 96), top = img(512, 128);
  const { ctx, calls } = recorder();
  const frag = { x: 3, y: 3, w: 0.1333, h: 6, material: 'wall' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'face', topMediaId: 'top', height: 3.2 },
    (id) => (id === 'top' ? top : id === 'face' ? face : null), 1);
  assert.equal(calls.filter((c) => c.op === 'drawImage' && c.img === face).length, 0, '正面墙皮不该被压进 4px 的竖条');
  const topDrawn = calls.filter((c) => c.op === 'drawImage' && c.img === top);
  assert.equal(topDrawn.length, 1, '墙顶素材要铺上这条带子');
  const dw = topDrawn[0].rect[2], dh = topDrawn[0].rect[3];
  assert.ok(Math.abs(dw - 6 * 32) < 1e-6, '带子长度跑满整段');
  assert.ok(Math.abs(dh - Math.max(0.1333 * 32, 32 * 0.2)) < 1e-6, '宽度就是墙厚（转 90° 后横竖互换）');
  const rects = calls.filter((c) => c.op === 'fillRect').map((c) => c.rect);
  const shadow = rects.find((r) => Math.abs(r[2] - 32 * 0.7) < 1e-6);
  assert.ok(shadow, '往房间里要铺一道软影');
  assert.ok(shadow[0] >= frag.x * 32, '软影铺在房间内侧，不是压在墙外');
});

test('南北向墙没有墙顶素材时才用色块顶上', () => {
  const { ctx, calls } = recorder();
  const frag = { x: 3, y: 3, w: 0.1333, h: 6, material: 'glass' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'face', height: 3.2 }, () => img(256, 96), 1);
  assert.equal(calls.filter((c) => c.op === 'drawImage').length, 0);
  const cap = calls.filter((c) => c.op === 'fillRect').map((c) => c.rect)
    .find((r) => r[2] >= 32 * 0.2 - 1e-6 && Math.abs(r[3] - 6 * 32) < 1e-6);
  assert.ok(cap, '墙顶带要够宽、跑满整段');
});

test('南北墙的软影换边：西边的墙影子往右铺，东边的往左铺', () => {
  const { ctx, calls } = recorder();
  const frag = { x: 9, y: 3, w: 0.1333, h: 6, material: 'wall' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', height: 3.2 }, () => img(256, 96), -1);
  const shadow = calls.filter((c) => c.op === 'fillRect').map((c) => c.rect)
    .find((r) => Math.abs(r[2] - 32 * 0.7) < 1e-6);
  assert.ok(shadow && shadow[0] < frag.x * 32, '东边的墙影子落在墙的左侧');
});

test('记忆里的细格碎片画之前合回整段墙', () => {
  // 一段竖墙：厚 0.1333 格，长度 6 格，按细格切成了 18 个 1/3 格的碎片
  const pieces = [];
  for (let i = 0; i < 18; i++) pieces.push({ x: 3, y: 3 + i / 3, w: 0.1333, h: 1 / 3, material: 'wall' });
  const merged = api.mergeArchitectureRuns(pieces);
  assert.equal(merged.length, 1, '一整段墙只该画一次，不是一排竖条');
  assert.equal(merged[0].x, 3);
  assert.ok(Math.abs(merged[0].h - 6) < 1e-6, '合完还是整段长');
  assert.ok(Math.abs(merged[0].w - 0.1333) < 1e-9, '厚度不变');
});

test('门洞和缺口不会跟墙合成一段', () => {
  const pieces = [
    { x: 3, y: 3, w: 0.1333, h: 1, material: 'wall' },
    { x: 3, y: 3, w: 0.1333, h: 1, material: 'door' },
    { x: 3, y: 5, w: 0.1333, h: 1, material: 'wall' },
  ];
  const merged = api.mergeArchitectureRuns(pieces);
  assert.equal(merged.length, 3, '材质不同、中间断开都不能合');
});

test('横墙按长度方向合，不是竖着合', () => {
  const pieces = [];
  for (let i = 0; i < 12; i++) pieces.push({ x: 3 + i / 3, y: 3, w: 1 / 3, h: 0.1333, material: 'wall' });
  const merged = api.mergeArchitectureRuns(pieces);
  assert.equal(merged.length, 1);
  assert.ok(Math.abs(merged[0].w - 4) < 1e-6 && Math.abs(merged[0].h - 0.1333) < 1e-9);
});

test('走起来用走图条，站着用静态帧', () => {
  const art = {
    down: 'tok-down', up: 'tok-up', side: 'tok-side', height: 2,
    walk: { down: 'walk-down', up: 'walk-up', side: 'walk-side', cols: 4, fps: 8 },
  };
  const still = api.tokenFrameOf(art, 'down', 1000, false);
  assert.equal(still.id, 'tok-down', '站着画静态图');
  assert.equal(still.sheet, false);
  const moving = api.tokenFrameOf(art, 'down', 1000, true);
  assert.equal(moving.id, 'walk-down', '走起来换成走图条');
  assert.equal(moving.sheet, true);
  assert.equal(moving.cols, 4);
  // 8fps → 每帧 125ms，四列循环
  const cols = [0, 125, 250, 375, 500].map(t => api.tokenFrameOf(art, 'down', t, true).col);
  assert.deepEqual(cols, [0, 1, 2, 3, 0], '四帧循环，不能停在第一帧');
});

test('没有走图条的朝向退回静态帧，不画错图', () => {
  const art = { down: 'tok-down', side: 'tok-side', height: 2, walk: { down: 'walk-down', cols: 4, fps: 8 } };
  const f = api.tokenFrameOf(art, 'side', 300, true);
  assert.equal(f.id, 'tok-side', '侧面没有走图条就用静态侧面图');
  assert.equal(f.sheet, false);
});

test('走图条的列数与帧率按素材设置来，坏值有下限', () => {
  const art = { down: 'd', walk: { down: 'w', cols: 0, fps: 0 } };
  const f = api.tokenFrameOf(art, 'down', 999, true);
  assert.equal(f.cols, 1, 'cols 至少 1');
  assert.equal(f.col, 0);
});

test('南北向墙铺墙顶素材：转过去铺那条带，而不是一片灰', () => {
  const top = img(512, 128), wall = img(256, 96);
  const { ctx, calls } = recorder();
  const frag = { x: 0, y: 0, w: 1 / 3, h: 8, material: 'wall' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', topMediaId: 'top', height: 3.2 },
    (id) => (id === 'top' ? top : id === 'wall' ? wall : null), 1);
  const drawn = calls.filter((c) => c.op === 'drawImage' && c.img === top);
  assert.equal(drawn.length, 1, '南北向墙也要铺墙顶素材');
  const dw = drawn[0].rect[2], dh = drawn[0].rect[3];
  assert.ok(dw > dh, '带子顺着墙长铺：长度应远大于宽度');
});

test('平铺宽填了就一块块铺，长墙上砖不会被拉宽', () => {
  const wall = img(256, 96);
  const { ctx, calls } = recorder();
  const frag = { x: 0, y: 0, w: 8, h: 1, material: 'wall' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', cap: 0, height: 3.2, tile: 64 },
    (id) => (id === 'wall' ? wall : null));
  const drawn = calls.filter((c) => c.op === 'drawImage' && c.img === wall);
  assert.ok(drawn.length > 1, `长墙应该铺好几块，实际 ${drawn.length} 块`);
  const step = 64 * ((3.2 * 32) / 96);
  for (const c of drawn) assert.ok(Math.abs(c.rect[6] - step) < 0.01, `每块宽度应是 ${step.toFixed(1)}，不能拉宽`);
});

test('平铺宽填 0：还是整段拉伸（老工程不变）', () => {
  const wall = img(256, 96);
  const { ctx, calls } = recorder();
  const frag = { x: 0, y: 0, w: 8, h: 1, material: 'wall' };
  api.drawWallFragment(ctx, frag, 1, 1, { mediaId: 'wall', cap: 0, height: 3.2, tile: 0 },
    (id) => (id === 'wall' ? wall : null));
  const drawn = calls.filter((c) => c.op === 'drawImage' && c.img === wall);
  assert.equal(drawn.length, 1);
  assert.ok(Math.abs(drawn[0].rect[6] - 8 * 32) < 0.01, '整段一张，铺满墙长');
});

