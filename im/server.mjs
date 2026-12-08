/**
 * 人机协作网关：把飞书 / QQ / 企业微信的回调接进来，翻译成协议操作，再把结果卡片发回去。
 *
 *   node im/server.mjs --config ./im/config.json --port 8787
 *
 * 设计约束（和整个项目一致）：
 *   - 不托管用户数据：包就是本地文件，网关只读写它；
 *   - 不默认联网：所有基址可配（apiBase），测试打的是本地 mock；
 *   - 回调必须验证来源（飞书 token / 自定义共享密钥），不验就拒。
 */
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Handoff from '../core/handoff-core.js';
import IM from './handoff-im.js';
import { emailAdapter } from './email.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ 平台适配 */

/** 飞书：先换 tenant_access_token，再发 interactive 卡片。 */
export function feishuAdapter(config, fetchImpl) {
  const api = (config.apiBase || 'https://open.feishu.cn').replace(/\/$/, '');
  let cached = { token: null, expiresAt: 0 };

  async function token() {
    if (cached.token && Date.now() < cached.expiresAt) return cached.token;
    if (!config.appId || !config.appSecret) throw new Error('飞书适配器缺少 appId/appSecret');
    const response = await fetchImpl(api + '/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret })
    });
    const body = await response.json();
    if (body.code !== 0) throw new Error('换 tenant_access_token 失败：' + (body.msg || body.code));
    cached = { token: body.tenant_access_token, expiresAt: Date.now() + Math.max(60, (body.expire || 7200) - 120) * 1000 };
    return cached.token;
  }

  return {
    name: 'feishu',
    async send({ to, card }) {
      const response = await fetchImpl(api + '/open-apis/im/v1/messages?receive_id_type=open_id', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (await token()) },
        body: JSON.stringify({ receive_id: to, msg_type: 'interactive', content: JSON.stringify(card) })
      });
      const body = await response.json();
      if (body.code !== 0) throw new Error('飞书发消息失败：' + (body.msg || body.code));
      return { ok: true, messageId: body.data && body.data.message_id };
    }
  };
}

/** QQ 官方机器人：markdown + 内联键盘。 */
export function qqAdapter(config, fetchImpl) {
  const api = (config.apiBase || 'https://api.sgroup.qq.com').replace(/\/$/, '');
  return {
    name: 'qq',
    async send({ to, payload }) {
      const response = await fetchImpl(api + '/v2/users/' + encodeURIComponent(to) + '/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'QQBot ' + (config.token || '')
        },
        body: JSON.stringify(payload)
      });
      const body = await response.json().catch(() => ({}));
      if (response.status >= 300) throw new Error('QQ 发消息失败：' + (body.message || response.status));
      return { ok: true, messageId: body.id };
    }
  };
}

