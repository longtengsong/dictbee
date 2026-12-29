#!/usr/bin/env node
/**
 * 共用 Chromium + CDP harness（零 npm 依赖）。
 * 目前复制自 acceptance.mjs；acceptance 先保持不动，去重留作后续 chore。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { arch, homedir, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

/** 定位 Chromium：CHROME_BIN → playwright 缓存里最新的 chromium_headless_shell-* → 系统 Chrome / Chromium；都没有则报人话并退出码 2。零 npm 依赖，不自动下载。 */
export function resolveChrome() {
  const envChrome = process.env.CHROME_BIN?.trim();
  if (envChrome) return envChrome;

  const configuredCacheRoot = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  const cacheRoots = {
    darwin: join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    linux: join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'ms-playwright'),
    win32: join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright'),
  };
  const cacheRoot = configuredCacheRoot || cacheRoots[platform()];
  const binaryNames = {
    'darwin-arm64': ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
    'darwin-x64': ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
    linux: ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
    win32: ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
  };
  const playwrightCandidates = [];
  if (cacheRoot && existsSync(cacheRoot)) {
    let versions = [];
    try {
      versions = readdirSync(cacheRoot)
        .map(name => /^chromium_headless_shell-(\d+)$/.exec(name))
        .filter(Boolean)
        .map(match => ({ version: Number(match[1]), name: match[0] }))
        .sort((a, b) => b.version - a.version);
    } catch {
      // 缓存目录不可读（如 EACCES）时视为没有 Playwright 候选，继续系统回退。
    }
    for (const { name } of versions) {
      const [directory, binary] = binaryNames[`${platform()}-${arch()}`] ?? binaryNames[platform()];
      playwrightCandidates.push(join(cacheRoot, name, directory, binary));
    }
  }

  const systemCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const chrome = [...playwrightCandidates, ...systemCandidates].find(existsSync);
  if (!chrome) {
    console.error('[e2e] 未找到 Chromium：请设置 CHROME_BIN=<可执行文件路径>（可用 npx playwright install chromium 安装 headless-shell）');
    process.exit(2);
  }
  return chrome;
}

/** 取一个当前空闲的 TCP 端口；关闭探测 socket 后才返回，调用方应尽快使用。 */
export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

/** 启动独立 Chromium；返回进程、可清理目录与 spawn 失败 Promise，避免 error 事件把 Node 打崩。 */
export function launchChrome(chrome, port, userDataDir = mkdtempSync(join(tmpdir(), 'dictbee-cdp-'))) {
  const proc = spawn(chrome, [
    '--headless', '--no-first-run', '--disable-gpu', '--disable-features=TranslateUI',
    `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    '--window-size=1180,820', 'about:blank',
  ], { stdio: 'ignore' });
  const spawnFailure = new Promise((resolve, reject) => {
    proc.once('error', error => reject(new Error(
      `无法启动 Chromium（${chrome}）：${error.message}；可用 CHROME_BIN 指定可执行文件`)));
  });
  return { proc, userDataDir, spawnFailure };
}

/** 连接首个 page target 并封装 CDP send；事件先交给 onEvent，便于在导航前启用诊断域。 */
export async function connectCDP(port, onEvent = () => {}) {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/json/version`,
      { signal: AbortSignal.timeout(1000) })).ok; }
    catch { await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  if (!ready) throw new Error('CDP 启动超时');
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })
    .then(response => response.json());
  const target = targets.find(item => item.type === 'page');
  if (!target) throw new Error('CDP 未返回 page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });

  let msgId = 0;
  const pending = new Map();
  const rejectPending = reason => {
    for (const entry of pending.values()) entry.reject(reason);
    pending.clear();
  };
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message ?? 'CDP error'));
      else resolve(message.result);
      return;
    }
    onEvent(message);
  });
  ws.addEventListener('close', () => rejectPending(new Error('CDP WebSocket 已关闭')));
  const send = (method, params = {}) => {
    const id = ++msgId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: reason => { clearTimeout(timer); reject(reason); },
      });
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP 请求超时（15 秒）：${method}`));
      }, 15000);
    });
  };
  return { ws, send };
}
