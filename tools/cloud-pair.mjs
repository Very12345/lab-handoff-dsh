/**
 * 配对工具：把工作台用局域网递给手机，并生成配对二维码。
 *
 *   node tools/cloud-pair.mjs --owner <你> --repo <私有仓库> [--branch main] [--dir handoffs] [--port 8787]
 *
 * 做三件事：
 *   1. 起一个只读的本地静态服务（默认 8787），把本目录发给同一 Wi-Fi 下的手机；
 *   2. 生成 cloud/pair.svg 二维码，内容 = http://<局域网IP>:<端口>/web/index.html?cloud=<载荷>；
 *   3. 终端打印链接与后续步骤。Ctrl+C 结束。
 *
 * 二维码只带 owner/repo/branch/dir，不带 token；token 由手机自己粘贴一次。
 */
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');
const QR = require(join(projectRoot, 'cloud', 'handoff-qr.js'));
const Cloud = require(join(projectRoot, 'cloud', 'handoff-cloud.js'));

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

const owner = arg('owner', process.env.LAB_HANDOFF_OWNER || '');
const repo = arg('repo', process.env.LAB_HANDOFF_REPO || '');
const branch = arg('branch', 'main');
const dir = arg('dir', 'handoffs');
const port = Number(arg('port', '8787'));
const host = arg('host', '');

if (!owner || !repo) {
  console.error('用法：node tools/cloud-pair.mjs --owner <GitHub 用户名> --repo <私有仓库名> [--branch main] [--dir handoffs] [--port 8787]');
  console.error('也可以先用环境变量 LAB_HANDOFF_OWNER / LAB_HANDOFF_REPO。');
  process.exit(2);
}

function lanAddress() {
  if (host) return host;
  const nets = networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      candidates.push({ name, address: net.address, score: /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(net.address) ? 0 : 1 });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates.length ? candidates[0].address : '127.0.0.1';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png'
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/web/index.html';
    const target = resolve(projectRoot, '.' + normalize(pathname));
    if (!target.startsWith(projectRoot)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const info = await stat(target).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    }).end(body);
  } catch (error) {
    res.writeHead(500).end(String(error.message));
  }
});

const payload = Cloud.encodePairing({ owner, repo, branch, dir });
const address = lanAddress();
const link = 'http://' + address + ':' + port + '/web/index.html?cloud=' + payload;
const svg = QR.toSvg(link, { level: 'L', quiet: 2, dark: '#1c2024', light: '#ffffff' });

await writeFile(join(projectRoot, 'cloud', 'pair.svg'), svg, 'utf8');
const qr = QR.encode(link, { level: 'L' });

server.listen(port, '0.0.0.0', () => {
  console.log('');
  console.log('实验接力 · 手机配对');
  console.log('  仓库      ' + owner + '/' + repo + ' @ ' + branch + '（目录 ' + dir + '）');
  console.log('  手机打开  ' + link);
  console.log('  二维码    cloud/pair.svg（' + qr.size + '×' + qr.size + '，版本 ' + qr.version + ' 纠错 ' + qr.level + '）');
  console.log('  本机打开  http://127.0.0.1:' + port + '/web/index.html');
  console.log('');
  console.log('步骤：手机连同一个 Wi-Fi → 扫码打开工作台 → 在「云端」里粘贴一次 GitHub 细粒度 token');
  console.log('      （只勾这一个私有仓库的 Contents 读写）→ 之后两端用「推送 / 拉取」交换交接包。');
  console.log('');
  console.log('Ctrl+C 结束。本服务只读地把本目录发给局域网，不写入任何文件。');
});

process.on('SIGINT', () => {
  console.log('\n已停止配对服务。');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300);
});
