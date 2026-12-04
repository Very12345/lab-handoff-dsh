/**
 * IM 协作层验收：动态菜单、三平台渲染、回调网关（打的是本地 mock，不碰真实平台）。
 *
 *   node tools/verify-im.mjs
 */
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Handoff from '../core/handoff-core.js';
import IM from '../im/handoff-im.js';
import Sample from '../web/sample.js';
import { createGateway } from '../im/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  ✓ ' + name); }
  else { failed += 1; console.log('  ✗ ' + name + (detail ? '\n      ' + String(detail).slice(0, 300) : '')); }
}
function head(text) { console.log('\n' + text); }

const ops = (menu) => menu.map((item) => item.op);

/* ---------------------------------------------------------------- 1. 动态菜单 */
head('[1] 动态菜单：同一个人、不同状态，看到不同的按钮');
{
  const fresh = Sample.buildHandoff();
  check('复核方第一步看到「写复述」', ops(IM.buildMenu(fresh, { role: 'reviewer' })).includes('readback'));

  const afterReadback = Handoff.addReadback(fresh, {
    author: { name: '周牧', role: 'reviewer' },
    body: '我理解要核对四项，打算同样条件复测。',
    refs: ['REQ-01', 'REQ-02']
  }).pkg;
  const submitterMenu = IM.buildMenu(afterReadback, { role: 'submitter' });
  check('复述发出后，提交方看到「确认理解」', ops(submitterMenu).includes('confirm-readback'), ops(submitterMenu).join(','));
  check('复核方此时看不到「确认理解」', !ops(IM.buildMenu(afterReadback, { role: 'reviewer' })).includes('confirm-readback'));

  const reviewed = Sample.buildReviewed();
  check('已确认（closed）时没有多余的「确认收尾」', !ops(IM.buildMenu(reviewed, { role: 'submitter' })).includes('ack'), ops(IM.buildMenu(reviewed, { role: 'submitter' })).join(','));

  // 造一个"已回执但未确认"的包：全部复核完，但没有 ack
  const returned = Handoff.addReview(Sample.buildHandoff(), {
    author: { name: '周牧', role: 'reviewer' },
    body: '四项都复核完了。',
    items: [
      { requestId: 'REQ-01', verdict: 'match', measured: 0.0482 },
      { requestId: 'REQ-02', verdict: 'deviation', measured: 0.680 },
      { requestId: 'REQ-03', verdict: 'match', measured: 0.413 },
      { requestId: 'REQ-04', verdict: 'match' }
    ]
  }).pkg;
  check('已回执时状态是 returned', Handoff.statusOf(returned) === 'returned', Handoff.statusOf(returned));
  check('已回执时提交方看到「确认收尾」', ops(IM.buildMenu(returned, { role: 'submitter' })).includes('ack'), ops(IM.buildMenu(returned, { role: 'submitter' })).join(','));
  check('L2 时提示邀请独立复核', ops(IM.buildMenu(returned, { role: 'submitter' })).includes('invite-independent'));

  // 独立复核：换一个人 + 换一个模型才算
  const second = Handoff.addReview(returned, {
    author: { name: '复核助手', role: 'reviewer', model: 'another-model' },
    body: '独立复核一遍，结论一致。',
    items: [
      { requestId: 'REQ-01', verdict: 'match', measured: 0.0481 },
      { requestId: 'REQ-02', verdict: 'deviation', measured: 0.679 },
      { requestId: 'REQ-03', verdict: 'match', measured: 0.412 },
      { requestId: 'REQ-04', verdict: 'match' }
    ]
  }).pkg;
  check('两个人（且模型不同）→ L3', Handoff.assuranceLevel(second).level === 3, Handoff.assuranceLevel(second).label);
  check('L3 时不再提示邀请', !ops(IM.buildMenu(second, { role: 'submitter' })).includes('invite-independent'));

  const sameModel = Handoff.addReview(returned, {
    author: { name: '周牧', role: 'reviewer' },
    body: '我自己再看一遍。',
    items: [{ requestId: 'REQ-01', verdict: 'match', measured: 0.0482 }]
  }).pkg;
  check('同一个人再看一遍不算独立，还是 L2', Handoff.assuranceLevel(sameModel).level === 2, Handoff.assuranceLevel(sameModel).label);
}

