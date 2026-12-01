// 素材的用途标注：导入时按文件名猜一次，选图时挡掉不合用的，写的时候再把一道关。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-mediaslot-'));
const bundle = join(temp, 'slot.cjs');
await build({
  stdin: {
    contents: `export * from './src/runtime/mediaSlot'; export * from './src/runtime/actions'; export * from './src/core/store'; export * from './src/core/defaults';`,
    resolveDir: root,
  },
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

const img = (id, name, role) => ({ id, name, mime: 'image/png', size: 10, ...(role ? { role } : {}) });

test('按文件名猜用途：界里真用到的那些名字都要认对', () => {
  const cases = [
    ['香草花台-顶视', 'top'],
    ['木柜-顶视.png', 'top'],
    ['香草花台-立面', 'front'],
    ['木柜-立面', 'front'],
    ['阿元-立绘-正面', 'token'], // 不能因为“正面”就认成立面
    ['阿元-走图正面', 'token'],
    ['柜子-影子', 'shadow'],
    ['床-影子', 'shadow'],
    ['墙皮-鼠尾草绿+橡木护墙板', 'wall'],
    ['墙顶-灰泥压顶', 'wall'], // 有“顶”但不是俯视图
    ['门扇-橡木双板', 'wall'],
    ['窗-奶油框四格', 'wall'],
    ['地板-暖米石砖 4×4', 'floor'],
    ['背景音乐.mp3', undefined],
    ['', undefined],
  ];
  for (const [name, want] of cases) assert.equal(api.guessRole(name), want, name);
});

test('没标用途的一律放行；标了的按接受表判断', () => {
  const slots = ['top', 'front', 'shadow', 'wall', 'floor', 'token'];
  for (const slot of slots) assert.equal(api.fitsSlot({}, slot), true, `未标 → ${slot}`);
  assert.equal(api.fitsSlot({ role: 'top' }, 'top'), true);
  assert.equal(api.fitsSlot({ role: 'top' }, 'front'), false);
  assert.equal(api.fitsSlot({ role: 'front' }, 'wall'), true, '墙皮本来就是立面');
  assert.equal(api.fitsSlot({ role: 'front' }, 'top'), false);
  assert.equal(api.fitsSlot({ role: 'floor' }, 'top'), true, '地面图就是俯视图，只是要拼缝');
  assert.equal(api.fitsSlot({ role: 'front' }, 'token'), true, '立面图可以当立绘用');
  assert.equal(api.fitsSlot({ role: 'token' }, 'front'), false, '反过来不行：立绘不能当墙的立面');
  assert.equal(api.fitsSlot({ role: 'token' }, 'top'), false);
});

test('理由里把两张图和两个位置都说清楚', () => {
  const media = img('m1', '木柜-立面', 'front');
  const problem = api.slotProblem(media, 'top');
  assert.ok(problem?.includes('木柜-立面'));
  assert.ok(problem?.includes('立面图'));
  assert.ok(problem?.includes('顶图'));
  assert.equal(api.slotProblem(media, 'front'), null);
  assert.equal(api.slotProblem(undefined, 'top'), null, '找不到媒体不归这里管');
});

test('未标用途的老工程照旧能套', () => {
  const w = api.emptyWorld();
  w.maps[0].objects = [{ ...api.newObject('object', 1, 1, 2, 1), id: 'o1', name: '柜子', height: 1 }];
  w.media = [img('m-old', '柜顶', undefined)];
  api.replaceWorld(w);
  const changed = api.applyObjectLook(w.maps[0].id, ['o1'], { topMediaId: 'm-old' });
  assert.deepEqual(changed, ['o1']);
});

test('批量套图拒绝把立面图塞进顶图，也不留半个组', () => {
  const w = api.emptyWorld();
  w.maps[0].objects = [{ ...api.newObject('object', 2, 2, 2, 1), id: 'o1', name: '柜子', height: 1 }];
  w.media = [img('m-front', '柜子-立面', 'front'), img('m-top', '柜子-顶视', 'top')];
  api.replaceWorld(w);
  const mapId = w.maps[0].id;
  assert.deepEqual(api.applyObjectLook(mapId, ['o1'], { topMediaId: 'm-front' }), [], '立面不能当顶图');
  assert.equal(api.getWorld().maps[0].groups?.length ?? 0, 0, '什么都没写进去');
  assert.deepEqual(api.applyObjectLook(mapId, ['o1'], { topMediaId: 'm-top', frontMediaId: 'm-front' }), ['o1']);
  const g = api.getWorld().maps[0].groups?.find((x) => x.objectId === 'o1');
  assert.equal(g?.texture?.mediaId, 'm-top');
  assert.equal(g?.texture?.frontMediaId, 'm-front');
  assert.deepEqual(api.applyObjectLook(mapId, ['o1'], { frontMediaId: 'm-top' }), [], '俯视图不能当立面');
});

test('单件立面挂了俯视图，返回的就是那句理由', () => {
  const w = api.emptyWorld();
  w.maps[0].objects = [{ ...api.newObject('object', 1, 1, 1, 1), id: 'o1', name: '花台', height: 1 }];
  w.media = [img('m-top', '花台-顶视', 'top'), img('m-side', '花台-立面', 'front')];
  api.replaceWorld(w);
  const mapId = w.maps[0].id;
  assert.equal(api.setObjectFrontTexture(mapId, 'o1', 'm-side'), '先给物件选一张顶视图', '还没顶图');
  api.applyObjectLook(mapId, ['o1'], { topMediaId: 'm-top' });
  const err = api.setObjectFrontTexture(mapId, 'o1', 'm-top');
  assert.ok(err?.includes('俯视图'), err);
  assert.equal(api.setObjectFrontTexture(mapId, 'o1', 'm-side'), null);
});

test('贴图组只收地面图；立面图被挡下时组上什么也没变', () => {
  const w = api.emptyWorld();
  w.media = [img('m-floor', '地板-暖米石砖', 'floor'), img('m-front', '墙皮-灰绿漆', 'front')];
  api.replaceWorld(w);
  const map = api.getWorld().maps[0];
  const id = api.addCellGroup(map.id);
  api.setCellGroupTexture(map.id, id, 'm-floor');
  const g = () => api.getWorld().maps[0].groups.find((x) => x.id === id);
  assert.equal(g()?.texture?.mediaId, 'm-floor');
  api.setCellGroupTexture(map.id, id, 'm-front');
  assert.equal(g()?.texture?.mediaId, 'm-floor', '挡下来，别把地面图换成墙皮');
});

test('非图片不解尺寸，直接给空', async () => {
  const dims = await api.imageDims(new Blob(['x'], { type: 'audio/mpeg' }));
  assert.deepEqual(dims, {});
});

test('挑图分组：能用的和不能用的分开，但一张都不丢', () => {
  const items = [
    { id: 'a', name: '床-顶视', role: 'top' },
    { id: 'b', name: '墙皮-灰绿漆', role: 'wall' },
    { id: 'c', name: '阿元-走图正面', role: 'token' },
    { id: 'd', name: '没标用途', role: undefined },
  ];
  const wall = api.splitPickable(items, 'wall');
  assert.deepEqual(wall.ok.map((m) => m.id).sort(), ['b', 'd'], '墙皮只收墙件/没标的');
  assert.deepEqual(wall.blocked.map((m) => m.id).sort(), ['a', 'c']);
  const top = api.splitPickable(items, 'top');
  assert.deepEqual(top.ok.map((m) => m.id).sort(), ['a', 'd']);
  assert.equal(wall.ok.length + wall.blocked.length, items.length, '不许把图藏掉');
});

test('墙皮平铺宽：填了会存下来，填 0 就回到拉伸', () => {
  const w = api.emptyWorld();
  w.media = [img('m-wall', '墙皮-灰绿漆', 'wall')];
  api.replaceWorld(w);
  const mapId = api.getWorld().maps[0].id;
  api.setMapWallSkin(mapId, { mediaId: 'm-wall', tile: 128 });
  assert.equal(api.getWorld().maps[0].wallSkin?.tile, 128);
  api.setMapWallSkin(mapId, { mediaId: 'm-wall', tile: 0 });
  assert.equal(api.getWorld().maps[0].wallSkin?.tile, undefined, '0 = 拉伸，不写进工程');
});
