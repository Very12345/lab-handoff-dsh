import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import Handoff from '../core/handoff-core.js';
import Sample from '../web/sample.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.AUDIT_PLAYWRIGHT || 'playwright');
const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const extensions = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = resolve(project, '.' + decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname));
  try {
    if (!path.startsWith(project + sep) || !extensions[extname(path)]) throw new Error('Not found');
    const contents = await readFile(path);
    res.writeHead(200, { 'content-type': extensions[extname(path)] + (extname(path) === '.png' ? '' : '; charset=utf-8') });
    res.end(contents);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'lab-handoff-pwa-test-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.AUDIT_CHROME,
  viewport: { width: 360, height: 728 }, isMobile: true, hasTouch: true
});
const page = context.pages()[0] || await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const screenshot = async name => {
  if (process.env.AUDIT_SCREENSHOTS) await page.screenshot({ path: resolve(process.env.AUDIT_SCREENSHOTS, name + '.png') });
};
const waitRoute = value => page.waitForFunction(route => document.body.dataset.mobileView === route, value);
const size = () => page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
const open = pathname => page.goto(origin + pathname);

try {
  await page.addInitScript(() => {
    window.LanguageModel = {
      availability: async () => window.versionModelEnabled ? 'available' : 'unavailable',
      create: async () => ({
        prompt: async text => {
          window.versionModelInput = text;
          return '切回旧文件后，「标准曲线斜率」会重新显示为待复核。保留当前版本就还能接着用已记录的复测值。';
        },
        destroy() {}
      })
    };
  });
  await open('/web/index.html?demo=a&role=reviewer');
  await page.getByRole('heading', { name: '复核内容' }).waitFor();
  assert.doesNotMatch(await page.title(), /离线/);
  assert.equal(await page.locator('.mobile-task-list a').count(), 4);
  assert.equal(await page.locator('#thread').isVisible(), false);
  await screenshot('app-mobile-tasks');

  await page.getByRole('link', { name: /打开下一项/ }).click();
  await waitRoute('task');
  assert.equal(await page.locator('.req:visible').count(), 1);
  await page.getByText(/先核对 标准曲线斜率/).waitFor();
  await screenshot('app-mobile-task-detail');
  await page.getByRole('button', { name: '标准曲线图', exact: true }).click();
  await waitRoute('materials');
  assert.equal(await page.locator('.req:visible').count(), 0);
  await page.goBack();
  await waitRoute('task');
  const measurement = page.locator('.mobile-task-selected input[type=number]');
  await measurement.fill('0.048');
  assert.equal(await page.locator('.mobile-task-selected button[data-v=match]').getAttribute('aria-pressed'), 'true');

  await page.getByRole('link', { name: '讨论', exact: true }).click();
  await waitRoute('discussion');
  assert.equal(await page.locator('#thread').isVisible(), true);
  assert.equal(await page.locator('#content').isVisible(), false);
  await page.getByRole('link', { name: '项目', exact: true }).click();
  await waitRoute('project');
  assert.equal(await page.getByRole('button', { name: '准备邮件' }).isEnabled(), true);
  assert.equal(await page.locator('[data-fold=rail-cloud]').isVisible(), false);
  assert.equal(await page.locator('#cloudPanel input').count(), 0);

  const initial = Sample.buildHandoff();
  const modified = Handoff.addReview(initial, {
    author: Sample.people.zhou, items: [{ requestId: 'REQ-01', measured: 0.048, verdict: 'match' }]
  });
  const latest = Handoff.exportJSON(Handoff.withPrev(modified.pkg, initial.id), { prev: initial.id });
  const upload = async (name, json) => page.locator('#fileInput').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(json)
  });
  await upload('newer.json', latest.json);
  await page.waitForFunction(id => document.querySelector('#pkgId').textContent === id, latest.pkg.id);
  await upload('older.json', Handoff.exportJSON(initial).json);
  const summary = page.locator('.version-summary');
  await summary.waitFor();
  assert.match(await summary.textContent(), /标准曲线斜率.*0\.048.*在容差内.*导入的文件里，还没有这项复核记录/);
  assert.equal(await page.locator('.version-details').getAttribute('open'), null);
  assert.match(await page.locator('.version-advice').textContent(), /保留当前版本.*只看这一版/);
  await screenshot('app-mobile-version-summary');
  await page.getByText('查看详细信息', { exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '只看这一版' }).isVisible(), true);
  await page.getByRole('button', { name: '保留当前版本', exact: true }).click();
  assert.equal(await page.locator('#pkgId').textContent(), latest.pkg.id);
  await page.evaluate(() => { window.versionModelEnabled = true; });
  await upload('older.json', Handoff.exportJSON(initial).json);
  const ai = page.locator('.version-ai');
  await ai.waitFor();
  assert.match(await ai.textContent(), /标准曲线斜率.*待复核/);
  assert.match(await page.evaluate(() => window.versionModelInput), /标准曲线斜率.*0\.048/);
  assert.doesNotMatch(await page.evaluate(() => window.versionModelInput), /CAL-1128|吸光度|林澄/);
  await page.getByRole('button', { name: '保留当前版本', exact: true }).click();
  const dimensions = await size();
  assert.equal(dimensions.width, dimensions.scroll);

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const manifest = await page.request.get(origin + '/web/manifest.webmanifest').then(r => r.json());
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  const devTools = await context.newCDPSession(page);
  const { installabilityErrors } = await devTools.send('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors, []);
  await context.setOffline(true);
  await open('/web/index.html#tasks');
  await page.getByRole('heading', { name: '复核内容' }).waitFor();
  assert.equal(await page.locator('#pkgId').textContent(), latest.pkg.id);
  assert.deepEqual(errors, []);
  console.log('手机待办/详情/材料/讨论/项目、版本要点及收起详情、PWA 清单和离线重开均通过。');
} finally {
  await context.close();
  if (resolve(profile).startsWith(resolve(tmpdir()) + sep + 'lab-handoff-pwa-test-')) {
    await rm(profile, { recursive: true, force: true });
  }
  await new Promise(resolve => server.close(resolve));
}
