import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-ui-test-'));
const bundle = join(temp, 'editor.cjs');
// Exercise the real pointer handlers without a DOM. Only React hooks and canvas are replaced.
await build({
  stdin: { contents: `export * from './src/core/defaults'; export * from './src/core/store'; export * from './src/scene/render'; export * from './src/components/Sidebar'; export * from './src/components/toolGroups'; export * from './src/components/MapCanvas'; export * from './src/runtime/actions'; export { syncMemory } from './src/scene/memory'; export { produce } from 'immer';`, resolveDir: root },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  plugins: [{ name: 'hooks', setup(b) {
    b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx', namespace: 'test' }));
    b.onLoad({ filter: /^jsx$/, namespace: 'test' }, () => ({ contents: `
      export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;
      export const Fragment = 'fragment';
    ` }));
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'hooks', namespace: 'test' }));
    b.onLoad({ filter: /^hooks$/, namespace: 'test' }, () => ({ contents: `
      export const useRef = value => ({ current: globalThis.testRefs?.shift() ?? value });
      export const useState = value => [value, () => {}];
      export const useEffect = () => {};
      export const useLayoutEffect = () => {};
      export const useSyncExternalStore = (_, get) => get();
      export const useId = () => 'test-id';
      export const useMemo = (fn) => fn();
      export const memo = (component) => component;
    ` }));
  } }],
});
const storage = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) }; };
globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
globalThis.location = { search: '', origin: 'http://localhost' };
globalThis.window = { setTimeout: () => 0 };
globalThis.BroadcastChannel = class { postMessage() {} };
globalThis.Path2D = class { rect() {} };
const api = createRequire(import.meta.url)(bundle);
after(() => rm(temp, { recursive: true, force: true }));

function fixture() {
  const world = api.emptyWorld(), map = api.newMap('测试', '现实', 0, 10, 10, 'floor', false);
  map.autoFog = false;
  map.objects = [api.newObject('object', 1, 1, 2, 2), api.newObject('zone', 4, 1, 2, 2)];
  map.tokens = [{ id: 'token', pcId: null, name: '棋子', color: '#fff', x: 7, y: 1 }];
  world.maps = [map];
  return { world, map };
}

test('pan is available in every mode, preserves H for black fog and uses P', () => {
  assert.equal(api.TOOL_KEYS.p, 'pan'); assert.equal(api.TOOL_KEYS.h, 'fogBlack');
  for (const mode of ['edit', 'prep', 'run']) for (const unlock of [false, true]) {
    assert.ok(api.toolsFor({ ...api.getUI(), mode, unlock }).includes('pan'));
  }
});

test('pan over furniture, zone border/interior, token and empty space changes only the view in all modes', () => {
  for (const mode of ['edit', 'prep', 'run']) for (const [x,y] of [[1.5,1.5], [4,1.5], [5,2], [7.5,1.5], [9,9]]) {
    const { world,map } = fixture(); api.replaceWorld(world);
    const selection = { type: 'object', mapId: map.id, id: map.objects[0].id };
    const pick = { mapId: map.id, x: 0, y: 0 };
    api.setUI({ mode, tool: 'pan', selection, pick, trial: null, views: { [map.id]: { zoom: 1, panX: 10, panY: 20 } } });
    globalThis.testRefs = [{}, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) }];
    const tree = api.MapCanvasImpl({ world: api.getWorld(), map: api.getWorld().maps[0], mode });
    const canvas = tree.props.children[0].props;
    assert.equal(canvas.style.cursor, 'grab');
    const before = api.getWorld();
    const event = { button: 0, pointerId: 1, clientX: x * 32 + 10, clientY: y * 32 + 20, detail: 2 };
    canvas.onPointerDown(event);
    canvas.onPointerMove({ ...event, clientX: event.clientX + 25, clientY: event.clientY + 15 });
    canvas.onPointerUp({ ...event, clientX: event.clientX + 25, clientY: event.clientY + 15 });
    assert.deepEqual(api.getUI().views[map.id], { zoom: 1, panX: 35, panY: 35 });
    assert.deepEqual(api.getUI().selection, selection); assert.deepEqual(api.getUI().pick, pick);
    assert.equal(api.getWorld(), before);
    api.undo(); assert.equal(api.getWorld(), before, 'pan must not add an undo entry');
  }
});

test('组合放置只在地图内生效，不放完自动退出；点地图外不会夹到边缘', () => {
  const { world, map } = fixture();
  map.objects = [{ ...api.newObject('object', 2, 2, 1, 1), id: 'cab', name: '柜子' }];
  api.replaceWorld(world);
  api.setUI({ mode: 'edit', unlock: false, trial: null });
  const cur = api.getWorld().maps[0];
  const cid = api.saveComboFromSelection(cur.id, ['cab']);
  assert.ok(cid);
  api.setUI({
    mode: 'edit', tool: 'select', selection: null, pick: null, trial: null,
    pendingCombo: { id: cid, rotate: 0, mirror: false }, views: {},
  });
  globalThis.testRefs = [{}, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) }];
  const tree = api.MapCanvasImpl({ world: api.getWorld(), map: api.getWorld().maps[0], mode: 'edit' });
  const canvas = tree.props.children[0].props;
  const ev = (x, y, shiftKey = false) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, detail: 1, shiftKey });
  canvas.onPointerDown(ev(-40, -40));
  assert.ok(api.getUI().pendingCombo, '地图外留白不落，也不退出');
  assert.equal(api.getWorld().maps[0].objects.length, 1);
  canvas.onPointerDown(ev(3 * 32 + 10, 3 * 32 + 10));
  assert.equal(api.getUI().pendingCombo, null, '普通点击放下后退出');
  assert.equal(api.getWorld().maps[0].objects.length, 2);
});

test('多选时点空白只框选；松手没拖动才落成单格，不会按下那一下就把整组丢了', () => {
  const { world, map } = fixture();
  const [a, b] = map.objects;
  const selection = { type: 'object', mapId: map.id, id: a.id, ids: [a.id, b.id] };
  api.replaceWorld(world);
  api.setUI({ mode: 'edit', tool: 'select', selection, pick: null, pendingCombo: null, pendingPrefab: null, pendingGlobalPrefab: null, trial: null, views: {} });
  globalThis.testRefs = [{}, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) }];
  const tree = api.MapCanvasImpl({ world: api.getWorld(), map: api.getWorld().maps[0], mode: 'edit' });
  const canvas = tree.props.children[0].props;
  const ev = { button: 0, pointerId: 1, clientX: 9 * 32 + 10, clientY: 9 * 32 + 10, detail: 1 };
  canvas.onPointerDown(ev);
  assert.deepEqual(api.getUI().selection, selection, '按下空白时还保留整组');
  canvas.onPointerUp(ev);
  assert.deepEqual(api.getUI().selection, { type: 'cell', mapId: map.id, x: 9, y: 9 });
});

