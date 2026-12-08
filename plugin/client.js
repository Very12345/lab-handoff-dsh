/* DSH loads this client factory inside the Plugins page. */
window.__ModuleLoader__.load({
  id: 'dsh-lab-handoff',
  factory(require) {
    const { createElement: h, useState } = require('react');
    const localGateway = 'http://127.0.0.1:8787';
    const guides = {
      gateway: 'https://github.com/Very12345/lab-handoff-dsh/blob/main/im/README.md',
      token: 'https://docs.github.com/zh/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens'
    };
    const groups = {
      gateway: { title: '消息网关', caption: '给合作者发复核提醒', keys: ['gatewayUrl', 'gatewayToken'] },
      cloud: { title: 'GitHub 交接仓库', caption: '和合作者同步交接包', keys: ['cloudOwner', 'cloudRepo', 'cloudBranch', 'cloudDir', 'cloudToken'] }
    };
    const secrets = new Set(['gatewayToken', 'cloudToken']);
    const styles = [
      '.lh-guide{--lh-accent:#0f766e;--lh-border:color-mix(in srgb,currentColor 16%,transparent);--lh-panel:color-mix(in srgb,currentColor 4%,transparent);--lh-muted:color-mix(in srgb,currentColor 70%,transparent);max-width:720px;display:grid;gap:16px;line-height:1.55}',
      '.lh-guide h2,.lh-guide h3,.lh-guide p{margin:0}.lh-guide h2{font-size:22px;font-weight:700}.lh-guide h3{font-size:17px;font-weight:680}.lh-guide p,.lh-guide small{color:var(--lh-muted)}',
      '.lh-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.lh-tab{border:1px solid var(--lh-border);background:transparent;color:inherit;border-radius:12px;padding:12px 14px;display:grid;gap:4px;text-align:left;cursor:pointer}.lh-tab:hover{background:var(--lh-panel)}.lh-tab[aria-pressed=true]{border-color:var(--lh-accent);box-shadow:inset 0 0 0 1px var(--lh-accent);background:var(--lh-panel)}',
      '.lh-tab-heading{display:flex;gap:6px;justify-content:space-between;align-items:center;flex-wrap:wrap;font-weight:650}.lh-tag{font-size:11px;padding:2px 7px;background:var(--lh-panel);border-radius:999px;border:1px solid var(--lh-border);white-space:nowrap}.lh-tab small{font-size:12px}',
      '.lh-card{border:1px solid var(--lh-border);border-radius:14px;padding:16px;display:grid;gap:15px}.lh-label{display:grid;gap:5px;min-width:0}.lh-label>span{font-weight:620}.lh-guide input{box-sizing:border-box;width:100%;min-width:0;font:inherit;color:inherit;background:transparent;border:1px solid var(--lh-border);border-radius:8px;padding:8px 11px;min-height:39px}.lh-guide :is(button,input,summary,a):focus-visible{outline:2px solid var(--lh-accent);outline-offset:2px}.lh-guide input[aria-invalid=true]{border-color:#bd5552}',
      '.lh-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.lh-actions{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:center;border-top:1px solid var(--lh-border);padding-top:13px}.lh-action{border-radius:8px;border:1px solid var(--lh-border);padding:7px 12px;min-height:36px;background:transparent;color:inherit;cursor:pointer;font:inherit}.lh-action[disabled]{opacity:.5;cursor:default}.lh-action.primary{background:var(--lh-accent);color:#fff;border-color:var(--lh-accent);font-weight:680}',
      '.lh-help{background:var(--lh-panel);padding:11px 13px;border-radius:9px;display:grid;gap:5px}.lh-guide summary{cursor:pointer;font-weight:650}.lh-guide a{color:inherit;text-decoration:underline;text-underline-offset:3px}.lh-advanced{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:10px}.lh-error{color:#bf5551!important}.lh-readout{font-size:12.5px;overflow-wrap:anywhere}.lh-notice{min-width:0}',
      '@media(max-width:510px){.lh-tabs,.lh-advanced{grid-template-columns:1fr}.lh-card{padding:12px}.lh-actions{align-items:stretch}.lh-actions .primary{min-height:42px}}'
    ].join('\n');

    function parseRepository(input) {
      const text = input.trim();
      if (!text) return null;
      const isLink = text.includes('://');
      let path = text;
      if (isLink) {
        let url;
        try { url = new URL(text); } catch { return null; }
        if (url.origin !== 'https://github.com' || url.username || url.password) return null;
        path = url.pathname.replace(/^\/+|\/+$/g, '');
      }
      const [owner, rawRepo, route] = path.split('/');
      const repo = (rawRepo || '').replace(/\.git$/i, '');
      if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner || '') ||
          !/^[a-z\d_.-]{1,100}$/i.test(repo) || repo === '.' || repo === '..' ||
          (!isLink && (route || path.split('/').length > 2))) return null;
      return { cloudOwner: owner, cloudRepo: repo };
    }

    function validGateway(value) {
      try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
          !url.search && !url.hash;
      } catch { return false; }
    }

    function HandoffConfiguration({ form, view }) {
      const current = form?.state?.value || {};
      const [active, setActive] = useState(current.cloudOwner || current.cloudRepo ? 'cloud' : 'gateway');
      const [draft, setDraft] = useState({});
      const [repoInput, setRepoInput] = useState(null);
      const [feedback, setFeedback] = useState('');
      const [saving, setSaving] = useState(false);
      if (view === 'summary') return '按步骤连接消息网关或 GitHub 私有仓库。';
      if (!form?.state?.value) return h('p', null, '正在读取实验接力的设置。');

      const writable = form.state.writable !== false;
      const value = key => Object.hasOwn(draft, key) ? draft[key] : (secrets.has(key) ? '' : current[key] || '');
      const edit = (key, next) => {
        setDraft(patch => ({ ...patch, [key]: next }));
        setFeedback('');
      };
      function repoChange(next) {
        setRepoInput(next);
        const parsed = parseRepository(next);
        if (parsed || !next.trim()) setDraft(patch => ({
          ...patch, ...(parsed || { cloudOwner: '', cloudRepo: '' })
        }));
        setFeedback('');
      }
      const savedRepository = value('cloudOwner') && value('cloudRepo') ? value('cloudOwner') + '/' + value('cloudRepo') : '';
      const repositoryText = repoInput !== null ? repoInput : savedRepository ? 'https://github.com/' + savedRepository : '';
      const gatewayError = value('gatewayUrl').trim() && !validGateway(value('gatewayUrl').trim());
      const repoError = repositoryText.trim() && !parseRepository(repositoryText);
      const changed = group => groups[group].keys.filter(key => {
        if (!Object.hasOwn(draft, key)) return false;
        return secrets.has(key) ? Boolean(value(key).trim()) : value(key).trim() !== (current[key] || '');
      });
      const edits = changed(active);
      const directory = value('cloudDir').trim().replace(/^\/+|\/+$/g, '');
      const directoryError = Boolean(value('cloudDir').trim()) && directory.split('/').some(part =>
        !part || part === '.' || part === '..' || /[?#\\]/.test(part));
      const error = active === 'gateway' ? gatewayError : repoError || directoryError;
      const hasSaved = group => group === 'gateway' ? Boolean(current.gatewayUrl) : Boolean(current.cloudOwner && current.cloudRepo);

      async function save(event) {
        event.preventDefault();
        if (!writable || saving || error || !edits.length) return;
        setSaving(true);
        setFeedback('');
        try {
          const saved = await form.mutate(edits.map(key => ({ op: 'set', path: [key], value: value(key).trim() })), form.state.revision);
          if (saved === false) throw new Error();
          setDraft(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !edits.includes(key))));
          if (active === 'cloud') setRepoInput(null);
          setFeedback(active === 'gateway' ? '网关设置已保存到这台电脑。实际送达需发一条测试提醒。' : '仓库设置已保存到这台电脑。在 DSH 里请助手检查仓库是否可读。');
        } catch {
          setFeedback('保存失败。请重新打开配置页，核对当前值后再试。');
        } finally {
          setSaving(false);
        }
      }

      function input({ key, title, placeholder, hint, invalid, onChange, text }) {
        const secret = secrets.has(key);
        return h('label', { className: 'lh-label' }, h('span', null, title),
          h('input', {
            name: key, type: secret ? 'password' : 'text', placeholder, autoComplete: secret ? 'new-password' : 'off',
            spellCheck: false, value: text ?? value(key), 'aria-invalid': Boolean(invalid),
            onChange: event => (onChange || (next => edit(key, next)))(event.target.value)
          }),
          hint && h('small', { className: invalid ? 'lh-error' : undefined }, hint)
        );
      }
      const link = (href, label) => h('a', { href, target: '_blank', rel: 'noreferrer' }, label);
      function step(title, detail, elements) {
        return h('section', { className: 'lh-card' },
          h('div', null, h('h3', null, title), h('p', null, detail)), ...elements);
      }
      const gateway = () => [
        step('填写网关地址', '从网关的启动输出或团队管理员那里获取地址。', [
          input({ key: 'gatewayUrl', title: '网关地址', placeholder: 'https://你们的网关地址',
            invalid: gatewayError, hint: gatewayError ? '请输入完整的 HTTP 或 HTTPS 地址，如 http://127.0.0.1:8787。' : '尚未部署消息服务时，可以留空。' }),
          h('div', { className: 'lh-row' },
            h('button', { type: 'button', className: 'lh-action', onClick: () => edit('gatewayUrl', localGateway) }, '填入本机网关'),
            h('details', null, h('summary', null, '还没有网关？'),
              h('p', { className: 'lh-help' }, '请先启动网关。默认在本机使用 8787 端口。', link(guides.gateway, '网关启动说明')))
          )
        ]),
        step('填写共享密钥', '使用网关配置中的 notifyToken。它用于确认发送请求来自你们的应用。', [
          input({ key: 'gatewayToken', title: '共享密钥', placeholder: '填入网关的 notifyToken',
            hint: '已有密钥不会显示。留空可继续沿用。' })
        ])
      ];
      const cloud = () => [
        step('选一个私有仓库', '粘贴仓库链接后自动填入所有者和仓库名。仓库用来存放交接文件。', [
          input({ key: 'repositoryLink', title: 'GitHub 仓库链接', text: repositoryText, onChange: repoChange,
            placeholder: 'https://github.com/团队名/交接仓库', invalid: repoError,
            hint: repoError ? '请输入 github.com 的仓库链接，或填写「所有者/仓库」。'
              : savedRepository ? '仓库 ' + savedRepository + ' · 分支 ' + (value('cloudBranch') || 'main') +
                ' · 目录 ' + (value('cloudDir') || 'handoffs')
                : '默认使用 main 分支和 handoffs 目录。' }),
          h('details', null, h('summary', null, '分支与目录'),
            h('div', { className: 'lh-advanced' },
              input({ key: 'cloudBranch', title: '分支', placeholder: 'main' }),
              input({ key: 'cloudDir', title: '交接目录', placeholder: 'handoffs',
                invalid: directoryError, hint: directoryError ? '请填写仓库内的目录，例如 shared/handoffs。' : undefined })
            ))
        ]),
        step('填写 GitHub 令牌', '只给这一个私有仓库授权。仅拉取选 Contents 读取，要推送时选 Contents 读写。', [
          input({ key: 'cloudToken', title: 'GitHub 令牌', placeholder: '粘贴细粒度访问令牌',
            hint: '已有令牌不会显示。留空可继续沿用。' }),
          link(guides.token, '查看 GitHub 令牌创建指南')
        ])
      ];

      return h('form', { className: 'lh-guide', onSubmit: save },
        h('style', null, styles),
        h('header', null, h('h2', null, '设置实验接力'),
          h('p', null, '只用文件传交接包？下面两项都可以留空。需要发提醒或同步私有仓库时再来设置。')),
        h('nav', { className: 'lh-tabs', 'aria-label': '连接设置' },
          Object.entries(groups).map(([key, group]) => h('button', {
            key, className: 'lh-tab', type: 'button', 'aria-pressed': key === active,
            onClick: () => { setActive(key); setFeedback(''); }
          }, h('span', { className: 'lh-tab-heading' }, group.title,
            h('span', { className: 'lh-tag' }, changed(key).length ? '待保存' : hasSaved(key) ? '已保存地址' : '未设置')),
          h('small', null, group.caption)))
        ),
        h('fieldset', { disabled: saving || !writable, style: { border: 0, padding: 0, margin: 0, minWidth: 0, display: 'grid', gap: '10px' } },
          active === 'gateway' ? gateway() : cloud()
        ),
        h('footer', { className: 'lh-actions' },
          h('button', { type: 'submit', className: 'lh-action primary', disabled: !edits.length || saving || !writable || Boolean(error) },
            saving ? '保存中…' : active === 'gateway' ? '保存网关设置' : '保存仓库设置'),
          h('small', { className: 'lh-notice', role: 'status' }, feedback || (!writable ? '当前为只读设置。' : '保存到这台电脑。保存时不会测试连接。'))
        )
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-lab-handoff#lab-handoff'
        }, HandoffConfiguration)), '实验接力 · 插件配置');
      }
    };
  }
});
