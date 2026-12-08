import { createHash } from 'node:crypto';

const events = {
  'review-requested': '有新的复核待办',
  'review-returned': '复核意见已回执',
  'handoff-closed': '交接已确认'
};

export function emailAdapter(config, fetchImpl, apiKey = process.env.HANDOFF_EMAIL_API_KEY) {
  return {
    async notify({ event, packageId, pending, baseUrl }) {
      if (!Object.hasOwn(events, event)) throw new Error('邮件事件不受支持');
      if (!config.from || !apiKey) throw new Error('尚未配置邮件发件地址和 HANDOFF_EMAIL_API_KEY');
      const recipients = new Set((Array.isArray(config.subscriptions) ? config.subscriptions : [])
        .filter(s => s?.events?.includes(event) && typeof s.to === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.to))
        .map(s => s.to.toLowerCase()));
      const link = baseUrl ? new URL(baseUrl) : null;
      if (link && (!['http:', 'https:'].includes(link.protocol) || link.username || link.password)) {
        throw new Error('工作台地址须为普通的 HTTP(S) 链接');
      }
      if (link) link.hash = event === 'review-requested' ? 'tasks' : 'discussion';
      let sent = 0, failed = 0;
      for (const to of recipients) {
        const key = createHash('sha256').update([packageId, event, to].join('\n')).digest('hex');
        try {
          const response = await fetchImpl('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + apiKey, 'content-type': 'application/json',
              'idempotency-key': 'lab-handoff/' + key
            },
            body: JSON.stringify({
              from: config.from, to: [to], subject: '实验接力：' + events[event],
              text: '交接包 ' + packageId + '。剩余待复核 ' + pending + ' 项。' +
                (link ? '\n工作台：' + link.href : '') +
                '\n此邮件是状态提醒，实际复核请打开你已获授权的交接包。'
            }),
            signal: AbortSignal.timeout(10000)
          });
          if (response.ok) sent++;
          else failed++;
        } catch {
          failed++;
        }
      }
      return { subscribed: recipients.size, sent, failed };
    }
  };
}