function drawing(world, map, mode = 'edit', zoom = 4, extra = {}) {
  const text = [], strokes = [], fills = [];
  const state = [];
  const ctx = new Proxy({
    font: '', fillStyle: '', textAlign: 'start', textBaseline: 'alphabetic',
    save() { state.push({ font: this.font, fillStyle: this.fillStyle, textAlign: this.textAlign, textBaseline: this.textBaseline }); },
    restore() { Object.assign(this, state.pop()); },
    measureText(value) {
      const size = +(this.font.match(/([\d.]+)px/)?.[1] ?? 10);
      const chars = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value), part => part.segment);
      return { width: chars.reduce((n,c) => n + (c === 'W' || /\p{Script=Han}|\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(c) ? 1 : c === 'i' ? .2 : .7) * size, 0) };
    },
    fillText(value,x,y) { text.push({ value,x,y,font: this.font, color: this.fillStyle, width: this.measureText(value).width, align: this.textAlign, baseline: this.textBaseline }); },
    strokeText(value) { strokes.push(value); },
    fillRect(...rect) { fills.push({ rect, color: this.fillStyle }); },
  }, { get: (target,key) => key in target ? target[key] : () => {} });
  api.render(ctx, 1400, 1000, 1, world, map, { zoom, panX: 0, panY: 0 }, { mode, tool: 'pan', selection: null, hover: null, preview: null, brush: 1, pending: null, showFog: false, ...extra });
  return { text,strokes,fills };
}

test('画布选中框按真实 1/3 脚印画，并给整组一个外框', () => {
  const { world, map } = fixture();
  const a = { ...api.newObject('object', 1, 1, 1, 1), id: 'a', anchor: { x: 2, y: 0 } };
  const b = { ...api.newObject('object', 3, 1, 1, 1), id: 'b' };
  map.objects = [a, b];
  const strokes = [], fills = [], saved = [];
  const ctx = new Proxy({
    globalAlpha: 1, strokeStyle: '#000', fillStyle: '#000', lineWidth: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic',
    save() { saved.push({ alpha: this.globalAlpha, strokeStyle: this.strokeStyle, fillStyle: this.fillStyle, lineWidth: this.lineWidth }); },
    restore() { Object.assign(this, saved.pop()); },
    setLineDash(value) { this.dash = [...value]; },
    strokeRect(x, y, w, h) { strokes.push({ x, y, w, h, color: this.strokeStyle, alpha: this.globalAlpha, width: this.lineWidth, dash: this.dash ?? [] }); },
    fillRect(x, y, w, h) { fills.push({ x, y, w, h, color: this.fillStyle }); },
    fillText() {}, strokeText() {}, measureText() { return { width: 10 }; },
  }, { get: (target, key) => key in target ? target[key] : () => {} });
  api.render(ctx, 1400, 1000, 1, world, map, { zoom: 1, panX: 0, panY: 0 }, {
    mode: 'edit', tool: 'select', selection: { type: 'object', mapId: map.id, id: 'a', ids: ['a', 'b'] },
    hover: null, preview: null, brush: 1, pending: null, showFog: false,
  });
  const primary = strokes.find((s) => s.color === '#ffd166' && s.width > 2);
  assert.ok(primary);
  assert.ok(Math.abs(primary.x - (1 + 2 / 3) * 32) < 1e-6, '主选按 anchor 偏移后的实际左边缘');
  const group = strokes.find((s) => s.color === '#f2e8c9');
  assert.ok(group && Math.abs(group.w - (4 - (1 + 2 / 3)) * 32) < 1e-6, '整组外框覆盖两件实际脚印');
  const corners = fills.filter((f) => f.color === '#ffd166' && f.w > 3 && f.w < 4);
  assert.equal(corners.length, 4);
});

test('compact multi-character icons fit the actual footprint without clipping or losing Chinese characters', () => {
  const { world,map } = fixture(); map.tokens = []; map.objects = [map.objects[0]];
  const obj = map.objects[0];
  for (const [icon,w,h,rows] of [['打印',1,2,2], ['工具',1,1,1], ['打印',2,1,1], ['Wi',1,1,1]]) {
    Object.assign(obj, { icon, w, h });
    for (const zoom of [.75,1,1.5]) {
      const result = drawing(world,map,'edit',zoom);
      const lines = result.text.filter(l => l.font.startsWith('600 '));
      assert.equal(lines.length, rows, `${icon} ${w}x${h} row count`);
      assert.equal(lines.map(l => l.value).join(''),icon, 'all characters must remain complete, without ellipsis');
      for (const line of lines) {
        const size = +line.font.match(/([\d.]+)px/)[1];
        assert.ok(size >= 10 && size <= Math.min(w,h) * 32 * .55, 'readable font capped at the original icon size');
        assert.ok(line.width <= w * 32 - 10, 'measured text width fits inside the padding');
        assert.equal(line.align,'center'); assert.equal(line.baseline,'middle');
        assert.ok(line.x - line.width / 2 >= obj.x * 32 + 5);
        assert.ok(line.x + line.width / 2 <= (obj.x + w) * 32 - 5);
        assert.ok(line.y - size / 2 >= obj.y * 32 + 5);
        assert.ok(line.y + size / 2 <= (obj.y + h) * 32 - 5);
      }
      assert.equal(result.strokes.length,0, 'ordinary icons gain no outline');
      obj.icon = '柜';
      assert.deepEqual(result.fills,drawing(world,map,'edit',zoom).fills, 'wrapping adds no background');
      obj.icon = icon;
    }
  }
});

test('compact single characters and emoji retain their size, and wrapping never splits emoji graphemes', () => {
  const { world,map } = fixture(); map.tokens = []; map.objects = [map.objects[0]];
  const obj = map.objects[0]; obj.w = 1; obj.h = 2;
  const emoji = ['👩🏽‍🔧', '👨‍👩‍👧‍👦', '🇨🇳', '🖨️'];
  for (const icon of ['柜', ...emoji]) {
    obj.icon = icon;
    const lines = drawing(world,map,'edit',1).text.filter(l => l.font.startsWith('600 '));
    assert.equal(lines.length,1); assert.equal(lines[0].value,icon);
    assert.equal(+lines[0].font.match(/([\d.]+)px/)[1],32 * .55);
    assert.equal(lines[0].x,(obj.x + .5) * 32);
    assert.equal(lines[0].y,(obj.y + 1) * 32 + 1);
  }
  obj.icon = emoji[0] + emoji[1];
  const lines = drawing(world,map,'edit',1).text.filter(l => l.font.startsWith('600 '));
  assert.deepEqual(lines.map(l => l.value),emoji.slice(0,2));
  obj.icon = ''; obj.name = emoji[0] + '维修柜';
  assert.equal(drawing(world,map,'edit',1).text.find(l => l.font.startsWith('600 ')).value,emoji[0], 'name fallback also uses a complete grapheme');
});