/* ---------------------------------------------------------------- 2. 渲染 */
head('[2] 三个平台各自的渲染');
{
  const pkg = Sample.buildReviewed();
  const card = IM.renderFeishuCard(pkg, { viewer: { role: 'submitter' } });
  check('飞书卡片带 header 与 body', !!card.header && Array.isArray(card.body.elements));
  check('飞书卡片标题含包 ID', String(card.header.title.content).includes(pkg.id), card.header.title.content);
  const buttons = [];
  JSON.stringify(card, (key, value) => {
    if (value && value.tag === 'button') buttons.push(value);
    return value;
  });
  check('飞书按钮用 behaviors 回调（不是 url）', buttons.length > 0 && buttons.every((b) => b.behaviors && b.behaviors[0].type === 'callback'));
  check('按钮携带 op 值', buttons.every((b) => typeof b.behaviors[0].value.op === 'string'), JSON.stringify(buttons[0] && buttons[0].behaviors[0].value));
  check('卡片标出可信等级', JSON.stringify(card).includes('L2 · 已复核'));

  const qq = IM.renderQQMessage(pkg, { viewer: { role: 'submitter' } });
  check('QQ 用 markdown + 内联键盘', qq.msg_type === 2 && Array.isArray(qq.keyboard.content.rows));
  const firstButton = qq.keyboard.content.rows[0].buttons[0];
  check('QQ 按钮回调数据是 JSON', typeof JSON.parse(firstButton.action.data).op === 'string', firstButton.action.data);

  const wx = IM.renderWechatMarkdown(pkg, { viewer: { role: 'submitter' }, baseUrl: 'http://127.0.0.1:8787' });
  check('企业微信用编号指令（没有按钮）', /回复 `1`/.test(wx.markdown.content), wx.markdown.content.split('\n').slice(-3).join(' / '));
  check('企业微信带工作台链接', wx.markdown.content.includes('http://127.0.0.1:8787'));

  const menu = IM.buildMenu(pkg, { role: 'submitter' });
  check('解析编号指令', IM.parseCommand('2', menu) && IM.parseCommand('2', menu).op === menu[1].op);
  check('解析 /接力 指令', !!IM.parseCommand('/接力 1', menu));
  check('越界编号返回 null', IM.parseCommand('99', menu) === null);
}

