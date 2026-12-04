/**
 * 生成样例：演示证据文件 + 真实 sha256 + 交接包 JSON + Markdown 简报。
 *
 *   node tools/gen-sample.mjs
 *
 * 关键点：证据摘要不再是手写的占位字符串，而是对 sample/evidence/ 下真实文件算出来的
 * sha256；摘要写进生成的 web/sample-evidence.js，样例构造器读取它。
 * 这样"摘要与文件对不上"这类问题在生成阶段就不可能发生。
 */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Handoff from '../core/handoff-core.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const evidenceRoot = join(root, 'sample', 'evidence');

/** 演示证据文件：内容是虚构的，但文件是真的，哈希是真的。 */
const FILES = {
  'data/absorbance-2026-11-30.csv': [
    'tube,replicate,abs_550nm,reagent_lot',
    'A,1,0.410,R-2291',
    'A,2,0.414,R-2291',
    'B,1,0.685,R-2291',
    'B,2,0.691,R-2291',
    'CAL-1128,slope,0.0482,R-2291',
    ''
  ].join('\n'),
  'methods/ammonia-colorimetric.md': [
    '# 氨氮比色法（演示用方法卡）',
    '',
    '1. 取 10 mL 水样，加入显色剂 1.0 mL，混匀。',
    '2. 显色 12 min（R3 轮次改为 15 min）。',
    '3. 550 nm 比色，每点双平行，取均值。',
    '',
    '容差约定：吸光度 ±0.010 AU；标曲斜率 ±0.0010 AU/(mg·L⁻¹)。',
    ''
  ].join('\n'),
  'notes/reagent-lot-1130.txt': [
    '显色剂批号：R-2291',
    '配制日期：2026-11-29',
    '有效期至：2026-12-13（演示数据）',
    '备注：R3 轮次全部使用该批号。',
    ''
  ].join('\n'),
  'figures/calibration-1128.svg': [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">',
    '  <rect width="320" height="200" fill="#fcfcfd"/>',
    '  <polyline points="40,160 90,130 140,100 190,70 240,40" fill="none" stroke="#008573" stroke-width="2"/>',
    '  <text x="40" y="186" font-size="11" fill="#60646c">0 – 0.25 mg/L（演示标曲，斜率 0.0482）</text>',
    '</svg>',
    ''
  ].join('\n'),
  'data/logger-2026-12-02.csv': [
    'minute,logger_a_c,logger_b_c,reference_c',
    '1,25.06,25.41,24.98',
    '2,25.07,25.43,24.99',
    '3,25.08,25.42,25.00',
    '4,25.10,25.44,25.01',
    '5,25.08,25.41,24.99',
    ''
  ].join('\n'),
  'certs/T-118-demo.txt': [
    '参比温度计 T-118（演示证书）',
    '证书号：DEMO-2026-0417',
    '校准点：0 / 25 / 50 ℃',
    '有效期至：2027-04',
    ''
  ].join('\n')
};

await mkdir(evidenceRoot, { recursive: true });
for (const [rel, content] of Object.entries(FILES)) {
  const target = join(evidenceRoot, rel);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
}

const digests = {};
for (const rel of Object.keys(FILES)) {
  const buffer = await readFile(join(evidenceRoot, rel));
  digests[rel] = {
    sha256: createHash('sha256').update(buffer).digest('hex'),
    size: buffer.length
  };
}

const digestModule = `/*!
 * 演示证据的真实哈希（由 tools/gen-sample.mjs 生成，请勿手改）。
 * 对应文件在 sample/evidence/ 下，可用 handoff_verify({ baseDir: 'sample/evidence' }) 复核。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffSampleEvidence = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  return ${JSON.stringify(digests, null, 2).replace(/\n/g, '\n  ')};
});
`;
await writeFile(join(root, 'web', 'sample-evidence.js'), digestModule, 'utf8');
console.log('写出 sample/evidence/：' + Object.keys(FILES).length + ' 个文件，真实 sha256 已写入 web/sample-evidence.js');

// 生成交接包（必须在本步骤之后动态导入：样例构造器要读到刚写出的真实摘要）
const Sample = (await import('../web/sample.js')).default;
const handoff = Sample.buildHandoff();
const reviewed = Sample.buildReviewed();
const second = Sample.buildSecond();

const outDir = join(root, 'sample');
const files = [
  ['round-01.handoff.json', Handoff.exportJSON(handoff).json],
  ['round-01.review.json', Handoff.exportJSON(reviewed).json],
  ['round-01.review.md', Handoff.renderBrief(reviewed)],
  ['second-material.handoff.json', Handoff.exportJSON(second).json],
  ['second-material.handoff.md', Handoff.renderBrief(second)]
];
for (const [name, content] of files) {
  await writeFile(join(outDir, name), content, 'utf8');
  console.log('写出 sample/' + name + '  (' + Buffer.byteLength(content, 'utf8') + ' B)');
}

// 自检：样例里的摘要必须与真实文件一致
const report = Handoff.verifyEvidence(handoff, (ref) => digests[ref] || null);
console.log('证据哈希自检：' + report.matched + '/' + report.items.length + ' 匹配' +
  (report.mismatched ? '，' + report.mismatched + ' 处不一致！' : ''));
console.log('交接包 ID：' + handoff.id + ' / ' + reviewed.id + ' / ' + second.id);
if (report.mismatched || report.unhashed) process.exitCode = 1;