test('object name and state wrap by measured width, ellipsize in full rows and leave height footer clear', () => {
  const { world,map } = fixture(); map.tokens = []; map.objects = [map.objects[0]];
  const obj = map.objects[0]; obj.w = 1; obj.h = 3; obj.name = 'W'.repeat(20); obj.icon = ''; obj.height = 1;
  obj.states = ['默认', 'i'.repeat(80)]; obj.state = 1;
  const result = drawing(world,map), lines = result.text;
  const names = lines.filter(l => l.font.startsWith('600 10px'));
  assert.ok(names.length > 1); assert.ok(names.at(-1).value.endsWith('…'));
  const states = lines.filter(l => l.value.startsWith('['));
  assert.equal(states.length,1); assert.ok(states[0].value.endsWith('…'));
  const footer = lines.find(l => l.value === '1m'); assert.ok(footer);
  for (const line of [...names,...states]) {
    assert.ok(line.width <= obj.w * 32 - 10); assert.ok(line.y < footer.y - 10);
    assert.equal((line.y - (obj.y * 32 + 13)) % 12,0);
  }
  assert.equal(result.strokes.length,0, 'ordinary furniture text keeps its original appearance');
  assert.ok(result.fills.some(f => f.color === obj.color));
  const narrow = names[0].value.length;
  obj.name = 'i'.repeat(20);
  assert.ok(drawing(world,map).text.find(l => l.font.startsWith('600 10px')).value.length > narrow, 'real glyph widths determine wrapping');
});

test('state can span several rows and grapheme sequences are never split at a wrap boundary', () => {
  const { world,map } = fixture(); map.tokens = []; map.objects = [map.objects[0]];
  const obj = map.objects[0]; obj.w = 1; obj.h = 4; obj.icon = ''; obj.height = 1;
  obj.name = '柜'; obj.states = ['默认', '状态'.repeat(30)]; obj.state = 1;
  let result = drawing(world,map);
  const stateRows = result.text.filter(l => l.font === '9px system-ui, sans-serif' && l.value !== '1m');
  assert.ok(stateRows.length > 1); assert.ok(stateRows.at(-1).value.endsWith('…'));
  assert.ok(stateRows.every(l => l.width <= obj.w * 32 - 10));
  obj.states = ['默认']; obj.name = 'é'.repeat(40);
  result = drawing(world,map);
  for (const {value} of result.text.filter(l => l.font.startsWith('600 10px'))) {
    assert.match(value, /^(?:é)*(?:…)?$/u);
  }
});

test('player canvas and numbering hide identity at both zoom levels until identified; host stays readable', () => {
  const {world,map}=fixture();map.tokens=[];map.objects=[map.objects[0]];map.fog.fill(1);
  const o=map.objects[0];o.name='布谷鸟钟';o.icon='钟';o.states=['报时','静音'];
  for(const zoom of [1,4]) {
    const text=drawing(world,map,'player',zoom).text.map(x=>x.value).join('');
    assert.ok(!text.includes('钟'));assert.ok(!text.includes('报时'));
  }
  assert.ok(drawing(world,map,'edit').text.some(x=>x.value.includes('钟')));
  assert.equal(api.playerNumbering(world,map)[0].name,'未辨识物件');
  o.identity={recipients:['a']};assert.equal(api.playerNumbering(world,map,'a')[0].name,'布谷鸟钟');
  assert.equal(api.playerNumbering(world,map,'b')[0].icon,'');
  o.identity={party:true};assert.ok(drawing(world,map,'player').text.some(x=>x.value.includes('钟')));
});

test('玩家窗口没有检查器：未贴图的色块即使主持端关掉“显示物件名”，揭幕后也要写名字/图标', () => {
  const {world,map}=fixture();map.tokens=[];map.objects=[map.objects[0]];map.fog.fill(1);
  const o=map.objects[0];o.name='布谷鸟钟';o.icon='钟';o.states=['报时','静音'];
  const text=()=>drawing(world,map,'player',4,{objectLabels:false}).text.map(x=>x.value).join('');
  // 未辨识时只给轮廓和“未辨识物件”，不给真名/图标/状态。
  assert.ok(text().includes('未辨识物件'));
  assert.ok(!text().includes('钟'));assert.ok(!text().includes('报时'));
  // 揭幕后玩家窗口必须能看见变化，不能因为主持端牌子开关是关的就一笔不画。
  o.identity={party:true};
  assert.ok(text().includes('布谷鸟钟'));
  assert.ok(text().includes('报时'));
});

test('有贴图的玩家物件不再把名字铺在素材上：未辨识只有问号角标，辨识后名字走悬停浮签', () => {
  const {world,map}=fixture();map.tokens=[];map.objects=[map.objects[0]];map.fog.fill(1);
  const o=map.objects[0];o.name='布谷鸟钟';o.icon='钟';o.states=['报时','静音'];o.textured=true;
  for(const zoom of [1,4]) {
    const text=drawing(world,map,'player',zoom).text.map(x=>x.value).join('');
    assert.ok(text.includes('?'), `zoom ${zoom} 的未辨识物件要有问号角标`);
    assert.ok(!text.includes('钟'));assert.ok(!text.includes('报时'));assert.ok(!text.includes('布谷鸟钟'));
  }
  // 辨识成功后角标消失，名字只在悬停浮签里出现。
  o.identity={party:true};
  const idle=drawing(world,map,'player',4).text.map(x=>x.value).join('');
  assert.ok(!idle.includes('?'));
  assert.ok(!idle.includes('布谷鸟钟'));assert.ok(!idle.includes('报时'));
  const tagged=drawing(world,map,'player',4,{hover:{x:o.x+.5,y:o.y+.5}}).text.map(x=>x.value).join('');
  assert.ok(tagged.includes('布谷鸟钟'));assert.ok(tagged.includes('报时'));
  // 揭幕瞬间的名牌可以脱离悬停单独出现。
  const flashed=drawing(world,map,'player',4,{revealObject:o.id}).text.map(x=>x.value).join('');
  assert.ok(flashed.includes('布谷鸟钟'));
});

test('wide short object keeps name/state in complete rows above the footer; same-cell labels remain deduplicated', () => {
  const { world,map } = fixture(); map.tokens = []; map.objects = [map.objects[0]];
  const obj = map.objects[0]; obj.w = 4; obj.h = 1; obj.name = '长名称'.repeat(30); obj.icon = ''; obj.height = 1;
  obj.states = ['关闭', '打开'];
  let result = drawing(world,map);
  assert.equal(result.text.filter(l => l.font.startsWith('600 10px')).length,1);
  assert.ok(result.text.some(l => l.value.endsWith('…')));
  assert.ok(result.text.some(l => l.value === '1m'));
  obj.h = 2; obj.name = '代表家具';
  map.objects.push({ ...obj, id: 'zz-stack', name: '同格第二家具' });
  result = drawing(world,map);
  assert.equal(result.text.filter(l => l.value === obj.name || l.value === '同格第二家具').length,1);
  assert.ok(result.text.some(l => l.value === '+1'));
  map.fog.fill(2); map.seen.objects = [{ ...obj, identity: { party: true }, name: '记忆家具', stateLabel: '记忆状态' }];
  map.objects = [];
  result = drawing(world,map,'player');
  assert.ok(result.text.some(l => l.value === '记忆家具'));
  assert.ok(result.text.some(l => l.value === '[记忆状态]'));
});

