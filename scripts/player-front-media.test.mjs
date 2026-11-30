// 发给玩家端的素材清单：立体物件的立面（frontMediaId）也得带上。
// 漏掉的话玩家端每个柜子/床/花台的正面都退成物件色块，看着像一块吊着的色板。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-player-front-'));
const bundle = join(temp, 'player-front.cjs');
await build({
  stdin: { contents: `export * from './src/runtime/hostSession'; export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const storage = () => { const d = new Map(); return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: (k) => d.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { moveTo() {} lineTo() {} rect() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

function fixture() {
  const world = api.emptyWorld();
  const map = api.newMap('家', '现实', 1, 8, 8, 'floor', false);
  map.fog = new Array(map.width * map.height).fill(1);
  map.wallSkin = { mediaId: 'wall', topMediaId: 'walltop', doorMediaId: 'door', windowMediaId: 'win' };
  map.objects = [{
    id: 'o-cab', kind: 'object', x: 2, y: 2, w: 2, h: 1, name: '高柜', height: 2.2, artHeight: 1.8,
    color: '#6b4f3a', icon: '', states: ['默认'], state: 0, notes: '', hidden: false, secrets: [], media: [],
    shadow: { mediaId: 'shadow-cab', dx: 0.04, dy: -0.156, h: 0.25 },
  }];
  const allFine = [];
  for (let y3 = 0; y3 < map.height * 3; y3++) for (let x3 = 0; x3 < map.width * 3; x3++) allFine.push(y3 * map.width * 3 + x3);
  map.groups = [
    { id: 'g-cab', name: '高柜外观', objectId: 'o-cab', cells: [], texture: { mediaId: 'cab-top', frontMediaId: 'cab-front' } },
    { id: 'g-floor', name: '地板', z: -1, cells: allFine, texture: { mediaId: 'floor', tile: 4 } },
  ];
  world.maps = [map];
  world.playerMapId = map.id;
  world.media = ['cab-top', 'cab-front', 'floor', 'wall', 'walltop', 'door', 'win', 'shadow-cab', '没用到的图']
    .map((id) => ({ id, name: id, mime: 'image/png', size: 1 }));
  api.replaceWorld(world);
  return { world, map };
}

test('发给玩家的素材里有物件立面（frontMediaId）', () => {
  const { world, map } = fixture();
  const projected = api.playerWorld(world, map.id, undefined);
  const ids = projected.media.map((m) => m.id);
  assert.ok(ids.includes('cab-top'), '顶面图要发');
  assert.ok(ids.includes('cab-front'), '立面图也要发，不然玩家端是一块色板');
  assert.ok(ids.includes('floor'), '地板图要发');
});

test('物件外观组不存格子（cells 为空）也要发给玩家', () => {
  const { world, map } = fixture();
  const projected = api.playerWorld(world, map.id, undefined);
  const cab = projected.maps[0].groups.find((g) => g.objectId === 'o-cab');
  assert.ok(cab, '外观组要跟着物件一起发，不然玩家端是一块色板');
  assert.equal(cab.texture.mediaId, 'cab-top');
  assert.equal(cab.texture.frontMediaId, 'cab-front');
});

test('玩家端的物件带 artHeight 和影子，跟主持人端画得一样高', () => {
  const { world, map } = fixture();
  const ob = api.playerWorld(world, map.id, undefined).maps[0].objects.find((o) => o.id === 'o-cab');
  assert.equal(ob.artHeight, 1.8, '画出来的高度要跟过来，不然两边的立面高矮不一致');
  assert.equal(ob.shadow.mediaId, 'shadow-cab', '影子是纯美术，没有理由不发');
});

test('墙皮四张（墙/墙顶/门扇/窗）都发，用不到的图不发', () => {
  const { world, map } = fixture();
  const ids = api.playerWorld(world, map.id, undefined).media.map((m) => m.id);
  for (const id of ['wall', 'walltop', 'door', 'win', 'shadow-cab']) assert.ok(ids.includes(id), `${id} 要发`);
  assert.ok(!ids.includes('没用到的图'), '没用到的素材不该出现在玩家包里');
});

test('地板贴图的 tile 要带到玩家端，不然整张图被拉伸铺满', () => {
  const { world, map } = fixture();
  const projected = api.playerWorld(world, map.id, undefined);
  const floor = projected.maps[0].groups.find((g) => g.id === 'g-floor');
  assert.ok(floor, '地板组要发给玩家端');
  assert.equal(floor.texture.tile, 4, 'tile 丢了玩家端就只画一张图铺满包围盒');
});
