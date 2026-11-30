import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-probe-'));
const bundle = join(temp, 'probe.cjs');
await build({
  stdin: { contents: `export * from './src/scene/volume'; export * from './src/scene/render'; export * from './src/core/store'; export * from './src/core/defaults'; export * from './src/core/architectureData';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
});
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k,v) => d.set(k,v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { moveTo() {} lineTo() {} rect() {} arc() {} closePath() {} };
const api = createRequire(import.meta.url)(bundle);

const wj = JSON.parse(await readFile(new URL('../../美术重构试验/验证工程/world.json', import.meta.url), 'utf8'));
api.replaceWorld(wj);
const m = api.getWorld().maps.find(x => x.id === 'map-home');
console.log('map', m.id, m.width, m.height);

const walls = api.architectureWalls(m);
console.log('--- architectureWalls', walls.length);
for (const w of walls) console.log(JSON.stringify(w));

const frags = api.visibleArchitectureGeometry(m);
console.log('--- visibleArchitectureGeometry', frags.length);
for (const f of frags) console.log(f.objectId, f.material, 'x', f.x, 'y', f.y, 'w', f.w, 'h', f.h);

function recorder() {
  const calls = []; let fill = '#000';
  const ctx = new Proxy({}, {
    get(_t, k) {
      if (k === 'canvas') return undefined;
      if (k === 'drawImage') return (...a) => calls.push({ op: 'drawImage', img: a[0], rect: a.slice(1) });
      if (k === 'fillRect') return (...a) => calls.push({ op: 'fillRect', rect: a, fill });
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (k === 'measureText') return () => ({ width: 10 });
      return () => {};
    },
    set(_t, k, v) { if (k === 'fillStyle') fill = v; return true; },
  });
  return { ctx, calls };
}

const img = (w, h) => ({ naturalWidth: w, naturalHeight: h, width: w, height: h });
const floorImg = img(400, 400);
const { ctx, calls } = recorder();
api.drawCellGroups(ctx, m, (id) => (id === 'art-floor-01' ? floorImg : id ? img(256, 256) : null));
const tiles = calls.filter(c => c.op === 'drawImage' && c.img === floorImg);
console.log('--- floor tiles drawn:', tiles.length);
for (const t of tiles.slice(0, 6)) console.log(JSON.stringify(t.rect));

console.log('--- volumeGeom for each object');
for (const o of m.objects) {
  const g = api.volumeGeom(o);
  console.log(o.id, JSON.stringify(g));
}
await rm(temp, { recursive: true, force: true });