// ---------- 高度：真正走生产函数，不是测测试里重写的副本 ----------

function heightFixture(w = 10, h = 10) {
  const world = api.emptyWorld(), map = api.newMap('高度测试', '现实', 0, w, h, 'floor', false);
  map.autoFog = false; map.objects = []; map.tokens = [];
  world.maps = [map];
  api.replaceWorld(world);
  api.setUI({ mode: 'edit', tool: 'heightBrush', views: { [map.id]: { zoom: 1, panX: 0, panY: 0 } }, heightRect: null, heightValue: 2 });
  return map;
}

function canvasHandlers() {
  globalThis.testRefs = [{}, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) }];
  const tree = api.MapCanvasImpl({ world: api.getWorld(), map: api.getWorld().maps[0], mode: 'edit' });
  return tree.props.children[0].props;
}

const CELL = 32;
const at = (cx, cy) => ({ button: 0, pointerId: 1, clientX: cx * CELL + CELL / 2, clientY: cy * CELL + CELL / 2 });

test('单格抬高：点一下 +1', () => {
  const map = heightFixture();
  const c = canvasHandlers();
  c.onPointerDown(at(0, 0)); c.onPointerUp(at(0, 0));
  assert.equal(api.getWorld().maps[0].heights[0], 1);
});

test('拖动过三格：每格只 +1，不是 +2', () => {
  const map = heightFixture();
  const c = canvasHandlers();
  c.onPointerDown(at(0, 0));
  c.onPointerMove(at(1, 0));
  c.onPointerMove(at(2, 0));
  c.onPointerUp(at(2, 0));
  // 老 bug：起点格已经在 down 里加过，拖动时 cellLine 又把起点带回来，于是每格 +2。
  assert.deepEqual(api.getWorld().maps[0].heights.slice(0, 3), [1, 1, 1]);
});

test('Shift + 点击是压低', () => {
  const map = heightFixture();
  api.nudgeHeight(map.id, [[0, 0]], 2);
  const c = canvasHandlers();
  const down = { ...at(0, 0), shiftKey: true };
  c.onPointerDown(down); c.onPointerUp(down);
  assert.equal(api.getWorld().maps[0].heights[0], 1);
});

test('压低可以到负数：那就是挖坑', () => {
  const map = heightFixture();
  api.nudgeHeight(map.id, [[0, 0]], -3);
  assert.equal(api.getWorld().maps[0].heights[0], -3, '地面下 3 格就是坑深 3');
});

test('挖坑最深到 -8（一层挑高）', () => {
  const map = heightFixture();
  api.nudgeHeight(map.id, [[0, 0]], -20);
  assert.equal(api.getWorld().maps[0].heights[0], -8);
});

test('高度一律取整', () => {
  const map = heightFixture();
  api.setHeightArea(map.id, { x0: 0, y0: 0, x1: 0, y1: 0 }, 1.7);
  assert.equal(api.getWorld().maps[0].heights[0], 2);
});

test('整次拖动只占一步撤销，undo 回到原样', () => {
  const map = heightFixture();
  const c = canvasHandlers();
  c.onPointerDown(at(0, 0));
  c.onPointerMove(at(1, 0));
  c.onPointerMove(at(2, 0));
  c.onPointerUp(at(2, 0));
  assert.deepEqual(api.getWorld().maps[0].heights.slice(0, 3), [1, 1, 1]);
  api.undo();
  assert.deepEqual(api.getWorld().maps[0].heights?.slice(0, 3) ?? [0, 0, 0], [0, 0, 0], '一步撤销就全回去');
});

test('框选整片设高度', () => {
  const map = heightFixture(6, 4);
  api.setHeightArea(map.id, { x0: 1, y0: 1, x1: 2, y1: 2 }, 3);
  const hs = api.getWorld().maps[0].heights;
  assert.equal(hs[1 * 6 + 1], 3);
  assert.equal(hs[2 * 6 + 2], 3);
  assert.equal(hs[0], 0, '范围外不动');
});

test('改地图尺寸时高度跟着重排', () => {
  const map = heightFixture(4, 3);
  api.setHeightArea(map.id, { x0: 3, y0: 2, x1: 3, y1: 2 }, 5);
  assert.equal(api.getWorld().maps[0].heights[2 * 4 + 3], 5);
  api.resizeMap(map.id, 5, 3);
  const m = api.getWorld().maps[0];
  assert.equal(m.width, 5);
  assert.equal(m.heights.length, 5 * 3, '长度要跟着新尺寸');
  assert.equal(m.heights[2 * 5 + 3], 5, '同一格高度不变');
  assert.equal(m.heights[2 * 5 + 1], 0, '没抬高过的格子还是 0');
});

test('store.update：改 D100 区既重算视野，也同步记忆', () => {
  const world = api.emptyWorld();
  world.party = [{ id: 'a', name: '甲', sex: '男', heightCm: 173, color: '' }];
  const map = api.newMap('D100 视野', '现实', 0, 24, 20, 'floor', false);
  map.autoFog = true;
  map.tokens = [{ id: 't1', pcId: 'a', name: '甲', color: '', x: 4, y: 10, facing: '东' }];
  map.d100[10 * map.width + 4] = 1; // 站在 D100 区里：60° 锥
  world.maps = [map];
  api.replaceWorld(world);

  const before = api.getWorld().maps[0];
  const beforeFog = before.fog.slice();
  api.update((d) => { d.maps[0].d100[10 * d.maps[0].width + 4] = 0; }); // 移出 D100 区：120° 锥
  const after = api.getWorld().maps[0];
  const idx = after.fog.findIndex((f, i) => f === 1 && beforeFog[i] !== 1);
  assert.ok(idx >= 0, 'D100 改动后应该有新看见的格');
  assert.equal(after.seen.cells[idx], after.cells[idx], '新看见的格要进记忆');
});

