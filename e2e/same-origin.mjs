#!/usr/bin/env node
/**
 * M0 同源托管 E2E：serve 自起随机端口并托管 web/dist，验证静态、守卫、API 与导入页连接。
 *
 * 前置不满足退出码 2；断言失败退出码 1。每个断言组算 1 条用例，不跑真实 parse。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectCDP, getFreePort, launchChrome, resolveChrome } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST_INDEX = join(ROOT, 'web', 'dist', 'index.html');
const PYTHON = join(ROOT, 'cli', '.venv', 'bin', 'python');
const SERVE_ATTEMPTS = 50;
const SERVE_INTERVAL_MS = 100;
const SERVE_FETCH_TIMEOUT_MS = 500;

const failPrecondition = message => {
  console.error(`[same-origin] ${message}`);
  process.exit(2);
};

if (!existsSync(DIST_INDEX)) {
  failPrecondition('缺少 web/dist/index.html；请先在仓库根执行 cd web && VITE_BASE=/ pnpm build');
}
const indexBytes = readFileSync(DIST_INDEX);
const indexHtml = indexBytes.toString('utf8');
const references = [...indexHtml.matchAll(/(?:src|href)\s*=\s*(["'])(.*?)\1/g)]
  .map(match => match[2])
  .filter(url => url.startsWith('/'));
if (references.some(url => url.includes('/dictbee/'))) {
  failPrecondition('web/dist 仍是 Pages base /dictbee/；请重建：cd web && VITE_BASE=/ pnpm build');
}
if (!existsSync(PYTHON)) failPrecondition(`缺少 Python：${PYTHON}`);
const CHROME = resolveChrome();

const servePort = await getFreePort();
let cdpPort = await getFreePort();
while (cdpPort === servePort) cdpPort = await getFreePort();
let chromeDir = mkdtempSync(join(tmpdir(), 'dictbee-same-origin-'));
const serve = spawn(PYTHON, [
  '-m', 'dictbee_cli', 'serve',
  '--host', '127.0.0.1',
  '--port', String(servePort),
  '--web-dir', join(ROOT, 'web', 'dist'),
  '--model', 'tiny',
], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
let serveError = '';
let serveFailure;
serve.stderr?.on('data', chunk => { serveError += chunk; });
serve.stdout?.on('data', () => {});
serve.on('error', error => { serveError += `\nspawn error: ${error.message}`; });
{
  let rejectServeFailure;
  serveFailure = new Promise((resolve, reject) => { rejectServeFailure = reject; });
  serve.once('error', error => rejectServeFailure(new Error(`serve spawn 失败：${error.message}`)));
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const terminate = (proc, signal, graceMs = 2000, killGraceMs = 1000) => new Promise(resolve => {
  let finished = false;
  let exited = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    proc.off('exit', finish);
    resolve();
  };
  proc.once('exit', () => { exited = true; finish(); });
  if (proc.exitCode !== null || proc.signalCode !== null || exited) {
    finish();
    return;
  }
  proc.kill(signal);
  const resend = setInterval(() => {
    if (!finished) proc.kill(signal);
  }, 250);
  setTimeout(() => {
    clearInterval(resend);
    if (!finished && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  }, graceMs);
  setTimeout(() => {
    clearInterval(resend);
    finish();
  }, graceMs + killGraceMs);
});

let browser = null;
let ws = null;
let cleanupPromise = null;
const cleanup = () => {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    await terminate(serve, 'SIGINT', 2000, 1000);
    if (browser) await terminate(browser.proc, 'SIGTERM');
    ws?.close();
    chromeDir = browser?.userDataDir ?? chromeDir;
    try { rmSync(chromeDir, { recursive: true, force: true }); } catch {}
  })();
  return cleanupPromise;
};
const shutdownBySignal = code => {
  void cleanup().finally(() => process.exit(code));
};
process.on('SIGINT', () => shutdownBySignal(130));
process.on('SIGTERM', () => shutdownBySignal(143));

const failures = [];
const cases = [];
const record = async (name, check) => {
  try {
    await check();
    cases.push({ name, ok: true });
  } catch (error) {
    cases.push({ name, ok: false });
    failures.push(`${name}: ${error.message}`);
  }
};
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const BASE = `http://127.0.0.1:${servePort}`;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const waitForServe = async () => {
  const readiness = (async () => {
    for (let attempt = 0; attempt < SERVE_ATTEMPTS; attempt++) {
      try {
        if ((await fetch(`${BASE}/api/ping`, {
          signal: AbortSignal.timeout(SERVE_FETCH_TIMEOUT_MS),
        })).ok) return true;
      } catch {}
      await sleep(SERVE_INTERVAL_MS);
    }
    return false;
  })();
  return Promise.race([readiness, serveFailure]);
};

const runChecks = async () => {
  const serveReady = await waitForServe();
  if (!serveReady) {
    throw new Error(`serve 启动超时（${SERVE_ATTEMPTS} 次 × ${SERVE_INTERVAL_MS}ms 连接间隔；`
      + `单次探针 ${SERVE_FETCH_TIMEOUT_MS}ms）\n${serveError}`);
  }

  await record('GET / 与 dist/index.html 完全一致', async () => {
    const response = await fetch(`${BASE}/`);
    const body = Buffer.from(await response.arrayBuffer());
    assert(response.status === 200, `GET / 状态 ${response.status}`);
    assert((response.headers.get('content-type') ?? '').startsWith('text/html'),
      `GET / Content-Type ${response.headers.get('content-type')}`);
    assert(body.equals(indexBytes), 'GET / 返回内容与 dist/index.html 不一致');
  });

  await record('index.html 每个绝对资源引用可达且 MIME 正确', async () => {
    assert(references.length > 0, 'index.html 未解析到绝对资源引用');
    const bad = [];
    for (const raw of references) {
      const url = raw.replace(/#.*$/, '');
      const response = await fetch(`${BASE}${url}`);
      const suffix = url.slice(url.lastIndexOf('.')).toLowerCase();
      const expected = MIME[suffix];
      if (response.status !== 200 || !expected
          || response.headers.get('content-type') !== expected) {
        bad.push(`${url} → ${response.status} ${response.headers.get('content-type')}`);
      }
    }
    assert(bad.length === 0, bad.join('; '));
  });

  await record('静态目录意图 /assets/ 返回 404', async () => {
    const response = await fetch(`${BASE}/assets/`);
    assert(response.status === 404, `GET /assets/ 状态 ${response.status}`);
  });

  await record('原始 /../pyproject.toml 返回 400', async () => {
    const status = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: servePort,
        path: '/../pyproject.toml',
        method: 'GET',
      }, response => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    assert(status === 400, `原始越界路径状态 ${status}`);
  });

  await record('/api/ping 返回 dictbee-cli', async () => {
    const response = await fetch(`${BASE}/api/ping`);
    const body = await response.json();
    assert(response.status === 200, `GET /api/ping 状态 ${response.status}`);
    assert(body.tool === 'dictbee-cli', `ping tool=${body.tool}`);
  });

  const diagnostics = { exceptions: [], logErrors: [], networkFailures: [], responses: [] };
  browser = launchChrome(CHROME, cdpPort, chromeDir);
  const browserFailure = browser.spawnFailure.then(
    () => { throw new Error('Chromium spawn 意外 resolve'); },
    error => { throw error; });
  const connection = await Promise.race([
    connectCDP(cdpPort, message => {
      if (message.method === 'Runtime.exceptionThrown') {
        diagnostics.exceptions.push(message.params.exceptionDetails?.exception?.description
          ?? message.params.exceptionDetails?.text ?? 'JS exception');
      }
      // 同源场景无桩，从严：所有 error 级日志都算失败，与 acceptance.mjs 的 networkErrors
      // 不断言策略有意不同。
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        diagnostics.logErrors.push(message.params.entry.text ?? 'console error');
      }
      if (message.method === 'Network.loadingFailed') {
        diagnostics.networkFailures.push(message.params.errorText ?? 'network failure');
      }
      if (message.method === 'Network.responseReceived') {
        diagnostics.responses.push({ status: message.params.response.status, url: message.params.response.url });
      }
    }),
    browserFailure,
  ]);
  ws = connection.ws;
  const send = connection.send;
  await Promise.all([
    send('Page.enable'),
    send('Runtime.enable'),
    send('Log.enable'),
    send('Network.enable'),
  ]);
  const evl = async expression => {
    const result = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description
        ?? result.exceptionDetails.text ?? 'JS error');
    }
    return result.result?.value;
  };
  await send('Page.navigate', { url: `${BASE}/?cliPort=${servePort}#/import` });

  const shotDir = join(ROOT, 'e2e', 'shots');
  mkdirSync(shotDir, { recursive: true });
  let connected = false;
  let lastState = null;
  for (let waited = 0; waited <= 8000 && !connected; waited += 250) {
    const state = await evl(`(() => ({
      state: document.querySelector('[data-ref="card"]')?.dataset.state ?? null,
      chip: document.querySelector('[data-ref="card"] .chip, [data-ref="drop-foot"] .drop-foot-status')?.textContent ?? '',
      hostname: location.hostname,
      ok: document.querySelector('[data-ref="card"] .chip-good, [data-ref="drop-foot"] .drop-foot-status[data-service="on"]') !== null,
    }))()`);
    lastState = state;
    connected = state != null && state.state !== null && state.state !== 'cli-off'
      && state.ok === true
      && state.hostname === '127.0.0.1';
    if (!connected) await sleep(250);
  }
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shotDir, 'same-origin-import.png'), Buffer.from(screenshot.data, 'base64'));

  await record('导入页同源连接成功', () => {
    assert(connected, `导入页未连接：${JSON.stringify(lastState)}`);
  });
  await record('浏览器无异常 / 网络失败 / >=400', () => {
    assert(diagnostics.exceptions.length === 0, diagnostics.exceptions.join('; '));
    assert(diagnostics.logErrors.length === 0, diagnostics.logErrors.join('; '));
    assert(diagnostics.networkFailures.length === 0, diagnostics.networkFailures.join('; '));
    const badResponses = diagnostics.responses.filter(item => item.status >= 400);
    assert(badResponses.length === 0, badResponses.map(item => `${item.status} ${item.url}`).join('; '));
  });
  await record('所有 /api/ 请求使用 ?cliPort= 指向的同源端口', () => {
    const api = diagnostics.responses.map(item => item.url).filter(url => url.includes('/api/'));
    assert(api.length > 0, '未观察到 /api/ 请求');
    const foreign = api.filter(url => !url.startsWith(`${BASE}/api/`));
    assert(foreign.length === 0, foreign.join('; '));
  });
};

try {
  await runChecks();
} catch (error) {
  failures.push(`E2E 主流程: ${error.message}`);
  cases.push({ name: 'E2E 主流程', ok: false });
} finally {
  await cleanup();
}

const passed = cases.filter(item => item.ok).length;
for (const failure of failures) console.error(`[same-origin] FAIL ${failure}`);
if (failures.length > 0 && serveError) console.error(`[same-origin] serve stderr:\n${serveError}`);
console.log(`[same-origin] ${passed}/${cases.length} 通过`);
process.exit(passed === cases.length && cases.length > 0 ? 0 : 1);
