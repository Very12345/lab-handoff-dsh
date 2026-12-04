/**
 * 打包交付 ZIP：不依赖任何第三方库（自己写 ZIP 容器，deflate 用 node:zlib）。
 *
 *   node tools/package.mjs             # 产出 dist/lab-handoff-<version>.zip
 *   node tools/package.mjs --no-shots  # 不含 docs/shots 截图（更小）
 *
 * 包内按比赛要求放三类东西：
 *   1) 插件文件：package.json / plugin / core / cloud / locale / icon.svg / docs/DETAIL.md
 *   2) 样例：sample/（含第二份材料）
 *   3) 使用说明：README.md；另附 docs/rounds.md 的复验记录与 tools/ 的自检脚本
 * 不含 node_modules、不含任何令牌。
 */
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const withShots = !process.argv.includes('--no-shots');

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

const INCLUDE_DIRS = ['plugin', 'core', 'cloud', 'web', 'sample', 'locale', 'tools'];
const INCLUDE_FILES = ['package.json', 'README.md', 'icon.svg', 'docs/DETAIL.md', 'docs/rounds.md'];
const EXTRA_DIRS = withShots ? ['docs/shots'] : [];

const FORBIDDEN = /(^|\/)(node_modules|\.git|dist)(\/|$)|\.zip$|token|secret|credential/i;

async function walk(dir, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join('/');
    if (FORBIDDEN.test(rel)) continue;
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile()) out.push(rel);
  }
}

const files = [];
for (const dir of [...INCLUDE_DIRS, ...EXTRA_DIRS]) {
  const full = join(root, dir);
  const info = await stat(full).catch(() => null);
  if (info && info.isDirectory()) await walk(full, files);
}
for (const file of INCLUDE_FILES) {
  const info = await stat(join(root, file)).catch(() => null);
  if (info && info.isFile()) files.push(file);
  else console.warn('缺少交付文件：' + file);
}
files.sort();

/* ------------------------------------------------------------------ ZIP */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function dosTime(date) {
  const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() / 2)) & 0xffff;
  const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  return { time, day };
}

const chunks = [];
const central = [];
let offset = 0;
const now = new Date();

for (const name of files) {
  const data = await readFile(join(root, name));
  const compressed = deflateRawSync(data, { level: 9 });
  const useDeflate = compressed.length < data.length;
  const payload = useDeflate ? compressed : data;
  const nameBytes = Buffer.from('lab-handoff/' + name, 'utf8');
  const crc = crc32(data);
  const { time, day } = dosTime(now);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);              // version needed
  local.writeUInt16LE(0x0800, 6);          // UTF-8 名字
  local.writeUInt16LE(useDeflate ? 8 : 0, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(day, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28);

  chunks.push(local, nameBytes, payload);

  const dirEntry = Buffer.alloc(46);
  dirEntry.writeUInt32LE(0x02014b50, 0);
  dirEntry.writeUInt16LE(20, 4);
  dirEntry.writeUInt16LE(20, 6);
  dirEntry.writeUInt16LE(0x0800, 8);
  dirEntry.writeUInt16LE(useDeflate ? 8 : 0, 10);
  dirEntry.writeUInt16LE(time, 12);
  dirEntry.writeUInt16LE(day, 14);
  dirEntry.writeUInt32LE(crc, 16);
  dirEntry.writeUInt32LE(payload.length, 20);
  dirEntry.writeUInt32LE(data.length, 24);
  dirEntry.writeUInt16LE(nameBytes.length, 28);
  dirEntry.writeUInt32LE(offset, 42);
  central.push(dirEntry, nameBytes);

  offset += local.length + nameBytes.length + payload.length;
}

const centralBuffer = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuffer.length, 12);
end.writeUInt32LE(offset, 16);

const zip = Buffer.concat([...chunks, centralBuffer, end]);
await mkdir(join(root, 'dist'), { recursive: true });
const outPath = join(root, 'dist', 'lab-handoff-' + pkg.version + (withShots ? '' : '-slim') + '.zip');
await writeFile(outPath, zip);

const totalRaw = files.reduce((sum, name) => sum + 0, 0);
console.log('打包完成 ' + relative(root, outPath).split(sep).join('/'));
console.log('  文件数 ' + files.length + '，压缩后 ' + (zip.length / 1024 / 1024).toFixed(2) + ' MB');
console.log('  含截图 ' + (withShots ? '是' : '否') + '，已排除 node_modules / dist / 任何含 token 的文件');
console.log('  顶层目录为 lab-handoff/，解压即得完整交付目录');
void totalRaw;
