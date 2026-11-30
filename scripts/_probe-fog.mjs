// 试玩里“亮区是阶梯状”的离线复现：走同一个 store.update 路径，把每步之后的 fog 打出来。
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-pf-'));
const bundle = join(temp, 'pf.cjs');
await build({ stdin: { contents: `export * from './src/core/store'; export * from './src/core/defaults'; export * from './src/scene/vision'; export * from './src/scene/visionPlan';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} moveTo() {} lineTo() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);

const raw = JSON.parse(await readFile(new URL('../../美术重构试验/验证工程/world.json', import.meta.url), 'utf8'));
const home = raw.maps.find(m => m.id === 'map-home');
home.autoFog = true;                       // 试玩会强制打开
home.fog.fill(1);                          // 作者的 fog 全是 1（整屋可见）
api.replaceWorld(raw);

const grid = () => {
  const m = api.getWorld().maps.find(x => x.id === 'map-home');
  const W = m.width;
  const sym = (v) => (v === 1 ? '#' : v === 2 ? '.' : ' ');
  const out = [];
  for (let y = 0; y < m.height; y++) {
    let line = '';
    for (let x = 0; x < W; x++) line += sym(m.fog[y * W + x]);
    out.push(String(y).padStart(2) + ' ' + line);
  }
  return out.join('\n');
};
const pos = (id) => {
  const t = api.getWorld().maps.find(x => x.id === 'map-home').tokens.find(t => t.id === id);
  return t ? `${t.x},${t.y}` : '??';
};
const walk = (id, dx, dy) => api.update((d) => {
  const t = d.maps.find(x => x.id === 'map-home').tokens.find(t => t.id === id);
  t.x += dx; t.y += dy;
});

console.log('半径 VISION_RADIUS_CELLS =', api.VISION_RADIUS_CELLS ?? '(未导出)');
console.log('t-a 起点', pos('t-a'));
console.log(grid());
for (const [dx, dy] of [[-1, 0], [0, -1], [-1, 0], [-1, 0]]) {
  walk('t-a', dx, dy);
  console.log(`\n走 (${dx},${dy}) 后 t-a=${pos('t-a')}`);
  console.log(grid());
}
await rm(temp, { recursive: true, force: true });