test('store：独立/分组手动雾在 syncMemory clone 后仍按自动迷雾覆盖', () => {
  for (const mode of ['individual', 'grouped']) {
    const world = api.emptyWorld();
    world.visionMode = mode;
    if (mode === 'grouped') world.visionGroups = [{ id: 'g1', name: '甲组' }, { id: 'g2', name: '乙组' }];
    world.party = [
      { id: 'a', name: '甲', sex: '男', heightCm: 173, color: '', visionGroupId: mode === 'grouped' ? 'g1' : undefined },
      { id: 'b', name: '乙', sex: '女', heightCm: 164, color: '', visionGroupId: mode === 'grouped' ? 'g1' : undefined },
      { id: 'c', name: '丙', sex: '其他', heightCm: 170, color: '', visionGroupId: mode === 'grouped' ? 'g2' : undefined },
    ];
    const map = api.newMap('手动雾', '现实', 0, 50, 40, 'floor', false);
    map.autoFog = true;
    map.tokens = [
      { id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 },
      { id: 'tb', pcId: 'b', name: '乙', color: '', x: 8, y: 8 },
      { id: 'tc', pcId: 'c', name: '丙', color: '', x: 12, y: 9 },
    ];
    world.maps = [map];
    api.replaceWorld(world);
    const idx = 30 * 50 + 40;
    // individual 只涂甲；grouped 涂另一组的丙，锁“按目标角色”而不是整图一起涂。
    const target = mode === 'individual' ? { pc: 'a', token: 0 } : { pc: 'c', token: 2 };
    api.paintFog(map.id, [[40, 30]], 'fogReveal', [target.pc]);
    assert.equal(api.getWorld().maps[0].views[target.pc].fog[idx], 1, `${mode}：手动点亮远处格`);
    assert.equal(api.getWorld().maps[0].fog[idx], 1, `${mode}：地图并集先变可见`);
    for (const other of mode === 'individual' ? ['b'] : ['a', 'b']) {
      assert.equal(api.getWorld().maps[0].views[other].fog[idx], 0, `${mode}：非目标 ${other} 不该被涂`);
    }
    api.update((d) => { d.session += 1; });
    assert.equal(api.getWorld().maps[0].views[target.pc].fog[idx], 1, `${mode}：无关 update 先保留手动雾`);
    api.update((d) => { d.maps[0].tokens[target.token].x += 1; });
    assert.equal(api.getWorld().maps[0].views[target.pc].fog[idx], 2, `${mode}：下一次移动自动覆盖成记忆灰`);
    assert.equal(api.getWorld().maps[0].fog[idx], 2, `${mode}：地图并集也变记忆灰`);
  }
});

test('store：手动雾自动覆盖后 undo 再移动仍会覆盖', () => {
  const world = api.emptyWorld();
  world.party = [{ id: 'a', name: '甲', sex: '男', heightCm: 173, color: '' }];
  const map = api.newMap('手动雾', '现实', 0, 50, 40, 'floor', false);
  map.autoFog = true;
  map.tokens = [{ id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 }];
  world.maps = [map];
  api.replaceWorld(world);
  const idx = 30 * 50 + 40;
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  assert.equal(api.getWorld().maps[0].fog[idx], 1);
  api.update((d) => { d.session += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 1);
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '移动时自动覆盖');
  api.undo();
  assert.equal(api.getWorld().maps[0].fog[idx], 1, 'undo 回到手动雾');
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, 'undo 后再移动仍要覆盖');
});

function manualFogWorld(mode = 'shared') {
  const world = api.emptyWorld();
  world.visionMode = mode;
  world.party = [{ id: 'a', name: '甲', sex: '男', heightCm: 173, color: '', visionGroupId: mode === 'grouped' ? 'g' : undefined }];
  if (mode === 'grouped') world.visionGroups = [{ id: 'g', name: '组' }];
  const map = api.newMap('手动雾', '现实', 0, 50, 40, 'floor', false);
  map.autoFog = true;
  map.tokens = [{ id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 }];
  world.maps = [map];
  api.replaceWorld(world);
  return map;
}

test('store：手动雾 redo 链按自动雾覆盖结果回放', () => {
  // redo：手动 1 → 移动 2 → undo 1 → redo 2 → undo 1 → 再移动 2。
  const map = manualFogWorld();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  api.update((d) => { d.session += 1; });
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 2);
  api.undo();
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.redo();
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 2);
  api.undo();
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 2);
});

