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
  stdin: { contents: `export * from './src/scene/volume'; export * from './src/scene/render'; export * from './src/runtime/actions'; export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root },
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
