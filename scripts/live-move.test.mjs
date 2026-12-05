// 正式带团的自由移动：走一格、转身、碰撞/高低差、暂停、观众、触发区。
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-live-move-'));
const bundle = join(temp, 'live-move.cjs');
await build({
  stdin: {
    contents: `export * from './src/core/store';
export * from './src/core/defaults';
export * from './src/runtime/sync';
export * from './src/runtime/liveMove';`,
    resolveDir: root,
  },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const storage = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.crypto ??= (await import('node:crypto')).webcrypto;
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

function setup(facing = '东') {
  const w = api.emptyWorld();
  const map = w.maps[0];
  map.autoFog = false;
  map.spawn = { x: 4, y: 4 };
  map.tokens = [{ id: 't1', pcId: 'pc', name: '甲', color: '#fff', x: 4, y: 4, facing }];
  w.party = [{ id: 'pc', name: '甲', tags: [], color: '#fff' }];
  w.playerMapId = map.id;
  api.replaceWorld(w);
  api.setUI({ mode: 'run', mapId: map.id, liveMove: { enabled: true, paused: [] } });
  api.registerOnlinePlayer('b1', 'pc');
  return api.getWorld().maps[0].id;
}

const token = (mapId) => api.getWorld().maps.find((m) => m.id === mapId).tokens.find((t) => t.id === 't1');

test('正式带团：换方向直接转身并走一格', () => {
  const mapId = setup('东');
  api.onMove({ type: 'move', dx: 0, dy: -1 }, 'b1');
  assert.equal(token(mapId).facing, '北');
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 3], '不需要第二下才走');

  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.equal(token(mapId).facing, '东');
  assert.deepEqual([token(mapId).x, token(mapId).y], [5, 3]);
});

test('正式带团：墙、坑、高低差都拒绝，棋子不动', () => {
  const fillFine = (m, x, y, id) => {
    m.cells[y * m.width + x] = id;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      m.fineCells[(y * 3 + sy) * m.width * 3 + x * 3 + sx] = id;
    }
  };
  for (const [label, mutate] of [
    ['墙', (m) => fillFine(m, 5, 4, 'wall')],
    ['坑', (m) => fillFine(m, 5, 4, 'hole')],
    ['高低差', (m) => { m.heights = new Array(m.width * m.height).fill(0); m.heights[4 * m.width + 5] = 1; }],
  ]) {
    const mapId = setup('东');
    api.update((d) => mutate(d.maps.find((m) => m.id === mapId)));
    api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
    assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], label);
  }
});

test('正式带团：暂停、非带团模式、观众都不能动', () => {
  let mapId = setup('东');
  api.setLivePlayerPaused('pc', true);
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], '暂停');

  api.setLivePlayerPaused('pc', false);
  api.setUI({ mode: 'edit' });
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], '编辑模式');

  mapId = setup('东');
  api.registerOnlinePlayer('s1', 'pc', true);
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 's1');
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], '观众');
});

test('正式带团：走进触发区会落日志', () => {
  const mapId = setup('东');
  api.update((d) => {
    const m = d.maps.find((x) => x.id === mapId);
    const zone = api.newObject('zone', 5, 4, 1, 1);
    zone.name = '门厅';
    m.objects.push(zone);
  });
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.deepEqual([token(mapId).x, token(mapId).y], [5, 4]);
  assert.ok(api.getWorld().log.some((l) => l.text.includes('门厅')), '进区日志');
});

test('主持端限流：1000ms 内第 13 步被拒，窗口过后恢复', async () => {
  const mapId = setup('东');
  // 左右来回走，位置一直合法；12 步是限额内的最后一步。
  for (let i = 0; i < 6; i++) {
    api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
    api.onMove({ type: 'move', dx: -1, dy: 0 }, 'b1');
  }
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], '12 步都放行，回到原位');

  // 第 13 步落在同一个窗口里，必须被拒；棋子不能动。
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.deepEqual([token(mapId).x, token(mapId).y], [4, 4], '第 13 步被限流');

  // 过了 1000ms 窗口重新计数，可以继续走。
  await new Promise((r) => setTimeout(r, 1050));
  api.onMove({ type: 'move', dx: 1, dy: 0 }, 'b1');
  assert.equal(token(mapId).x, 5, '窗口重置后能继续走');
});
