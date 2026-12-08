/**
 * 插件验证：用本机 DSH 安装中的真实 defineTool 加载 plugin/index.mjs，
 * 以一个最小的 ctx 捕获注册结果，再逐个执行 7 个工具的 execute()。
 *
 * 运行（必须用 DSH 的 Electron 运行时，才能读 app.asar 里的模块）：
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" tools/verify-plugin.mjs
 */
import { createRequire, register } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const installDir = process.env.DSH_INSTALL_DIR;
if (!installDir) {
  console.error('缺少 DSH_INSTALL_DIR；请在 Harness 的 shell 里运行本脚本。');
  process.exit(2);
}

const require = createRequire(import.meta.url);
let toolsPkg;
let schemaPkg;
try {
  const manifest = require.resolve('@deepseek-ai/dsh-tools/package.json', { paths: [installDir] });
  toolsPkg = join(dirname(manifest), 'lib', 'index.js');
  const schemaManifest = require.resolve('@deepseek-ai/schemastery/package.json', { paths: [installDir] });
  schemaPkg = join(dirname(schemaManifest), 'lib', 'index.mjs');
} catch (error) {
  console.error('找不到本机 dsh-tools；DSH_INSTALL_DIR = ' + installDir + ' / ' + error.message);
  process.exit(2);
}
if (!existsSync(toolsPkg)) {
  console.error('找不到本机 dsh-tools 入口：' + toolsPkg);
  process.exit(2);
}

register(pathToFileURL(join(here, 'dsh-resolver.mjs')).href, {
  data: { modules: {
    '@deepseek-ai/dsh-tools': pathToFileURL(toolsPkg).href,
    '@deepseek-ai/schemastery': pathToFileURL(schemaPkg).href
  } }
});

const dshTools = await import(pathToFileURL(toolsPkg).href);
const Handoff = (await import('../core/handoff-core.js')).default;
const Sample = (await import('../web/sample.js')).default;
const plugin = await import('../plugin/index.mjs');

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name);
  } else {
    failures += 1;
    console.log('  ✗ ' + name + (detail ? '\n      ' + String(detail).replace(/\n/g, '\n      ') : ''));
  }
}

console.log('\n[1] 模块形态');
check('导出 name = lab-handoff', plugin.name === 'lab-handoff', plugin.name);
check('导出 inject 包含 tools', Array.isArray(plugin.inject) && plugin.inject.includes('tools'), JSON.stringify(plugin.inject));
check('导出 apply 函数', typeof plugin.apply === 'function');
check('实验接力暴露可编辑的 DSH 配置', !!plugin.Config.dict?.gatewayUrl?.meta?.volatile);
check('令牌字段标记为 secret', plugin.Config.dict?.cloudToken?.meta?.role === 'secret');

console.log('\n[2] apply(ctx) 注册工具（真实 defineTool）');
const registered = [];
const ctx = {
  tools: {
    register(definition) {
      registered.push(definition);
      return () => {};
    }
  },
  get(key) {
    if (key === 'skills') {
      return { register: (skill) => skill };
    }
    return null;
  }
};
const config = {
  gatewayUrl: { get: () => 'http://127.0.0.1:8787' },
  gatewayToken: { get: () => 'mock-gateway-token' },
  cloudOwner: { get: () => 'mock-owner' },
  cloudRepo: { get: () => 'mock-handoffs' },
  cloudToken: { get: () => 'mock-cloud-token' }
};
plugin.apply(ctx, config);
const names = registered.map((d) => d.name);
check('注册 10 个工具', registered.length === 10, names.join(', '));
for (const expected of ['handoff_init', 'handoff_attach', 'handoff_share', 'handoff_status', 'handoff_verify', 'handoff_review', 'handoff_comment', 'handoff_export', 'handoff_diff', 'handoff_cloud']) {
  check('包含 ' + expected, names.includes(expected));
}
for (const def of registered) {
  // defineTool 已在注册时把 schema DSL 编译为 JSON Schema；编不过会直接抛错。
  const schema = def.parameters;
  check(def.name + ' 参数 schema 已编译为 object', !!schema && schema.type === 'object' && !!schema.properties,
    JSON.stringify(schema));
  check(def.name + ' 有 execute', typeof def.execute === 'function');
}
const reviewSchema = byNameSafe('handoff_review');
function byNameSafe(n) { return registered.find((d) => d.name === n); }
const itemSchema = reviewSchema && reviewSchema.parameters.properties.items.items;
check('handoff_review.items 有显式 additionalProperties', itemSchema && itemSchema.additionalProperties === false,
  JSON.stringify(itemSchema));

console.log('\n[3] 逐个执行工具（临时目录真实读写）');
const dir = await mkdtemp(join(tmpdir(), 'lab-handoff-'));
const byName = Object.fromEntries(registered.map((d) => [d.name, d]));
const call = (toolName, args) => byName[toolName].execute(args, { signal: new AbortController().signal });

