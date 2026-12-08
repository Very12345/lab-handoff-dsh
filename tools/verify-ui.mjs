/**
 * 用真实浏览器（无头 Chrome，CDP 驱动）走一遍新人从打开页面到完成交接的全流程。
 * 覆盖：可发现性、输入与自动判定、导出下载、回执与闭合、旧版本保护、无效输入。
 *
 * 运行：node tools/verify-ui.mjs
 * 证据：docs/shots/ui-*.png 与终端输出（每步 ✓/✗）
 */
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withPage } from './cdp.mjs';
import Handoff from '../core/handoff-core.js';
import Sample from '../web/sample.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pageUrl = pathToFileURL(join(root, 'web', 'index.html')).href;
const shotDir = join(root, 'docs', 'shots');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  ✓ ' + name); }
  else {
    failed += 1;
    failures.push(name);
    console.log('  ✗ ' + name + (detail !== undefined ? '\n      ' + String(detail).replace(/\n/g, '\n      ') : ''));
  }
}
function head(title) { console.log(''); console.log(title); }

const downloadDir = await mkdtemp(join(tmpdir(), 'lh-dl-'));

/** 让上传控件真正收到一个本地文件（走浏览器的文件选择通道）。 */
async function upload(ctx, filePath) {
  const doc = await ctx.send('DOM.getDocument', { depth: 1 });
  const found = await ctx.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
  await ctx.send('DOM.setFileInputFiles', { files: [filePath], nodeId: found.nodeId });
}

