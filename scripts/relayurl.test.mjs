import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'ts-relayurl-'));
const out = join(temp, 'online.cjs');
await build({
  stdin: { contents: "export { relayUrl } from './src/runtime/onlineRoom';", resolveDir: root },
  outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  define: { 'import.meta.env': '{}' },
});
// sync.ts 在模块加载时碰 window/BroadcastChannel：先垫上最小实现。
globalThis.BroadcastChannel = class { postMessage() {} addEventListener() {} removeEventListener() {} close() {} };
globalThis.window = { setTimeout: () => 0, setInterval: () => 0, addEventListener() {}, removeEventListener() {}, opener: null, open: () => null };
// 模块加载时就会读 location（deployment 判角色），先垫一个开发态地址。
globalThis.location = { protocol: 'http:', host: 'localhost:5178', hostname: 'localhost', port: '5178', origin: 'http://localhost:5178', href: 'http://localhost:5178/', search: '' };
const mod = createRequire(import.meta.url)(out);
const at = (loc) => { globalThis.location = loc; return mod.relayUrl(); };

test('转发地址跟着页面走：局域网、域名、开发、单文件各是各的', async () => {
  // 局域网：线上服务器发的页面，同一个源
  assert.equal(at({ protocol: 'http:', host: '10.0.209.197:8787', hostname: '10.0.209.197', port: '8787' }),
    'ws://10.0.209.197:8787');
  // 挂到自己的域名后面：https 的默认端口没有 port，必须是 wss://域名，不能补 :8787
  assert.equal(at({ protocol: 'https:', host: 'map.example.com', hostname: 'map.example.com', port: '' }),
    'wss://map.example.com');
  // 开发：vite 5178/5179 → 转发在 8787
  assert.equal(at({ protocol: 'http:', host: 'localhost:5178', hostname: 'localhost', port: '5178' }),
    'ws://localhost:8787');
  // 双击单个 HTML：没有服务器，回本机
  assert.equal(at({ protocol: 'file:', host: '', hostname: '', port: '' }), 'ws://127.0.0.1:8787');
});
