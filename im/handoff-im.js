/*!
 * 人机协作 · IM 桥（飞书 / 企业微信 / QQ）
 *
 * 分工很清楚：
 *   人（手机上的飞书/QQ/微信）只做**决策**——确认理解、采纳复核、闭合交接；
 *   填数、复算、导包这些重活由 agent 在工作台/插件里做完。
 * 所以 IM 里发的是「可点按钮」，不是让人在手机上敲数字。
 *
 * 本文件是纯逻辑（无网络、无 DOM）：
 *   buildMenu   —— 按包状态和查看者身份生成动态菜单
 *   render*     —— 三个平台各自的卡片/键盘/markdown
 *   dispatch    —— 把按钮回调翻译成一次协议操作，返回新包
 * UMD：浏览器（预览）与 Node（服务端/测试）共用。
 */
(function (root, factory) {
  var api = factory(root.HandoffCore || (typeof module === 'object' && module.exports ? require('../core/handoff-core.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HandoffIM = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (H) {
  'use strict';

  if (!H) throw new Error('handoff-im: 需要先加载 handoff-core.js');

  var LEVEL_LABEL = {
    1: 'L1 · 交接中',
    2: 'L2 · 已复核',
    3: 'L3 · 独立复核'
  };

  /* ------------------------------------------------------------ 动态菜单 */

  /**
   * 按"谁在看 + 包处于什么状态"给出按钮。返回 [{op, label, tone, args}]
   * 按钮会随状态变化——这就是"动态菜单"。
   */
  function buildMenu(pkg, viewer) {
    var view = H.normalize(pkg);
    var summary = H.reviewSummary(view);
    var status = H.statusOf(view);
    var actor = viewer || {};
    var role = actor.role || 'observer';
    var level = H.assuranceLevel(view);
    var menu = [];

    if (summary.readback && !summary.readbackConfirmed && role === 'submitter') {
      menu.push({ op: 'confirm-readback', label: '理解无误，开始复核', tone: 'primary', args: { entryId: summary.readback.id } });
      menu.push({ op: 'comment', label: '补充说明', tone: 'default', args: {} });
    }
    if (role === 'reviewer' && summary.decided === 0 && !summary.readback) {
      menu.push({ op: 'readback', label: '写复述', tone: 'primary', args: {} });
    }
    if (role === 'submitter' && status === 'returned') {
      menu.push({ op: 'ack', label: '确认收尾', tone: 'primary', args: {} });
      menu.push({ op: 'comment', label: '提出问题', tone: 'default', args: {} });
    }
    if (level.level < 3 && summary.decided > 0) {
      menu.push({ op: 'invite-independent', label: '请第二个人独立复核', tone: 'default', args: {} });
    }
    menu.push({ op: 'open', label: '打开工作台', tone: 'default', args: {} });
    menu.push({ op: 'status', label: '刷新状态', tone: 'default', args: {} });
    return menu;
  }

  /* ------------------------------------------------------------ 飞书卡片 */

  /**
   * 飞书 schema 2.0 交互卡片。按钮用 behaviors:[{type:'callback', value}]，
   * 与 dsh-lark-link 的写法保持一致（card.action.trigger 回传 value）。
   */
  function renderFeishuCard(pkg, options) {
    var opts = options || {};
    var view = H.normalize(pkg);
    var summary = H.reviewSummary(view);
    var level = H.assuranceLevel(view);
    var primary = (view.evidence || []).find(function (ev) { return ev.primary; }) || (view.evidence || [])[0];
    var menu = buildMenu(view, opts.viewer);

    var elements = [];
    elements.push({
      tag: 'markdown',
      content: '**' + view.round.label + '**\n' +
        view.from.name + ' → ' + (view.to ? view.to.name : '待指定复核人') +
        ' · ' + H.STATUS_LABEL[H.statusOf(view)]
    });

    elements.push({
      tag: 'column_set',
      flex_mode: 'flow',
      columns: [
        column(1, '**可信等级**\n' + LEVEL_LABEL[level.level]),
        column(1, '**待复核**\n' + summary.pending + ' / ' + summary.total),
        column(1, '**超差**\n' + summary.deviations + ' 项')
      ]
    });

    elements.push({ tag: 'hr' });
    if (primary) {
      elements.push({
        tag: 'markdown',
        content: '**主证据** ' + primary.title + '\n`' + primary.ref + '`' +
          (primary.digest ? '\nsha256 `' + String(primary.digest).slice(0, 16) + '…`' : '')
      });
    }
    var last = view.log[view.log.length - 1];
    if (last) {
      elements.push({
        tag: 'markdown',
        content: '**最新记录** ' + H.KIND_LABEL[last.kind] + ' · ' + last.author.name + '\n' +
          String(last.body || '').slice(0, 80)
      });
    }
    if (level.next) {
      elements.push({ tag: 'markdown', content: '> 距离 ' + LEVEL_LABEL[level.next.level] + '：' + level.next.need });
    }

    var rows = [];
    for (var i = 0; i < menu.length; i += 2) {
      var cols = [buttonCell(menu[i])];
      if (menu[i + 1]) cols.push(buttonCell(menu[i + 1]));
      rows.push({ tag: 'column_set', flex_mode: 'flow', columns: cols });
    }
    rows.forEach(function (row) { elements.push(row); });

    return {
      config: { wide_screen_mode: true, update_multi: true },
      header: {
        template: level.level === 3 ? 'green' : level.level === 2 ? 'blue' : 'grey',
        title: { tag: 'plain_text', content: '实验接力 · ' + (opts.title || view.id) }
      },
      body: { elements: elements }
    };

    function column(weight, content) {
      return {
        tag: 'column', width: 'weighted', weight: weight,
        elements: [{ tag: 'markdown', content: content }]
      };
    }
    function buttonCell(item) {
      var button = {
        tag: 'button',
        width: 'fill',
        text: { tag: 'plain_text', content: item.label },
        behaviors: [{ type: 'callback', value: { op: item.op, args: item.args || {} } }]
      };
      if (item.tone === 'primary') button.type = 'primary';
      if (item.tone === 'danger') button.type = 'danger';
      return { tag: 'column', width: 'weighted', weight: 1, elements: [button] };
    }
  }

  /* ------------------------------------------------------------ QQ 机器人 */

  /** QQ 官方机器人的 markdown + 内联键盘（按钮回调走 interaction）。 */
  function renderQQMessage(pkg, options) {
    var opts = options || {};
    var view = H.normalize(pkg);
    var summary = H.reviewSummary(view);
    var level = H.assuranceLevel(view);
    var menu = buildMenu(view, opts.viewer);
    var buttons = menu.slice(0, 5).map(function (item, index) {
      return {
        id: String(index + 1),
        render_data: { label: item.label, visited_label: item.label, style: item.tone === 'primary' ? 1 : 0 },
        action: {
          type: 'callback',
          permission: { type: 'all' },
          data: JSON.stringify({ op: item.op, args: item.args || {} }),
          unsupport_tips: '请升级客户端后操作'
        }
      };
    });
    var rows = [];
    for (var i = 0; i < buttons.length; i += 2) {
      rows.push({ buttons: buttons.slice(i, i + 2) });
    }
    return {
      msg_type: 2,
      markdown: {
        content: '**实验接力 · ' + view.round.label + '**\n' +
          '可信等级：' + LEVEL_LABEL[level.level] + '\n' +
          '待复核：' + summary.pending + ' / ' + summary.total + '，超差 ' + summary.deviations + ' 项\n' +
          '状态：' + H.STATUS_LABEL[H.statusOf(view)]
      },
      keyboard: { content: { rows: rows } },
      msg_id: opts.msgId || undefined
    };
  }

  /* ------------------------------------------------------------ 企业微信 */

  /** 企业微信群里只能发 markdown+链接，没有回调按钮，所以给编号指令。 */
  function renderWechatMarkdown(pkg, options) {
    var opts = options || {};
    var view = H.normalize(pkg);
    var summary = H.reviewSummary(view);
    var level = H.assuranceLevel(view);
    var menu = buildMenu(view, opts.viewer);
    var lines = [];
    lines.push('### 实验接力 · ' + view.round.label);
    lines.push('> 可信等级：' + LEVEL_LABEL[level.level]);
    lines.push('> 待复核 ' + summary.pending + '/' + summary.total + ' · 超差 ' + summary.deviations + ' 项 · ' + H.STATUS_LABEL[H.statusOf(view)]);
    if (opts.baseUrl) {
      lines.push('[' + '打开工作台' + '](' + opts.baseUrl + '/web/index.html?demo=a)');
    }
    lines.push('');
    lines.push('**回复编号执行：**');
    menu.forEach(function (item, index) {
      lines.push((index + 1) + '. ' + item.label + '（回复 `' + (index + 1) + '`）');
    });
    return { msgtype: 'markdown', markdown: { content: lines.join('\n') } };
  }

  /* ------------------------------------------------------------ 回调分发 */

  var OPS = {
    'status': '刷新状态',
    'open': '打开工作台',
    'ack': '确认收尾',
    'readback': '写复述',
    'confirm-readback': '确认理解',
    'comment': '补充说明',
    'invite-independent': '邀请独立复核'
  };

  /**
   * 把一次回调翻译成协议操作。
   * actor = { name, role, id?, channel }；返回 { pkg, entry?, reply }
   */
  function dispatch(pkg, action, actor, options) {
    var opts = options || {};
    var view = H.normalize(pkg);
    var who = {
      id: actor && actor.id ? actor.id : H.slugId((actor && actor.name) || 'im-user'),
      name: (actor && actor.name) || 'IM 用户',
      role: (actor && actor.role) || 'submitter',
      channel: (actor && actor.channel) || 'im'
    };
    var op = action && action.op;
    var args = (action && action.args) || {};

    if (op === 'status' || op === 'open') {
      return { pkg: view, entry: null, reply: op === 'open' ? '工作台：' + (opts.baseUrl || '（未配置局域网地址）') : '已刷新' };
    }
    if (op === 'ack') {
      var readback = H.lastReadback(view);
      var refs = readback && !H.readbackConfirmed(view, readback) ? [readback.id] : [];
      var ack = H.addAck(view, { author: who, body: opts.ackBody || '在 IM 里确认。', refs: refs }, opts);
      return { pkg: ack.pkg, entry: ack.entry, reply: '已确认' };
    }
    if (op === 'confirm-readback') {
      var rb = H.lastReadback(view);
      if (!rb) throw new Error('这份包还没有复述可以确认');
      if (rb.author.id === who.id) throw new Error('不能确认自己的复述');
      var ok = H.addAck(view, { author: who, body: '理解无误，可以开始复核。', refs: [rb.id] }, opts);
      return { pkg: ok.pkg, entry: ok.entry, reply: '已确认理解' };
    }
    if (op === 'readback') {
      var pending = H.pendingRequests(view).map(function (req) { return req.id; });
      var body = args.body || ('我理解要核对 ' + pending.join('、') + '，打算按同样条件复测后对照容差判断。');
      var made = H.addReadback(view, { author: who, body: body, refs: pending }, opts);
      return { pkg: made.pkg, entry: made.entry, reply: '复述已发出，等对方确认' };
    }
    if (op === 'comment') {
      var c = H.addComment(view, { author: who, body: args.body || '（在 IM 里补充）', refs: args.refs || [] }, opts);
      return { pkg: c.pkg, entry: c.entry, reply: '已留言' };
    }
    if (op === 'invite-independent') {
      var inv = H.addComment(view, {
        author: who,
        body: '邀请第二位复核人独立复核：' + (args.who || '待指派'),
        refs: []
      }, opts);
      return { pkg: inv.pkg, entry: inv.entry, reply: '已发出邀请' };
    }
    throw new Error('不认识的按钮操作：' + op);
  }

  /* ------------------------------------------------------------ 指令解析 */

  /** 企业微信/QQ 纯文本指令："/接力 3" 或 "3"。 */
  function parseCommand(text, menu) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    var body = raw.replace(/^\/?(接力|handoff)\s*/i, '');
    var index = parseInt(body, 10);
    if (!isNaN(index) && menu && menu[index - 1]) return menu[index - 1];
    var byOp = menu.find(function (item) { return item.op === body; });
    return byOp || null;
  }

  return {
    LEVEL_LABEL: LEVEL_LABEL,
    OPS: OPS,
    buildMenu: buildMenu,
    renderFeishuCard: renderFeishuCard,
    renderQQMessage: renderQQMessage,
    renderWechatMarkdown: renderWechatMarkdown,
    dispatch: dispatch,
    parseCommand: parseCommand
  };
});