test('store：autoFog 开→关→开，关着保留手动雾、开回来覆盖', () => {
  const map = manualFogWorld();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.update((d) => { d.maps[0].autoFog = false; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.update((d) => { d.session += 1; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.update((d) => { d.maps[0].autoFog = true; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 2);
});

function autoFogWorld(autoFog, mode = 'shared') {
  const world = api.emptyWorld();
  world.visionMode = mode;
  world.party = [{ id: 'a', name: '甲', sex: '男', heightCm: 173, color: '', visionGroupId: mode === 'grouped' ? 'g' : undefined }];
  if (mode === 'grouped') world.visionGroups = [{ id: 'g', name: '组' }];
  const map = api.newMap('自动雾', '现实', 0, 50, 40, 'floor', false);
  map.autoFog = autoFog;
  map.tokens = [{ id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 }];
  world.maps = [map];
  api.replaceWorld(world);
  return map;
}

test('store：autoFog=true 的棋子移动仍同步记忆', () => {
  for (const mode of ['shared', 'individual', 'grouped']) {
    autoFogWorld(true, mode);
    const before = api.getWorld();
    const seq = before.observationSeq, fog = before.maps[0].fog;
    api.update((d) => { d.maps[0].tokens[0].x += 1; });
    assert.ok(api.getWorld().observationSeq > seq, `${mode} 开着自动雾移动必须跑 syncMemory`);
    assert.notEqual(api.getWorld().maps[0].fog, fog, `${mode} 开着自动雾移动必须重新写雾`);
  }
});



test('MapCanvas memo：世界名/浅拷贝不触发，相关字段变化才触发', () => {
  const { world, map } = fixture();
  const base = { world, map, mode: 'edit' };
  assert.equal(api.sameCanvasInputs(base, { ...base, world: { ...world, name: '改个名' } }), true);
  assert.equal(api.sameCanvasInputs(base, { ...base, mode: 'prep' }), false);
  assert.equal(api.sameCanvasInputs(base, { ...base, world: { ...world, party: [...world.party] } }), false);
  assert.equal(api.sameCanvasInputs(base, { ...base, map: { ...map } }), false);
});

test('store：批量地形编辑拖动期间先欠视野/记忆，松手补一次全量', () => {
  const map = autoFogWorld(true);
  const base = api.getWorld();
  const seq = base.observationSeq, fog = base.maps[0].fog;
  api.beginBatch();
  api.paintTerrainCells(map.id, [[6, 5]], 'wall');
  api.paintTerrainCells(map.id, [[7, 5]], 'wall');
  assert.equal(api.getWorld().maps[0].cells[5 * 50 + 7], 'wall', '地形应该已经写入');
  assert.equal(api.getWorld().observationSeq, seq, '拖动中不跑整图记忆同步');
  assert.equal(api.getWorld().maps[0].fog, fog, '拖动中不重写整图视野');
  api.endBatch();
  assert.equal(api.getWorld().observationSeq, seq + 1, '松手只补算一次');
  assert.notEqual(api.getWorld().maps[0].fog, fog, '松手后视野应重新落盘');
});


test('store：地形快速路径仍是一步撤销，原样再点不记步', () => {
  const map = autoFogWorld(true);
  const before = api.getWorld();
  api.paintTerrainCells(map.id, [[6, 5]], 'wall');
  assert.notEqual(api.getWorld(), before, '改地形要落盘');
  api.undo();
  assert.equal(api.getWorld(), before, '一步撤销回到改前');
  api.paintTerrainCells(map.id, [[6, 5]], 'floor');
  assert.equal(api.getWorld().maps[0].cells[5 * 50 + 6], 'floor');
  api.paintTerrainCells(map.id, [[6, 5]], 'floor');
  assert.equal(api.getWorld().maps[0].cells[5 * 50 + 6], 'floor', '原样再点一次仍对');
});


test('store：批量擦墙松手后，新看见的物件/记忆与全量同步一致', () => {
  const world = api.emptyWorld();
  const map = api.newMap('批量记忆', '现实', 0, 60, 40, 'floor', false);
  map.autoFog = true;
  map.tokens = [{ id: 't1', pcId: 'a', name: '甲', color: '', x: 20, y: 20 }];
  map.objects = [api.newObject('object', 30, 20, 2, 2)];
  for (let y = 15; y <= 25; y++) {
    map.cells[y * map.width + 26] = 'wall';
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) map.fineCells[(y * 3 + sy) * map.width * 3 + 26 * 3 + sx] = 'wall';
  }
  world.party = [{ id: 'a', name: '甲', sex: '男', heightCm: 173, color: '' }];
  world.maps = [map];
  api.replaceWorld(world);
  api.beginBatch();
  for (let y = 15; y <= 25; y++) api.paintTerrainCells(map.id, [[26, y]], 'floor');
  api.endBatch();
  const out = api.getWorld();
  const full = api.produce(out, (d) => api.syncMemory(d));
  const seenIds = (w) => w.maps[0].seen.objects.map((o) => o.id);
  assert.ok(seenIds(out).length > 0, '松手后柜子应该进入记忆');
  assert.deepEqual(seenIds(out), seenIds(full), 'seen.objects 应与全量一致');
  const keys = (obj) => Object.keys(obj ?? {}).sort().join(',');
  assert.equal(keys(out.maps[0].seen.observed), keys(full.maps[0].seen.observed), 'observed 键应与全量一致');
  assert.deepEqual(out.maps[0].seen.cellRevs.map(Boolean), full.maps[0].seen.cellRevs.map(Boolean), 'cellRevs 有无应与全量一致');
});


test('store：批量拖动欠视野时 undo/redo 不会把未补世界写进历史', () => {
  for (const order of ['undo-redo', 'undo-end-redo']) {
    const map = autoFogWorld(true);
    const initial = JSON.parse(JSON.stringify(api.getWorld()));
    api.paintTerrainCells(map.id, [[6, 5]], 'wall');
    const expectedFog = api.getWorld().maps[0].fog.slice();
    api.replaceWorld(initial);
    const map2 = api.getWorld().maps[0];
    api.beginBatch();
    api.paintTerrainCells(map2.id, [[6, 5]], 'wall');
    if (order === 'undo-redo') {
      api.undo();
      api.redo();
      api.endBatch();
    } else {
      api.undo();
      api.endBatch();
      api.redo();
    }
    assert.deepEqual(api.getWorld().maps[0].fog, expectedFog, `${order}：redo 后雾应等于非批量结果`);
  }
});

test('store：批量地形编辑仍只占一步撤销', () => {
  autoFogWorld(true);
  const before = api.getWorld();
  api.beginBatch();
  api.update((d) => { d.maps[0].cells[0] = 'wall'; });
  api.update((d) => { d.maps[0].cells[1] = 'wall'; });
  api.endBatch();
  assert.notEqual(api.getWorld().maps[0].cells[1], before.maps[0].cells[1]);
  api.undo();
  assert.deepEqual(api.getWorld().maps[0].cells, before.maps[0].cells);
});


test('store：批量材质拖动也延后记忆，松手补一次', () => {
  const map = autoFogWorld(true);
  const seq = api.getWorld().observationSeq;
  api.beginBatch();
  api.paintMaterialCells(map.id, [[0, 0]], 'stone');
  api.paintMaterialCells(map.id, [[1, 0]], 'stone');
  assert.equal(api.getWorld().observationSeq, seq, '批量材质拖动中不该扫整张记忆');
  api.endBatch();
  assert.equal(api.getWorld().observationSeq, seq + 1, '松手补一次');
});

test('store：批量中撤销后松手不再多算视野', () => {
  autoFogWorld(true);
  const seq = api.getWorld().observationSeq;
  api.beginBatch();
  api.update((d) => { d.maps[0].cells[0] = 'wall'; });
  api.update((d) => { d.maps[0].cells[1] = 'wall'; });
  api.undo();
  api.undo();
  assert.equal(api.getWorld().observationSeq, seq);
  api.endBatch();
  assert.equal(api.getWorld().observationSeq, seq, '撤销后的快照自带视野，补算不该再跑');
});

test('store：批量里先地形后手动雾，松手后仍保留手动雾', () => {
  const idx = 0;
  autoFogWorld(true);
  api.update((d) => { d.maps[0].cells[0] = 'wall'; });
  api.update((d) => { d.maps[0].fog[idx] = 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 1, '非批量顺序应保留手动雾');

  autoFogWorld(true);
  api.beginBatch();
  api.update((d) => { d.maps[0].cells[0] = 'wall'; });
  api.update((d) => { d.maps[0].fog[idx] = 1; });
  api.endBatch();
  assert.equal(api.getWorld().maps[0].fog[idx], 1, '批量收尾应与非批量顺序一致');
});


test('store：手动雾和地形同一批/同一 update，圆盘外雾按整图接管', () => {
  const idx = 30 * 50 + 40;
  let map = autoFogWorld(true);
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  api.paintTerrainCells(map.id, [[0, 0]], 'wall');
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '非批量：雾→地形应收成灰');

  map = autoFogWorld(true);
  api.beginBatch();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  api.paintTerrainCells(map.id, [[0, 0]], 'wall');
  api.endBatch();
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '批量：雾→地形松手应收成灰');

  map = autoFogWorld(true);
  api.update((d) => {
    const m = d.maps[0];
    m.fog[idx] = 1;
    m.cells[0] = 'wall';
    for (let i = 0; i < 9; i++) m.fineCells[i] = 'wall';
  });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '同一 update：雾+地形应整图接管');
});

test('store：批量里的纯棋子移动仍即时同步记忆', () => {
  autoFogWorld(true);
  const seq = api.getWorld().observationSeq;
  api.beginBatch();
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.ok(api.getWorld().observationSeq > seq, '小脏集不该被批量延迟');
  const after = api.getWorld().observationSeq;
  api.endBatch();
  assert.equal(api.getWorld().observationSeq, after, '松手不应重复补算');
});

test('store：只改 architectureFragments 不跑 syncMemory', () => {
  manualFogWorld();
  const seq = api.getWorld().observationSeq;
  api.update((d) => { d.maps[0].architectureFragments = []; });
  assert.equal(api.getWorld().observationSeq, seq, 'architectureFragments 不参与记忆，不该增加观察序号');
});

test('store：autoFog=false 的棋子移动不再 clone 视图层', () => {
  for (const mode of ['shared', 'individual', 'grouped']) {
    autoFogWorld(false, mode);
    const before = api.getWorld().maps[0];
    const seq = api.getWorld().observationSeq;
    const views = before.views, fog = before.fog, seen = before.seen;
    api.update((d) => { d.maps[0].tokens[0].x += 1; });
    const after = api.getWorld().maps[0];
    assert.equal(after.views, views, `${mode} 关自动雾移动不该 clone 视图`);
    assert.equal(after.fog, fog, `${mode} 关自动雾移动不该重写地图雾`);
    assert.equal(after.seen, seen, `${mode} 关自动雾移动不该重写地图记忆`);
    assert.equal(api.getWorld().observationSeq, seq, `${mode} 关自动雾移动不该跑 syncMemory`);
  }
});

test('store：autoFog 关→开不靠棋子移动也立刻补算', () => {
  const map = autoFogWorld(false);
  assert.ok(api.getWorld().maps[0].fog.every((f) => f === 0));
  api.update((d) => { d.maps[0].autoFog = true; });
  assert.ok(api.getWorld().maps[0].fog.some((f) => f === 1), '打开自动迷雾后应立刻出现可见格');
});

test('store：autoFog=false 时改棋子名字不复制视图层', () => {
  autoFogWorld(false);
  const views = api.getWorld().maps[0].views;
  api.update((d) => { d.maps[0].tokens[0].name = '改名'; });
  assert.equal(api.getWorld().maps[0].views, views, '普通元数据不该 clone/merge 视图');
});

test('store：有手动雾标记时改棋子名字不复制视图层', () => {
  const map = manualFogWorld();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  const views = api.getWorld().maps[0].views;
  api.update((d) => { d.maps[0].tokens[0].name = '改名'; });
  assert.equal(api.getWorld().maps[0].views, views, '手动雾 pending 的普通元数据也不该 clone/merge');
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1, '手动雾仍然保留');
});

test('store：手动雾不会被改名/队员改名这类普通元数据覆盖', () => {
  const map = manualFogWorld();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1);
  api.update((d) => { d.maps[0].tokens[0].name = '改名'; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1, '棋子改名不算视野脏');
  api.update((d) => { d.party[0].name = '新名字'; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 1, '队员改名不算视野脏');
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[30 * 50 + 40], 2, '真正移动后才自动覆盖');
});

function manualFogMarkedCell() {
  const map = manualFogWorld();
  api.paintFog(map.id, [[40, 30]], 'fogReveal');
  return { map, idx: 30 * 50 + 40 };
}

test('store：材质改动不算视野脏，不覆盖手动雾', () => {
  const { map, idx } = manualFogMarkedCell();
  assert.equal(api.getWorld().maps[0].fog[idx], 1);
  api.paintMaterialCells(map.id, [[40, 30]], 'wood');
  assert.equal(api.getWorld().maps[0].fog[idx], 1, '材质改动不该覆盖手动雾');
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '真正移动后才自动覆盖');
});