async function waitForFile(dir, pattern, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < (timeoutMs || 6000)) {
    const names = await readdir(dir).catch(() => []);
    const hit = names.find((name) => pattern.test(name));
    if (hit) {
      const path = join(dir, hit);
      const info = await stat(path);
      if (info.size > 0) return path;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

const readVerdict = (id) => `(() => {
  const row = document.querySelector('.req[data-item-id="${id}"]');
  const on = row.querySelector('.vbtn.on');
  return on ? on.dataset.v : '';
})()`;

const mobilePage = (route) => `new Promise((resolve) => {
  if (location.hash === '#' + ${JSON.stringify(route)}) return resolve(true);
  addEventListener('hashchange', () => requestAnimationFrame(() => resolve(true)), { once: true });
  location.hash = ${JSON.stringify(route)};
})`;

const fillNumber = (id, value) => `(() => {
  const row = document.querySelector('.req[data-item-id="${id}"]');
  const input = row.querySelector('input[type=number]:not([disabled])');
  input.value = '${value}';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const on = row.querySelector('.vbtn.on');
  return on ? on.dataset.v : '';
})()`;

const pickVerdict = (id, value) => `(() => {
  const row = document.querySelector('.req[data-item-id="${id}"]');
  row.querySelector('.vbtn[data-v="${value}"]').click();
  const on = row.querySelector('.vbtn.on');
  return on ? on.dataset.v : '';
})()`;

const submitReview = `(() => {
  document.querySelector('.reviewbar button.btn-primary').click();
  return true;
})()`;

head('[1] 新人冷启动：打开页面能看到什么');
await withPage(pageUrl, { viewport: { width: 1440, height: 1000 }, downloadPath: downloadDir }, async (ctx) => {
  const { evaluate, screenshot } = ctx;
  try {
    await ctx.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: false });
  } catch (error) {
    await ctx.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  const empty = await evaluate(`(() => {
    const e = document.querySelector('.empty');
    return e ? { text: e.innerText, steps: e.querySelectorAll('.steps li').length,
                 buttons: [...e.querySelectorAll('button')].map(b => b.textContent.trim()) } : null;
  })()`);
  check('空状态给出三步说明', empty && empty.steps === 3, JSON.stringify(empty));
  check('空状态首个动作是「载入演示 A」', empty && /载入演示 A/.test(empty.buttons[0] || ''), JSON.stringify(empty && empty.buttons));
  check('空状态标注了演示数据', /虚构/.test(empty ? empty.text : ''));
  await screenshot(join(shotDir, 'ui-01-empty.png'));

  head('[2] 载入演示 A：提交方视角');
  await evaluate("document.getElementById('btnSampleA').click()");
  const a = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    guide: (document.querySelector('.banner') || {}).innerText || '',
    reviewbar: !!document.querySelector('.reviewbar'),
    requests: document.querySelectorAll('.req').length
  }))()`);
  check('状态显示「待复核」', a.status === '待复核', a.status);
  check('出现「下一步」提示条', /下一步/.test(a.guide) && /4 项/.test(a.guide), a.guide);
  check('提交方看不到复核条', a.reviewbar === false);
  check('列出 4 个待复核项', a.requests === 4, a.requests);
  await screenshot(join(shotDir, 'ui-02-submitter.png'));

  head('[3] 切到复核方：知道该做什么');
  await evaluate("document.querySelector('.seg[data-role=reviewer]').click()");
  const r = await evaluate(`(() => ({
    guide: (document.querySelector('.banner') || {}).innerText || '',
    reviewbar: !!document.querySelector('.reviewbar'),
    barText: (document.querySelector('.reviewbar') || {}).innerText || '',
    inputs: document.querySelectorAll('.req input[type=number]:not([disabled])').length
  }))()`);
  check('复核方第一步被引导去复述理解', /复述/.test(r.guide) && /写复述/.test(r.guide), r.guide);
  check('复述指引说明不强制', /也可以直接填复测值/.test(r.guide), r.guide);
  check('出现署名复核条', r.reviewbar && /署名/.test(r.barText), r.barText);
  check('三个数值项可以填复测值', r.inputs === 3, r.inputs);

  head('[4] 填写复测值：偏差自动判定');
  const verdict = await evaluate(fillNumber('REQ-02', '0.721'));
  const rowInfo = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-02"]');
    return { hint: row.querySelector('.hintline').textContent, bar: document.querySelector('.reviewbar .rbn').textContent };
  })()`);
  check('判定自动变成「超差」', verdict === 'deviation', verdict);
  check('提示行给出偏差与容差', /偏差/.test(rowInfo.hint) && /超差/.test(rowInfo.hint), rowInfo.hint);
  check('复核条计数更新', /1 \/ 4/.test(rowInfo.bar), rowInfo.bar);
  await screenshot(join(shotDir, 'ui-03-review-input.png'));

  head('[5] 分两次署名提交：部分复核不会被当成完成');
  await evaluate(`(() => {
    const note = document.querySelector('.reviewbar input[type=text]');
    note.value = '复测一遍，B 管确实偏高。';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.reviewbar button.btn-primary').click();
  })()`);
  const partial = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.table-results tbody tr')].map(tr => [...tr.children].map(td => td.textContent.trim()));
    return {
      status: document.getElementById('statusBadge').textContent.trim(),
      entries: document.querySelectorAll('.entry').length,
      reviews: document.querySelectorAll('.entry[data-kind=decision]').length,
      progress: document.getElementById('railCount').textContent,
      guide: (document.querySelector('.banner') || {}).innerText || '',
      r02: rows.find(x => x[0] === 'R-02')
    };
  })()`);
  check('只复核 1 项时状态是「复核中」而不是完成', partial.status === '复核中', partial.status);
  check('讨论区记录这次署名', partial.entries === 2 && partial.reviews === 1, JSON.stringify(partial));
  check('复核进度 1/4', partial.progress.replace(/\s/g, '') === '1/4', partial.progress);
  check('提示条提醒还剩 3 项', /3 项/.test(partial.guide), partial.guide);
  check('结果表写入复测值与判定', partial.r02 && partial.r02[3] === '0.721 AU' && /超差/.test(partial.r02[6]), JSON.stringify(partial.r02));
  await screenshot(join(shotDir, 'ui-04a-partial.png'));

  await evaluate(fillNumber('REQ-01', '0.0480'));
  await evaluate(fillNumber('REQ-03', '0.418'));
  await evaluate(pickVerdict('REQ-04', 'match'));
  await evaluate(submitReview);
  const completed = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    progress: document.getElementById('railCount').textContent,
    reviews: document.querySelectorAll('.entry[data-kind=decision]').length,
    verdicts: [...document.querySelectorAll('.table-results tbody tr')].map(tr => tr.children[6].textContent.trim())
  }))()`);
  check('补齐其余三项后状态变为「已回执」', completed.status === '已回执', JSON.stringify(completed));
  check('复核进度 4/4', completed.progress.replace(/\s/g, '') === '4/4', completed.progress);
  check('两次署名各自成条，不被覆盖', completed.reviews === 2, completed.reviews);
  check('判定列 1 项超差、2 项一致', completed.verdicts.filter((v) => /超差/.test(v)).length === 1
    && completed.verdicts.filter((v) => /一致/.test(v)).length === 2, JSON.stringify(completed.verdicts));
  await screenshot(join(shotDir, 'ui-04-after-review.png'));

  head('[6] 导出：真的落地成文件');
  await evaluate("document.getElementById('btnExport').click()");
  const file = await waitForFile(downloadDir, /^LHP-[0-9A-F]{10}\.json$/);
  check('浏览器下载到交接包 JSON', !!file, file || '(超时没有文件)');
  if (file) {
    const text = await readFile(file, 'utf8');
    let parsed = null;
    let verifyOk = false;
    try {
      parsed = Handoff.parsePackage(text);
      verifyOk = parsed.report.ok;
    } catch (error) { verifyOk = false; }
    check('导出的文件能被核心解析且校验通过', verifyOk, parsed ? parsed.report.issues.join('；') : 'parse failed');
    const pageId = await evaluate("document.getElementById('pkgId').textContent.trim()");
    check('导出内容与页面上的包一致', parsed && parsed.pkg.id === pageId, (parsed && parsed.pkg.id) + ' vs ' + pageId);
    check('导出内容带着两次复核记录', !!parsed && parsed.pkg.log.filter((e) => e.decision).length === 2
      && parsed.pkg.log.some((e) => e.decision && /确实偏高/.test(e.body)),
      parsed ? parsed.pkg.log.filter((e) => e.decision).length : -1);
    check('导出内容记录了版本链 prev', !!parsed && !!parsed.pkg.prev, parsed && parsed.pkg.prev);
  }

  head('[7] 提交方回执：读得到、能闭合');
  await evaluate("document.querySelector('.seg[data-role=submitter]').click()");
  const back = await evaluate(`(() => ({
    guide: (document.querySelector('.banner') || {}).innerText || '',
    ackVisible: !document.getElementById('ackWrap').hidden
  }))()`);
  check('提示条说明对方已回执', /已回执/.test(back.guide), back.guide);
  check('出现「确认收尾」选项', back.ackVisible === true);
  await evaluate(`(() => {
    document.getElementById('commentKind').value = 'ack';
    document.getElementById('composerText').value = '确认收到，超差项记到下一轮。';
    document.getElementById('btnSend').click();
  })()`);
  const closed = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    entries: document.querySelectorAll('.entry').length,
    last: (document.querySelector('.entry:last-child .body') || {}).textContent || ''
  }))()`);
  check('状态变为「已确认」', closed.status === '已确认', closed.status);
  check('讨论区有 4 条记录（原评论 + 两次复核 + 作者确认）', closed.entries === 4 && /确认收到/.test(closed.last), JSON.stringify(closed));
  await screenshot(join(shotDir, 'ui-05-closed.png'));

  head('[8] 历史版本回看：原记录还在');
  const archive = await evaluate(`(() => {
    const items = [...document.querySelectorAll('#archiveList button')];
    return { count: items.length, labels: items.map(b => b.textContent) };
  })()`);
  check('档案里积累了两个以上版本', archive.count >= 3, JSON.stringify(archive.labels));
  await evaluate("document.querySelectorAll('#archiveList button')[0].click()");
  const viewing = await evaluate(`(() => ({
    banner: (document.querySelector('.banner') || {}).innerText || '',
    status: document.getElementById('statusBadge').textContent.trim(),
    readonlyHint: document.querySelectorAll('.hint').length > 0
  }))()`);
  check('回看旧版本时有明确提示', /回看历史版本/.test(viewing.banner), viewing.banner);
  check('回看时状态回到当时的值', viewing.status === '待复核', viewing.status);
  await screenshot(join(shotDir, 'ui-06-history.png'));
  await evaluate(`(() => { const b = [...document.querySelectorAll('.banner button')].find(x => /返回当前版本/.test(x.textContent)); b.click(); })()`);
  const backLatest = await evaluate("document.getElementById('statusBadge').textContent.trim()");
  check('能一键回到最新版本', backLatest === '已确认', backLatest);
  check('整轮操作浏览器控制台没有报错', ctx.errors.length === 0, ctx.errors.join(' / '));
});

head('[9] 无效输入：错误提示说人话，且不破坏当前状态');
await withPage(pageUrl, { viewport: { width: 1440, height: 1000 } }, async (ctx) => {
  const { evaluate } = ctx;
  const badJson = join(tmpdir(), 'lh-bad.txt');
  const notPackage = join(tmpdir(), 'lh-not-package.json');
  await writeFile(badJson, '这不是 JSON', 'utf8');
  await writeFile(notPackage, JSON.stringify({ hello: 'world' }), 'utf8');

  await evaluate("document.getElementById('btnSampleA').click()");
  const beforeId = await evaluate("document.getElementById('pkgId').textContent.trim()");

  await upload(ctx, badJson);
  await new Promise((r) => setTimeout(r, 250));
  const t1 = await evaluate("document.getElementById('toast').textContent");
  check('非 JSON 文件给出明确提示', /不是 JSON/.test(t1) && /导出/.test(t1), t1);
  check('导入失败不动当前交接包', (await evaluate("document.getElementById('pkgId').textContent.trim()")) === beforeId);

  await upload(ctx, notPackage);
  await new Promise((r) => setTimeout(r, 250));
  const t2 = await evaluate("document.getElementById('toast').textContent");
  check('JSON 但结构不符时说明原因', /不是交接包/.test(t2), t2);
  check('再次失败仍不动当前交接包', (await evaluate("document.getElementById('pkgId').textContent.trim()")) === beforeId);

  const emptySubmit = await evaluate(`(() => {
    document.querySelector('.seg[data-role=reviewer]').click();
    const button = document.querySelector('.reviewbar button.btn-primary');
    const disabled = button.disabled;
    button.click();
    return { text: document.getElementById('toast').textContent, disabled, count: document.querySelector('.reviewbar .rbn').textContent };
  })()`);
  check('一项没填时按钮仍可点（不是死按钮）', emptySubmit.disabled === false, JSON.stringify(emptySubmit));
  check('未填写时计数行给出原因', /还没有填写/.test(emptySubmit.count), emptySubmit.count);
  check('一项都没填时拒绝提交并提示', /至少填写一项/.test(emptySubmit.text), JSON.stringify(emptySubmit));
  const stillPending = await evaluate("document.getElementById('statusBadge').textContent.trim()");
  check('拒绝后状态不变', stillPending === '待复核', stillPending);
});

head('[10] 手机视口（390×844）：输入、证据、结果、导出');
await withPage(pageUrl + '?demo=a&role=reviewer', { viewport: { width: 390, height: 844, mobile: true }, downloadPath: downloadDir }, async (ctx) => {
  const { evaluate, screenshot } = ctx;
  try {
    await ctx.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: false });
  } catch (error) {
    await ctx.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  const hub = await evaluate(`(() => ({
    title: document.querySelector('.mobile-task-home h1').textContent,
    current: document.querySelector('.mobile-tabs [aria-current=page]').textContent,
    list: document.querySelectorAll('.mobile-task-list a').length
  }))()`);
  check('首屏直接说清需要复核什么', hub.title === '复核内容' && hub.current === '待办' && hub.list === 4, JSON.stringify(hub));
  await evaluate(mobilePage('materials'));
  const layout = await evaluate(`(() => {
    const wraps = [...document.querySelectorAll('.table-wrap')].map((w) => ({
      scroll: w.scrollWidth, client: w.clientWidth
    }));
    const row = document.querySelector('.table-results tbody tr');
    const cells = [...row.children].map((td) => ({
      label: td.getAttribute('data-label'),
      display: getComputedStyle(td).display,
      before: getComputedStyle(td, '::before').content
    }));
    const ev = document.querySelector('.ev');
    return {
      vw: innerWidth,
      pageScroll: document.documentElement.scrollWidth,
      wraps,
      cells,
      evColumns: getComputedStyle(ev).gridTemplateColumns,
      barHeight: Math.round(document.querySelector('.reviewbar').getBoundingClientRect().height),
      hasFigure: !!document.querySelector('.primary')
    };
  })()`);
  check('页面没有横向溢出', layout.pageScroll <= layout.vw + 1, JSON.stringify(layout));
  check('结果/参数表在小屏不需要横向滚动', layout.wraps.every((w) => w.scroll <= w.client + 1), JSON.stringify(layout.wraps));
  check('表格单元格改为堆叠并显示字段名', layout.cells.every((c) => (c.display === 'grid' || c.display === 'block') && c.before && c.before !== 'none'),
    JSON.stringify(layout.cells.slice(0, 3)));
  check('结果行七个字段都带标签', layout.cells.map((c) => c.label).join(',') === 'ID,指标,提交值,复测值,偏差,容差,判定',
    layout.cells.map((c) => c.label).join(','));
  check('证据行单列堆叠', (layout.evColumns.match(/ /g) || []).length === 0, layout.evColumns);
  check('主证据块在手机上仍然显示', layout.hasFigure === true);
  check('材料页不会夹着复核表单', layout.barHeight === 0, layout.barHeight);
  await evaluate(mobilePage('task/REQ-02'));
  const task = await evaluate(`(() => ({
    visibleRequests: [...document.querySelectorAll('.req')].filter(item => item.getBoundingClientRect().height > 0).length,
    active: document.querySelector('.mobile-task-selected h3').textContent,
    hasInstructions: document.querySelector('.mobile-task-selected .task-checklist').textContent.includes('容差')
  }))()`);
  check('打开任务只显示本项与判据', task.visibleRequests === 1 && task.active.includes('B 管') && task.hasInstructions, JSON.stringify(task));
  await screenshot(join(shotDir, 'ui-07-mobile.png'), true);

  const typed = await evaluate(fillNumber('REQ-02', '0.721'));
  check('手机上填写复测值同样自动判定', typed === 'deviation', typed);

  await evaluate(submitReview);
  const mobileAfter = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    r02: [...document.querySelectorAll('.table-results tbody tr')].find(tr => tr.children[0].textContent === 'R-02')
      ? [...[...document.querySelectorAll('.table-results tbody tr')].find(tr => tr.children[0].textContent === 'R-02').children].map(td => td.textContent.trim())
      : null
  }))()`);
  check('手机上署名提交后状态进入复核中', mobileAfter.status === '复核中', mobileAfter.status);
  check('手机上结果表写入复测值与偏差', !!mobileAfter.r02 && mobileAfter.r02[3] === '0.721 AU' && mobileAfter.r02[4] === '+0.033',
    JSON.stringify(mobileAfter.r02));

  await evaluate("document.getElementById('btnExport').click()");
  const mobileFile = await waitForFile(downloadDir, /^LHP-[0-9A-F]{10}\.json$/);
  check('手机上导出同样落地成文件', !!mobileFile, mobileFile || '(超时没有文件)');
  if (mobileFile) {
    const parsed = Handoff.parsePackage(await readFile(mobileFile, 'utf8'));
    check('手机导出的文件校验通过', parsed.report.ok, parsed.report.issues.join('；'));
  }
});

