import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-tokenwalk-'));
const bundle = join(temp, 'render.cjs');
await build({
  stdin: { contents: `export { tokenFrameOf } from './src/scene/render';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const storage = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
const { tokenFrameOf } = createRequire(import.meta.url)(bundle);

after(async () => { await rm(temp, { recursive: true, force: true }); });

test('没有立绘就没有帧', () => {
  assert.equal(tokenFrameOf(undefined, 'down', 0, true), null);
});

test('只有静态帧：站着和走着都画同一张', () => {
  const art = { down: 'a-down', height: 2 };
  assert.deepEqual(tokenFrameOf(art, 'down', 0, false), { id: 'a-down', col: 0, cols: 1, sheet: false });
  assert.deepEqual(tokenFrameOf(art, 'down', 999, true), { id: 'a-down', col: 0, cols: 1, sheet: false });
});

test('走图按 fps 循环四列', () => {
  const art = { down: 'a-down', walk: { down: 'walk-down', side: 'walk-side', cols: 4, fps: 8 } };
  const cols = [0, 125, 250, 375, 500].map((t) => tokenFrameOf(art, 'down', t, true).col);
  assert.deepEqual(cols, [0, 1, 2, 3, 0]);
});

test('走图只在这个方向有帧条时才用；别的方向退回静态帧', () => {
  const art = { down: 'a-down', up: 'a-up', walk: { down: 'walk-down', cols: 4, fps: 8 } };
  assert.equal(tokenFrameOf(art, 'down', 130, true).id, 'walk-down');
  const up = tokenFrameOf(art, 'up', 130, true);
  assert.deepEqual(up, { id: 'a-up', col: 0, cols: 1, sheet: false });
});

test('朝西走的是侧面帧条，帧数按 cols 切', () => {
  const art = { side: 'a-side', walk: { side: 'walk-side', cols: 4, fps: 10 } };
  const f = tokenFrameOf(art, 'side', 350, true);
  assert.equal(f.id, 'walk-side');
  assert.equal(f.cols, 4);
  assert.equal(f.col, 3);
});
