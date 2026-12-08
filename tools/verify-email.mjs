import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../im/server.mjs';

const requests = [];
const secret = 'test-notify-key';
const gateway = createGateway({
  emailApiKey: 'test-resend-key',
  config: {
    defaultPackage: fileURLToPath(new URL('../sample/round-01.handoff.json', import.meta.url)),
    baseUrl: 'https://example.org/lab/web/index.html',
    notifyToken: secret,
    email: {
      from: 'review@example.org',
      subscriptions: [
        { to: 'r@example.org', events: ['review-requested'] },
        { to: 'R@example.org', events: ['review-requested'] },
        { to: 's@example.org', events: ['handoff-closed'] }
      ]
    }
  },
  fetchImpl: async (url, request) => {
    requests.push({ url, key: request.headers['idempotency-key'], delivery: JSON.parse(request.body) });
    return new Response(null, { status: 200 });
  }
});
gateway.server.listen(0, '127.0.0.1');
await once(gateway.server, 'listening');
try {
  const url = 'http://127.0.0.1:' + gateway.server.address().port + '/im/notify';
  const notify = (event, token) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'email', event, token })
  });
  assert.equal((await notify('review-requested', 'wrong')).status, 403);
  assert.equal((await notify('handoff-closed', secret)).status, 409);
  assert.equal((await notify('unsupported', secret)).status, 400);
  assert.equal(requests.length, 0);
  const response = await notify('review-requested', secret);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, channel: 'email', subscribed: 1, sent: 1, failed: 0 });
  assert.equal(requests[0].url, 'https://api.resend.com/emails');
  assert.deepEqual(requests[0].delivery.to, ['r@example.org']);
  assert.match(requests[0].delivery.text, /LHP-[\dA-F]{10}.*4 项/);
  assert.match(requests[0].delivery.text, /#tasks/);
  assert.doesNotMatch(requests[0].delivery.text, /吸光度|试剂|\.csv/);
  await notify('review-requested', secret);
  assert.equal(requests[0].key, requests[1].key);
  console.log('邮件订阅通过：鉴权、状态校验、事件分流、去重、最小披露与重试键');
} finally {
  await new Promise(resolve => gateway.server.close(resolve));
}
