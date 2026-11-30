import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-cone-'));
const bundle = join(temp, 'c.cjs');
await build({ stdin: { contents: `export * from './src/scene/perception'; export * from './src/scene/sight';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} moveTo() {} lineTo() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);
const raw = JSON.parse(await readFile('/Users/kepeilei/Desktop/创作/Through_Singularity/美术重构试验/验证工程/world.json', 'utf8'));
const m = raw.maps.find(x => x.id === 'map-home');
const show = (vis, title) => {
  console.log(`\n== ${title} ==`);
  for (let y = Math.max(0, 3); y <= Math.min(m.height - 1, 9); y++) {
    let line = '';
    for (let x = 3; x <= 12; x++) line += vis[y * m.width + x] ? '#' : '.';
    console.log(String(y).padStart(2) + ' ' + line);
  }
};
console.log('VISION_RADIUS_CELLS =', api.VISION_RADIUS_CELLS, ' VISION_BUDGET =', api.VISION_BUDGET);
show(api.detailedVisionRulebook(raw, m, [{ x: 5, y: 5, facing: '西' }]), '白板 pc @ (5,5) 面朝西');
show(api.detailedVisionRulebook(raw, m, [{ x: 5, y: 5 }]), '同一个 pc，没有朝向（试玩开局）');
await rm(temp, { recursive: true, force: true });
