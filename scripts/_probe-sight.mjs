// 直接问视线规则：一个棋子站在屋子里，到底能看见哪些格。
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-pv-'));
const bundle = join(temp, 'pv.cjs');
await build({ stdin: { contents: `export * from './src/scene/perception'; export * from './src/scene/sight'; export * from './src/scene/vision'; export * from './src/core/defaults'; export * from './src/core/store';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} moveTo() {} lineTo() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);

const raw = JSON.parse(await readFile(new URL('../../美术重构试验/验证工程/world.json', import.meta.url), 'utf8'));

const show = (m, vis, title) => {
  console.log(`\n== ${title} ==`);
  for (let y = 0; y < m.height; y++) {
    let line = '';
    for (let x = 0; x < m.width; x++) line += vis[y * m.width + x] ? '#' : '.';
    console.log(String(y).padStart(2) + ' ' + line);
  }
};

for (const mapId of ['map-home', 'map-a']) {
  const m = raw.maps.find(x => x.id === mapId);
  if (!m) { console.log('没有', mapId); continue; }
  for (const t of m.tokens.filter(t => t.pcId)) {
    const vis = api.detailedVisionRulebook(raw, m, [t]);
    show(m, vis, `${mapId} / ${t.name} @ (${t.x},${t.y}) 整图可见性`);
  }
}
console.log('\n210 导出里有没有 sightCtxFor / partyVisionOf:', typeof api.sightCtxFor, typeof api.partyVisionOf);
await rm(temp, { recursive: true, force: true });
