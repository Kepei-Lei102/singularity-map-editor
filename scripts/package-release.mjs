// 从 release-build/ 组装发布包：单文件编辑器 + 线上服务器 + 骰盘资源 + 文档 + 示例工程。
// 骰盘是静态目录，必须跟着包走；线上入口用 --assets .，没有 dice/ 就会加载失败。
import { readFile, readdir, writeFile, cp, copyFile, mkdir, rm, stat, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';

const root = fileURLToPath(new URL('..', import.meta.url));
const releaseRoot = join(root, 'release');
const buildDir = join(root, 'release-build');
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const packageName = `奇点之后地图编辑器-v${version}`;
const outDir = join(releaseRoot, packageName);
const zipPath = join(releaseRoot, `${packageName}.zip`);

const need = [
  join(buildDir, 'index.html'),
  join(buildDir, 'online.cjs'),
  join(buildDir, 'dice', 'embed.html'),
  join(root, 'docs', `使用说明-v${version}.md`),
  join(root, 'docs', `公告-v${version}.md`),
  join(root, 'examples', '示例·美术房', 'world.json'),
  join(root, 'scripts', 'release-assets', '启动线上带团.command'),
  join(root, 'scripts', 'release-assets', '启动线上带团.cmd'),
];
for (const p of need) if (!existsSync(p)) throw new Error(`缺发布输入：${relative(root, p)}`);

const resolvedOut = resolve(outDir);
if (!resolvedOut.startsWith(resolve(releaseRoot) + sep)) throw new Error(`发布目录越界：${resolvedOut}`);
await rm(outDir, { recursive: true, force: true });
await rm(zipPath, { force: true });
await mkdir(outDir, { recursive: true });

await copyFile(join(buildDir, 'index.html'), join(outDir, '奇点之后地图编辑器.html'));
await copyFile(join(buildDir, 'online.cjs'), join(outDir, 'online.cjs'));
await copyFile(join(root, 'docs', `使用说明-v${version}.md`), join(outDir, '使用说明.md'));
await copyFile(join(root, 'docs', `公告-v${version}.md`), join(outDir, `公告-v${version}.md`));
await copyFile(join(root, 'docs', '部署-公网.md'), join(outDir, '部署-公网.md'));
await cp(join(buildDir, 'dice'), join(outDir, 'dice'), {
  recursive: true,
  filter: (src) => !src.endsWith('.DS_Store'),
});
await copyFile(join(root, 'scripts', 'release-assets', '启动线上带团.command'), join(outDir, '启动线上带团.command'));
await copyFile(join(root, 'scripts', 'release-assets', '启动线上带团.cmd'), join(outDir, '启动线上带团.cmd'));
if (process.platform !== 'win32') await chmod(join(outDir, '启动线上带团.command'), 0o755);

// 示例工程从源文件夹现打，避免发布包里放旧 zip。
execFileSync(process.execPath, [
  join(root, 'scripts', 'tsmap.mjs'), 'pack',
  join(root, 'examples', '示例·美术房'),
  join(outDir, '示例·美术房.tsmap.zip'),
], { cwd: root, stdio: 'inherit' });

execFileSync(process.execPath, ['--check', join(outDir, 'online.cjs')]);

const files = [];
async function walk(dir, base = '') {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === '.DS_Store') continue;
    const abs = join(dir, e.name);
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(abs, rel);
    else {
      const st = await stat(abs);
      files.push({ abs, rel, mode: st.mode & 0o777 });
    }
  }
}
await walk(outDir);

const zip = new JSZip();
for (const f of files) {
  zip.file(`${packageName}/${f.rel}`, await readFile(f.abs), {
    unixPermissions: f.mode,
  });
}
const buf = await zip.generateAsync({
  type: 'nodebuffer',
  compression: 'DEFLATE',
  compressionOptions: { level: 6 },
  platform: 'UNIX',
});
await writeFile(zipPath, buf);

const check = await JSZip.loadAsync(buf);
for (const rel of [
  '奇点之后地图编辑器.html',
  'online.cjs',
  '使用说明.md',
  `公告-v${version}.md`,
  '部署-公网.md',
  '示例·美术房.tsmap.zip',
  '启动线上带团.command',
  '启动线上带团.cmd',
  'dice/embed.html',
  'dice/embed.js',
]) {
  if (!check.file(`${packageName}/${rel}`)) throw new Error(`发布包里缺 ${rel}`);
}
const diceCount = files.filter((f) => f.rel.startsWith('dice/')).length;
console.log(`已组装 ${packageName}/：${files.length} 个文件，其中骰盘 ${diceCount} 个`);
console.log(`已打包 ${relative(root, zipPath)}`);
