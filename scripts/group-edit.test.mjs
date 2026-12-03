// 0.4.0 整组编辑的地基：框选命中、整组位移夹取、整组删除只占一步撤销。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-group-edit-'));
const bundle = join(temp, 'group.cjs');
await build({
  stdin: { contents: `export * from './src/runtime/actions'; export * from './src/core/store'; export * from './src/core/defaults'; export * from './src/core/schema';`, resolveDir: root },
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
  const w = api.emptyWorld();
  const m = w.maps[0];
  m.objects = [
    { ...api.newObject('object', 1, 1, 2, 1), id: 'o1', name: '柜子', height: 1 },
    { ...api.newObject('object', 5, 1, 2, 1), id: 'o2', name: '柜子2', height: 1.5 },
    { ...api.newObject('zone', 8, 3, 2, 2), id: 'z1', name: '触发区' },
    { ...api.newObject('object', 1, 6, 3, 1), id: 'w1', name: '墙', height: 2.4, geometry: { kind: 'wall', a: { x: 1, y: 6 }, b: { x: 4, y: 6 }, material: 'wall', thickness: 100 } },
  ];
  const sw3 = m.width * 3;
  m.groups = [
    { id: 'g1', objectId: 'o1', cells: [3 * sw3 + 3], bounds: { x0: 3, y0: 3, x1: 4, y1: 4 } },
    { id: 'g2', objectId: 'o2', cells: [3 * sw3 + 15], bounds: { x0: 15, y0: 3, x1: 16, y1: 4 } },
  ];
  api.replaceWorld(w);
  return api.getWorld().maps.find((x) => x.id === m.id);
}

test('框选只收相交的非建筑物件，按高度给主选', () => {
  const m = fixture();
  assert.deepEqual(api.objectsInRect(m, { x: 0, y: 0, w: 7, h: 2 }), ['o2', 'o1']);
  assert.deepEqual(api.objectsInRect(m, { x: 7, y: 2, w: 3, h: 3 }), ['z1']);
  assert.deepEqual(api.objectsInRect(m, { x: 0, y: 5, w: 10, h: 3 }), [], '建筑墙不参与框选');
});

test('整组位移夹在地图内，所有件的相对位置不变', () => {
  const m = fixture();
  assert.deepEqual(api.clampObjectGroupDelta(m, ['o1', 'o2'], -9, 0), { dx: -1, dy: 0 });
  assert.deepEqual(api.clampObjectGroupDelta(m, ['o1', 'o2'], 999, 999), { dx: m.width - 7, dy: m.height - 2 });
});

test('整组删除一次完成，组和记忆一起清；只占一步撤销', () => {
  const m = fixture();
  api.deleteMapObjects(m.id, ['o1', 'o2']);
  let cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.equal(cur.objects.some((o) => o.id === 'o1'), false);
  assert.equal(cur.objects.some((o) => o.id === 'o2'), false);
  assert.ok(cur.objects.some((o) => o.id === 'z1'), '没选中的触发区留下');
  assert.equal(cur.groups.some((g) => g.objectId === 'o1' || g.objectId === 'o2'), false);
  api.undo();
  cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.ok(cur.objects.some((o) => o.id === 'o1'));
  assert.ok(cur.objects.some((o) => o.id === 'o2'));
  assert.equal(cur.groups.filter((g) => g.objectId === 'o1' || g.objectId === 'o2').length, 2);
});

test('删墙连同挂在它上面的门一起删', () => {
  const w = api.emptyWorld();
  const m = w.maps[0];
  m.objects = [
    { ...api.newObject('object', 1, 1, 3, 1), id: 'wall', name: '墙', height: 2.4, geometry: { kind: 'wall', a: { x: 1, y: 1 }, b: { x: 4, y: 1 }, material: 'wall', thickness: 100 } },
    { ...api.newObject('object', 2, 1, 1, 1), id: 'door', name: '门', height: 2.4, opening: { wallId: 'wall', offset: 3, width: 3, openStates: [0] } },
  ];
  api.replaceWorld(w);
  api.deleteMapObjects(m.id, ['wall']);
  const cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.equal(cur.objects.length, 0);
});

test('跨地图复制粘贴：新 id、相对位置和物件贴图组都跟着走', () => {
  const w = api.emptyWorld();
  const src = w.maps[0];
  src.objects = [
    { ...api.newObject('object', 1, 1, 2, 1), id: 'a', name: '桌', height: 1 },
    { ...api.newObject('object', 4, 2, 1, 1), id: 'b', name: '椅', height: 1 },
    { ...api.newObject('object', 1, 6, 3, 1), id: 'wall', name: '墙', height: 2.4, geometry: { kind: 'wall', a: { x: 1, y: 6 }, b: { x: 4, y: 6 }, material: 'wall', thickness: 100 } },
  ];
  const sw3 = src.width * 3;
  src.groups = [
    { id: 'ga', objectId: 'a', cells: [1 * sw3 + 1], bounds: { x0: 1, y0: 1, x1: 2, y1: 2 } },
    { id: 'gb', objectId: 'b', cells: [2 * sw3 + 4], bounds: { x0: 4, y0: 2, x1: 5, y1: 3 } },
  ];
  const dst = JSON.parse(JSON.stringify(src));
  dst.id = 'm2'; dst.name = '二楼'; dst.objects = []; dst.groups = []; dst.tokens = [];
  w.maps.push(dst);
  api.replaceWorld(w);

  assert.equal(api.copyObjectsToClipboard(src.id, ['a', 'b', 'wall']), 2, '墙不复制');
  const ids = api.pasteObjectsFromClipboard('m2', 2, 3);
  assert.ok(Array.isArray(ids));
  assert.equal(ids.length, 2);
  const m2 = api.getWorld().maps.find((x) => x.id === 'm2');
  const pa = m2.objects.find((o) => o.id === ids[0]);
  const pb = m2.objects.find((o) => o.id === ids[1]);
  assert.deepEqual({ x: pa.x, y: pa.y }, { x: 2, y: 3 }, '整组左上角落在目标格');
  assert.deepEqual({ x: pb.x, y: pb.y }, { x: 5, y: 4 }, '相对位置保持');
  assert.notEqual(pa.id, 'a');
  assert.equal(m2.groups.length, 2);
  const ga = m2.groups.find((g) => g.objectId === pa.id);
  assert.ok(ga);
  assert.equal(ga.cells[0], 9 * (m2.width * 3) + 6, '小格坐标跟着平移');
  assert.equal(ga.bounds?.x0, 6);

  api.undo();
  assert.equal(api.getWorld().maps.find((x) => x.id === 'm2').objects.length, 0, '粘贴是一步撤销');
});

test('整组对齐/等距一次完成，建筑墙不会被带着走', () => {
  const m = fixture();
  const wallX = api.getWorld().maps.find((x) => x.id === m.id).objects.find(o => o.id === 'w1').x;
  assert.equal(api.alignObjects(m.id, ['o1', 'o2', 'z1', 'w1'], 'left'), 2);
  let cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.deepEqual(cur.objects.filter(o => ['o1','o2','z1'].includes(o.id)).map(o => o.x), [1, 1, 1]);
  assert.equal(cur.objects.find(o => o.id === 'w1').x, wallX, '墙保持原位');
  api.alignObjects(m.id, ['o1', 'o2', 'z1'], 'top');
  cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.deepEqual(cur.objects.filter(o => ['o1','o2','z1'].includes(o.id)).map(o => o.y), [1, 1, 1]);
  api.undo();
  assert.equal(api.getWorld().maps.find((x) => x.id === m.id).objects.find(o => o.id === 'z1').y, 3);
});

test('整组统一高度/颜色只改普通物件，一步撤销', () => {
  const m = fixture();
  assert.equal(api.setObjectsHeight(m.id, ['o1', 'o2', 'z1', 'w1'], 2.4), 2);
  assert.equal(api.setObjectsColor(m.id, ['o1', 'o2', 'z1', 'w1'], '#123456'), 3);
  let cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.deepEqual(cur.objects.filter(o => ['o1','o2'].includes(o.id)).map(o => o.height), [2.4, 2.4]);
  assert.equal(cur.objects.find(o => o.id === 'z1').height, 0, '触发区不改高度');
  assert.equal(cur.objects.find(o => o.id === 'w1').color === '#123456', false, '墙不改颜色');
  api.undo();
  cur = api.getWorld().maps.find((x) => x.id === m.id);
  assert.equal(cur.objects.find(o => o.id === 'o1').color !== '#123456', true);
});

function comboFixture() {
  const w = api.emptyWorld();
  const m = w.maps[0];
  const wall = { ...api.newObject('object', 0, 0, 4, 1), id: 'wall', name: '墙', height: 2.4, states: ['固定'], blocksWhen: [],
    geometry: { kind: 'wall', a: { x: 0, y: 18 }, b: { x: 12, y: 18 }, material: 'wall', thickness: 100 } };
  const door = { ...api.newObject('object', 0, 0, 1, 1), id: 'door', name: '门', height: 2.4, states: ['关闭', '打开'], blocksWhen: [0],
    opening: { wallId: 'wall', offset: 6, width: 3, openStates: [1] } };
  const cab = { ...api.newObject('object', 1, 5, 2, 1), id: 'cab', name: '柜子', height: 1 };
  const zone = { ...api.newObject('zone', 5, 6, 2, 2), id: 'zone', name: '触发区' };
  m.objects = [wall, door, cab, zone];
  const m2 = JSON.parse(JSON.stringify(m));
  m2.id = 'm2'; m2.name = '二楼'; m2.objects = []; m2.groups = []; m2.tokens = [];
  w.maps.push(m2);
  api.replaceWorld(w);
  return api.getWorld();
}

test('组合模板自动补墙门，整套放下、旋转、镜像', () => {
  const w = comboFixture();
  const cid = api.saveComboFromSelection(w.maps[0].id, ['cab', 'zone', 'door']);
  assert.ok(cid);
  const combo = api.getWorld().combos.find((c) => c.id === cid);
  assert.equal(combo.objects.length, 4, '门自动带上父墙');
  assert.equal(combo.objects.find((o) => o.name === '门').opening.wallId, combo.objects.find((o) => o.geometry)?.id, '模板内墙门引用已重映射');

  assert.doesNotThrow(() => api.checkWorld(api.getWorld()), '组合模板能通过工程校验');
  const ids = api.stampCombo(w.maps[1].id, cid, 2, 2, 0, false);
  assert.ok(Array.isArray(ids));
  const m2 = api.getWorld().maps.find((m) => m.id === 'm2');
  const newWall = m2.objects.find((o) => o.geometry?.kind === 'wall');
  const newDoor = m2.objects.find((o) => o.opening);
  const newCab = m2.objects.find((o) => o.name === '柜子');
  assert.ok(newWall && newDoor && newCab);
  assert.equal(newDoor.opening.wallId, newWall.id);
  assert.deepEqual({ x: newCab.x, y: newCab.y }, { x: 3, y: 2 });
  assert.equal(newWall.geometry.a.y, newWall.geometry.b.y);

  api.stampCombo(w.maps[1].id, cid, 0, 0, 90, false);
  const m3 = api.getWorld().maps.find((m) => m.id === 'm2');
  const rotated = m3.objects.filter((o) => o.geometry?.kind === 'wall').at(-1);
  assert.equal(rotated.geometry.a.x, rotated.geometry.b.x, '旋转 90° 后墙变竖');
  const rotDoor = m3.objects.filter((o) => o.opening).at(-1);
  assert.equal(rotDoor.opening.wallId, rotated.id);
  assert.equal(m3.objects.filter((o) => o.name === '柜子').at(-1).w, 1, '2×1 旋转后变 1×2');

  api.stampCombo(w.maps[1].id, cid, 0, 0, 0, true);
  const m4 = api.getWorld().maps.find((m) => m.id === 'm2');
  const mirrored = m4.objects.filter((o) => o.geometry?.kind === 'wall').at(-1);
  const mirrorDoor = m4.objects.filter((o) => o.opening && o.opening.wallId === mirrored.id)[0];
  assert.ok(mirrorDoor, '镜像后门仍挂在同一条墙上');
  assert.ok(mirrorDoor.opening.offset >= 0);

  api.undo();
  assert.equal(api.getWorld().maps.find((m) => m.id === 'm2').objects.filter((o) => o.geometry?.kind === 'wall').length, 2, '镜像那次一步撤销');
});