/** 企业微信（群机器人 / clawbot 一类）：一次 POST，返回体就是回执。 */
export function wechatAdapter(config, fetchImpl) {
  return {
    name: 'wechat',
    async send({ payload }) {
      if (!config.webhook) throw new Error('企业微信适配器缺少 webhook');
      const response = await fetchImpl(config.webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const body = await response.json().catch(() => ({}));
      return { ok: response.status < 300 && (body.errcode === undefined || body.errcode === 0), body };
    }
  };
}

/* ------------------------------------------------------------------ 包读写 */

async function loadPkg(file) {
  const text = await readFile(file, 'utf8');
  return Handoff.parsePackage(JSON.parse(text)).pkg;
}

async function savePkg(pkg, file) {
  await writeFile(file, Handoff.exportJSON(pkg).json, 'utf8');
  return pkg;
}

/* ------------------------------------------------------------------ 网关 */

export function createGateway(options) {
  const config = options.config || {};
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const adapters = {
    feishu: feishuAdapter(config.feishu || {}, fetchImpl),
    qq: qqAdapter(config.qq || {}, fetchImpl),
    wechat: wechatAdapter(config.wechat || {}, fetchImpl)
  };
  if (config.email) adapters.email = emailAdapter(config.email, fetchImpl, options.emailApiKey);
  const log = [];

  function actorFrom(channel, payload) {
    const claims = config.actors || {};
    const openId = payload.openId || '';
    const mapped = claims[openId];
    if (!mapped) return null;
    return {
      id: mapped.id || openId,
      name: mapped.name,
      role: mapped.role || 'submitter',
      channel,
      im: { provider: channel, openId }
    };
  }

  async function handleAction({ channel, openId, action, file, replyTo }) {
    const actor = actorFrom(channel, { openId });
    if (!actor) {
      // 未登记的人不能动包——IM 里点一下就改交接记录是不行的
      return { ok: false, error: '这个 IM 账号没有登记到「署名」里，先在设置里绑定', silent: true };
    }
    const pkg = await loadPkg(file);
    const result = IM.dispatch(pkg, action, actor, { baseUrl: config.baseUrl });
    if (result.entry) {
      const sealed = Handoff.seal(Handoff.withPrev(result.pkg, pkg.id));
      await savePkg(sealed, file);
      const viewer = Object.assign({ viewer: { role: actor.role } }, {});
      const card = IM.renderFeishuCard(sealed, { viewer: { role: actor.role }, title: sealed.id });
      if (channel === 'feishu' && replyTo) await adapters.feishu.send({ to: replyTo, card });
      log.push({ at: new Date().toISOString(), channel, op: action.op, actor: actor.name, entry: result.entry.id, level: Handoff.assuranceLevel(sealed).level });
      return { ok: true, reply: result.reply, level: Handoff.assuranceLevel(sealed).level, entry: result.entry.id, pkg: sealed };
    }
    log.push({ at: new Date().toISOString(), channel, op: action.op, actor: actor.name, entry: null });
    return { ok: true, reply: result.reply, pkg: result.pkg };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body, type) => {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      res.writeHead(status, { 'content-type': type || 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
      res.end(text);
    };

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(200, { ok: true, channels: Object.keys(adapters), events: log.length });
      }

      // 预览：把卡片 JSON 直接吐出来，方便核对菜单
      if (req.method === 'GET' && url.pathname === '/im/card') {
        const file = url.searchParams.get('file') || config.defaultPackage;
        if (!file) return send(400, { error: '需要 file 参数或配置 defaultPackage' });
        const pkg = await loadPkg(isAbsolute(file) ? file : join(process.cwd(), file));
        const role = url.searchParams.get('role') || 'reviewer';
        return send(200, IM.renderFeishuCard(pkg, { viewer: { role } }));
      }

      if (req.method !== 'POST') return send(404, { error: 'not found' });

      const body = await readJson(req);

      // 插件侧请网关代发：凭据只留在网关，插件不碰 token
      if (url.pathname === '/im/notify') {
        if (!verifyShared(req, config.notifyToken, body)) return send(403, { error: '来源未验证' });
        if (body.channel === 'email') {
          if (!config.notifyToken || !adapters.email || !config.defaultPackage || !config.email.from) {
            return send(409, { error: '邮件服务未配置' });
          }
          const events = {
            'review-requested': ['handoff', 'in_review', 'readback'],
            'review-returned': ['returned'],
            'handoff-closed': ['closed']
          };
          if (!Object.hasOwn(events, body.event)) return send(400, { error: '未知邮件订阅事件' });
          const selected = config.defaultPackage;
          const current = await loadPkg(isAbsolute(selected) ? selected : join(process.cwd(), selected));
          if (!events[body.event].includes(Handoff.statusOf(current))) {
            return send(409, { error: '交接状态与请求的邮件事件不同' });
          }
          const result = await adapters.email.notify({
            event: body.event, packageId: current.id, pending: Handoff.pendingRequests(current).length,
            baseUrl: config.baseUrl
          });
          return send(result.failed ? 502 : 200, { ok: result.failed === 0, channel: 'email', ...result });
        }
        const file = resolvePkgFile(config, body);
        const pkg = await loadPkg(file);
        const channel = body.channel || 'feishu';
        const viewer = { role: body.role || 'reviewer' };
        if (channel === 'feishu') {
          const card = IM.renderFeishuCard(pkg, { viewer, title: pkg.id });
          await adapters.feishu.send({ to: body.to, card });
          return send(200, { ok: true, channel, payload: card });
        }
        if (channel === 'qq') {
          const payload = IM.renderQQMessage(pkg, { viewer });
          await adapters.qq.send({ to: body.to, payload });
          return send(200, { ok: true, channel, payload });
        }
        const payload = IM.renderWechatMarkdown(pkg, { viewer, baseUrl: config.baseUrl });
        await adapters.wechat.send({ payload });
        return send(200, { ok: true, channel, payload });
      }

      // ---- 飞书 ----
      if (url.pathname === '/feishu/event') {
        if (body.type === 'url_verification') {
          if (config.feishu && config.feishu.verificationToken && body.token !== config.feishu.verificationToken) {
            return send(403, { error: 'verification token 不匹配' });
          }
          return send(200, { challenge: body.challenge });
        }
        if (!verifyShared(req, config.feishu && config.feishu.verificationToken, body)) {
          return send(403, { error: '来源未验证' });
        }
        const event = body.header && body.header.event_type;
        if (event !== 'card.action.trigger') return send(200, { ok: true, ignored: event });
        const openId = (body.event && body.event.operator && body.event.operator.open_id) || '';
        const action = (body.event && body.event.action && body.event.action.value) || {};
        const result = await handleAction({
          channel: 'feishu', openId, action,
          file: resolvePkgFile(config, action),
          replyTo: openId
        });
        return send(200, result.ok ? { toast: { type: 'success', content: result.reply } } : { toast: { type: 'error', content: result.error } });
      }

      // ---- QQ ----
      if (url.pathname === '/qq/event') {
        if (body.op === 13) return send(200, { plain_token: body.d && body.d.plain_token, signature: '' });
        if (!verifyShared(req, config.qq && config.qq.token, body)) return send(403, { error: '来源未验证' });
        if (body.t !== 'INTERACTION_CREATE') return send(200, { op: 12 });
        const data = body.d || {};
        const openId = data.user_openid || (data.member && data.member.openid) || '';
        let action = {};
        try { action = JSON.parse(data.data && data.data.resolved ? data.data.resolved.button_data : (data.data && data.data.button_data) || '{}'); } catch (e) { action = {}; }
        const result = await handleAction({ channel: 'qq', openId, action, file: resolvePkgFile(config, action) });
        return send(200, { op: 12 });
      }

      // ---- 企业微信 / clawbot ----
      if (url.pathname === '/wechat/event') {
        if (!verifyShared(req, config.wechat && config.wechat.token, body)) return send(403, { error: '来源未验证' });
        const openId = body.from || body.openId || '';
        const pkg = await loadPkg(resolvePkgFile(config, body));
        const menu = IM.buildMenu(pkg, { role: (config.actors && config.actors[openId] && config.actors[openId].role) || 'submitter' });
        const picked = IM.parseCommand(body.text || body.content || '', menu);
        if (!picked) {
          return send(200, IM.renderWechatMarkdown(pkg, { viewer: { role: 'submitter' }, baseUrl: config.baseUrl }));
        }
        const result = await handleAction({ channel: 'wechat', openId, action: picked, file: resolvePkgFile(config, body) });
        const reply = result.ok ? result.pkg : pkg;
        return send(200, IM.renderWechatMarkdown(reply, { viewer: { role: 'submitter' }, baseUrl: config.baseUrl }));
      }

      return send(404, { error: 'not found' });
    } catch (error) {
      log.push({ at: new Date().toISOString(), error: error.message });
      return send(500, { error: error.message });
    }
  });

  return { server, adapters, log, handleAction };
}

