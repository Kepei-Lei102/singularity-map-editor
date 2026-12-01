// 把「线上带团」打成发布包里的单个 online.cjs（含转发服务器，不依赖仓库里的 node_modules）。
import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await build({
  entryPoints: [join(root, 'scripts/online-release.mjs')],
  outfile: join(root, 'release-build', 'online.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node20',
  external: ['node:*'], logLevel: 'warning',
  banner: { js: '// 线上带团：内置转发服务器 + 静态页面。需要 Node 20+。' },
});
console.log('已打包：release-build/online.cjs');
