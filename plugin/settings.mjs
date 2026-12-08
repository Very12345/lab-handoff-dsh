import Schema from '@deepseek-ai/schemastery';

const field = (label, fallback = '') => Schema.string().description(label).default(fallback).volatile();
const secret = label => Schema.string().description(label).default('').role('secret').volatile();

export const Config = Schema.object({
  gatewayUrl: field('消息网关地址'),
  gatewayToken: secret('网关共享密钥'),
  cloudOwner: field('GitHub 所有者'),
  cloudRepo: field('私有交接仓库'),
  cloudBranch: field('分支', 'main'),
  cloudDir: field('交接目录', 'handoffs'),
  cloudToken: secret('GitHub 访问令牌')
});

function value(config, key, fallback = '') {
  const item = config?.[key];
  const resolved = typeof item?.get === 'function' ? item.get() : item;
  return String(resolved || fallback).trim();
}

export function gatewaySettings(config, env = process.env) {
  const raw = value(config, 'gatewayUrl', env.HANDOFF_IM_URL);
  if (!raw) return null;
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请在 DSH 的实验接力配置里填写普通的 HTTP(S) 网关地址。');
  }
  return { url: url.href.replace(/\/$/, ''), token: value(config, 'gatewayToken', env.HANDOFF_IM_TOKEN) };
}

export function cloudSettings(config) {
  const owner = value(config, 'cloudOwner');
  const repo = value(config, 'cloudRepo');
  const branch = value(config, 'cloudBranch', 'main');
  const dir = value(config, 'cloudDir', 'handoffs').replace(/^\/+|\/+$/g, '');
  const token = value(config, 'cloudToken');
  if (!owner || !repo || !token) throw new Error('请先在 DSH 的实验接力配置里填写私有仓库和令牌。');
  const segments = dir.split('/');
  if (segments.some(part => !part || part === '.' || part === '..' || /[?#\\]/.test(part))) {
    throw new Error('交接目录无效。请使用仓库内的目录，例如 handoffs 或 shared/rounds。');
  }
  return { owner, repo, branch, dir: segments.map(encodeURIComponent).join('/'), token };
}