function resolvePkgFile(config, payload) {
  const file = (payload && payload.args && payload.args.file) || config.defaultPackage;
  if (!file) throw new Error('没有指定交接包文件');
  return isAbsolute(file) ? file : join(process.cwd(), file);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 2 * 1024 * 1024) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (error) { reject(new Error('请求体不是 JSON')); }
    });
    req.on('error', reject);
  });
}

/** 共享密钥校验：优先 header，其次 body 里的 token 字段。 */
function verifyShared(req, expected, body) {
  if (!expected) return true; // 未配置就不校验（本地开发），但会在 /health 里提示
  const header = req.headers['x-handoff-signature'] || '';
  if (header) {
    const want = createHmac('sha256', expected).update(JSON.stringify(body || {})).digest('hex');
    const a = Buffer.from(header);
    const b = Buffer.from(want);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  const token = (body && (body.token || body.header?.token || body.verificationToken)) || '';
  if (token && String(token) === String(expected)) return true;
  return false;
}

/* ------------------------------------------------------------------ CLI */

if (process.argv[1] && process.argv[1].endsWith('server.mjs')) {
  const args = process.argv.slice(2);
  const get = (name, fallback) => {
    const index = args.indexOf('--' + name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const configPath = get('config', join(here, 'config.json'));
  const port = Number(get('port', process.env.HANDOFF_IM_PORT || 8787));
  readFile(configPath, 'utf8')
    .then((text) => JSON.parse(text))
    .then((config) => {
      const gateway = createGateway({ config });
      gateway.server.listen(port, '127.0.0.1', () => {
        console.log('人机协作网关已启动：http://127.0.0.1:' + port);
        console.log('  飞书回调  POST /feishu/event');
        console.log('  QQ 回调   POST /qq/event');
        console.log('  企业微信  POST /wechat/event');
        console.log('  卡片预览  GET  /im/card?file=<包路径>&role=reviewer');
        console.log('  代发卡片  POST /im/notify   { file, channel, role, to }');
        if (!config.feishu?.verificationToken && !config.qq?.token) {
          console.log('  提示：未配置校验 token，当前只适合本机调试');
        }
      });
    })
    .catch((error) => {
      console.error('读不到配置：' + configPath + '（' + error.message + '）');
      process.exitCode = 1;
    });
}
