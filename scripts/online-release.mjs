// 发布包里的线上带团入口（打包成单个 online.cjs，不依赖仓库里的 node_modules）。
// 一个进程干两件事：发编辑器页面 + 转发 WebSocket。
import { networkInterfaces } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { startServer } from '../server/index';

const argOf = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

async function main() {
  const here = dirname(resolve(process.argv[1]));
  const port = Number(argOf('port', process.env.PORT ?? 8787));
  const html = resolve(argOf('html', join(here, '奇点之后地图编辑器.html')));
  const assets = resolve(argOf('assets', here));
  const skipOpen = process.argv.includes('--no-open');

  const server = await startServer({ port, host: '0.0.0.0', appHtmlPath: html, assetsDir: assets });
  const lan = Object.values(networkInterfaces()).flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
  const host = `http://${lan[0] ?? '127.0.0.1'}:${server.port}`;

  console.log('');
  console.log(`  线上带团已启动：${host}`);
  console.log('  主持人：浏览器打开这个地址 → 「线上房间」→ 开一个线上房间');
  console.log('  玩家  ：主持人给每人发一次性邀请链接，在别的电脑/手机上打开就能进');
  if (lan.length > 1) console.log(`  （还有：${lan.slice(1).map((ip) => `http://${ip}:${server.port}`).join('  ')}）`);
  console.log('  关掉：Ctrl+C');
  console.log('');

  if (!skipOpen) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', host] : [host];
    try { spawn(opener, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* 自己点链接也行 */ }
  }

  const stop = async () => { await server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(`起不来：${e instanceof Error ? e.message : String(e)}`);
  console.error('端口被占用就换一个：node online.cjs --port 8788');
  process.exit(1);
});