/* ---------------------------------------------------------------- 3. 网关 */
head('[3] 回调网关：只认登记过的人，改动会落到包里');
{
  const dir = await mkdtemp(join(tmpdir(), 'handoff-im-'));
  const pkgFile = join(dir, 'pkg.json');

  // 造一个"复述待确认"的包
  const fresh = Sample.buildHandoff();
  const withReadback = Handoff.seal(Handoff.withPrev(
    Handoff.addReadback(fresh, {
      author: { name: '周牧', role: 'reviewer' },
      body: '我理解要核对四项。',
      refs: ['REQ-01']
    }).pkg, fresh.id));
  await writeFile(pkgFile, Handoff.exportJSON(withReadback).json, 'utf8');

  // ---- mock 平台 ----
  const calls = [];
  const mock = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = { raw }; }
      calls.push({ url: req.url, body, headers: req.headers });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.startsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
        return res.end(JSON.stringify({ code: 0, tenant_access_token: 't-mock', expire: 7200 }));
      }
      if (req.url.startsWith('/open-apis/im/v1/messages')) {
        return res.end(JSON.stringify({ code: 0, data: { message_id: 'om_mock' } }));
      }
      res.end(JSON.stringify({ id: 'msg_mock', errcode: 0 }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;

  const config = {
    baseUrl: 'http://127.0.0.1:8787',
    defaultPackage: pkgFile,
    feishu: { appId: 'cli_mock', appSecret: 'sec_mock', verificationToken: 'vtok', apiBase: mockBase },
    qq: { token: 'qqtok', apiBase: mockBase },
    wechat: { token: 'wxtok', webhook: mockBase + '/wechat-hook' },
    notifyToken: 'ntok',
    actors: {
      ou_reviewer: { id: 'zhou', name: '周牧', role: 'reviewer' },
      ou_submitter: { id: 'lin', name: '林澄', role: 'submitter' }
    }
  };
  const gateway = createGateway({ config });
  await new Promise((r) => gateway.server.listen(0, '127.0.0.1', r));
  const gwBase = 'http://127.0.0.1:' + gateway.server.address().port;

  const post = async (path, body, headers) => {
    const response = await fetch(gwBase + path, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const load = async () => Handoff.parsePackage(JSON.parse(await readFile(pkgFile, 'utf8'))).pkg;

  // URL 校验
  const verify = await post('/feishu/event', { type: 'url_verification', token: 'vtok', challenge: 'abc123' });
  check('飞书 URL 校验把 challenge 原样返回', verify.body.challenge === 'abc123', JSON.stringify(verify.body));
  const badVerify = await post('/feishu/event', { type: 'url_verification', token: 'wrong', challenge: 'x' });
  check('校验 token 不对就拒绝', badVerify.status === 403, String(badVerify.status));

  // 未登记的人
  const before = await load();
  const stranger = await post('/feishu/event', {
    header: { event_type: 'card.action.trigger', token: 'vtok' },
    event: { operator: { open_id: 'ou_stranger' }, action: { value: { op: 'confirm-readback' } } }
  });
  const afterStranger = await load();
  check('没登记的 IM 账号动不了包', afterStranger.id === before.id && /没有登记/.test(JSON.stringify(stranger.body)), JSON.stringify(stranger.body));

  // 登记过的人确认理解
  const confirm = await post('/feishu/event', {
    header: { event_type: 'card.action.trigger', token: 'vtok' },
    event: { operator: { open_id: 'ou_submitter' }, action: { value: { op: 'confirm-readback' } } }
  });
  const afterConfirm = await load();
  check('确认理解后包被更新（版本链继续）', afterConfirm.id !== before.id && afterConfirm.prev === before.id, afterConfirm.id + ' prev=' + afterConfirm.prev);
  check('新条目是提交方的确认', afterConfirm.log[afterConfirm.log.length - 1].kind === 'ack');
  check('回执里带上了复述条目的引用', (afterConfirm.log[afterConfirm.log.length - 1].refs || []).length === 1);
  check('飞书收到一张新卡片', calls.some((c) => c.url.startsWith('/open-apis/im/v1/messages')), JSON.stringify(calls.map((c) => c.url)));
  const sentCard = calls.find((c) => c.url.startsWith('/open-apis/im/v1/messages'));
  check('发出去的卡片是 interactive 类型', sentCard && sentCard.body.msg_type === 'interactive');
  check('发出去的卡片能解析回 JSON', (() => { try { JSON.parse(sentCard.body.content); return true; } catch (e) { return false; } })());
  check('返回给调用方的是 toast', JSON.stringify(confirm.body).includes('toast'));

  // 伪造签名
  const forged = await post('/feishu/event', {
    header: { event_type: 'card.action.trigger', token: 'wrong' },
    event: { operator: { open_id: 'ou_submitter' }, action: { value: { op: 'ack' } } }
  });
  check('来源不对的回调被拒绝', forged.status === 403, String(forged.status));

  // 企业微信：编号指令（先把包重置回"复述待确认"，让指令 1 有可执行的动作）
  await writeFile(pkgFile, Handoff.exportJSON(withReadback).json, 'utf8');
  const beforeWx = await load();
  const wxMenu = IM.buildMenu(beforeWx, { role: 'submitter' });
  check('重置后提交方的第一条指令是「确认理解」', wxMenu[0].op === 'confirm-readback', wxMenu.map((m) => m.op).join(','));
  const wx = await post('/wechat/event', { token: 'wxtok', from: 'ou_submitter', text: '1' });
  check('企业微信返回 markdown', wx.body.msgtype === 'markdown', JSON.stringify(wx.body).slice(0, 160));
  check('企业微信的指令也真的改了包', (await load()).id !== beforeWx.id);
  check('改完之后状态已经不是待确认理解', !/待确认理解/.test(wx.body.markdown.content), wx.body.markdown.content.slice(0, 120));

  // 插件请网关代发
  const sentCount = calls.length;
  const notify = await post('/im/notify', { token: 'ntok', file: pkgFile, channel: 'feishu', role: 'submitter', to: 'ou_submitter' });
  check('网关代发返回载荷', notify.body.ok === true && !!notify.body.payload.header, JSON.stringify(notify.body).slice(0, 120));
  check('网关确实调了飞书接口', calls.length === sentCount + 1);
  const denied = await post('/im/notify', { token: 'wrong', file: pkgFile, channel: 'feishu', to: 'ou_submitter' });
  check('代发接口同样验签', denied.status === 403, String(denied.status));

  // 卡片预览接口
  const preview = await fetch(gwBase + '/im/card?role=submitter');
  const previewCard = await preview.json();
  check('/im/card 返回可用的卡片', !!previewCard.header && Array.isArray(previewCard.body.elements));

  const health = await (await fetch(gwBase + '/health')).json();
  check('/health 报告三个通道', ['feishu', 'qq', 'wechat'].every((k) => health.channels.includes(k)), JSON.stringify(health));

  await new Promise((r) => gateway.server.close(r));
  await new Promise((r) => mock.close(r));
  await rm(dir, { recursive: true, force: true });
}

console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
if (failed) process.exitCode = 1;
