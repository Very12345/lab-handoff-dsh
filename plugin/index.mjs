/**
 * 实验接力 · DSH 插件（官方 apply 模块）
 *
 * 规范来源：DSH 官方插件开发指南 docs/user/develop/basic/index.zh.md
 * 形态：ESM 模块，导出 name / inject / apply(ctx)；工具用 ctx.tools.register(defineTool(...))
 * 核心逻辑在 ../core/handoff-core.js（与本地工作台同一份实现）。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineTool } from '@deepseek-ai/dsh-tools';
import Handoff from '../core/handoff-core.js';
import Cloud from '../cloud/handoff-cloud.js';
import { LAB_HANDOFF_SKILL } from './skill.mjs';
import { cloudSettings, gatewaySettings } from './settings.mjs';
export { Config } from './settings.mjs';

export const name = 'lab-handoff';
export const inject = ['tools'];

/** 相对路径按进程工作目录解析；返回绝对路径。 */
function abs(file) {
  return isAbsolute(file) ? file : resolve(process.cwd(), file);
}

async function loadPackage(file) {
  const path = abs(file);
  const text = await readFile(path, 'utf8');
  const parsed = Handoff.parsePackage(text);
  return { ...parsed, path, text };
}

/** 对本地文件算 sha256 与字节数——证据摘要必须是算出来的，不是手写的。 */
async function hashFile(path) {
  const buffer = await readFile(path);
  return { sha256: createHash('sha256').update(buffer).digest('hex'), size: buffer.length };
}

async function savePackage(pkg, file) {
  const path = abs(file);
  const { json } = Handoff.exportJSON(pkg);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, json, 'utf8');
  return path;
}

const textOutput = () => ({
  schema: { type: 'string' },
  render(_args, value) {
    return [{ type: 'text', text: value }];
  }
});

const jsonOutput = () => ({
  schema: { type: 'json' },
  render(_args, value) {
    return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
  }
});

const FILE_PARAM = {
  type: 'string',
  required: true,
  description: '交接包 JSON 路径。建议绝对路径；相对路径按当前工作目录解析。'
};

const PERSON_PARAM = {
  type: 'string',
  required: true,
  description: '署名人的显示名，会写进条目签名，不能为空。'
};