head('[11] 第二份材料：结构不同也能走通，且旧版本不会盖掉新结果');
const branchFile = join(tmpdir(), 'lh-branch.json');
const olderFile = join(tmpdir(), 'lh-older.json');
{
  const root = Sample.buildSecond();
  await writeFile(olderFile, Handoff.exportJSON(root).json, 'utf8');
  const branched = Handoff.addComment(root, {
    author: Sample.people.he,
    at: '2026-12-02T05:00:00.000Z',
    body: '补充：B 记录仪已送修，回执到之前先不要下结论。',
    refs: ['R-02']
  }).pkg;
  await writeFile(branchFile, Handoff.exportJSON(Handoff.withPrev(branched, root.id), { prev: root.id }).json, 'utf8');
}

await withPage(pageUrl, { viewport: { width: 1440, height: 1000 } }, async (ctx) => {
  const { evaluate, screenshot } = ctx;

  await evaluate("document.getElementById('btnSampleC').click()");
  const c = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    meta: document.getElementById('pkgMeta').textContent,
    reviewer: document.getElementById('nameReviewer').value,
    requests: document.querySelectorAll('.req').length,
    relTol: [...document.querySelectorAll('.table-results tbody tr')].map(tr => tr.children[5].textContent.trim()),
    to: /待指定/.test(document.getElementById('pkgMeta').textContent)
  }))()`);
  check('演示 C 载入为待复核', c.status === '待复核', c.status);
  check('演示 C 没有指定复核人', c.to === true, c.meta);
  check('演示 C 复核人默认独立署名', c.reviewer === '苏芮', c.reviewer);
  check('演示 C 有 4 个待复核项', c.requests === 4, c.requests);
  check('相对容差显示为百分比', c.relTol.some((t) => /%/.test(t)), JSON.stringify(c.relTol));
  await screenshot(join(shotDir, 'ui-08-second-material.png'));

  await evaluate("document.querySelector('.seg[data-role=reviewer]').click()");
  const bad = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-01"]');
    const input = row.querySelector('input[type=number]');
    input.value = '1e999';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      value: input.value,
      verdict: row.querySelector('.vbtn.on') ? row.querySelector('.vbtn.on').dataset.v : '',
      bar: document.querySelector('.reviewbar .rbn').textContent
    };
  })()`);
  check('超出范围的输入不会被当成有效复测值', bad.value === '' && bad.verdict === '' && /还没有填写/.test(bad.bar),
    JSON.stringify(bad));

  const extreme = await evaluate(fillNumber('REQ-01', '-999'));
  check('合法但极端的数值照常判定，不静默丢弃', extreme === 'deviation', extreme);
  const cleared = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-01"]');
    const input = row.querySelector('input[type=number]');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      verdict: row.querySelector('.vbtn.on') ? row.querySelector('.vbtn.on').dataset.v : '',
      bar: document.querySelector('.reviewbar .rbn').textContent
    };
  })()`);
  check('清空数值后自动判定随之撤回', cleared.verdict === '' && /还没有填写/.test(cleared.bar), JSON.stringify(cleared));
  const refused = await evaluate(`(() => {
    document.querySelector('.reviewbar button.btn-primary').click();
    return document.getElementById('toast').textContent;
  })()`);
  check('只有无效数值时拒绝提交', /至少填写一项/.test(refused), refused);

  await evaluate(fillNumber('REQ-02', '0.60'));
  await evaluate(pickVerdict('REQ-04', 'match'));
  await evaluate(submitReview);
  const reviewed = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    r02: [...[...document.querySelectorAll('.table-results tbody tr')].find(tr => tr.children[0].textContent === 'R-02').children].map(td => td.textContent.trim()),
    entries: document.querySelectorAll('.entry').length
  }))()`);
  check('第二份材料复核后进入复核中', reviewed.status === '复核中', JSON.stringify(reviewed));
  check('第二份材料偏差判定为超差', /超差/.test(reviewed.r02[6]) && reviewed.r02[4] === '+0.18', JSON.stringify(reviewed.r02));
  const beforeId = await evaluate("document.getElementById('pkgId').textContent.trim()");

  await upload(ctx, olderFile);
  await new Promise((r) => setTimeout(r, 300));
  const guarded = await evaluate(`(() => ({
    banner: (document.querySelector('.banner') || {}).innerText || '',
    id: document.getElementById('pkgId').textContent.trim(),
    status: document.getElementById('statusBadge').textContent.trim(),
    actions: [...document.querySelectorAll('.banner button')].map(b => b.textContent.trim())
  }))()`);
  check('导入旧版本时给出取舍提示', /比当前版本旧/.test(guarded.banner), guarded.banner);
  check('当前结果没有被旧版本覆盖', guarded.id === beforeId && guarded.status === '复核中', JSON.stringify(guarded));
  check('提供保留当前和展开后的合并、查看、切换',
    ['合并两份', '只看这一版', '切到这一版继续', '保留当前版本'].every((label) => guarded.actions.includes(label)),
    guarded.actions.join(','));
  await screenshot(join(shotDir, 'ui-09-older-guard.png'));

  await evaluate(`(() => {
    [...document.querySelectorAll('.banner button')].find(b => b.textContent.trim() === '只看这一版').click();
  })()`);
  const peek = await evaluate(`(() => ({
    banner: (document.querySelector('.banner') || {}).innerText || '',
    status: document.getElementById('statusBadge').textContent.trim(),
    hasBack: [...document.querySelectorAll('.banner button')].some(b => /返回当前版本/.test(b.textContent))
  }))()`);
  check('可以只回看旧版本且状态回到当时', /回看历史版本/.test(peek.banner) && peek.status === '待复核', JSON.stringify(peek));
  check('回看时能一键回到最新', peek.hasBack === true);
  await evaluate(`(() => {
    [...document.querySelectorAll('.banner button')].find(b => /返回当前版本/.test(b.textContent)).click();
  })()`);

  await upload(ctx, branchFile);
  await new Promise((r) => setTimeout(r, 300));
  const divergent = await evaluate(`(document.querySelector('.banner') || {}).innerText || ''`);
  check('分叉版本也会先停下来问人', /各有改动/.test(divergent), divergent);
  await evaluate(`(() => {
    [...document.querySelectorAll('.banner button')].find(b => b.textContent.trim() === '合并两份').click();
  })()`);
  const merged = await evaluate(`(() => ({
    status: document.getElementById('statusBadge').textContent.trim(),
    entries: document.querySelectorAll('.entry').length,
    bodies: [...document.querySelectorAll('.entry .body')].map(e => e.textContent),
    toast: document.getElementById('toast').textContent,
    id: document.getElementById('pkgId').textContent.trim()
  }))()`);
  check('合并后两边的记录都在', merged.entries === 3
    && merged.bodies.some((b) => /已送修/.test(b)) && merged.bodies.some((b) => /复核|真实偏高|确实/.test(b) || merged.bodies.length === 3),
    JSON.stringify(merged));
  check('合并保留复核结论而不是丢掉', merged.bodies.some((b) => /B 记录仪偏差/.test(b)));
  check('合并后包 ID 变化但状态仍在复核中', merged.id !== beforeId && merged.status === '复核中', JSON.stringify({ id: merged.id, status: merged.status }));
  check('第二份材料流程控制台没有报错', ctx.errors.length === 0, ctx.errors.join(' / '));
  await screenshot(join(shotDir, 'ui-10-merged.png'));
});

