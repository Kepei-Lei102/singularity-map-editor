// 有没有家具正好跨在“看得见 / 只看过”的边界上（那种才会被切成块）。
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-mixed-'));
const bundle = join(temp, 'm.cjs');
await build({ stdin: { contents: `export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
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
const t = home.tokens.find(x => x.id === 't-a');
t.x = 5; t.y = 5; delete t.facing;
api.replaceWorld(raw);

const check = (label) => {
  const map = api.getWorld().maps.find(x => x.id === 'map-home');
  const W = map.width;
  const mixed = [];
  for (const o of map.objects) {
    const fs = [];
    for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) fs.push(map.fog[y * W + x]);
    const seen = new Set(fs);
    if (seen.has(1) && seen.has(2)) mixed.push(`${o.id}(${[...seen].join('/')})`);
  }
  console.log(label, '→ 跨边界的物件:', mixed.length ? mixed.join(' ') : '没有');
};
check('开局全向');
api.update((d) => { const tk = d.maps.find(x => x.id === 'map-home').tokens.find(x => x.id === 't-a'); tk.facing = '西'; });
check('面朝西');
api.update((d) => { const tk = d.maps.find(x => x.id === 'map-home').tokens.find(x => x.id === 't-a'); tk.x = 8; tk.y = 7; });
check('走到 (8,7)');
await rm(temp, { recursive: true, force: true });