export function apply(ctx, config) {
  /* ---------------------------------------------------------------- init */
  ctx.tools.register(defineTool({
    name: 'handoff_init',
    description: '创建一份实验交接包（提交方的一轮结果）并写盘。只写新文件，不覆盖已有记录。',
    parameters: {
      out: { type: 'string', required: true, description: '输出 JSON 路径。' },
      spec: {
        type: 'json',
        required: true,
        description: '交接包内容：round{label,purpose}、from{id?,name,org?}、to?、context{project,method,note}、params[]、results[]、evidence[]、requests[]、comment?。每个 request 可用 refs 列出证据编号（如 EV-01），供复核方直接打开。条目 id 可省略，会自动编号。'
      }
    },
    output: jsonOutput(),
    async execute(args) {
      const spec = args.spec || {};
      const pkg = Handoff.blankPackage(spec);
      ['params', 'results', 'evidence', 'requests'].forEach((kind) => {
        if (Array.isArray(spec[kind])) pkg[kind] = spec[kind];
      });
      let base = Handoff.normalize(pkg);
      if (spec.comment) {
        base = Handoff.addComment(base, {
          author: base.from,
          body: spec.comment,
          refs: spec.refs || []
        }).pkg;
      }
      const sealed = Handoff.seal(base);
      const path = await savePackage(sealed, args.out);
      return {
        file: path,
        id: sealed.id,
        status: Handoff.statusOf(sealed),
        pending: Handoff.pendingRequests(sealed).length,
        hash: sealed.integrity.hash
      };
    }
  }));

  /* -------------------------------------------------------------- attach */
  ctx.tools.register(defineTool({
    name: 'handoff_attach',
    description: '把一个本地文件登记成证据：算出 sha256 与字节数写进证据条目，之后任何人改一个字节都核对得出来。',
    parameters: {
      file: FILE_PARAM,
      evidenceId: { type: 'string', required: true, description: '证据条目 ID，如 EV-01。' },
      path: { type: 'string', required: true, description: '证据文件路径（绝对路径，或相对当前工作目录）。' },
      ref: { type: 'string', description: '写进交接包的引用路径，默认沿用条目已有的 ref 或文件名。' },
      out: { type: 'string', description: '写回路径，省略时覆盖原文件。' }
    },
    output: jsonOutput(),
    async execute(args) {
      const { pkg } = await loadPackage(args.file);
      const evidence = (pkg.evidence || []).find((item) => item.id === args.evidenceId);
      if (!evidence) throw new Error('没有这条证据：' + args.evidenceId);
      const source = abs(args.path);
      const info = await stat(source).catch(() => null);
      if (!info || !info.isFile()) throw new Error('文件不存在或不是普通文件：' + source);
      const hashed = await hashFile(source);
      const next = Handoff.normalize(pkg);
      const target = next.evidence.find((item) => item.id === args.evidenceId);
      target.digest = hashed.sha256;
      target.digestAlgo = 'sha256';
      target.size = hashed.size;
      target.hashedAt = Handoff.nowIso();
      if (args.ref) target.ref = args.ref;
      else if (!target.ref) target.ref = source.split(/[\\/]/).pop();
      const sealed = Handoff.seal(Handoff.withPrev(next, pkg.id));
      const outPath = await savePackage(sealed, args.out || args.file);
      return {
        ok: true,
        file: outPath,
        id: sealed.id,
        evidence: { id: target.id, ref: target.ref, digest: target.digest, size: target.size },
        previous: evidence.digest || null,
        changed: !!evidence.digest && evidence.digest !== target.digest
      };
    }
  }));

  /* -------------------------------------------------------------- share */
  ctx.tools.register(defineTool({
    name: 'handoff_share',
    description: '把当前交接状态渲染成飞书卡片 / QQ 键盘 / 企业微信 markdown。在 DSH 插件配置里登记网关后，可明确请求网关代发。',
    parameters: {
      file: FILE_PARAM,
      channel: { type: 'string', enum: ['feishu', 'qq', 'wechat'], description: '发到哪个平台，默认 feishu。' },
      role: { type: 'string', enum: ['submitter', 'reviewer', 'observer'], description: '收件人在这轮里的身份，决定他看到哪些按钮。默认 reviewer。' },
      to: { type: 'string', description: '接收者 ID（飞书 open_id / QQ openid）；只渲染不发时不需要。' },
      send: { type: 'boolean', description: 'true 且已在 DSH 配置网关时才发出去，否则只返回载荷。' }
    },
    output: jsonOutput(),
    async execute(args) {
      const { pkg, path } = await loadPackage(args.file);
      const IM = await import('../im/handoff-im.js');
      const channel = args.channel || 'feishu';
      const viewer = { role: args.role || 'reviewer' };
      const level = Handoff.assuranceLevel(pkg);
      const payload = channel === 'feishu' ? IM.default.renderFeishuCard(pkg, { viewer, title: pkg.id })
        : channel === 'qq' ? IM.default.renderQQMessage(pkg, { viewer })
        : IM.default.renderWechatMarkdown(pkg, { viewer });
      const base = { ok: true, file: path, id: pkg.id, channel, level: level.label, payload };
      if (!args.send) return Object.assign(base, { sent: false, hint: '要直接发，请在 DSH 配置消息网关，再传 send: true。' });
      const gateway = gatewaySettings(config);
      if (!gateway) return Object.assign(base, { sent: false, error: '请先在 DSH 的实验接力配置里填写消息网关。' });
      const requestBody = { file: args.file, channel, role: viewer.role, to: args.to, id: pkg.id };
      const raw = JSON.stringify(requestBody);
      const headers = { 'content-type': 'application/json' };
      if (gateway.token) {
        headers['x-handoff-signature'] = createHmac('sha256', gateway.token).update(raw).digest('hex');
      }
      const response = await fetch(gateway.url + '/im/notify', { method: 'POST', headers, body: raw });
      const remote = await response.json().catch(() => ({}));
      return Object.assign(base, { sent: response.ok, status: response.status, remote });
    }
  }));

  ctx.tools.register(defineTool({
    name: 'handoff_cloud',
    description: '使用 DSH 插件配置中的 GitHub 私有仓库交换交接包。先检查或列出，拉取只写新文件，推送遇冲突会停下。',
    parameters: {
      action: { type: 'string', required: true, enum: ['check', 'list', 'pull', 'push'], description: '检查、列出、拉取或推送。' },
      name: { type: 'string', description: '云端文件名，例如 LHP-0123456789.json。拉取必填，推送默认用交接包编号。' },
      file: { type: 'string', description: '推送时需要本地交接包文件。' },
      out: { type: 'string', description: '拉取时需要新的本地输出路径。' },
      sha: { type: 'string', description: '更新已有文件时，填上次读取到的 GitHub 文件 SHA。' }
    },
    output: jsonOutput(),
    async execute(args) {
      if (args.action === 'pull' && (!args.name || !args.out)) throw new Error('请填写云端文件名和新的本地输出路径。');
      if (args.action === 'push' && !args.file) throw new Error('请指定要推送的本地交接包。');
      const target = cloudSettings(config);
      if (args.action === 'check') return Cloud.checkTarget(target);
      const access = await Cloud.checkAccess(target);
      if (!access.private) throw new Error('交接材料只能同步至配置的私有仓库。');
      if (args.action === 'list') return { entries: await Cloud.listHandoffs(target) };
      const source = args.action === 'push' ? await loadPackage(args.file) : null;
      if (source && !source.report.ok) throw new Error('交接包校验未通过，请修正后再推送。');
      const name = args.name || source?.pkg.id + '.json';
      if (!/^[A-Za-z0-9_-]+\.json$/i.test(name)) throw new Error('请使用仓库内的 JSON 文件名，不要填写目录。');
      const filePath = target.dir + '/' + name;
      if (args.action === 'pull') {
        const remote = await Cloud.pullHandoff(target, filePath);
        const record = Handoff.parsePackage(remote.text);
        if (!record.report.ok) throw new Error('云端交接包校验未通过。');
        const out = abs(args.out);
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, remote.text, { encoding: 'utf8', flag: 'wx' });
        return { file: out, id: record.pkg.id, sha: remote.sha };
      }
      if (!access.canPush) throw new Error('当前令牌没有写入该私有仓库的权限。');
      const result = await Cloud.pushHandoff(target, { filePath, sha: args.sha, text: source.text });
      if (result.conflict) {
        return { ok: false, conflict: true, remoteSha: result.remote?.sha, reason: '远端已有更新。先拉取并核对，再用新的 SHA 推送。' };
      }
      return result;
    }
  }));

  /* -------------------------------------------------------------- status */
  ctx.tools.register(defineTool({
    name: 'handoff_status',
    description: '读取交接包并给出当前交接状态：待复核项、已有决策、超差、主证据、最新一条记录。',
    parameters: { file: FILE_PARAM },
    output: textOutput(),
    async execute(args) {
      const { pkg, path } = await loadPackage(args.file);
      const lines = [Handoff.renderStatusText(pkg), ''];
      lines.push('文件 ' + path);
      if (pkg.prev) lines.push('上一版 ' + pkg.prev);
      const primary = pkg.evidence.find((e) => e.primary);
      if (primary) lines.push('主证据摘要：' + primary.title + ' · ' + (primary.note || '无备注'));
      const last = pkg.log.filter((e) => e.decision).pop();
      if (last) lines.push('最近一次决策 ' + last.id + ' · ' + Handoff.formatTime(last.at) + ' · sig ' + Handoff.sigShort(last.sig));
      return lines.join('\n');
    }
  }));

  /* -------------------------------------------------------------- verify */
  ctx.tools.register(defineTool({
    name: 'handoff_verify',
    description: '离线校验交接包：整包哈希、条目签名、稳定 ID 唯一性、证据引用是否都存在。只读。',
    parameters: {
      file: FILE_PARAM,
      baseDir: { type: 'string', description: '给了就按它解析证据路径并重新计算 sha256，核对摘要是否与文件一致。' }
    },
    output: textOutput(),
    async execute(args) {
      const { pkg, report, path } = await loadPackage(args.file);
      const lines = [];
      lines.push('校验 ' + path);
      lines.push('结果：' + (report.ok ? '通过' : '未通过'));
      lines.push('包 ID ' + (pkg.id || '未封印') + ' · 状态 ' + Handoff.STATUS_LABEL[Handoff.statusOf(pkg)]);
      lines.push('内容哈希 ' + Handoff.computeHash(pkg));
      if (pkg.integrity) lines.push('声明哈希 ' + pkg.integrity.hash);
      const signed = report.sigs.filter((s) => s.ok).length;
      lines.push('署名条目 ' + signed + '/' + report.sigs.length + ' 通过');
      if (report.issues.length) {
        lines.push('问题：');
        report.issues.forEach((issue) => lines.push('  - ' + issue));
      }
      if (report.warnings.length) {
        lines.push('提示：');
        report.warnings.forEach((warning) => lines.push('  - ' + warning));
      }
      if (args.baseDir) {
        const root = abs(args.baseDir);
        const checks = [];
        for (const item of pkg.evidence || []) {
          if (!item.ref) { checks.push({ id: item.id, ref: '', status: 'missing' }); continue; }
          const target = isAbsolute(item.ref) ? item.ref : join(root, item.ref);
          try {
            const info = await hashFile(target);
            const declared = String(item.digest || '').toLowerCase();
            checks.push({
              id: item.id,
              ref: item.ref,
              status: !declared ? 'unhashed' : (declared === info.sha256 && (!item.size || item.size === info.size) ? 'match' : 'mismatch'),
              actual: info.sha256.slice(0, 16)
            });
          } catch (error) {
            checks.push({ id: item.id, ref: item.ref, status: 'missing', error: '读不到文件' });
          }
        }
        const matched = checks.filter((c) => c.status === 'match').length;
        const mismatched = checks.filter((c) => c.status === 'mismatch');
        lines.push('');
        lines.push('证据文件核对（基准目录 ' + root + '）：' + matched + '/' + checks.length + ' 与摘要一致');
        checks.filter((c) => c.status !== 'match').forEach((c) => {
          lines.push('  - ' + c.id + ' ' + (c.ref || '(无路径)') + ' → ' +
            (c.status === 'missing' ? '找不到文件' : c.status === 'unhashed' ? '未记录摘要' : '摘要不一致（实际 ' + c.actual + '…）'));
        });
        if (mismatched.length) lines.push('注意：有 ' + mismatched.length + ' 个证据与摘要对不上，先查清楚再继续。');
      }
      return lines.join('\n');
    }
  }));

  /* -------------------------------------------------------------- review */
  ctx.tools.register(defineTool({
    name: 'handoff_review',
    description: '以复核人身份追加一条署名决策并写回文件：逐项给出复测值与判定，偏差由核心按容差重算。只追加，不改历史条目。',
    parameters: {
      file: FILE_PARAM,
      author: PERSON_PARAM,
      authorId: { type: 'string', description: '复核人短 ID，省略时由显示名派生。' },
      body: { type: 'string', description: '本轮复核说明，建议写清判断依据。' },
      model: { type: 'string', description: '这次复核由哪个模型/agent 做的就填它的标识；换人且换模型才构成"独立复核"（L3）。' },
      items: {
        type: 'array',
        required: true,
        description: '至少一项。每项 {requestId, verdict: match|deviation|hold, measured?, note?}；measured 为目标结果复测值。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            requestId: { type: 'string', required: true, description: '待复核项 ID，如 REQ-02。' },
            verdict: { type: 'string', enum: ['match', 'deviation', 'hold'], required: true, description: '一致 / 超差 / 待定。' },
            measured: { type: 'number', description: '复测值；无复测的核对项可省略。' },
            note: { type: 'string', description: '该项的具体依据。' }
          }
        }
      },
      out: { type: 'string', description: '写回路径，省略时覆盖原文件。' }
    },
    output: jsonOutput(),
    async execute(args) {
      const { pkg, path } = await loadPackage(args.file);
      const author = {
        id: args.authorId || Handoff.slugId(args.author),
        name: args.author,
        role: 'reviewer'
      };
      if (args.model) author.model = String(args.model);
      const result = Handoff.addReview(pkg, {
        author,
        body: args.body || '',
        items: (args.items || []).map((item) => ({
          requestId: item.requestId,
          verdict: item.verdict,
          measured: item.measured,
          note: item.note
        }))
      });
      // 派生版本：把上一版记进 prev，回执能核对到具体是哪一版被复核
      const sealed = Handoff.seal(Handoff.withPrev(result.pkg, pkg.id));
      const outPath = await savePackage(sealed, args.out || args.file);
      const summary = Handoff.reviewSummary(sealed);
      const warnings = [];
      if (sealed.from && sealed.from.name === author.name) {
        warnings.push('复核人与提交方同名，确认是否用错了文件');
      }
      return {
        ok: true,
        file: outPath,
        source: path,
        id: sealed.id,
        prev: sealed.prev,
        status: Handoff.statusOf(sealed),
        entry: { id: result.entry.id, sig: result.entry.sig, at: result.entry.at },
        pending: summary.pending,
        deviations: summary.deviations,
        warnings
      };
    }
  }));

  /* ------------------------------------------------------------- comment */
  ctx.tools.register(defineTool({
    name: 'handoff_comment',
    description: '以某一方身份追加一条署名评论；kind=ack 表示提交方对回执的确认。只追加，不改历史。',
    parameters: {
      file: FILE_PARAM,
      author: PERSON_PARAM,
      role: { type: 'string', enum: ['submitter', 'reviewer'], description: '署名角色，默认 submitter。' },
      kind: { type: 'string', enum: ['comment', 'readback', 'ack'], description: 'comment 普通评论；readback 复核方复述"我理解要核对什么"；ack 提交方确认（确认复述或收尾）。默认 comment。' },
      body: { type: 'string', required: true, description: '评论内容。' },
      refs: { type: 'array', description: '引用对象 ID，如 EV-01、REQ-02。', items: { type: 'string' } },
      out: { type: 'string', description: '写回路径，省略时覆盖原文件。' }
    },
    output: jsonOutput(),
    async execute(args) {
      const { pkg } = await loadPackage(args.file);
      const author = { id: Handoff.slugId(args.author), name: args.author, role: args.role || 'submitter' };
      const spec = { author, body: args.body, refs: args.refs || [] };
      const result = args.kind === 'ack' ? Handoff.addAck(pkg, spec)
        : args.kind === 'readback' ? Handoff.addReadback(pkg, spec)
        : Handoff.addComment(pkg, spec);
      const sealed = Handoff.seal(Handoff.withPrev(result.pkg, pkg.id));
      const outPath = await savePackage(sealed, args.out || args.file);
      return {
        ok: true,
        file: outPath,
        id: sealed.id,
        prev: sealed.prev,
        status: Handoff.statusOf(sealed),
        entry: { id: result.entry.id, sig: result.entry.sig, at: result.entry.at }
      };
    }
  }));

  /* -------------------------------------------------------------- export */
  ctx.tools.register(defineTool({
    name: 'handoff_export',
    description: '把内存中的交接包按规范封印（重算 id 与哈希）并导出 JSON，可选同时导出 Markdown 简报。',
    parameters: {
      file: FILE_PARAM,
      out: { type: 'string', required: true, description: 'JSON 输出路径。' },
      markdown: { type: 'string', description: '若填写，同时把 Markdown 简报写到该路径。' }
    },
    output: jsonOutput(),
    async execute(args) {
      const { pkg } = await loadPackage(args.file);
      const path = await savePackage(pkg, args.out);
      const sealed = Handoff.seal(pkg);
      let briefPath = null;
      if (args.markdown) {
        briefPath = abs(args.markdown);
        await mkdir(dirname(briefPath), { recursive: true });
        await writeFile(briefPath, Handoff.renderBrief(sealed), 'utf8');
      }
      return { file: path, markdown: briefPath, id: sealed.id, hash: sealed.integrity.hash, status: Handoff.statusOf(sealed) };
    }
  }));

  /* ---------------------------------------------------------------- diff */
  ctx.tools.register(defineTool({
    name: 'handoff_diff',
    description: '比较两份交接包（如原包与回执）：新增/修改了哪些 ID、哪些讨论记录是新的、状态怎么变。',
    parameters: {
      before: { type: 'string', required: true, description: '较早的交接包路径。' },
      after: { type: 'string', required: true, description: '较新的交接包路径。' }
    },
    output: textOutput(),
    async execute(args) {
      const a = await loadPackage(args.before);
      const b = await loadPackage(args.after);
      const diff = Handoff.diffPackages(a.pkg, b.pkg);
      const lines = [];
      lines.push('对比 ' + a.path + ' → ' + b.path);
      lines.push('包 ' + (diff.id.before || '未封印') + ' → ' + (diff.id.after || '未封印'));
      lines.push('状态 ' + Handoff.STATUS_LABEL[diff.status.before] + ' → ' + Handoff.STATUS_LABEL[diff.status.after]);
      Object.keys(diff.changed).forEach((kind) => {
        const item = diff.changed[kind];
        const parts = [];
        if (item.added.length) parts.push('新增 ' + item.added.join('、'));
        if (item.edited.length) parts.push('修改 ' + item.edited.join('、'));
        if (item.removed.length) parts.push('删除 ' + item.removed.join('、'));
        lines.push(kind + '：' + (parts.length ? parts.join('；') : '无变化'));
      });
      lines.push('新增记录：' + (diff.log.length
        ? diff.log.map((e) => e.id + ' ' + e.kind + ' ' + e.author).join('；')
        : '无'));
      return lines.join('\n');
    }
  }));

  registerSkill(ctx);
}

/** 附带一份 Skill，让 agent 知道两人接力时该按什么顺序调用工具。 */
function registerSkill(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : null;
  if (!skills || typeof skills.register !== 'function') return;
  skills.register({
    name: 'lab-handoff',
    description: '实验接力：两名成员离线交接一轮实验结果——导入对方交接包、逐项复测并署名、导出回执。涉及 handoff_* 工具时使用。',
    content: LAB_HANDOFF_SKILL,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: fileURLToPath(new URL('./', import.meta.url)) }
  });
}

