/**
 * 极简 CDP 客户端：启动无头 Chrome、连上页面、执行 JS、截图、关闭。
 * 仅用于本地验证，不参与交付运行时。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
];

let chromePath = null;
for (const path of CHROME_CANDIDATES) {
  try {
    await import('node:fs').then((fs) => fs.promises.access(path));
    chromePath = path;
    break;
  } catch (error) { /* 下一个 */ }
}
if (!chromePath) throw new Error('没找到本机 Chrome/Edge');

/** 启动偶发失败（多实例抢端口/临时目录）时重试一次，避免测试误报。 */
export async function withPage(url, options, fn) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await launchAndRun(url, options, fn);
    } catch (error) {
      lastError = error;
      if (!/等不到调试目标|WebSocket|ECONNREFUSED|spawn|EADDRINUSE/.test(String(error && error.message))) throw error;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function launchAndRun(url, options, fn) {
  const opts = options || {};
  const port = opts.port || 9333 + Math.floor(Math.random() * 200);
  const profile = await mkdtemp(join(tmpdir(), 'lh-cdp-'));
  const size = opts.size || '1440,1000';
  const child = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--force-device-scale-factor=1',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    '--window-size=' + size,
    opts.viewport ? 'about:blank' : url
  ], { stdio: 'ignore' });

  let ws = null;
  let nextId = 1;
  const pending = new Map();
  const events = [];
  const errors = [];

  const waitFor = async (predicate, timeoutMs) => {
    const start = Date.now();
    while (Date.now() - start < (timeoutMs || 25000)) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        const page = list.find(predicate);
        if (page && page.webSocketDebuggerUrl) return page;
      } catch (error) { /* 还没起来 */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('等不到调试目标');
  };

  try {
    const page = await waitFor((p) => p.type === 'page' && p.webSocketDebuggerUrl);
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        events.push(msg);
        if (msg.method === 'Runtime.exceptionThrown') {
          errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
          errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
        }
        if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
          errors.push(msg.params.entry.text);
        }
      }
    });

    const send = (method, params) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });

    await send('Runtime.enable');
    await send('Log.enable');
    await send('Page.enable');

    if (opts.viewport) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: opts.viewport.width,
        height: opts.viewport.height,
        deviceScaleFactor: 1,
        mobile: !!opts.viewport.mobile
      });
      // 关键：先把视口定好再导航，页面首屏渲染时媒体查询就是手机尺寸
      await send('Page.navigate', { url });
      const start = Date.now();
      for (;;) {
        const state = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
        if (state.result && state.result.value === 'complete') break;
        if (Date.now() - start > 15000) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    const screenshot = async (path, fullPage) => {
      const { writeFile } = await import('node:fs/promises');
      let clip;
      if (fullPage) {
        const metrics = await send('Page.getLayoutMetrics');
        const size = metrics.cssContentSize || metrics.contentSize;
        clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
      }
      const shot = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: !!fullPage,
        ...(clip ? { clip } : {})
      });
      await writeFile(path, Buffer.from(shot.data, 'base64'));
      return path;
    };

    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result ? result.result.value : undefined;
    };

    const ready = await evaluate('document.readyState');
    if (ready !== 'complete') {
      await new Promise((r) => setTimeout(r, 500));
    }

    return await fn({ evaluate, errors, events, send, screenshot });
  } finally {
    try { if (ws) ws.close(); } catch (error) { /* ignore */ }
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}
