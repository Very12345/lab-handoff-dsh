/* DSH loads this client factory inside its existing Plugins page. */
window.__ModuleLoader__.load({
  id: 'dsh-lab-handoff',
  factory(require) {
    const { createElement: h, useState } = require('react');
    const groups = [
      ['消息网关', [
        ['gatewayUrl', '网关地址', 'https://example.org/handoff'],
        ['gatewayToken', '网关共享密钥', '', true]
      ]],
      ['GitHub 交接仓库', [
        ['cloudOwner', '仓库所有者', '用户名或组织名'],
        ['cloudRepo', '私有仓库名', 'research-handoff'],
        ['cloudBranch', '分支', 'main'],
        ['cloudDir', '交接目录', 'handoffs'],
        ['cloudToken', 'GitHub 访问令牌', '', true]
      ]]
    ];

    function HandoffConfiguration({ form, view }) {
      const [draft, setDraft] = useState({});
      const [feedback, setFeedback] = useState('');
      const [saving, setSaving] = useState(false);
      if (view === 'summary') return '实验接力的消息网关和私有交接仓库。';
      if (!form?.state?.value) return h('p', null, '正在读取实验接力的配置。');
      const current = form.state.value;
      const writable = form.state.writable !== false;
      const settings = Object.entries(draft).filter(([key, value]) => {
        const isSecret = key === 'gatewayToken' || key === 'cloudToken';
        return isSecret ? Boolean(value.trim()) : value !== (current[key] || '');
      });
      async function save(event) {
        event.preventDefault();
        if (!settings.length || saving || !writable) return;
        setSaving(true);
        setFeedback('');
        try {
          const saved = await form.mutate(settings.map(([key, value]) => ({
            op: 'set', path: [key], value: value.trim()
          })), form.state.revision);
          if (saved === false) throw new Error();
          setDraft({});
          setFeedback('已保存。下一次发送或同步会使用这组设置。');
        } catch {
          setFeedback('设置未保存。请核对输入，或重新打开此页后再试。');
        } finally {
          setSaving(false);
        }
      }
      return h('form', { onSubmit: save, style: { display: 'grid', gap: '16px', maxWidth: 540 } },
        h('p', null, '在这里设置实验接力的消息发送和文件同步。令牌输入框留空时沿用原值。'),
        groups.map(([title, fields]) => h('fieldset', { key: title, disabled: saving || !writable, style: {
          display: 'grid', gap: '10px', border: '1px solid currentColor', borderRadius: '8px', padding: '12px'
        } }, h('legend', null, title),
        fields.map(([key, label, placeholder, secret]) => h('label', { key, style: { display: 'grid', gap: '5px' } },
          label,
          h('input', {
            name: key, type: secret ? 'password' : 'text',
            placeholder: secret ? '输入新值才能替换' : placeholder,
            autoComplete: secret ? 'new-password' : 'off',
            value: Object.hasOwn(draft, key) ? draft[key] : secret ? '' : current[key] || '',
            onChange: event => {
              const value = event.target.value;
              setDraft(previous => ({ ...previous, [key]: value }));
            },
            style: { padding: '8px', border: '1px solid currentColor', borderRadius: '6px', background: 'transparent', color: 'inherit' }
          })
        )))),
        h('button', {
          type: 'submit', disabled: !settings.length || saving || !writable,
          style: { justifySelf: 'start', padding: '8px 14px', borderRadius: '6px', border: '1px solid currentColor' }
        }, saving ? '保存中' : '保存设置'),
        feedback && h('p', { role: 'status' }, feedback)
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
