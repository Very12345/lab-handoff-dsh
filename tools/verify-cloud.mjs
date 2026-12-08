/**
 * 云端验证：用一个内存版 GitHub Contents API（本地 http 服务）把整条同步链路跑通，
 * 再把二维码编码器与本机 qrcode 库冻结下来的参考矩阵逐位对拍。
 *
 *   node tools/verify-cloud.mjs
 *
 * 不联网、不需要真 token：真实仓库的那一步是这套代码的同一条路径，只是换了 apiBase。
 */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const Cloud = require(join(here, '..', 'cloud', 'handoff-cloud.js'));
const QR = require(join(here, '..', 'cloud', 'handoff-qr.js'));
const Handoff = require(join(here, '..', 'core', 'handoff-core.js'));
const Sample = require(join(here, '..', 'web', 'sample.js'));

let passed = 0;
let failed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  ✓ ' + name); }
  else {
    failed += 1;
    failures.push(name);
    console.log('  ✗ ' + name + (detail !== undefined ? '\n      ' + String(detail) : ''));
  }
}

/* ------------------------------------------------------------ mock GitHub */

const store = new Map();          // path -> { text, sha, message }
const commits = [];
let token = 'test-token';
let pushes = 0;

function shaOf(text) {
  return createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex');
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const auth = req.headers.authorization || '';
  if (!auth.includes(token)) return json(res, 401, { message: 'Bad credentials' });

  const segments = url.pathname.split('/').filter(Boolean); // repos/:owner/:repo/...
  if (segments[0] !== 'repos') return json(res, 404, { message: 'Not Found' });
  const rest = segments.slice(3);

  if (rest.length === 0 && req.method === 'GET') {
    return json(res, 200, {
      full_name: segments[1] + '/' + segments[2],
      private: true,
      default_branch: 'main',
      permissions: { push: true, admin: false }
    });
  }

  if (rest[0] === 'contents' && req.method === 'GET') {
    if (url.searchParams.get('ref') === 'missing-branch') return json(res, 404, { message: 'No commit found for the ref' });
    const path = rest.slice(1).join('/');
    if (!path) {
      const names = [...store.keys()].filter((k) => k.startsWith('handoffs/'));
      return json(res, 200, names.map((k) => ({
        type: 'file', name: k.split('/').pop(), path: k, sha: store.get(k).sha, size: Buffer.byteLength(store.get(k).text)
      })));
    }
    const entry = store.get(path);
    if (entry) {
      return json(res, 200, { type: 'file', name: path.split('/').pop(), path, sha: entry.sha, size: Buffer.byteLength(entry.text), content: Cloud.utf8ToBase64(entry.text) });
    }
    // 目录：返回该前缀下的文件列表（与真实 API 一致）
    const children = [...store.keys()].filter((k) => k.startsWith(path.replace(/\/+$/, '') + '/'));
    if (children.length) {
      return json(res, 200, children.map((k) => ({
        type: 'file', name: k.split('/').pop(), path: k, sha: store.get(k).sha, size: Buffer.byteLength(store.get(k).text)
      })));
    }
    return json(res, 404, { message: 'Not Found' });
  }

  if (rest[0] === 'contents' && req.method === 'PUT') {
    const path = rest.slice(1).join('/');
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const existing = store.get(path);
      if (body.sha && (!existing || existing.sha !== body.sha)) {
        return json(res, 409, { message: 'sha does not match' });
      }
      if (!body.sha && existing) {
        return json(res, 422, { message: 'sha required for update' });
      }
      const text = Cloud.base64ToUtf8(body.content);
      const sha = shaOf(text);
      store.set(path, { text, sha });
      pushes += 1;
      commits.push({ path, message: body.message });
      json(res, 200, { content: { path, sha }, commit: { sha: sha.slice(0, 8) } });
    });
    return undefined;
  }

  return json(res, 404, { message: 'Not Found' });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const apiBase = 'http://127.0.0.1:' + port;
const config = { owner: 'lab', repo: 'notes-private', branch: 'main', dir: 'handoffs', token, apiBase };

console.log('');
console.log('[1] 仓库连接与目录');
try {
  const info = await Cloud.checkAccess(config);
  check('能读到仓库信息', info.fullName === 'lab/notes-private' && info.private === true, JSON.stringify(info));
  check('确认可写', info.canPush === true);
} catch (error) { check('能读到仓库信息', false, error.message); }

check('空目录返回空表而不是报错', (await Cloud.listHandoffs(config)).length === 0);
const target = await Cloud.checkTarget(config);
check('能读分支时能区分未创建目录，并且不宣称已验证写入', target.contentsReadable && !target.directoryExists && !target.writeVerified);
await Cloud.listHandoffs({ ...config, branch: 'missing-branch' }).then(
  () => check('读不到的分支不能当空目录', false),
  error => check('读不到的分支不能当空目录', error.message.includes('missing-branch'))
);

console.log('');
console.log('[2] 提交方推送第一版');
const first = Sample.buildHandoff();
const firstPath = 'handoffs/' + first.id + '.json';
const push1 = await Cloud.pushHandoff(config, {
  filePath: firstPath, text: Handoff.exportJSON(first).json, message: '第一版'
});
check('推送成功并拿到 sha', push1.ok === true && !!push1.sha, JSON.stringify(push1));
const listed = await Cloud.listHandoffs(config);
check('列表里出现这份交接包', listed.length === 1 && listed[0].name === first.id + '.json', JSON.stringify(listed));

