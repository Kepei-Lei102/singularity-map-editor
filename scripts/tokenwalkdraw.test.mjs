// 走图条到底画没画上去：拿假 ctx 记录 drawImage，位置一变就该换成走图条、逐帧推进，停下回静态帧。
// 和 tokenwalk.test.mjs 互补：那边测 tokenFrameOf 的取帧规则，这边测真的交给 drawImage 的图与源矩形。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-tokenwalkdraw-'));
const bundle = join(temp, 'walkdraw.cjs');
await build({
  stdin: { contents: `export * from './src/core/store'; export * from './src/core/defaults'; export * from './src/scene/render';`, resolveDir: root },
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
const origPerformance = globalThis.performance;
after(() => {
  globalThis.performance = origPerformance;
  return rm(temp, { recursive: true, force: true });
});

const still = { tag: 'S', naturalWidth: 400, naturalHeight: 300 };
const sheet = { tag: 'W', naturalWidth: 400, naturalHeight: 300 };

function ctxRecorder() {
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic', lineJoin: 'miter' };
  const stack = [];
  const calls = { fillRect: [], drawImage: [], fillText: [] };
  const ctx = new Proxy(state, {
    get(t, p) {
      if (p === 'measureText') return (text) => ({ width: String(text).length * 6 });
      if (p === 'save') return () => stack.push({ ...t });
      if (p === 'restore') return () => { if (stack.length) Object.assign(t, stack.pop()); };
      if (p === 'fillRect') return (...args) => calls.fillRect.push({ style: t.fillStyle, args });
      if (p === 'drawImage') return (...args) => calls.drawImage.push({ alpha: t.globalAlpha, args });
      if (p === 'fillText') return (text, ...args) => calls.fillText.push({ text, style: t.fillStyle, args });
      if (p in t) return t[p];
      return () => undefined;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
  return { ctx, calls };
}

function fixture(tokenId = 't1') {
  const w = api.emptyWorld();
  const m = w.maps[0];
  m.fog.fill(1);
  m.seen.cells = m.cells.slice();
  m.tokens = [{
    id: tokenId, pcId: null, name: '甲', color: '#4a90d9', x: 5, y: 5, facing: '南',
    art: {
      down: 'T-down', up: 'T-up', side: 'T-side', height: 2,
      walk: { down: 'W-down', up: 'W-up', side: 'W-side', cols: 4, fps: 8 },
    },
  }];
  api.replaceWorld(w);
  return api.getWorld().maps.find((x) => x.id === m.id);
}

const setNow = (t) => { globalThis.performance = { now: () => t }; };
const mapOf = (id) => api.getWorld().maps.find((x) => x.id === id);

function renderOnce(map, t) {
  setNow(t);
  const rec = ctxRecorder();
  api.render(rec.ctx, 640, 480, 1, api.getWorld(), map, { zoom: 4, panX: 0, panY: 0 }, {
    mode: 'edit', selection: null, preview: null, hover: null, brush: 1, tool: 'select', pending: null, showFog: false,
    numbers: false, rulers: false, imageOf: (id) => (id === 'W-down' ? sheet : id === 'T-down' ? still : undefined),
  });
  return rec.calls;
}

test('站着画静态帧，走起来画走图条并逐帧推进', () => {
  const map = fixture('t-a');
  const tokId = 't-a';
  const t0 = 1000;
  const standing = renderOnce(map, t0);
  assert.deepEqual(standing.drawImage.map((c) => c.args[0].tag), ['S'], '站着是静态立绘');

  api.update((d) => { d.maps[0].tokens.find((t) => t.id === tokId).x = 6; });
  const moving = mapOf(map.id);
  const walking = renderOnce(moving, t0 + 150);
  assert.deepEqual(walking.drawImage.map((c) => c.args[0].tag), ['W'], '位置一变就该换走图条');
  // 走图条 4 列：1150ms 时 floor(1150/125) % 4 = 1，源矩形取第 2 列
  const srcW = 400 / 4;
  assert.deepEqual(walking.drawImage[0].args.slice(1, 5), [srcW, 0, srcW, 300], '源矩形按列取，不是整张条');

  const cols = [150, 200, 275, 350].map((ms) => renderOnce(moving, t0 + ms).drawImage[0].args[1] / srcW);
  assert.deepEqual(cols, [1, 1, 2, 2], '按 fps 逐帧推进');
});

test('停下来 260ms 后回到静态帧', () => {
  const map = fixture('t-b');
  const tokId = 't-b';
  renderOnce(map, 2000);
  api.update((d) => { d.maps[0].tokens.find((t) => t.id === tokId).y = 6; });
  const moved = mapOf(map.id);
  assert.deepEqual(renderOnce(moved, 2100).drawImage.map((c) => c.args[0].tag), ['W']);
  assert.deepEqual(renderOnce(moved, 2250).drawImage.map((c) => c.args[0].tag), ['W'], '260ms 内都算在走');
  assert.deepEqual(renderOnce(moved, 2400).drawImage.map((c) => c.args[0].tag), ['S'], '停稳后回静态帧');
});

test('没有走图条的角色走动时不换图', () => {
  const map = fixture('t-c');
  const tokId = 't-c';
  api.update((d) => { d.maps[0].tokens.find((t) => t.id === tokId).art.walk = undefined; });
  const plain = mapOf(map.id);
  renderOnce(plain, 3000);
  api.update((d) => { d.maps[0].tokens.find((t) => t.id === tokId).x = 6; });
  const moved = mapOf(map.id);
  assert.deepEqual(renderOnce(moved, 3050).drawImage.map((c) => c.args[0].tag), ['S']);
});
