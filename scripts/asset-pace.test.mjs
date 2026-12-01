import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-asset-pace-'));
const bundle = join(temp, 'asset-pace.cjs');
await build({
  stdin: { contents: `export * from './src/runtime/assets';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
after(() => rm(temp, { recursive: true, force: true }));
const api = createRequire(import.meta.url)(bundle);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 可控时钟用：这个 tick 永远拿真实的 setTimeout（测试里会把 globalThis.setTimeout 换成假的）。
const realSetTimeout = globalThis.setTimeout;
const tick = () => new Promise((r) => realSetTimeout(r, 0));

test('两个 binding 按轮转拿全局 token，不会一个占满', async () => {
  const pacer = new api.AssetPacer();
  const seen = [];
  await Promise.all([0, 1, 2, 3].map((i) => pacer.wait(i % 2 === 0 ? 'a' : 'b', api.ASSET_PACE_MS).then(() => seen.push(i % 2 === 0 ? 'a' : 'b'))));
  assert.deepEqual(seen, ['a', 'b', 'a', 'b']);
});

// 下面两条用可控时钟：pacer 靠 Date.now 判断「离上次发放够不够」，靠 setTimeout 排下一次 pump。
// 换成假时钟以后，钉的是节奏规则本身，不受并行跑测试时的调度延迟影响
// （之前并行时出现过记录间隔 31ms 的假红：不是节奏漏了，是 then 回调晚到）。
function withFakeClock(run) {
  const realNow = Date.now, realST = globalThis.setTimeout, realCT = globalThis.clearTimeout;
  let now = 1000;
  const timers = [];
  Date.now = () => now;
  globalThis.setTimeout = (fn, ms) => { timers.push({ at: now + Math.max(0, Number(ms) || 0), fn }); return timers.length; };
  globalThis.clearTimeout = () => {};
  const advance = async () => {
    while (timers.length) {
      const next = timers.shift();
      now = next.at;
      next.fn();
      await tick();
    }
  };
  return (async () => {
    try { await run({ pacer: new api.AssetPacer(), timers, advance, now: () => now }); }
    finally { Date.now = realNow; globalThis.setTimeout = realST; globalThis.clearTimeout = realCT; }
  })();
}

test('单 binding 两块之间至少隔基线 45ms', async () => {
  await withFakeClock(async ({ pacer, timers, advance, now }) => {
    const granted = [];
    pacer.wait('solo', api.ASSET_PACE_MS).then(() => granted.push(now()));
    pacer.wait('solo', api.ASSET_PACE_MS).then(() => granted.push(now()));
    await tick();
    assert.deepEqual(granted, [1000], '第一条立刻发，第二条要等');
    await advance();
    assert.equal(granted.length, 2, '第二条要发出来');
    assert.equal(granted[1] - granted[0], api.ASSET_PACE_MS, `间隔 ${granted[1] - granted[0]}ms`);
    assert.equal(timers.length, 0);
  });
});

test('全局 token 连续发时约 20ms 一块', async () => {
  await withFakeClock(async ({ pacer, advance, now }) => {
    const granted = [];
    for (const b of ['g0', 'g1', 'g2']) pacer.wait(b, 0).then(() => granted.push(now()));
    await tick();
    assert.deepEqual(granted, [1000], '第一条立刻发');
    await advance();
    assert.equal(granted.length, 3);
    const gaps = [granted[1] - granted[0], granted[2] - granted[1]];
    assert.deepEqual(gaps, [api.ASSET_GLOBAL_TOKEN_MS, api.ASSET_GLOBAL_TOKEN_MS], `gap=${gaps.join(',')}`);
  });
});

test('12 个 binding 各 2 个 job 都能拿到 token', async () => {
  const pacer = new api.AssetPacer();
  const counts = new Map();
  await Promise.all(Array.from({ length: 24 }, (_, i) => {
    const binding = `b${i % 12}`;
    return pacer.wait(binding, api.ASSET_PACE_MS).then(() => counts.set(binding, (counts.get(binding) ?? 0) + 1));
  }));
  assert.equal(counts.size, 12);
  for (const [binding, n] of counts) assert.equal(n, 2, binding);
});

test('同一个 binding 的第二个 job 会让别的 binding 插进来', async () => {
  const pacer = new api.AssetPacer();
  const seen = [];
  await Promise.all([
    pacer.wait('a', api.ASSET_PACE_MS).then(() => seen.push('a1')),
    pacer.wait('a', api.ASSET_PACE_MS).then(() => seen.push('a2')),
    pacer.wait('b', api.ASSET_PACE_MS).then(() => seen.push('b')),
  ]);
  assert.deepEqual(seen, ['a1', 'b', 'a2']);
});


test('两个 binding 同时 ready 时选上次发得更早的，不是 FIFO', async () => {
  const pacer = new api.AssetPacer();
  const seen = [];
  await pacer.wait('b', 0).then(() => seen.push('b1'));
  await pacer.wait('a', 0).then(() => seen.push('a1'));
  const pa = pacer.wait('a', 0).then(() => seen.push('a2'));
  const pb = pacer.wait('b', 0).then(() => seen.push('b2'));
  await Promise.all([pa, pb]);
  assert.deepEqual(seen, ['b1', 'a1', 'b2', 'a2']);
});