head('[12] 手机可用性：字号、点击目标、分级展开、少打字');
await withPage(pageUrl + '?demo=a&role=reviewer', { viewport: { width: 390, height: 844, mobile: true } }, async (ctx) => {
  const { evaluate, screenshot } = ctx;

  const type = await evaluate(`(() => {
    const px = (sel) => { const el = document.querySelector(sel); return el ? parseFloat(getComputedStyle(el).fontSize) : null; };
    return {
      body: px('body'), hint: px('.hint'), lede: px('.lede'),
      sectionTitle: px('.section-head h2'), input: px('.req input[type=number]'),
      vbtn: px('.vbtn'), chip: px('.chipbtn')
    };
  })()`);
  check('正文 ≥ 15px', type.body >= 15, JSON.stringify(type));
  check('说明文字 ≥ 13px', type.hint >= 13, type.hint);
  check('小节标题 ≥ 16px', type.sectionTitle >= 16, type.sectionTitle);
  check('输入框 ≥ 16px（避免聚焦缩放）', type.input >= 16, type.input);
  check('判定按钮文字 ≥ 15px', type.vbtn >= 15, type.vbtn);

  const targets = await evaluate(`(() => {
    const small = [];
    document.querySelectorAll('.btn, .seg, .vbtn, .reqlist button, .archive button, .chipbtn').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.height < 44) small.push(el.className + ':' + Math.round(r.height));
    });
    return { small: small.slice(0, 8), total: document.querySelectorAll('.btn, .seg, .vbtn').length };
  })()`);
  check('主要按钮高度 ≥ 44px', targets.small.length === 0, JSON.stringify(targets));

  const folds = await evaluate(`(() => {
    const st = (key) => {
      const el = document.querySelector('details[data-fold="' + key + '"]');
      return el ? el.open : null;
    };
    return {
      params: st('params'), results: st('results'), requests: st('requests'),
      evidenceRest: st('evidence-rest'), archive: st('rail-archive'), sign: st('rail-sign')
    };
  })()`);
  check('参数默认收起（需要时再展开）', folds.params === false, JSON.stringify(folds));
  check('结果与待复核项默认展开', folds.results === true && folds.requests === true, JSON.stringify(folds));
  check('其他证据收在下一级', folds.evidenceRest === false, JSON.stringify(folds));
  check('左栏档案/署名默认收起', folds.archive === false && folds.sign === false, JSON.stringify(folds));

  await evaluate(mobilePage('materials'));
  const expand = await evaluate(`(() => {
    const el = document.querySelector('details[data-fold="params"]');
    const height = () => Math.round(el.getBoundingClientRect().height);
    const before = height();
    el.querySelector('summary').click();
    const after = height();
    el.querySelector('summary').click();
    const closedAgain = height();
    return { before, after, closedAgain };
  })()`);
  check('收起时不占页面，点标题行才展开',
    expand.after > expand.before + 40 && Math.abs(expand.closedAgain - expand.before) < 6,
    JSON.stringify(expand));
  await screenshot(join(shotDir, 'ui-11-mobile-fold.png'), true);

  await evaluate(mobilePage('task/REQ-02'));
  const oneTap = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-02"]');
    row.querySelector('.iconbtn[data-role="fill"]').click();
    const input = row.querySelector('input[type=number]');
    return {
      value: input.value,
      verdict: row.querySelector('.vbtn.on') ? row.querySelector('.vbtn.on').dataset.v : '',
      hint: row.querySelector('.hintline').textContent
    };
  })()`);
  check('一键填入提交值（图标按钮）', oneTap.value === '0.688', JSON.stringify(oneTap));
  check('填入后自动给出判定与偏差', oneTap.verdict === 'match' && /偏差/.test(oneTap.hint), JSON.stringify(oneTap));

  const verdictTap = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-02"]');
    row.querySelector('.vbtn[data-v="deviation"]').click();
    return {
      on: row.querySelector('.vbtn.on').dataset.v,
      pressed: row.querySelector('.vbtn[data-v="deviation"]').getAttribute('aria-pressed'),
      bar: document.querySelector('.reviewbar .rbn').textContent
    };
  })()`);
  check('点一下就能改判定', verdictTap.on === 'deviation' && verdictTap.pressed === 'true', JSON.stringify(verdictTap));
  check('判定后复核条计数更新', /1 \/ 4/.test(verdictTap.bar), verdictTap.bar);

  const note = await evaluate(`(() => {
    const row = document.querySelector('.req[data-item-id="REQ-02"]');
    const field = row.querySelector('.note-field');
    const toggle = row.querySelector('.iconbtn[data-role="memo"]');
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const before = visible(field);
    toggle.click();
    const after = visible(field);
    toggle.click();
    const closed = visible(field);
    return { before, after, closed };
  })()`);
  check('备注默认真的看不见，点一下才出现，可以再收起',
    note.before === false && note.after === true && note.closed === false, JSON.stringify(note));

  await evaluate(mobilePage('discussion'));
  const phrases = await evaluate(`(() => {
    const chips = [...document.querySelectorAll('#quickPhrases .chipbtn')];
    const labels = chips.map((c) => c.textContent.trim());
    chips[0].click();
    return { count: chips.length, labels, text: document.getElementById('composerText').value };
  })()`);
  check('讨论区提供一键短语', phrases.count >= 2, JSON.stringify(phrases.labels));
  check('点短语即填入内容，无需打字', phrases.text.length > 4 && phrases.text === phrases.labels[0], JSON.stringify(phrases));
  await screenshot(join(shotDir, 'ui-12-mobile-typing.png'));
});