test('store：贴图组改动不算视野脏，不覆盖手动雾', () => {
  const { map, idx } = manualFogMarkedCell();
  assert.equal(api.getWorld().maps[0].fog[idx], 1);
  api.addCellGroup(map.id, '贴图组');
  assert.equal(api.getWorld().maps[0].fog[idx], 1, '贴图组改动不该覆盖手动雾');
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '真正移动后才自动覆盖');
});

test('store：高度改动不算视野脏，不覆盖手动雾', () => {
  const { map, idx } = manualFogMarkedCell();
  assert.equal(api.getWorld().maps[0].fog[idx], 1);
  api.update((d) => { const n = d.maps[0].width * d.maps[0].height; d.maps[0].heights = new Array(n).fill(0); });
  assert.ok(api.getWorld().maps[0].heights, '高度确实变了');
  assert.equal(api.getWorld().maps[0].fog[idx], 1, '高度改动不该覆盖手动雾');
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].fog[idx], 2, '真正移动后才自动覆盖');
});

test('store：只改高度不跑 syncMemory', () => {
  manualFogWorld();
  const before = api.getWorld();
  const seq = before.observationSeq;
  assert.equal(typeof seq, 'number');
  const views = before.maps[0].views;
  api.update((d) => { d.maps[0].heights = new Array(d.maps[0].width * d.maps[0].height).fill(0); });
  assert.ok(api.getWorld().maps[0].heights, '高度确实变了');
  assert.equal(api.getWorld().observationSeq, seq, '高度不参与记忆，不该增加观察序号');
  assert.equal(api.getWorld().maps[0].views, views, '也不该复制视图层');
});

test('store：autoFog=false 的 independent/grouped 改名不复制视图层', () => {
  for (const mode of ['individual', 'grouped']) {
    autoFogWorld(false, mode);
    const before = api.getWorld().maps[0];
    const views = before.views, fog = before.fog, seen = before.seen;
    api.update((d) => { d.maps[0].tokens[0].name = '改名'; });
    const after = api.getWorld().maps[0];
    assert.equal(after.views, views, `${mode} 普通元数据不该 clone/merge 视图`);
    assert.equal(after.fog, fog, `${mode} 普通元数据不该重写地图雾`);
    assert.equal(after.seen, seen, `${mode} 普通元数据不该重写地图记忆`);
  }
});

test('store：手动雾的 independent/grouped 改名不复制视图层', () => {
  for (const mode of ['individual', 'grouped']) {
    const map = manualFogWorld(mode);
    api.paintFog(map.id, [[40, 30]], 'fogReveal');
    const before = api.getWorld().maps[0];
    const views = before.views, fog = before.fog, seen = before.seen;
    api.update((d) => { d.maps[0].tokens[0].name = '改名'; });
    const after = api.getWorld().maps[0];
    assert.equal(after.views, views, `${mode} 手动雾 pending 不该 clone/merge 视图`);
    assert.equal(after.fog, fog, `${mode} 手动雾 pending 不该重写地图雾`);
    assert.equal(after.seen, seen, `${mode} 手动雾 pending 不该重写地图记忆`);
    assert.equal(after.fog[30 * 50 + 40], 1, `${mode} 手动雾仍保留`);
  }
});

test('store：individual 手动雾第二笔单独一步，不靠第一笔标记', () => {
  const world = api.emptyWorld();
  world.visionMode = 'individual';
  world.party = [
    { id: 'a', name: '甲', sex: '男', heightCm: 173, color: '' },
    { id: 'b', name: '乙', sex: '女', heightCm: 164, color: '' },
  ];
  const map = api.newMap('手动雾', '现实', 0, 50, 40, 'floor', false);
  map.autoFog = true;
  map.tokens = [{ id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 }];
  world.maps = [map];
  api.replaceWorld(world);
  api.paintFog(map.id, [[40, 30]], 'fogReveal', ['a']);
  assert.equal(api.getWorld().maps[0].views.a.fog[30 * 50 + 40], 1);
  api.undo();
  assert.equal(api.getWorld().maps[0].views.a.fog[30 * 50 + 40], 0, '第一笔撤销后不留下标记');
  api.paintFog(map.id, [[35, 35]], 'fogReveal', ['a']);
  assert.equal(api.getWorld().maps[0].views.a.fog[35 * 50 + 35], 1);
  api.update((d) => { d.session += 1; });
  assert.equal(api.getWorld().maps[0].views.a.fog[35 * 50 + 35], 1);
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].views.a.fog[35 * 50 + 35], 2, '第二笔单独一步也要被下一次移动覆盖');
});

