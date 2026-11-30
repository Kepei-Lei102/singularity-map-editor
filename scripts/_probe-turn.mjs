// 端到端：开 autoFog 后只“转身”不移动，雾会不会跟着换。应等于同一位置面朝西的视线结果。
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-turn-'));
const bundle = join(temp, 't.cjs');
await build({ stdin: { contents: `export * from './src/core/store'; export * from './src/core/defaults'; export * from './src/scene/perception'; export * from './src/scene/sight';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} moveTo() {} lineTo() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);

const raw = JSON.parse(await readFile(new URL('../../美术重构试验/验证工程/world.json', import.meta.url), 'utf8'));
const home = raw.maps.find(m => m.id === 'map-home');
home.autoFog = true;
home.fog.fill(0);                       // 干净起点：只有真看见的格子才会变 1
const t = home.tokens.find(x => x.id === 't-a');
t.x = 5; t.y = 5; delete t.facing;
api.replaceWorld(raw);

const m = () => api.getWorld().maps.find(x => x.id === 'map-home');
const dump = () => {
  const map = m(), W = map.width;
  const out = [];
  for (let y = 3; y <= 9; y++) {
    let line = '';
    for (let x = 3; x <= 12; x++) line += map.fog[y * W + x] === 1 ? '#' : map.fog[y * W + x] === 2 ? '+' : ' ';
    out.push(String(y).padStart(2) + ' ' + line);
  }
  return out.join('\n');
};

console.log('== 开局（无朝向，全向）==');
console.log(dump());
api.update((d) => { const tk = d.maps.find(x => x.id === 'map-home').tokens.find(x => x.id === 't-a'); tk.facing = '西'; });
console.log('\n== 只转身（没移动）==');
console.log(dump());

const vis = api.detailedVisionRulebook(api.getWorld(), m(), [{ x: 5, y: 5, facing: '西' }]);
let diff = 0;
for (let i = 0; i < vis.length; i++) {
  const fog = m().fog[i];
  const want = vis[i] ? 1 : fog === 1 ? 2 : fog;
  if (fog !== want) diff++;
}
console.log('\n与「面朝西」整图视线不一致的格数:', diff);
await rm(temp, { recursive: true, force: true });