head('[13] 云端与手机配对：面板、配对载荷、二维码');
const payloadFile = 'eyJ2IjoxLCJvd25lciI6ImRlbW8tdXNlciIsInJlcG8iOiJsYWItbm90ZXMtcHJpdmF0ZSIsImJyYW5jaCI6Im1haW4iLCJkaXIiOiJoYW5kb2ZmcyJ9';
await withPage(pageUrl + '?cloud=' + payloadFile + '#project', { viewport: { width: 390, height: 844, mobile: true } }, async (ctx) => {
  const { evaluate, screenshot } = ctx;

  const paired = await evaluate(`(() => {
    const values = [...document.querySelectorAll('#cloudPanel input')].map((i) => i.value);
    const buttons = [...document.querySelectorAll('#cloudPanel button')].map((b) => b.textContent.trim());
    const fold = document.querySelector('details[data-fold="rail-cloud"]');
    return { values, buttons, folded: fold ? !fold.open : null, toast: document.getElementById('toast').textContent };
  })()`);
  check('扫到的配对信息自动填进云端面板', paired.values[0] === 'demo-user' && paired.values[1] === 'lab-notes-private'
    && paired.values[2] === 'main' && paired.values[3] === 'handoffs', JSON.stringify(paired.values));
  check('令牌一栏留空由用户自己粘', paired.values[4] === '', JSON.stringify(paired.values));
  check('云端给出连接/列表/推送/二维码四个动作',
    ['检查连接', '刷新列表', '推送当前包', '配对二维码'].every((label) => paired.buttons.includes(label)),
    JSON.stringify(paired.buttons));
  check('手机上云端面板默认收起', paired.folded === true);
  check('提示用户还差令牌', /还差一个访问令牌/.test(paired.toast), paired.toast);

  const qr = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('#cloudPanel button')];
    buttons.find((b) => b.textContent.trim() === '配对二维码').click();
    const dialog = document.getElementById('qrDialog');
    return { open: dialog.open, note: document.getElementById('qrNote').textContent, box: document.getElementById('qrBox').textContent };
  })()`);
  check('本地文件方式下二维码给出可执行的替代说明',
    qr.open === true && /cloud-pair\.mjs/.test(qr.note), JSON.stringify(qr));
  await screenshot(join(shotDir, 'ui-13-cloud-pair.png'));
});

await withPage(pageUrl + '?cloud=' + payloadFile, { viewport: { width: 1280, height: 900 } }, async (ctx) => {
  const sizes = await ctx.evaluate(`(() => {
    const panel = document.getElementById('cloudPanel');
    const inputs = [...panel.querySelectorAll('input')];
    const small = [...panel.querySelectorAll('button')].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.height > 0 && r.height < 30;
    }).length;
    return { inputs: inputs.length, smallButtons: small, foldOpen: document.querySelector('details[data-fold="rail-cloud"]').open };
  })()`);
  check('桌面端云端面板默认展开', sizes.foldOpen === true);
  check('云端面板 5 个字段、按钮尺寸正常', sizes.inputs === 5 && sizes.smallButtons === 0, JSON.stringify(sizes));
});

head('[14] 读回确认：复核方先复述，提交方确认后才算对齐');
await withPage(pageUrl + '?demo=a', { viewport: { width: 1280, height: 900 } }, async (ctx) => {
  const { evaluate, screenshot } = ctx;

  const start = await evaluate(`(() => {
    document.querySelector('.seg[data-role=reviewer]').click();
    const banner = document.querySelector('.banner');
    const writeBtn = [...banner.querySelectorAll('button')].find((b) => b.textContent.trim() === '写复述');
    writeBtn.click();
    return {
      guide: banner.innerText,
      kind: document.getElementById('commentKind').value,
      kindOptions: [...document.getElementById('commentKind').options].map((o) => o.value),
      text: document.getElementById('composerText').value
    };
  })()`);
  check('复核方看到「写复述」引导', /复述/.test(start.guide), start.guide);
  check('类型自动切到复述理解', start.kind === 'readback', JSON.stringify(start.kindOptions));
  check('复述初稿列出要核对的项目', /REQ-01/.test(start.text) && start.text.length > 20, start.text);
  await screenshot(join(shotDir, 'ui-14-readback.png'));

  const sent = await evaluate(`(() => {
    document.getElementById('btnSend').click();
    return {
      status: document.getElementById('statusBadge').textContent.trim(),
      kinds: [...document.querySelectorAll('.entry')].map((e) => e.dataset.kind)
    };
  })()`);
  check('发送后状态变为「待确认理解」', sent.status === '待确认理解', sent.status);
  check('讨论区多出一条理解复述', sent.kinds.includes('readback'), JSON.stringify(sent.kinds));

  const asked = await evaluate(`(() => {
    document.querySelector('.seg[data-role=submitter]').click();
    const banner = document.querySelector('.banner');
    return {
      guide: banner.innerText,
      actions: [...banner.querySelectorAll('button')].map((b) => b.textContent.trim()),
      kind: document.getElementById('commentKind').value
    };
  })()`);
  check('提交方看到对方的复述原文', /对方复述了他的理解/.test(asked.guide), asked.guide);
  check('提交方可以一键确认', asked.actions.includes('理解无误'), JSON.stringify(asked.actions));
  check('提交方默认类型是确认理解', asked.kind === 'ack', asked.kind);

  const confirmed = await evaluate(`(() => {
    [...document.querySelectorAll('.banner button')].find((b) => b.textContent.trim() === '理解无误').click();
    return {
      status: document.getElementById('statusBadge').textContent.trim(),
      kinds: [...document.querySelectorAll('.entry')].map((e) => e.dataset.kind),
      bodies: [...document.querySelectorAll('.entry .body')].map((e) => e.textContent)
    };
  })()`);
  check('确认后回到「待复核」', confirmed.status === '待复核', confirmed.status);
  check('确认本身也留下署名记录', confirmed.kinds.filter((k) => k === 'ack').length === 1, JSON.stringify(confirmed.kinds));
  check('确认内容写清了是确认理解', confirmed.bodies.some((b) => /理解无误/.test(b)), JSON.stringify(confirmed.bodies));

  const after = await evaluate(`(() => {
    document.querySelector('.seg[data-role=reviewer]').click();
    return (document.querySelector('.banner') || {}).innerText || '';
  })()`);
  check('确认后复核方转为「去填写」', /去填写/.test(after), after);
});

head('[15] 证据哈希：在浏览器里对真实文件重算');
await withPage(pageUrl + '?demo=a', { viewport: { width: 1280, height: 900 } }, async (ctx) => {
  const { evaluate } = ctx;
  const shown = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('.digest')];
    return { count: nodes.length, sample: nodes[0] ? nodes[0].textContent : '' };
  })()`);
  check('证据显示了记录在案的 sha256', shown.count >= 4 && /sha256 [0-9a-f]{12}/.test(shown.sample), JSON.stringify(shown));

  const mismatch = await evaluate(`(() => {
    const node = document.querySelector('.digest');
    const input = node.querySelector('input[type=file]');
    const bytes = new TextEncoder().encode('这不是原来那个文件');
    const file = new File([bytes], 'wrong.csv', { type: 'text/csv' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  void mismatch;
  await new Promise((r) => setTimeout(r, 300));
  const verdict = await evaluate(`(() => {
    const node = document.querySelector('.digest');
    return { state: node.dataset.state, text: node.textContent, toast: document.getElementById('toast').textContent };
  })()`);
  check('选了不对的文件立刻报不一致', verdict.state === 'mismatch' && /对不上/.test(verdict.text), JSON.stringify(verdict));
  check('同时给出明确提示', /不一致/.test(verdict.toast), verdict.toast);

  const csvText = await readFile(join(root, 'sample', 'evidence', 'data', 'absorbance-2026-11-30.csv'), 'utf8');
  const okCase = await evaluate(`(async () => {
    const node = document.querySelector('.digest');
    const input = node.querySelector('input[type=file]');
    const text = ${JSON.stringify(csvText)};
    const file = new File([new TextEncoder().encode(text)], 'absorbance-2026-11-30.csv', { type: 'text/csv' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 300));
    return { state: node.dataset.state, text: node.textContent };
  })()`);
  check('选对了文件则显示一致', okCase.state === 'match' && /一致/.test(okCase.text), JSON.stringify(okCase));
});

await rm(downloadDir, { recursive: true, force: true }).catch(() => {});

console.log('');
console.log('结果：' + passed + ' 通过，' + failed + ' 失败');
if (failed) console.log('失败项：' + failures.join('；'));
process.exit(failed === 0 ? 0 : 1);