test('store：individual 手动雾后 groups 触发的记忆同步仍保留 pending', () => {
  const world = api.emptyWorld();
  world.visionMode = 'individual';
  world.party = [
    { id: 'a', name: '甲', sex: '男', heightCm: 173, color: '' },
    { id: 'b', name: '乙', sex: '女', heightCm: 164, color: '' },
  ];
  const map = api.newMap('手动雾', '现实', 0, 50, 40, 'floor', false);
  map.autoFog = true;
  map.tokens = [
    { id: 'ta', pcId: 'a', name: '甲', color: '', x: 5, y: 5 },
    { id: 'tb', pcId: 'b', name: '乙', color: '', x: 8, y: 8 },
  ];
  world.maps = [map];
  api.replaceWorld(world);
  const idx = 30 * 50 + 40;
  api.paintFog(map.id, [[40, 30]], 'fogReveal', ['a']);
  assert.equal(api.getWorld().maps[0].views.a.fog[idx], 1);
  api.addCellGroup(map.id, '贴图组'); // 记忆脏但非视野脏：syncMemory 会 clone 视野层
  assert.equal(api.getWorld().maps[0].views.a.fog[idx], 1);
  api.update((d) => { d.maps[0].tokens[0].x += 1; });
  assert.equal(api.getWorld().maps[0].views.a.fog[idx], 2, 'clone 后下一次移动仍要覆盖');
});

test('store：D100 改动在 individual/grouped 下也同步 seen', () => {
  for (const mode of ['individual', 'grouped']) {
    const world = api.emptyWorld();
    world.visionMode = mode;
    if (mode === 'grouped') world.visionGroups = [{ id: 'g1', name: '甲组' }];
    world.party = [
      { id: 'a', name: '甲', sex: '男', heightCm: 173, color: '', visionGroupId: mode === 'grouped' ? 'g1' : undefined },
      { id: 'b', name: '乙', sex: '女', heightCm: 164, color: '', visionGroupId: mode === 'grouped' ? 'g1' : undefined },
    ];
    const map = api.newMap('D100 视野', '现实', 0, 24, 20, 'floor', false);
    map.autoFog = true;
    map.tokens = [{ id: 'ta', pcId: 'a', name: '甲', color: '', x: 4, y: 10, facing: '东' }];
    map.d100[10 * map.width + 4] = 1;
    world.maps = [map];
    api.replaceWorld(world);
    const before = api.getWorld().maps[0].views.a.fog.slice();
    api.update((d) => { d.maps[0].d100[10 * d.maps[0].width + 4] = 0; });
    const after = api.getWorld().maps[0];
    const idx = after.views.a.fog.findIndex((f, i) => f === 1 && before[i] !== 1);
    assert.ok(idx >= 0, `${mode}：D100 改动后应该有新看见的格`);
    assert.equal(after.views.a.seen.cells[idx], after.cells[idx], `${mode}：新看见的格要进这个玩家的记忆`);
    if (mode === 'grouped') {
      assert.equal(after.views.b.seen.cells[idx], after.cells[idx], 'grouped：同组第二个人也要有这份记忆');
    }
  }
});

test('组合模板/元件库变化会让画布重渲染（否则 ghost 预览拿到旧 world）', () => {
  const w = api.emptyWorld();
  const base = { world: w, map: w.maps[0], mode: 'edit' };
  const withCombo = { ...w, combos: [{ id: 'c', name: '组合', w: 1, h: 1, objects: [] }] };
  const withPrefab = { ...w, prefabs: [{ id: 'p', name: '元件', w: 1, h: 1 }] };
  assert.equal(api.sameCanvasInputs(base, { ...base, world: withCombo }), false);
  assert.equal(api.sameCanvasInputs(base, { ...base, world: withPrefab }), false);
});


test('0.4.3 UI 契约：组合平级标签、24px 点击目标、焦点环和 1120 断点', async () => {
  const [css, sidebar, inspector, prefab, app, fields] = await Promise.all([
    readFile(join(root, 'src/styles.css'), 'utf8'),
    readFile(join(root, 'src/components/Sidebar.tsx'), 'utf8'),
    readFile(join(root, 'src/components/Inspector.tsx'), 'utf8'),
    readFile(join(root, 'src/components/PrefabPanel.tsx'), 'utf8'),
    readFile(join(root, 'src/App.tsx'), 'utf8'),
    readFile(join(root, 'src/components/fields.tsx'), 'utf8'),
  ]);
  assert.match(css, /:focus-visible/);
  assert.match(css, /min-height: 24px/);
  assert.match(css, /@media \(max-width: 1120px\)/);
  assert.match(css, /\.side-wrap \{ max-width: 200px; \}/);
  assert.match(css, /\.right \{ max-width: 300px; \}/);
  assert.match(css, /\.map-list \{ max-height: 240px/);
  assert.match(css, /white-space: normal; max-width: calc\(100% - 20px\)/);
  assert.match(sidebar, /<div className="map-list">/);
  assert.match(sidebar, /<button key=\{m\.id\} type="button" className=\{`map-item/);
  assert.match(sidebar, /<button key=\{n\.label \+ n\.id\} type="button" className=\{`stack-row/);
  assert.match(inspector, /<button key=\{i\} type="button" className=\{`stack-row/);
  assert.match(prefab, /useState<'object' \| 'media' \| 'combo'>/);
  assert.match(prefab, /renameCombo\(comboEditing\.id/);
  assert.match(prefab, /comboDelete === c\.id/);
  assert.match(prefab, /<details className="empty-fold">/);
  assert.match(app, /if \(e\.key === 'Escape' && closeTopModal\(\)\)/);
  assert.match(fields, /role="group" aria-labelledby/);
});

test('0.4.4 备团契约：地图搜索/折叠、整组 180/270、组合预览', async () => {
  const [css, sidebar, inspector, prefab] = await Promise.all([
    readFile(join(root, 'src/styles.css'), 'utf8'),
    readFile(join(root, 'src/components/Sidebar.tsx'), 'utf8'),
    readFile(join(root, 'src/components/Inspector.tsx'), 'utf8'),
    readFile(join(root, 'src/components/PrefabPanel.tsx'), 'utf8'),
  ]);
  assert.match(css, /\.map-search \{/);
  assert.match(css, /\.layer-name \{/);
  assert.match(css, /\.pf-combo-thumb \{/);
  assert.match(sidebar, /placeholder="搜地图名 \/ 楼层"/);
  assert.match(sidebar, /className="layer-name" aria-expanded=\{!closed\}/);
  assert.match(inspector, /transformObjects\(mapId, ids, 2, false\)/);
  assert.match(inspector, /transformObjects\(mapId, ids, 3, false\)/);
  assert.match(prefab, /<ComboThumb combo=\{c\} \/>/);
  assert.match(prefab, /transformObjects\(selected\.mapId, selectedObjectIds\(selected\), 2, false\)/);
  assert.match(prefab, /transformObjects\(selected\.mapId, selectedObjectIds\(selected\), 3, false\)/);
});