try {
  const initFile = join(dir, 'init.json');
  const spec = {
    round: { label: 'T1 · 工具自检', purpose: '验证 handoff_init 能写出可复核的包' },
    from: { id: 'qa', name: '质检甲' },
    to: { id: 'qb', name: '复核乙' },
    context: { project: '工具自检', method: '手工构造', note: '非科研数据' },
    params: [{ label: '温度', value: 25, unit: '℃' }],
    results: [{ id: 'R-01', label: '读数', value: 1.5, unit: 'AU', tol: 0.1, tolType: 'abs' }],
    evidence: [{ id: 'EV-01', kind: 'text', title: '原始记录', ref: 'raw.txt', primary: true }],
    requests: [{ id: 'REQ-01', title: '复测读数', detail: '同一条件复测', target: 'R-01', needs: 'remeasure' }],
    comment: '工具自检用，仅一条结果。'
  };
  const init = await call('handoff_init', { out: initFile, spec });
  check('handoff_init 写出文件', existsSync(initFile));
  check('handoff_init 返回 LHP id', /^LHP-[0-9A-F]{10}$/.test(init.id), init.id);
  check('handoff_init 自动编号', JSON.parse(await readFile(initFile, 'utf8')).params[0].id === 'P-01');

  const status = await call('handoff_status', { file: initFile });
  check('handoff_status 报待复核 1/1', /待复核 1\/1/.test(status), status);

  const verify1 = await call('handoff_verify', { file: initFile });
  check('handoff_verify 通过', /结果：通过/.test(verify1), verify1);

  const reviewFile = join(dir, 'review.json');
  const review = await call('handoff_review', {
    file: initFile,
    out: reviewFile,
    author: '复核乙',
    body: '复测一次，略高但在容差内。',
    items: [{ requestId: 'REQ-01', verdict: 'match', measured: 1.56, note: '同条件复测' }]
  });
  check('handoff_review 生成新包 id', review.id !== init.id, review.id);
  check('handoff_review 待复核归零', review.pending === 0, JSON.stringify(review));
  check('handoff_review 记录签名', !!review.entry.sig && review.entry.sig.length === 64);
  check('handoff_review 状态为 returned', review.status === 'returned', review.status);
  check('handoff_review 记录上一版 id', review.prev === init.id, review.prev + ' vs ' + init.id);
  check('handoff_review 未覆盖原文件', existsSync(initFile) && existsSync(reviewFile));

  const reviewedPkg = JSON.parse(await readFile(reviewFile, 'utf8'));
  const dev = reviewedPkg.log.find((e) => e.decision).decision.items[0].check;
  check('偏差由核心计算', dev && dev.delta === 0.06 && dev.ok === true, JSON.stringify(dev));

  const ackFile = join(dir, 'ack.json');
  const ack = await call('handoff_comment', {
    file: reviewFile, out: ackFile, author: '质检甲', role: 'submitter', kind: 'ack',
    body: '确认，本轮闭合。', refs: ['REQ-01']
  });
  check('handoff_comment ack 后状态 closed', ack.status === 'closed', ack.status);
  check('handoff_comment 也记录上一版 id', ack.prev === review.id, ack.prev + ' vs ' + review.id);

  const mdFile = join(dir, 'brief.md');
  const exported = await call('handoff_export', { file: ackFile, out: join(dir, 'final.json'), markdown: mdFile });
  check('handoff_export 写出 JSON 与 Markdown', existsSync(join(dir, 'final.json')) && existsSync(mdFile));
  const brief = await readFile(mdFile, 'utf8');
  check('简报含讨论与决策', brief.includes('## 讨论与决策') && brief.includes('REQ-01'));
  check('导出 id 与返回一致', exported.id === ack.id, exported.id + ' vs ' + ack.id);

  const diff = await call('handoff_diff', { before: initFile, after: ackFile });
  check('handoff_diff 列出新增记录', /新增记录：C-0[12]/.test(diff), diff);

  // 篡改：只改一个数字，哈希与签名都应报错
  const tamperedFile = join(dir, 'tampered.json');
  const tampered = JSON.parse(await readFile(ackFile, 'utf8'));
  tampered.results[0].value = 9.99;
  await writeFile(tamperedFile, JSON.stringify(tampered, null, 2), 'utf8');
  const verifyBad = await call('handoff_verify', { file: tamperedFile });
  check('handoff_verify 检出篡改', /结果：未通过/.test(verifyBad) && /哈希不符/.test(verifyBad), verifyBad);

  // 缺署名应报错
  await call('handoff_review', { file: initFile, author: '   ', body: '', items: [{ requestId: 'REQ-01', verdict: 'hold' }] })
    .then(() => check('空署名被拒绝', false))
    .catch((error) => check('空署名被拒绝', /署名/.test(error.message), error.message));

  // ---- 证据哈希：必须是对真实文件算出来的 ----
  const evidenceDir = join(dir, 'evidence');
  await mkdir(evidenceDir, { recursive: true });
  const sampleFile = join(evidenceDir, 'raw.txt');
  await writeFile(sampleFile, 'A,0.412\nB,0.688\n', 'utf8');
  const withEvidence = join(dir, 'with-evidence.json');
  const specFile = join(dir, 'spec.json');
  await call('handoff_init', {
    out: specFile,
    spec: {
      round: { label: 'T2 · 证据登记' },
      from: { name: '提交者甲' },
      results: [{ id: 'R-01', label: '读数', value: 0.688, unit: 'AU', tol: 0.01, tolType: 'abs' }],
      evidence: [{ id: 'EV-01', kind: 'table', title: '原始记录', ref: 'raw.txt' }]
    }
  });
  const attached = await call('handoff_attach', { file: specFile, out: withEvidence, evidenceId: 'EV-01', path: sampleFile });
  const realSha = createHash('sha256').update(await readFile(sampleFile)).digest('hex');
  check('handoff_attach 算出的摘要等于文件真实 sha256', attached.evidence.digest === realSha, attached.evidence.digest);
  check('handoff_attach 记录了字节数', attached.evidence.size === (await stat(sampleFile)).size, attached.evidence.size);

  const verifyGood = await call('handoff_verify', { file: withEvidence, baseDir: evidenceDir });
  check('handoff_verify 按目录核对：一致', /证据文件核对.*1\/1 与摘要一致/.test(verifyGood), verifyGood);

  await writeFile(sampleFile, 'A,0.412\nB,0.999\n', 'utf8');
  const verifyTampered = await call('handoff_verify', { file: withEvidence, baseDir: evidenceDir });
  check('文件被改后立刻报摘要不一致', /摘要不一致|对不上/.test(verifyTampered), verifyTampered);

  // ---- 分享给 IM：只渲染，不泄露凭据 ----
  const shared = await call('handoff_share', { file: withEvidence, channel: 'feishu', role: 'reviewer' });
  check('handoff_share 渲染出飞书卡片', shared.channel === 'feishu' && !!shared.payload.header && shared.payload.body.elements.length > 3);
  check('handoff_share 带上可信等级', /L[123]/.test(shared.level), shared.level);
  check('预览操作不会发送', shared.sent === false && /配置消息网关/.test(shared.hint || ''));
  const qqShare = await call('handoff_share', { file: withEvidence, channel: 'qq', role: 'submitter' });
  check('handoff_share 也能渲染 QQ 键盘', qqShare.payload.msg_type === 2 && !!qqShare.payload.keyboard);
  const originalFetch = globalThis.fetch;
  let privateRepo = true;
  let requests = 0;
  try {
    const contents = (await readFile(withEvidence)).toString('base64');
    globalThis.fetch = async (url, options) => {
      requests += 1;
      if (url === 'http://127.0.0.1:8787/im/notify') {
        const expected = createHmac('sha256', 'mock-gateway-token').update(options.body).digest('hex');
        check('发送网关读取应用设置并签名', expected === options.headers['x-handoff-signature']);
        return new Response('{}');
      }
      check('云端请求读取应用设置中的令牌', options.headers.Authorization === 'Bearer mock-cloud-token');
      if (url.endsWith('/repos/mock-owner/mock-handoffs')) {
        return Response.json({ private: privateRepo, permissions: { push: true } });
      }
      return Response.json({ content: contents, sha: 'mock-sha', path: 'handoffs/LHP-test.json' });
    };
    const notified = await call('handoff_share', { file: withEvidence, channel: 'feishu', to: 'example', send: true });
    check('网关可从 DSH 设置发送', notified.sent === true);
    const downloaded = await call('handoff_cloud', { action: 'pull', name: 'LHP-test.json', out: join(dir, 'downloaded.json') });
    check('云端拉取写新文件', (await readFile(downloaded.file)).toString('base64') === contents);
    privateRepo = false;
    const earlierRequests = requests;
    const refused = await call('handoff_cloud', { action: 'push', file: withEvidence }).then(() => false, error => /私有仓库/.test(error.message));
    check('公开仓库停止推送', refused && requests === earlierRequests + 1);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // ---- 读回确认 ----
  const readbackFile = join(dir, 'readback.json');
  const readback = await call('handoff_comment', {
    file: initFile, out: readbackFile, author: '复核乙', kind: 'readback',
    body: '我理解你要我复核 REQ-01 的读数，打算同一条件再测一次。', refs: ['REQ-01']
  });
  check('readback 条目写入后状态为待确认理解', readback.status === 'readback', readback.status);
  const confirmed = await call('handoff_comment', {
    file: readbackFile, out: join(dir, 'readback-ok.json'), author: '质检甲', role: 'submitter',
    kind: 'ack', body: '理解无误，可以开始。', refs: [readback.entry.id]
  });
  check('提交方确认后回到待复核', confirmed.status === 'handoff', confirmed.status);
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log('\n[4] Skill 注册');
let skillSeen = null;
plugin.apply({
  tools: { register: () => () => {} },
  get: (key) => (key === 'skills' ? { register: (skill) => { skillSeen = skill; return skill; } } : null)
});
check('注册 lab-handoff Skill', skillSeen && skillSeen.name === 'lab-handoff');
check('Skill 文本提到 handoff_review', skillSeen && /handoff_review/.test(skillSeen.content));

console.log('\n结果：' + (failures === 0 ? '全部通过' : failures + ' 项失败'));
process.exit(failures === 0 ? 0 : 1);
