// 批量套图：一次 update、一个撤销步，把同一份外观落到多个物件上。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-objectlook-'));
const bundle = join(temp, 'look.cjs');
await build({
  stdin: { contents: `export * from './src/runtime/actions'; export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root },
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

const texTop = { id: 'm-top', name: '柜顶', mime: 'image/png', size: 10 };
const texFront = { id: 'm-front', name: '柜正', mime: 'image/png', size: 10 };
const notImage = { id: 'm-snd', name: '音效', mime: 'audio/mpeg', size: 10 };

function fixture() {
  const w = api.emptyWorld();
  const m = w.maps[0];
  m.objects = [
    { ...api.newObject('object', 1, 1, 2, 1), id: 'o1', name: '柜子', height: 1 },
    { ...api.newObject('object', 4, 1, 2, 1), id: 'o2', name: '柜子2', height: 1 },
    { ...api.newObject('object', 7, 1, 2, 1), id: 'o3', name: '柜子3', height: 1 },
    { ...api.newObject('object', 1, 5, 3, 1), id: 'w1', name: '墙', height: 2.4, geometry: { kind: 'wall', a: { x: 1, y: 5 }, b: { x: 4, y: 5 }, material: 'wall', thickness: 100 } },
    { ...api.newObject('zone', 9, 5, 1, 1), id: 'z1', name: '触发区' },
  ];
  w.media = [texTop, texFront, notImage];
  api.replaceWorld(w);
  return api.getWorld().maps.find((x) => x.id === m.id);
}

const groupOf = (mapId, objectId) => api.getWorld().maps.find((x) => x.id === mapId)?.groups?.find((g) => g.objectId === objectId);
const mapOf = () => api.getWorld().maps[0];

test('一次套同一张顶图：每件都建组、按脚印铺、返回改到的 id', () => {
  const map = fixture();
  const changed = api.applyObjectLook(map.id, ['o1', 'o2', 'o3'], { topMediaId: 'm-top' });
  assert.deepEqual(changed, ['o1', 'o2', 'o3']);
  for (const id of ['o1', 'o2', 'o3']) {
    const g = groupOf(map.id, id);
    assert.equal(g?.texture?.mediaId, 'm-top');
    assert.equal(g?.texture?.fit, 'fill');
    assert.equal(g?.cells.length, 18, '两个脚印格 = 18 个小格');
    assert.ok(g?.bounds);
  }
});

test('建筑墙和触发区被跳过，不返回也不建组', () => {
  const map = fixture();
  const changed = api.applyObjectLook(map.id, ['w1', 'z1', 'o1'], { topMediaId: 'm-top' });
  assert.deepEqual(changed, ['o1']);
  assert.equal(groupOf(map.id, 'w1'), undefined);
  assert.equal(groupOf(map.id, 'z1'), undefined);
});

test('整个批量只占一个撤销步', () => {
  const map = fixture();
  api.applyObjectLook(map.id, ['o1', 'o2', 'o3'], { topMediaId: 'm-top' });
  assert.ok(groupOf(map.id, 'o1') && groupOf(map.id, 'o2') && groupOf(map.id, 'o3'));
  api.undo();
  assert.equal(mapOf().groups?.length ?? 0, 0, '一步退回，三件一起没了');
});

test('立面图只落在已经有顶图的物件上；摘顶图会把整组一起摘掉', () => {
  const map = fixture();
  api.applyObjectLook(map.id, ['o1'], { topMediaId: 'm-top' });
  const changed = api.applyObjectLook(map.id, ['o1', 'o2'], { frontMediaId: 'm-front' });
  assert.deepEqual(changed, ['o1'], 'o2 还没顶图，立面无处可贴');
  assert.equal(groupOf(map.id, 'o1')?.texture?.frontMediaId, 'm-front');
  api.applyObjectLook(map.id, ['o1', 'o2'], { topMediaId: null });
  assert.equal(groupOf(map.id, 'o1'), undefined);
});

test('照主选复制：顶图、立面、铺法、不透明度、立面高一起过去', () => {
  const map = fixture();
  api.applyObjectLook(map.id, ['o1'], { topMediaId: 'm-top', frontMediaId: 'm-front', fit: 'contain', opacity: 0.6, artHeight: 1.8 });
  const changed = api.copyObjectLook(map.id, 'o1', ['o1', 'o2', 'o3']);
  assert.deepEqual(changed, ['o2', 'o3'], '主选自己不重复写');
  for (const id of ['o2', 'o3']) {
    const g = groupOf(map.id, id);
    assert.equal(g?.texture?.mediaId, 'm-top');
    assert.equal(g?.texture?.frontMediaId, 'm-front');
    assert.equal(g?.texture?.fit, 'contain');
    assert.equal(g?.texture?.opacity, 0.6);
    assert.equal(api.getWorld().maps[0].objects.find((o) => o.id === id)?.artHeight, 1.8);
  }
});

test('主选没有外观时复制不写任何东西', () => {
  const map = fixture();
  assert.deepEqual(api.copyObjectLook(map.id, 'o1', ['o2', 'o3']), []);
  assert.equal(api.getWorld().maps[0].groups?.length ?? 0, 0);
});

test('非图片、越界的值、空名单都被拒', () => {
  const map = fixture();
  assert.deepEqual(api.applyObjectLook(map.id, ['o1'], { topMediaId: 'm-snd' }), []);
  assert.deepEqual(api.applyObjectLook(map.id, ['o1'], { topMediaId: 'm-missing' }), []);
  assert.deepEqual(api.applyObjectLook(map.id, ['o1'], { artHeight: 9 }), []);
  assert.deepEqual(api.applyObjectLook(map.id, ['o1'], { fit: 'stretch' }), []);
  assert.deepEqual(api.applyObjectLook(map.id, [], { topMediaId: 'm-top' }), []);
  assert.deepEqual(api.applyObjectLook(map.id, ['nope'], { topMediaId: 'm-top' }), []);
});

test('重复 id 只算一次；新上传的 media 会顺手登记', () => {
  const map = fixture();
  const fresh = { id: 'm-new', name: '刚传的', mime: 'image/png', size: 5 };
  const changed = api.applyObjectLook(map.id, ['o1', 'o1', 'o2'], { topMediaId: 'm-new' }, fresh);
  assert.deepEqual(changed, ['o1', 'o2']);
  assert.ok(api.getWorld().media.some((m) => m.id === 'm-new'));
});

test('多选选择里的 id 去重，且包含主选', () => {
  assert.deepEqual(api.selectedObjectIds({ type: 'object', mapId: 'm', id: 'a' }), ['a']);
  assert.deepEqual(api.selectedObjectIds({ type: 'object', mapId: 'm', id: 'a', ids: ['b', 'a'] }), ['a', 'b']);
  assert.deepEqual(api.selectedObjectIds(null), []);
  assert.deepEqual(api.selectedObjectIds({ type: 'token', mapId: 'm', id: 't' }), []);
});
