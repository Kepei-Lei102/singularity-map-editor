import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'dbg-'));
const bundle = join(temp, 'b.cjs');
await build({ stdin: { contents: `export * from './src/runtime/hostSession'; export * from './src/core/store'; export * from './src/core/defaults';`, resolveDir: root }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const storage = () => { const d = new Map(); return { getItem: k => d.get(k) ?? null, setItem: (k,v) => d.set(k,v), removeItem: k => d.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0, open: () => ({ closed: false, postMessage() {} }) };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} };
const api = createRequire(import.meta.url)(bundle);
const world = api.emptyWorld();
const map = api.newMap('家', '现实', 1, 8, 8, 'floor', false);
map.fog = new Array(64).fill(1);
map.objects = [{ id:'o-cab', kind:'object', x:2,y:2,w:2,h:1,name:'高柜',height:2.2,artHeight:1.8,color:'#6b4f3a',icon:'',states:['默认'],state:0,notes:'',hidden:false,secrets:[],media:[] }];
map.groups = [
  { id:'g-cab', name:'高柜外观', objectId:'o-cab', cells:[], texture:{ mediaId:'cab-top', frontMediaId:'cab-front' } },
  { id:'g-floor', name:'地板', z:-1, cells:[], texture:{ mediaId:'floor', tile:4 } },
];
world.maps=[map]; world.playerMapId=map.id;
world.media = ['cab-top','cab-front','floor'].map(id=>({id,name:id,mime:'image/png',size:1}));
api.replaceWorld(world);
const pv = api.playerWorld(world, map.id, undefined);
console.log('visionMode', world.visionMode);
console.log('pv groups', JSON.stringify(pv.maps[0].groups));
console.log('pv objects', JSON.stringify(pv.maps[0].objects?.map(o=>o.id)));
console.log('media', JSON.stringify(pv.media.map(m=>m.id)));
await rm(temp, { recursive: true, force: true });