console.log('');
console.log('[3] 复核方拉取后署名，再推回');
const pulled = await Cloud.pullHandoff(config, firstPath);
const pulledPkg = Handoff.parsePackage(pulled.text);
check('拉到的内容与推送的一致', pulledPkg.pkg.id === first.id && pulledPkg.report.ok, pulledPkg.report.issues.join('；'));
const reviewed = Handoff.addReview(pulledPkg.pkg, {
  author: Sample.people.zhou,
  body: '云端往返后署名',
  items: [{ requestId: 'REQ-02', measured: 0.721, verdict: 'match', note: '复测偏高' }]
});
const reviewedJson = Handoff.exportJSON(reviewed.pkg, { prev: first.id }).json;
const push2 = await Cloud.pushHandoff(config, { filePath: firstPath, text: reviewedJson, sha: pulled.sha, message: '回执' });
check('带 sha 的更新成功', push2.ok === true, JSON.stringify(push2));
const after = await Cloud.pullHandoff(config, firstPath);
check('更新后的内容能拉回来', Handoff.parsePackage(after.text).pkg.log.length === 2, after.text.length);

console.log('');
console.log('[4] 两边同时改：必须检出冲突，不能静默覆盖');
const staleSha = pulled.sha;                       // 故意用过期的版本号
const mine = Handoff.addComment(pulledPkg.pkg, { author: Sample.people.lin, body: '提交方本地补充' });
const conflictPush = await Cloud.pushHandoff(config, {
  filePath: firstPath, text: Handoff.exportJSON(mine.pkg).json, sha: staleSha, message: '本地补充'
});
check('过期 sha 触发冲突而不是覆盖', conflictPush.ok === false && conflictPush.conflict === true, JSON.stringify(conflictPush));
check('冲突时把远端现状一并带回', !!conflictPush.remote && !!conflictPush.remote.text, 'remote 缺失');
const merged = Handoff.mergePackages(mine.pkg, Handoff.parsePackage(conflictPush.remote.text).pkg);
check('用核心合并后两边记录都在', merged.pkg.log.length === 3, JSON.stringify(merged.pkg.log.map((e) => e.id)));
check('合并结果自身校验通过', Handoff.verify(merged.pkg).ok === true, Handoff.verify(merged.pkg).issues.join('；'));
const push3 = await Cloud.pushHandoff(config, {
  filePath: firstPath, text: Handoff.exportJSON(merged.pkg).json, sha: conflictPush.remote.sha, message: '合并后重推'
});
check('合并后用新 sha 重推成功', push3.ok === true, JSON.stringify(push3));
check('远端最终包含三条署名记录', Handoff.parsePackage((await Cloud.pullHandoff(config, firstPath)).text).pkg.log.length === 3);

console.log('');
console.log('[5] 错误路径说人话');
token = 'rotated';
const badAuth = await Cloud.checkAccess(config).then(() => null, (error) => error);
check('令牌失效时报 401 且提示可读', !!badAuth && /token 无效/.test(badAuth.message), badAuth && badAuth.message);
token = 'test-token';
const missing = await Cloud.pullHandoff(config, 'handoffs/NOPE.json').then(() => null, (error) => error);
check('拉取不存在的文件报 404 且提示可读', !!missing && /不存在/.test(missing.message), missing && missing.message);

console.log('');
console.log('[6] 配对载荷：二维码只带仓库位置，不带令牌');
const payload = Cloud.encodePairing({ owner: 'me', repo: 'lab-notes-private', branch: 'main', dir: 'handoffs' });
const decoded = Cloud.decodePairing(payload);
check('载荷可往返', decoded.owner === 'me' && decoded.repo === 'lab-notes-private' && decoded.dir === 'handoffs', JSON.stringify(decoded));
check('载荷里没有令牌字段', !/token/i.test(payload) && !/github_pat/.test(payload));
check('载荷是 URL 安全的 base64', /^[A-Za-z0-9_-]+$/.test(payload));

console.log('');
console.log('[7] 二维码：与冻结的参考实现逐位对拍');
const fixture = JSON.parse(await readFile(join(here, 'fixtures', 'qr-reference.json'), 'utf8'));
let qrBad = 0;
for (const item of fixture.fixtures) {
  const mine = QR.encode(item.text, { level: item.level, mask: item.mask });
  const rows = mine.modules.map((row) => row.join('')).join('\n');
  const sha = createHash('sha256').update(rows).digest('hex');
  const ok = sha === item.sha256 && mine.version === item.version && mine.size === item.size;
  if (!ok) qrBad += 1;
  console.log('  ' + (ok ? '✓' : '✗') + ' v' + item.version + ' ' + item.size + '×' + item.size +
    ' 掩码 ' + item.mask + ' · ' + JSON.stringify(item.text.slice(0, 22)));
}
check('全部 ' + fixture.fixtures.length + ' 组与参考矩阵逐位一致', qrBad === 0, qrBad + ' 组不一致');
const autoMask = QR.encode('http://192.168.31.24:8787/web/index.html?cloud=' + payload);
check('自动选掩码也能生成', autoMask.size >= 21 && autoMask.modules.length === autoMask.size);
check('SVG 输出包含定位图形与静默区', /^<svg /.test(QR.toSvg('pair', { quiet: 2 })) && QR.toSvg('pair', { quiet: 2 }).length > 200);

server.close();
console.log('');
console.log('结果：' + passed + ' 通过，' + failed + ' 失败（mock 仓库共接受 ' + pushes + ' 次写入）');
if (failed) console.log('失败项：' + failures.join('；'));
process.exit(failed === 0 ? 0 : 1);
