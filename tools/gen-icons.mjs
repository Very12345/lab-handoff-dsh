/**
 * 生成 web/icons.js：把 Font Awesome Free 的矢量路径固化成本地图标表。
 * —— 页面因此完全离线、不加载 webfont、也不使用任何 Unicode 符号当图标。
 *
 * 复现方式（仅生成时需要联网，交付物不含该依赖）：
 *   npm i --prefix /tmp/fapull @fortawesome/free-solid-svg-icons@6 @fortawesome/free-brands-svg-icons@6
 *   node tools/gen-icons.mjs /tmp/fapull/node_modules
 *
 * 许可：图标为 Font Awesome Free，CC BY 4.0；此处仅内联 path 数据并保留署名。
 */
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const modulesRoot = process.argv[2] || '/tmp/fapull/node_modules';
const require = createRequire(join(modulesRoot, 'noop.js'));
const solid = require('@fortawesome/free-solid-svg-icons');
const brands = require('@fortawesome/free-brands-svg-icons');

/** 键名 → [包, Font Awesome 图标导出名] */
const WANTED = {
  project: [solid, 'faDiagramProject'],
  method: [solid, 'faFlaskVial'],
  note: [solid, 'faCircleInfo'],
  fill: [solid, 'faClipboardCheck'],
  match: [solid, 'faCheck'],
  deviation: [solid, 'faTriangleExclamation'],
  hold: [solid, 'faCircleQuestion'],
  memo: [solid, 'faPenToSquare'],
  evidence: [solid, 'faPaperclip'],
  table: [solid, 'faTableCellsLarge'],
  image: [solid, 'faImage'],
  text: [solid, 'faFileLines'],
  handoff: [solid, 'faArrowRightArrowLeft'],
  chevron: [solid, 'faChevronDown'],
  cloudUp: [solid, 'faCloudArrowUp'],
  cloudDown: [solid, 'faCloudArrowDown'],
  cloud: [solid, 'faCloud'],
  qr: [solid, 'faQrcode'],
  github: [brands, 'faGithub'],
  history: [solid, 'faClockRotateLeft'],
  back: [solid, 'faArrowLeft'],
  checkCircle: [solid, 'faCircleCheck'],
  warnCircle: [solid, 'faCircleExclamation'],
  archive: [solid, 'faBoxArchive'],
  sign: [solid, 'faUserPen'],
  keyboard: [solid, 'faKeyboard'],
  import: [solid, 'faFileImport'],
  export: [solid, 'faFileExport'],
  brief: [solid, 'faFileArrowDown'],
  reset: [solid, 'faRotateLeft'],
  demo: [solid, 'faCirclePlay'],
  list: [solid, 'faListCheck'],
  tolerance: [solid, 'faScaleBalanced'],
  eye: [solid, 'faEye'],
  merge: [solid, 'faCodeMerge'],
  reply: [solid, 'faCommentDots'],
  send: [solid, 'faPaperPlane'],
  lock: [solid, 'faLock'],
  key: [solid, 'faKey'],
  link: [solid, 'faLink'],
  triangle: [solid, 'faPlay'],
  xmark: [solid, 'faXmark'],
  chevronRight: [solid, 'faChevronRight'],
  copy: [solid, 'faCopy'],
  clock: [solid, 'faClock'],
  sync: [solid, 'faArrowsRotate'],
  circleXmark: [solid, 'faCircleXmark'],
  bulb: [solid, 'faLightbulb'],
  fileShield: [solid, 'faFileShield'],
  fingerprint: [solid, 'faFingerprint']
};

const table = {};
const missing = [];
for (const [key, [pkg, exportName]] of Object.entries(WANTED)) {
  const def = pkg[exportName];
  if (!def) { missing.push(exportName); continue; }
  const [width, height, , , path] = def.icon;
  const paths = Array.isArray(path) ? path : [path];
  table[key] = { w: width, h: height, d: paths };
}
if (missing.length) {
  console.error('缺少图标：' + missing.join(', '));
  process.exit(1);
}

const body = Object.keys(table).map((key) => {
  const icon = table[key];
  return '    ' + key + ': { w: ' + icon.w + ', h: ' + icon.h + ', d: ' +
    JSON.stringify(icon.d[0]) + ' }';
}).join(',\n');

const out = `/*!
 * 图标表 · Font Awesome Free 6（图标 CC BY 4.0，https://fontawesome.com）
 * 仅内联矢量路径：离线可用、不加载 webfont、不使用 Unicode 符号当图标。
 * 由 tools/gen-icons.mjs 生成，请勿手改。
 * 共 ${Object.keys(table).length} 个图标。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffIcons = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ICONS = {
${body}
  };

  var NS = 'http://www.w3.org/2000/svg';

  /** 生成一个内联 <svg> 图标元素；label 为空时对读屏隐藏。 */
  function render(name, options) {
    var opts = options || {};
    var icon = ICONS[name];
    if (!icon) throw new Error('未知图标：' + name);
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + icon.w + ' ' + icon.h);
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', opts.label ? 'false' : 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'fa' + (opts.class ? ' ' + opts.class : ''));
    if (opts.label) svg.setAttribute('role', 'img');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', icon.d);
    svg.append(path);
    if (opts.label) {
      var title = document.createElementNS(NS, 'title');
      title.textContent = opts.label;
      svg.append(title);
    }
    return svg;
  }

  return { icons: ICONS, names: Object.keys(ICONS), render: render };
});
`;

await writeFile(join(here, '..', 'web', 'icons.js'), out, 'utf8');
console.log('写出 web/icons.js：' + Object.keys(table).length + ' 个图标');
