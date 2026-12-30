#!/usr/bin/env node
/**
 * DictBee 界面重设计 E2E：Chromium headless-shell + CDP（零 npm 依赖）。
 *
 * 覆盖新交互：单一整句检查、内联检查横幅 + 5 秒撤销、六态书架、听对·没听对、
 * 勾选重新听写、新设置面板、遮挡区两入口。种子直接写 IndexedDB v2；键盘用真实
 * CDP Input 通道。批次 2 的导入 / 句单只做加载冒烟，不测编辑交互。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { arch, homedir, platform } from 'node:os';
import { join } from 'node:path';

/** 定位 Chromium：CHROME_BIN → playwright 缓存里最新的 chromium_headless_shell-* → 系统 Chrome / Chromium；都没有则报人话并退出码 2。零 npm 依赖，不自动下载。 */
function resolveChrome() {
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

const CHROME = resolveChrome();
const PORT = 9223;
const BASE = 'http://127.0.0.1:5180';
const OUT = new URL('./shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// ---------- CDP harness ----------
const proc = spawn(CHROME, [
  '--headless', '--no-first-run', '--disable-gpu', '--disable-features=TranslateUI',
  `--remote-debugging-port=${PORT}`, '--window-size=1180,820', 'about:blank',
], { stdio: 'ignore' });

proc.on('error', (e) => {
  console.error(`[e2e] 无法启动 Chromium（${CHROME}）：${e.message}；可用 CHROME_BIN 指定可执行文件`);
  process.exit(2);
});

let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  try { ready = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok; }
  catch { await new Promise(r => setTimeout(r, 250)); }
}
if (!ready) throw new Error('CDP 启动超时');
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json());
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
});

let msgId = 0;
const pending = new Map();
const jsExceptions = [];
const jsLogErrors = [];
const networkErrors = [];
let jobStub = null;
let cliStub = null;
let cliParseCalls = 0;
let cliJobStatusCalls = 0;
let setFileCalls = 0;
let setBrowserFileCalls = 0;

ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message ?? 'CDP error')) : resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    jsExceptions.push(m.params.exceptionDetails?.exception?.description
      ?? m.params.exceptionDetails?.text ?? 'JS exception');
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    const text = m.params.entry.text ?? '';
    if (m.params.entry.source === 'javascript' || /uncaught|referenceerror|typeerror|syntaxerror/i.test(text)) {
      jsLogErrors.push(text);
    } else {
      networkErrors.push(text);
    }
  }
  if (m.method === 'Fetch.requestPaused' && jobStub !== null
      && m.params.request.url.startsWith('http://127.0.0.1:8765/api/jobs')) {
    const body = Buffer.from(JSON.stringify(jobStub)).toString('base64');
    send('Fetch.fulfillRequest', {
      requestId: m.params.requestId,
      responseCode: 200,
      responsePhrase: 'OK',
      responseHeaders: [
        { name: 'content-type', value: 'application/json' },
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'access-control-allow-headers', value: 'content-type' },
        { name: 'access-control-allow-methods', value: 'GET,POST,OPTIONS' },
      ],
      body,
    }).catch(() => {});
    return;
  }
  if (m.method === 'Fetch.requestPaused' && cliStub !== null
      && (m.params.request.url.startsWith('http://127.0.0.1:8765/')
        || m.params.request.url.startsWith('http://localhost:8765/'))) {
    void handleCliStub(m.params).catch(() => {});
    return;
  }
  if (m.method === 'Fetch.requestPaused') {
    send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
  }
});

const CORS_HEADERS = [
  { name: 'access-control-allow-origin', value: '*' },
  { name: 'access-control-allow-headers', value: 'content-type' },
  { name: 'access-control-allow-methods', value: 'GET,POST,OPTIONS' },
];
const SERVE_JOB_MISSING_TEXT = 'job 不存在：j-e2e（serve 重启后内存 job 会丢失，请重传）';
const fulfillCli = async (requestId, responseCode, payload = null) => {
  const headers = [...CORS_HEADERS];
  if (payload !== null) headers.unshift({ name: 'content-type', value: 'application/json' });
  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode,
    responsePhrase: responseCode < 400 ? 'OK' : 'Error',
    responseHeaders: headers,
    body: payload === null ? undefined : Buffer.from(JSON.stringify(payload)).toString('base64'),
  });
};

async function handleCliStub({ requestId, request }) {
  const method = request.method;
  const path = new URL(request.url).pathname;
  if (method === 'OPTIONS') {
    await fulfillCli(requestId, 204);
    return;
  }
  if (path === '/api/ping') {
    if (cliStub.pingMode === 'fail') {
      await send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      return;
    }
    await fulfillCli(requestId, 200, { tool: 'dictbee-cli', version: '0.1.0', model: 'e2e-small' });
    return;
  }
  if (path === '/api/parse') {
    cliParseCalls += 1;
    const next = cliStub.parseResponses?.shift();
    if (next) {
      await fulfillCli(requestId, next.status ?? 500, next.body ?? { error: 'E2E 注入的解析失败' });
      return;
    }
    await fulfillCli(requestId, 200, { jobId: cliStub.jobId });
    return;
  }
  if (path === `/api/jobs/${cliStub.jobId}`) {
    cliJobStatusCalls += 1;
    if (cliStub.jobMode === 'offline') {
      await send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      return;
    }
    if (cliStub.jobMode === 'missing') {
      await fulfillCli(requestId, 404, { error: SERVE_JOB_MISSING_TEXT });
      return;
    }
    const progress = cliStub.jobResponses?.shift() ?? cliStub.jobResponse ?? { phase: 'done', pct: 100 };
    await fulfillCli(requestId, 200, progress);
    return;
  }
  if (path === `/api/jobs/${cliStub.jobId}/result`) {
    await fulfillCli(requestId, cliStub.resultStatus ?? 200, cliStub.resultBody ?? { error: 'E2E result 桩缺失' });
    return;
  }
  if (path === `/api/jobs/${cliStub.jobId}/cancel`) {
    await fulfillCli(requestId, 200, { jobId: cliStub.jobId, phase: 'cancelled', cancelled: true });
    return;
  }
  await fulfillCli(requestId, 404, { error: 'E2E CLI stub: unknown path' });
}

const send = (method, params = {}) => {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
const evl = async expression => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'JS error');
  }
  return r.result?.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nav = async (hash, ms = 1200) => {
  await send('Page.navigate', { url: `${BASE}/${hash}` });
  await sleep(ms);
};
const reloadNav = async (hash, ms = 1800) => {
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(220);
  await nav(hash, ms);
};
const shot = async name => {
  await evl(`(() => {
    if (!document.getElementById('e2e-no-animation')) {
      const s = document.createElement('style');
      s.id = 'e2e-no-animation';
      s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
      document.head.appendChild(s);
    }
  })()`);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}${name}.png`, Buffer.from(r.data, 'base64'));
};
const typeText = async text => {
  if (text) await send('Input.insertText', { text });
};
const pressKey = async (key, code, vk = 0) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
};
const TAB = () => pressKey('Tab', 'Tab', 9);
const ESC = () => pressKey('Escape', 'Escape', 27);
const SPACE = () => pressKey(' ', 'Space', 32);
const ENTER = () => pressKey('Enter', 'Enter', 13);
const BACKSPACE = () => pressKey('Backspace', 'Backspace', 8);
const focusInput = async () => {
  await evl(`document.querySelector('.slot-input-field')?.focus()`);
  await sleep(120);
};
const query = expression => evl(`(() => { ${expression} })()`);
const queryAsync = expression => evl(`(async () => { ${expression} })()`);
const rect = selector => query(`
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
`);
const realClick = async selector => {
  const target = await query(`
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return {
      exists: true,
      enabled: !(el instanceof HTMLButtonElement && el.disabled),
      visible: r.width > 0 && r.height > 0,
      left: Math.round(r.left + r.width / 2),
      top: Math.round(r.top + r.height / 2),
    };
  `);
  if (!target?.exists || !target.visible || !target.enabled) {
    throw new Error(`真实鼠标点击目标不可用：${selector} ${JSON.stringify(target)}`);
  }
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: target.left, y: target.top, button: 'left', clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: target.left, y: target.top, button: 'left', clickCount: 1,
  });
};
const setViewport = async (width, height) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(450);
};
const clearViewport = async () => {
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(450);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('DOM.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1180, height: 820, deviceScaleFactor: 1, mobile: false,
});

// ---------- tiny assertions ----------
const results = [];
const groupCounts = new Map();
let currentGroup = 'A';
const T = (name, ok, detail = '') => {
  groupCounts.set(currentGroup, (groupCounts.get(currentGroup) ?? 0) + 1);
  results.push({ group: currentGroup, name, ok, detail });
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${String(detail).slice(0, 240)}` : ''}`);
};
const section = name => {
  currentGroup = name;
  console.log(`\n━━━ ${name} ━━━`);
};

// ---------- IndexedDB helpers ----------
const idb = body => evl(`(async () => { ${body} })()`);
const dbCounts = () => idb(`
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('dictbee', 2);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const names = { media: 'media', sets: 'sets', segments: 'segments', attempts: 'attempts', settings: 'settings' };
  const counts = {};
  for (const [key, store] of Object.entries(names)) {
    counts[key] = await new Promise((resolve, reject) => {
      const req = db.transaction(store, 'readonly').objectStore(store).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  db.close();
  return counts;
`);
const readRows = store => idb(`
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('dictbee', 2);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const rows = await new Promise((resolve, reject) => {
    const req = db.transaction(${JSON.stringify(store)}, 'readonly').objectStore(${JSON.stringify(store)}).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows;
`);
const waitFor = async (read, expected, timeout = 5000, interval = 120) => {
  const startedAt = Date.now();
  let last = null;
  while (Date.now() - startedAt < timeout) {
    last = await read();
    if (expected(last)) return last;
    await sleep(interval);
  }
  throw new Error(`等待超时：${JSON.stringify(last)}`);
};
const setInputFile = async (selector, file) => {
  const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
  if (!nodeId) throw new Error(`找不到文件输入 ${selector}`);
  setFileCalls += 1;
  await send('DOM.setFileInputFiles', { files: [file], nodeId });
  // Chromium 的 DOM agent 设置文件不保证触发 change；补一次标准事件。若已触发过，
  // onFileInput 已把 value 清空，这次事件读到 files.length === 0 会安全 no-op。
  await evl(`document.querySelector(${JSON.stringify(selector)})?.dispatchEvent(new Event('change', { bubbles: true }))`);
};
// headless-shell 1223 的 DOM.setFileInputFiles 实测不把 files 写入 input（CDP 返回成功但
// input.files.length 仍为 0）。这里用页面内 DataTransfer 设置 File，再派发真实 change；
// 媒体文件用 Canvas + MediaRecorder 现场生成，导入/解析逻辑都消费真实 Blob。
const setBrowserFile = async (selector, fileName, kind = 'media', variant = '') => {
  setBrowserFileCalls += 1;
  await queryAsync(`
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('找不到文件输入');
    let file;
    if (${JSON.stringify(kind)} === 'json') {
      file = new File([JSON.stringify(${JSON.stringify(e2eJson)})], ${JSON.stringify(fileName)}, { type: 'application/json' });
    } else if (${JSON.stringify(kind)} === 'broken') {
      file = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], ${JSON.stringify(fileName)}, { type: 'video/mp4' });
    } else if (${JSON.stringify(kind)} === 'wav') {
      // 可重放的 WAV：同 variant 两轮字节完全一致，用于导入去重契约。
      const rate = 8000;
      const count = 800;
      const buffer = new ArrayBuffer(44 + count * 2);
      const view = new DataView(buffer);
      const ascii = (offset, value) => {
        for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
      };
      ascii(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); ascii(8, 'WAVE');
      ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint32(32, 2, true); view.setUint16(34, 16, true);
      ascii(36, 'data'); view.setUint32(40, count * 2, true);
      const seed = [...${JSON.stringify(variant || 'E2E')}].reduce((n, ch) => n * 31 + ch.charCodeAt(0), 7);
      const freq = 420 + (seed % 180);
      for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 12 + freq / 1000) * 8000), true);
      file = new File([buffer], ${JSON.stringify(fileName)}, { type: 'audio/wav' });
    } else if (${JSON.stringify(kind)} === 'bigwav' || ${JSON.stringify(kind)} === 'bigwav-alt') {
      // 可重放的大 WAV：5,242,924 字节跨过 4 MiB 整文件摘要阈值，用于抽样指纹契约。
      const rate = 48000;
      const channels = 2;
      const frames = 1310720;
      const dataBytes = frames * channels * 2;
      const buffer = new ArrayBuffer(44 + dataBytes);
      const view = new DataView(buffer);
      const ascii = (offset, value) => {
        for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
      };
      ascii(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); ascii(8, 'WAVE');
      ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
      view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true); view.setUint32(32, channels * 2, true); view.setUint16(34, 16, true);
      ascii(36, 'data'); view.setUint32(40, dataBytes, true);
      for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          const sample = (frame % 96 < 48 ? 4000 : -4000)
            + ((frame >> 16) & 255) * 10 - 1280 + channel * 1000;
          view.setInt16(44 + (frame * channels + channel) * 2, sample, true);
        }
      }
      if (${JSON.stringify(kind)} === 'bigwav-alt') view.setUint8(100, view.getUint8(100) ^ 0xff);
      file = new File([buffer], ${JSON.stringify(fileName)}, { type: 'audio/wav' });
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = 96; canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#221c14'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f2ebdc'; ctx.font = '16px sans-serif'; ctx.fillText(${JSON.stringify(variant || 'E2E')}, 30, 36);
      const stream = canvas.captureStream(15);
      const chunks = [];
      const recorder = new MediaRecorder(stream);
      const stopped = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.start();
      await new Promise(resolve => setTimeout(resolve, 180));
      recorder.stop();
      await stopped;
      if (!chunks.length) throw new Error('E2E 媒体生成失败');
      file = new File(chunks, ${JSON.stringify(fileName)}, { type: 'video/webm' });
    }
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  `);
};

const setBrowserJsonText = async (selector, fileName, payload) => {
  setBrowserFileCalls += 1;
  await queryAsync(`
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('找不到文件输入');
    const file = new File([JSON.stringify(${JSON.stringify(payload)})], ${JSON.stringify(fileName)}, { type: 'application/json' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  `);
};

// ---------- K5 deterministic supplemental seed ----------
const seedK5Courses = () => evl(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('dictbee', 2);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const read = (store, key) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const baseMedia = await read('media', 'e2e-media-pending');
  const baseSet = await read('sets', 'e2e-media-pending');
  if (!baseMedia || !baseSet) throw new Error('K5 seed base rows missing');
  const now = Date.now();
  const defs = [
    { id: 'k5-check', fileName: 'k5-check.webm', segments: ['The first answer.'], outcomes: [null] },
    { id: 'k5-typing', fileName: 'k5-typing.webm', segments: ['Leave while typing.'], outcomes: [null] },
    { id: 'k5-cursor', fileName: 'k5-cursor.webm', segments: ['Cursor first.', 'Cursor second.', 'Cursor third.'], outcomes: ['first-pass', null, null], cursor: { segId: 'k5-cursor:2', scopeKey: 'remaining' } },
    { id: 'k5-empty', fileName: 'k5-empty.webm', segments: ['♪', 'Only this counts.'], outcomes: [null, null] },
    { id: 'k5-home-done', fileName: 'k5-home-done.webm', segments: ['Done one.', 'Done two.', 'Done three.'], outcomes: ['first-pass', 'first-pass', 'rewritten-pass'], cursor: { segId: 'k5-home-done:1', scopeKey: 'all' }, lastActiveAt: now },
    { id: 'k5-ids', fileName: 'k5-ids.webm', segments: ['Ids one.', 'Ids two.', 'Ids three.'], outcomes: [null, null, null], cursor: { segId: 'k5-ids:1', scopeKey: 'ids:k5-ids:0,k5-ids:1' }, lastActiveAt: now - 1000 },
    { id: 'k5-key', fileName: 'k5-key.webm', segments: ['Key one.', 'Key two.', 'Key three.'], outcomes: [null, null, null], confirmed: false },
  ];
  const mediaRows = defs.map(d => ({ ...baseMedia, id: d.id, fileName: d.fileName, kind: 'audio', mime: 'audio/wav', createdAt: now }));
  const setRows = defs.map(d => ({
    ...baseSet, id: d.id, mediaId: d.id, sentenceCount: d.segments.length,
    confirmed: d.confirmed ?? true, createdAt: now, lastActiveAt: d.lastActiveAt ?? (now - 500),
    cursor: d.cursor ?? undefined,
  }));
  const segmentRows = [];
  for (const d of defs) {
    d.segments.forEach((text, index) => {
      segmentRows.push({
        id: d.id + ':' + index, setId: d.id, mediaId: d.id, index,
        startMs: index * 1000, endMs: (index + 1) * 1000, text,
        textSource: 'asr', boundaryAdjusted: false, confidence: 0.93,
        outcome: d.outcomes[index], lastActiveAt: d.lastActiveAt ?? (now - 500),
      });
    });
  }
  const tx = db.transaction(['media', 'sets', 'segments'], 'readwrite');
  const stores = ['media', 'sets', 'segments'].map(n => tx.objectStore(n));
  const putAll = (store, rows) => rows.map(row => new Promise((resolve, reject) => {
    const req = store.put(row);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  }));
  await Promise.all([...putAll(stores[0], mediaRows), ...putAll(stores[1], setRows), ...putAll(stores[2], segmentRows)]);
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
  db.close();
  return { media: mediaRows.length, sets: setRows.length, segments: segmentRows.length };
})()`);

// ---------- deterministic v2 seed ----------
const generator = {
  tool: 'dictbee-cli', toolVersion: '0.1.0', engine: 'whisper',
  model: 'small', language: 'en', device: 'cpu', computeType: 'int8',
};
const options = {
  pauseSplitMs: 900, padStartMs: 150, maxWords: 30,
  maxSec: 20, minWords: 3, dropLowConf: true,
};
const courses = [
  {
    id: 'e2e-media-waiting', fileName: 'e2e-waiting-course.mp4', kind: 'video', mime: 'video/mp4',
    durationMs: 3000, sizeBytes: 1024, confirmed: null, segments: [], outcomes: [], attempts: [],
  },
  {
    id: 'e2e-media-pending', fileName: 'e2e-pending-course.m4a', kind: 'audio', mime: 'audio/mp4',
    durationMs: 4000, sizeBytes: 2048, confirmed: false,
    segments: ['Open the door.', 'Close the gate.', 'Turn on the light.'],
    outcomes: [null, null, null], attempts: [],
  },
  {
    id: 'e2e-media-active', fileName: 'e2e-active-course.webm', kind: 'video', mime: 'video/webm',
    durationMs: 6000, sizeBytes: 8192, confirmed: true,
    segments: [
      'Listen to the sound.',
      'The quick brown fox jumps.',
      'She sells sea shells.',
      'The quick brown fox jumps.',
      'Time flies.',
    ],
    outcomes: ['first-pass', 'rewritten-pass', 'failed', null, null],
    attempts: [
      { seg: 0, seq: 1, outcome: 'first-pass', words: [[0, 'listen', 'correct'], [1, 'to', 'correct'], [2, 'the', 'correct'], [3, 'sound', 'correct']] },
      { seg: 1, seq: 1, outcome: 'failed', words: [[0, 'the', 'correct'], [1, 'quick', 'correct'], [2, 'brwn', 'wrong'], [3, 'fox', 'correct'], [4, 'jumps', 'correct']] },
      { seg: 1, seq: 2, outcome: 'rewritten-pass', words: [[0, 'the', 'correct'], [1, 'quick', 'correct'], [2, 'brown', 'correct'], [3, 'fox', 'correct'], [4, 'jumps', 'correct']] },
      { seg: 2, seq: 1, outcome: 'failed', words: [[0, 'she', 'correct'], [1, 'sels', 'wrong'], [2, 'sea', 'correct'], [3, 'shells', 'correct']] },
    ],
  },
  {
    id: 'e2e-media-long', fileName: 'e2e-long-course.webm', kind: 'video', mime: 'video/webm',
    durationMs: 6000, sizeBytes: 8192, confirmed: true, lastActiveAtOffset: 800,
    segments: [
      'The quick brown fox jumps over lazy dogs while small cats run away today',
      'Time flies.',
    ],
    outcomes: [null, null], attempts: [],
  },
  {
    id: 'e2e-media-done', fileName: 'e2e-done-course.m4a', kind: 'audio', mime: 'audio/mp4',
    durationMs: 5000, sizeBytes: 4096, confirmed: true,
    segments: ['Good morning.', 'Have a nice day.'],
    outcomes: ['first-pass', 'rewritten-pass'],
    attempts: [
      { seg: 0, seq: 1, outcome: 'first-pass', words: [[0, 'good', 'correct'], [1, 'morning', 'correct']] },
      { seg: 1, seq: 1, outcome: 'failed', words: [[0, 'have', 'correct'], [1, 'a', 'correct'], [2, 'nice', 'correct'], [3, 'day', 'correct']] },
      { seg: 1, seq: 2, outcome: 'rewritten-pass', words: [[0, 'have', 'correct'], [1, 'a', 'correct'], [2, 'nice', 'correct'], [3, 'day', 'correct']] },
    ],
  },
  {
    id: 'e2e-media-scope', fileName: 'e2e-scope-course.webm', kind: 'video', mime: 'video/webm',
    durationMs: 6000, sizeBytes: 8192, confirmed: true, lastActiveAtOffset: 600,
    segments: [
      'Deep blue oceans cover earth.',
      'Student voices echo loudly.',
      'Bright stars light the sky.',
      'Morning birds sing sweetly.',
      'Small bees visit flowers.',
    ],
    outcomes: ['failed', 'failed', null, null, null],
    attempts: [
      { seg: 0, seq: 1, outcome: 'failed', words: [[0, 'deep', 'correct'], [1, 'bleu', 'wrong'], [2, 'oceans', 'correct'], [3, 'cover', 'correct'], [4, 'earth', 'correct']] },
      { seg: 1, seq: 1, outcome: 'failed', words: [[0, 'student', 'correct'], [1, 'voyces', 'wrong'], [2, 'echo', 'correct'], [3, 'loudly', 'correct']] },
    ],
  },
];

const seedV2 = () => evl(`(async () => {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open('dictbee', 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const old of Array.from(db.objectStoreNames)) db.deleteObjectStore(old);
      db.createObjectStore('media', { keyPath: 'id' });
      const sets = db.createObjectStore('sets', { keyPath: 'id' });
      sets.createIndex('mediaId', 'mediaId');
      const segments = db.createObjectStore('segments', { keyPath: 'id' });
      segments.createIndex('setId', 'setId');
      const attempts = db.createObjectStore('attempts', { keyPath: 'id' });
      attempts.createIndex('segmentId', 'segmentId');
      db.createObjectStore('settings', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const db = await open();
  const makeWav = async () => {
    const rate = 8000, count = Math.round(rate * 0.2);
    const buffer = new ArrayBuffer(44 + count * 2);
    const view = new DataView(buffer);
    const ascii = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    ascii(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); ascii(8, 'WAVE');
    ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    ascii(36, 'data'); view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 12) * 8000), true);
    return new Blob([buffer], { type: 'audio/wav' });
  };
  const makeVideo = async () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 96; canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#221c14'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f2ebdc'; ctx.font = '16px sans-serif'; ctx.fillText('E2E', 30, 36);
      const stream = canvas.captureStream(15);
      const chunks = [];
      const rec = new MediaRecorder(stream);
      const stopped = new Promise(resolve => { rec.onstop = resolve; });
      let frame = 0;
      const frameTimer = setInterval(() => {
        frame += 1;
        ctx.fillStyle = frame % 2 ? '#221c14' : '#3a2f22';
        ctx.fillRect(0, 0, 96, 64);
        ctx.fillStyle = '#f2ebdc'; ctx.font = '16px sans-serif'; ctx.fillText('E2E ' + frame, 20, 36);
      }, 80);
      rec.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      rec.start();
      await new Promise(r => setTimeout(r, 2000));
      rec.stop();
      clearInterval(frameTimer);
      await stopped;
      if (chunks.length === 0) throw new Error('empty recorder blob');
      return new Blob(chunks, { type: rec.mimeType || 'video/webm' });
    } catch {
      return new Blob([new Uint8Array([26, 69, 223, 163])], { type: 'video/webm' });
    }
  };
  const audio = await makeWav();
  const video = await makeVideo();
  const fakeVideo = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: 'video/mp4' });
  const courses = ${JSON.stringify(courses)};
  const now = Date.now();
  const mediaRows = courses.map(c => ({
    id: c.id,
    fileName: c.fileName,
    kind: c.kind,
    mime: c.kind === 'audio' ? 'audio/wav' : c.mime,
    durationMs: c.durationMs,
    sizeBytes: c.sizeBytes,
    blob: c.kind === 'audio' ? audio : (c.id === 'e2e-media-active' ? video : fakeVideo),
    createdAt: now - c.id.length * 1000,
  }));
  const setRows = courses.filter(c => c.confirmed !== null).map(c => ({
    id: c.id, mediaId: c.id, format: 'dictbee.sentences', version: 2,
    generator: ${JSON.stringify(generator)}, options: ${JSON.stringify(options)},
    sentenceCount: c.segments.length, confirmed: c.confirmed,
    createdAt: now - 1000, lastActiveAt: now - (c.lastActiveAtOffset ?? 500),
  }));
  const segmentRows = [];
  const attemptRows = [];
  for (const c of courses) {
    c.segments.forEach((text, index) => {
      const id = c.id + ':' + index;
      segmentRows.push({
        id, setId: c.id, mediaId: c.id, index,
        startMs: index * 1000, endMs: (index + 1) * 1000,
        text, textSource: 'asr', boundaryAdjusted: false,
        confidence: 0.93, outcome: c.outcomes[index],
        lastActiveAt: now - (c.lastActiveAtOffset ? 700 : 400),
      });
      for (const a of c.attempts.filter(a => a.seg === index)) {
        attemptRows.push({
          id: id + '#' + a.seq, segmentId: id, seq: a.seq, outcome: a.outcome,
          wordAttempts: a.words.map(([slotIndex, input, final]) => ({ slotIndex, input, final })),
          extraCount: 0, elapsedMs: 4000 + a.seq * 250, at: now - a.seq * 1000,
        });
      }
    });
  }
  const settingRows = [{ key: 'autoJudge', value: false }];
  const tx = db.transaction(['media', 'sets', 'segments', 'attempts', 'settings'], 'readwrite');
  const stores = ['media', 'sets', 'segments', 'attempts', 'settings'].map(n => tx.objectStore(n));
  stores.forEach(store => store.clear());
  const putAll = (store, rows) => rows.map(row => new Promise((resolve, reject) => {
    const req = store.put(row);
    req.onsuccess = resolve; req.onerror = () => reject(req.error);
  }));
  await Promise.all([
    ...putAll(stores[0], mediaRows), ...putAll(stores[1], setRows),
    ...putAll(stores[2], segmentRows), ...putAll(stores[3], attemptRows),
    ...putAll(stores[4], settingRows),
  ]);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
  });
  const result = {
    version: db.version,
    stores: Array.from(db.objectStoreNames),
    counts: {
      media: mediaRows.length, sets: setRows.length,
      segments: segmentRows.length, attempts: attemptRows.length, settings: settingRows.length,
    },
    videoType: video.type,
  };
  db.close();
  return result;
})()`);

const e2eJson = {
  format: 'dictbee.sentences',
  version: 2,
  generator: {
    tool: 'dictbee-cli', toolVersion: '0.1.0', engine: 'faster-whisper',
    model: 'e2e-small', language: 'en', device: 'cpu', computeType: 'int8',
  },
  media: { fileName: 'e2e-import-main.mp4', durationMs: 286998, sizeBytes: 6906826 },
  options: {
    pauseSplitMs: 900, padStartMs: 150, maxWords: 30,
    maxSec: 20, minWords: 3, dropLowConf: true,
  },
  sentences: [
    { index: 0, startMs: 120, endMs: 1800, text: 'Open the lesson.', confidence: 0.94, source: 'asr' },
    { index: 1, startMs: 2200, endMs: 4300, text: 'Check every sentence.', confidence: 0.91, source: 'asr' },
    { index: 2, startMs: 5200, endMs: 7100, text: 'Then start dictation.', confidence: 0.95, source: 'asr' },
  ],
};
// 与 cli/tests/fingerprint_vectors.py、web/src/storage/fingerprint.test.ts 为同一组向量的三处镜像。
const K6_FP = 'sha256:d488f80b2cc3cb0300638d6213393f3104444301ae5f55ab875736fc3dbf0ffd';
const K6_WHOLE = 'sha256:bc4583b0cb75467fc784df7916ba7048af81e7114af7ba5ea8359eae4738cb5b';
const K6_SIZE = 5242924;
const K6_MS = 27307;

// ---------- boot and seed ----------
const startedAtMs = Date.now();
try {
  await nav('#/home', 1000);
  const seeded = await seedV2();
  await reloadNav('#/home', 1800);
  console.log(`seed: v${seeded.version} stores=${seeded.stores.join(',')} rows=${JSON.stringify(seeded.counts)} video=${seeded.videoType}`);

  // ---------- A 启动路由 ----------
  section('A 启动路由');
  T('A1 #view 壳容器存在', await query(`return !!document.getElementById('view')`));
  T('A2 首页 title = DictBee · 课程库', await evl('document.title') === 'DictBee · 课程库', await evl('document.title'));
  const routeChecks = [
    ['#/home', 'DictBee · 课程库'],
    ['#/import', 'DictBee · 新建课程'],
    ['#/sentences/e2e-media-pending', 'DictBee · 句单核对'],
    ['#/dictation/e2e-media-active', 'DictBee · 听写'],
    ['#/review/e2e-media-active', 'DictBee · 复盘'],
  ];
  for (const [hash, expected] of routeChecks) {
    await nav(hash, 900);
    const title = await evl('document.title');
    T(`A3 路由 ${hash} title = ${expected}`, title === expected, title);
  }
  await nav('#/e2e-not-a-route', 700);
  T('A4 未知路由回 #/home', await evl('location.hash') === '#/home', await evl('location.hash'));
  await nav('#/verdict/e2e-media-active/e2e-media-active:0', 700);
  T('A5 旧深链 #/verdict/:x/:y 回 #/home', await evl('location.hash') === '#/home', await evl('location.hash'));
  // A6 顶栏进度（听写页「已听 N / M」、句单核对页「第 n / N 句」同一组件）：MVP 残留规则
  // .bar-progress[role="progressbar"]{height:6px;overflow:hidden;…} 曾把 19–24px 的文字在 6px 盒子里水平切片。
  // 这里断：容器不裁切（overflow visible）、容器高度容得下文字、每个文字节点四边落在容器内（±1）、细规尺 2px 且填充 > 0。
  const barProgressProbe = () => query(`
    const bar = document.querySelector('.bar-progress[role="progressbar"]');
    if (!bar) return { exists: false };
    const cs = getComputedStyle(bar);
    const br = bar.getBoundingClientRect();
    const TOL = 1;
    const texts = [...bar.querySelectorAll('span:not(.track), b')].map(el => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(), text: el.textContent.trim(),
        top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
        inside: r.width > 0 && r.height > 0
          && r.left >= br.left - TOL && r.top >= br.top - TOL && r.right <= br.right + TOL && r.bottom <= br.bottom + TOL,
      };
    });
    const track = bar.querySelector('.track');
    const fill = bar.querySelector('.track i');
    const tr = track?.getBoundingClientRect();
    const fr = fill?.getBoundingClientRect();
    return {
      exists: true,
      label: bar.getAttribute('aria-label'),
      text: bar.textContent.replace(/\\s+/g, ' ').trim(),
      overflow: cs.overflow,
      height: br.height,
      rect: { top: br.top, left: br.left, right: br.right, bottom: br.bottom, width: br.width, height: br.height },
      texts,
      textsInside: texts.length >= 3 && texts.every(t => t.inside),
      track: tr ? { height: tr.height, width: tr.width } : null,
      fill: fr ? { width: fr.width, height: fr.height } : null,
    };
  `);
  const waitBarProgress = async () => {
    let last = null;
    for (let i = 0; i < 15; i++) {
      last = await barProgressProbe();
      if (last?.exists === true) return last;
      await sleep(200);
    }
    return last;
  };
  const barProgressOk = (layout, textRe) => layout?.exists === true && textRe.test(layout.text)
    && layout.overflow === 'visible' && layout.height >= 16
    && layout.textsInside === true
    && layout.track?.height >= 1.5 && layout.track.height <= 2.5 && layout.fill?.width > 0;
  await nav('#/dictation/e2e-media-active', 900);
  const barDictation = await waitBarProgress();
  await shot('A-bar-progress');
  await nav('#/sentences/e2e-media-long', 900);
  const barSentences = await waitBarProgress();
  await shot('A-bar-progress-sentences');
  T('A6 顶栏进度文字完整落在容器内（听写页 + 句单核对页）',
    barProgressOk(barDictation, /^已听\s*\d+\s*\/\s*\d+$/) && barProgressOk(barSentences, /^第\s*\d+\s*\/\s*\d+\s*句$/),
    JSON.stringify({ dictation: barDictation, sentences: barSentences }));
  await nav('#/home', 800);

  // ---------- B 种子 + 六态课程库 ----------
  section('B 种子 + 课程库');
  const storesNow = await idb(`
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('dictbee', 2); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const out = Array.from(db.objectStoreNames); db.close(); return out;
  `);
  T('B1 DB v2 五个 store 齐全', ['media', 'sets', 'segments', 'attempts', 'settings'].every(s => storesNow.includes(s)), storesNow.join(','));
  const firstSegment = (await readRows('segments')).find(r => r.id === 'e2e-media-active:0');
  T('B1 segments 行带 outcome 三态事实源', !!firstSegment && Object.hasOwn(firstSegment, 'outcome'), firstSegment && firstSegment.outcome);
  const cardInfo = await query(`
    return [...document.querySelectorAll('article.course')].map(c => ({
      id: c.dataset.mediaId, state: c.dataset.state,
      name: c.querySelector('h2')?.textContent ?? '',
    }));
  `);
  T('B2 课程卡带 data-media-id 与文件名', cardInfo?.length === 6 && cardInfo.every(c => c.id && c.name), JSON.stringify(cardInfo));
  const stateOf = id => cardInfo?.find(c => c.id === id)?.state;
  T('B3a waiting 态：仅 media 草稿', stateOf('e2e-media-waiting') === 'waiting', stateOf('e2e-media-waiting'));
  T('B3b pending 态：句单未确认', stateOf('e2e-media-pending') === 'pending', stateOf('e2e-media-pending'));
  T('B3c active 态：部分 outcome 非空', stateOf('e2e-media-active') === 'active', stateOf('e2e-media-active'));
  T('B3d done 态：全部 outcome 非空', stateOf('e2e-media-done') === 'done', stateOf('e2e-media-done'));
  const doneEntries = await query(`
    const card = document.querySelector('article.course[data-media-id="e2e-media-done"]');
    return [...card.querySelectorAll('a')].map(a => ({ href: a.getAttribute('href'), text: a.textContent.trim() }));
  `);
  T('B3d done 卡入口：复盘 / 重新听写 / 修改句单，无失败重练',
    doneEntries?.some(a => a.href === '#/review/e2e-media-done') === true
      && doneEntries?.some(a => a.href === '#/dictation/e2e-media-done?scope=all') === true
      && doneEntries?.some(a => a.href === '#/sentences/e2e-media-done') === true
      && !doneEntries?.some(a => a.href.includes('scope=failed')),
    JSON.stringify(doneEntries));
  await send('Fetch.enable', { patterns: [{ urlPattern: 'http://127.0.0.1:8765/api/jobs', requestStage: 'Response' }] });
  jobStub = [{ jobId: 'e2e-job', fileName: 'e2e-waiting-course.mp4', phase: 'transcribe', pct: 37 }];
  await reloadNav('#/home', 1600);
  T('B3e parsing 态：/api/jobs 桩转写中', await query(`return document.querySelector('article.course[data-media-id="e2e-media-waiting"]')?.dataset.state`) === 'parsing');
  T('B3f parsing chip 显示 37%', await query(`return document.querySelector('article.course[data-media-id="e2e-media-waiting"] .chip')?.textContent?.includes('37%')`));
  jobStub = [{ jobId: 'e2e-job', fileName: 'e2e-waiting-course.mp4', phase: 'error', pct: 37 }];
  await reloadNav('#/home', 1600);
  T('B3g failed 态：CLI job error 桩', await query(`return document.querySelector('article.course[data-media-id="e2e-media-waiting"]')?.dataset.state`) === 'failed');
  await send('Fetch.disable');
  jobStub = null;
  await reloadNav('#/home', 1600);
  const resume = await query(`
    const a = document.querySelector('.resume a');
    return { href: a?.getAttribute('href') ?? null, text: a?.textContent ?? '' };
  `);
  T('B4 续读带直达 active 第 4 句', resume?.href === '#/dictation/e2e-media-active' && /继续 · 第 4 句/.test(resume.text), JSON.stringify(resume));
  const maskBtn = await query(`
    const b = document.querySelector('article.course[data-media-id="e2e-media-active"] [data-act="mask"]');
    return { exists: !!b, mask: b?.dataset.mask ?? null };
  `);
  T('B5 素材卡遮挡入口存在且未设为 false', maskBtn?.exists === true && maskBtn.mask === 'false', JSON.stringify(maskBtn));
  await query(`document.querySelector('article.course[data-media-id="e2e-media-waiting"] [data-act="delete"]')?.click()`);
  await sleep(250);
  T('B6a 删除后卡片立即消失', !(await query(`return !!document.querySelector('article.course[data-media-id="e2e-media-waiting"]')`)));
  T('B6b 删除出现 .undo-toast', await query(`return !!document.querySelector('.undo-toast')`));
  await query(`document.querySelector('.undo-toast .undo-toast-btn')?.click()`);
  await sleep(350);
  T('B6c 5 秒内撤销后卡片恢复', await query(`return !!document.querySelector('article.course[data-media-id="e2e-media-waiting"]')`));
  await query(`document.querySelector('article.course[data-media-id="e2e-media-waiting"] [data-act="delete"]')?.click()`);
  await sleep(5400);
  await reloadNav('#/home', 1400);
  T('B6d 超时后刷新卡片不再恢复', !(await query(`return !!document.querySelector('article.course[data-media-id="e2e-media-waiting"]')`)));

  // ---------- C0 槽位零重排 ----------
  section('C0 槽位零重排');
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:3', 1800);
  const boot = await query(`
    const input = document.querySelector('.slot-input-field');
    const slots = [...document.querySelectorAll('.slots > .slot')];
    return { inputFocused: document.activeElement === input, slots: slots.length, cur: document.querySelector('.slot-cur')?.dataset.cur ?? null };
  `);
  T('C0-1 听写页进入并聚焦槽位输入', !!boot && boot.inputFocused && boot.slots === 5 && boot.cur === '0', JSON.stringify(boot));
  const fontSize = await query(`return parseFloat(getComputedStyle(document.querySelector('.slots > .slot')).fontSize)`);
  const expected3 = Number.isFinite(fontSize) ? Math.max(3 * 0.82 * fontSize, 1.1 * fontSize) + 8 : null;
  const actual0 = await rect('.slots > .slot:first-child');
  T('C0-2 当前槽宽 = calc(max(var(--n)*0.82em, 1.1em) + 8px)', !!actual0 && !!expected3 && Math.abs(actual0.width - expected3) <= 0.5,
    `actual=${actual0?.width?.toFixed(2)} expected=${expected3?.toFixed(2)} fs=${fontSize}`);
  const width1 = await query(`
    const slots = document.querySelector('.slots');
    if (!slots) return null;
    const s = document.createElement('span');
    s.className = 'slot slot--w';
    s.style.setProperty('--n', '1');
    slots.appendChild(s);
    const w = s.getBoundingClientRect().width;
    s.remove();
    return w;
  `);
  const expected1 = Number.isFinite(fontSize) ? 1.1 * fontSize + 8 : null;
  T('C0-2b --n:1 槽触 1.1em 地板：width = 1.1*fs + 8px（±0.5px）',
    !!width1 && !!expected1 && Math.abs(width1 - expected1) <= 0.5,
    `actual=${width1?.toFixed(2)} expected=${expected1?.toFixed(2)} fs=${fontSize}`);
  const curTw = await query(`
    const tw = document.querySelector('.slot-cur .tw');
    if (!tw) return null;
    const cs = getComputedStyle(tw);
    return { sl: tw.scrollLeft, sw: tw.scrollWidth, cw: tw.clientWidth, ox: cs.overflowX, ws: cs.whiteSpace };
  `);
  T('C0-3 .tw 无滚动条：overflow hidden + nowrap', !!curTw && curTw.ox === 'hidden' && curTw.ws === 'nowrap', JSON.stringify(curTw));
  await focusInput();
  const lefts = [];
  const widths = [];
  for (const ch of 'quicker') {
    await typeText(ch);
    await sleep(70);
    const r = await rect('.slots > .slot:first-child');
    if (r) { lefts.push(r.left); widths.push(r.width); }
  }
  const drift = lefts.length === 7 ? Math.max(...lefts) - Math.min(...lefts) : Number.POSITIVE_INFINITY;
  T('C0-4 7 字母进 3 字槽：首槽左缘漂移 ≤1px', drift <= 1, lefts.map(v => v.toFixed(2)).join(' → '));
  T('C0-5 逐字期间槽宽恒定', widths.length === 7 && Math.max(...widths) - Math.min(...widths) <= 0.5, widths.map(v => v.toFixed(2)).join(' → '));
  await shot('C0-slots');
  const typingTail = await query(`
    const tw = document.querySelector('.slot-cur .tw');
    if (!tw) return null;
    return { sl: tw.scrollLeft, sw: tw.scrollWidth, cw: tw.clientWidth, text: tw.textContent };
  `);
  T('C0-6 超宽内容已滚到尾部（scrollLeft + clientWidth ≈ scrollWidth）',
    !!typingTail && typingTail.sw > typingTail.cw && Math.abs(typingTail.sl + typingTail.cw - typingTail.sw) <= 1, JSON.stringify(typingTail));
  const probeWide = word => query(`
    const slots = document.querySelector('.slots');
    if (!slots) return null;
    const s = document.createElement('span');
    s.className = 'slot slot-cur';
    s.style.setProperty('--n', String(${JSON.stringify(word)}.length));
    s.innerHTML = '<span class="tw"><span class="typing">${word}</span><span class="caret"></span></span>';
    slots.appendChild(s);
    const tw = s.querySelector('.tw');
    tw.scrollLeft = tw.scrollWidth;
    const caret = s.querySelector('.caret').getBoundingClientRect();
    const box = tw.getBoundingClientRect();
    const out = { sl: tw.scrollLeft, sw: tw.scrollWidth, cw: tw.clientWidth, caretRight: caret.right, twRight: box.right };
    s.remove();
    return out;
  `);
  for (const word of ['mom', 'my', 'bomb']) {
    const p = await probeWide(word);
    T(`C0-7 宽字母短词 ${word} 不裁切`, !!p && p.sl === 0 && p.caretRight <= p.twRight + 0.5, JSON.stringify(p));
  }
  const beforeCommit = await Promise.all([
    rect('.slots > .slot:first-child'),
    query(`return document.querySelector('.slots').getBoundingClientRect().width`),
    query(`return document.querySelector('.slots > .slot').getBoundingClientRect().height`),
  ]);
  await SPACE();
  await sleep(350);
  const afterCommit = await Promise.all([
    rect('.slots > .slot:first-child'),
    query(`return document.querySelector('.slots').getBoundingClientRect().width`),
    query(`return document.querySelector('.slots > .slot').getBoundingClientRect().height`),
  ]);
  T('C0-8 交词前后首槽左缘静止', beforeCommit[0] && afterCommit[0] && Math.abs(beforeCommit[0].left - afterCommit[0].left) <= 1,
    `${beforeCommit[0]?.left?.toFixed(2)} → ${afterCommit[0]?.left?.toFixed(2)}`);
  T('C0-9 交词前后槽区宽 / 行高静止', Math.abs(beforeCommit[1] - afterCommit[1]) <= 1 && Math.abs(beforeCommit[2] - afterCommit[2]) <= 1,
    `${beforeCommit[1]?.toFixed(2)}/${beforeCommit[2]?.toFixed(2)} → ${afterCommit[1]?.toFixed(2)}/${afterCommit[2]?.toFixed(2)}`);
  await ENTER();
  await sleep(350);
  const checkedSlot = await query(`
    const slots = [...document.querySelectorAll('.slots > .slot')];
    return slots.map(s => ({ cls: s.className, width: s.getBoundingClientRect().width }));
  `);
  const checkWidthStable = checkedSlot?.[0]?.width !== undefined && Math.abs(checkedSlot[0].width - widths.at(-1)) <= 0.5;
  T('C0-10 检查态不改槽宽', checkWidthStable, JSON.stringify(checkedSlot));

  // ---------- C0-11 / A07：长句三档不裁切 + 页面不滚 ----------
  const viewports = [[1180, 820], [1440, 900], [1920, 1080]];
  for (const [width, height] of viewports) {
    await setViewport(width, height);
    await reloadNav('#/home', 1600);
    const homePageSize = await query(`
      return {
        sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
        iw: window.innerWidth, ih: window.innerHeight,
      };
    `);
    section('A07 三档无页面滚动');
    T(`A07-${width}×${height} home 无页面滚动`,
      homePageSize?.sw <= homePageSize?.iw && homePageSize?.sh <= homePageSize?.ih,
      JSON.stringify(homePageSize));

    await reloadNav('#/sentences/e2e-media-pending', 1800);
    const sentencePageSize = await query(`
      const bar = document.querySelector('.confirm-bar');
      const note = bar?.querySelector('.note');
      const btn = bar?.querySelector('[data-act="confirm"]');
      const de = document.documentElement;
      return {
        page: { sw: de.scrollWidth, sh: de.scrollHeight, cw: de.clientWidth, ch: de.clientHeight, iw: window.innerWidth, ih: window.innerHeight },
        confirm: {
          direction: bar ? getComputedStyle(bar).flexDirection : null,
          noteWidth: note?.getBoundingClientRect().width ?? 0,
          btnRight: btn?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY,
        },
      };
    `);
    await reloadNav('#/import', 1200);
    const importIdlePageSize = await query(`
      const de = document.documentElement;
      return { sw: de.scrollWidth, sh: de.scrollHeight, cw: de.clientWidth, ch: de.clientHeight, iw: window.innerWidth, ih: window.innerHeight };
    `);
    const confirmOk = width !== 1180 || (
      sentencePageSize?.confirm.direction === 'column'
      && sentencePageSize.confirm.noteWidth >= 200
      && sentencePageSize.confirm.btnRight <= sentencePageSize.page.iw
    );
    T(`A07-${width}×${height} sentences/import 无横向滚动`,
      sentencePageSize?.page.sw <= sentencePageSize?.page.iw
        && sentencePageSize?.page.sh >= sentencePageSize?.page.ch
        && importIdlePageSize?.sw <= importIdlePageSize?.iw
        && importIdlePageSize?.sh >= importIdlePageSize?.ch
        && confirmOk,
      JSON.stringify({ sentences: sentencePageSize, importIdle: importIdlePageSize }));

    await reloadNav('#/dictation/e2e-media-long', 0);
    const fakeMediaSamples = [];
    for (const delayMs of [500, 1500, 4000]) {
      await sleep(delayMs);
      fakeMediaSamples.push(await query(`
        const zone = document.querySelector('.video-zone');
        const note = document.querySelector('.video-note');
        const mediaError = document.querySelector('.media-error');
        const video = document.querySelector('.video-zone video');
        return {
          media: zone?.dataset.media ?? null,
          note: {
            text: note?.textContent ?? '',
            hidden: note?.hidden ?? null,
            display: note ? getComputedStyle(note).display : null,
          },
          mediaError: {
            text: mediaError?.textContent ?? '',
            hidden: mediaError?.hidden ?? null,
            display: mediaError ? getComputedStyle(mediaError).display : null,
          },
          video: {
            errorCode: video?.error ? video.error.code : null,
            currentSrc: video?.currentSrc?.slice(0, 40) ?? '',
            readyState: video?.readyState ?? null,
            networkState: video?.networkState ?? null,
          },
        };
      `));
    }
    console.log(`fakeVideo diagnostics ${width}×${height}: ${JSON.stringify(fakeMediaSamples)}`);
    const fakeMediaState = fakeMediaSamples.at(-1);
    T(`A07-${width}×${height} fakeVideo 视频区收起且无错误行`,
      fakeMediaState?.media === 'none'
        && fakeMediaState.note.hidden === false
        && fakeMediaState.note.display === 'block'
        && fakeMediaState.mediaError.hidden === true
        && fakeMediaState.mediaError.display === 'none',
      JSON.stringify(fakeMediaState));
    const dictPageSize = await query(`
      return {
        sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
        iw: window.innerWidth, ih: window.innerHeight,
      };
    `);
    T(`A07-${width}×${height} dictation 无页面滚动`,
      dictPageSize?.sw <= dictPageSize?.iw && dictPageSize?.sh <= dictPageSize?.ih,
      JSON.stringify(dictPageSize));

    section('C0 槽位零重排');
    const longMeasure = await query(`
      const host = document.querySelector('.slots-host');
      const slotsEl = document.querySelector('.slots');
      const slots = [...document.querySelectorAll('.slot')];
      if (!host || !slotsEl || slots.length === 0) return null;
      const hostRect0 = host.getBoundingClientRect();
      const slotsRect0 = slotsEl.getBoundingClientRect();
      const initial = slots.map(s => {
        const r = s.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, relTop: r.top - slotsRect0.top };
      });
      const tops = [...new Set(initial.map(x => Math.round(x.relTop)))];
      const visibility = [];
      for (const slot of slots) {
        const before = slot.getBoundingClientRect();
        host.scrollTop += before.top - host.getBoundingClientRect().top;
        const hr = host.getBoundingClientRect();
        const r = slot.getBoundingClientRect();
        visibility.push({
          left: r.left, right: r.right, top: r.top, bottom: r.bottom,
          hostLeft: hr.left, hostRight: hr.right, hostTop: hr.top, hostBottom: hr.bottom,
          visible: r.left >= hr.left - 1 && r.right <= hr.right + 1 && r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1,
        });
      }
      return {
        count: slots.length,
        host: {
          left: hostRect0.left, right: hostRect0.right, top: hostRect0.top, bottom: hostRect0.bottom,
          clientHeight: host.clientHeight, scrollHeight: host.scrollHeight, scrollTop: host.scrollTop,
        },
        slots: { scrollWidth: slotsEl.scrollWidth, clientWidth: slotsEl.clientWidth },
        tops,
        minLeft: Math.min(...initial.map(x => x.left)),
        maxRight: Math.max(...initial.map(x => x.right)),
        maxBottom: Math.max(...initial.map(x => x.bottom)),
        visibility,
      };
    `);
    T(`C0-11a ${width}×${height} 长句渲染 14 槽`, longMeasure?.count === 14, JSON.stringify({ count: longMeasure?.count }));
    T(`C0-11b ${width}×${height} 每个槽滚到后落在 .slots-host 可视区`,
      longMeasure?.visibility?.length === 14 && longMeasure.visibility.every(v => v.visible),
      JSON.stringify({
        host: longMeasure?.host,
        minLeft: longMeasure?.minLeft,
        maxRight: longMeasure?.maxRight,
        maxBottom: longMeasure?.maxBottom,
        invisible: longMeasure?.visibility?.filter(v => !v.visible).length ?? 14,
      }));
    T(`C0-11c ${width}×${height} .slots 无横向溢出`,
      !!longMeasure && longMeasure.slots.scrollWidth <= longMeasure.slots.clientWidth + 1,
      JSON.stringify(longMeasure?.slots));
    T(`C0-11d ${width}×${height} 长句至少两行`, longMeasure?.tops?.length >= 2, JSON.stringify(longMeasure?.tops));
  }
  await clearViewport();
  await setViewport(1180, 820);

  // ---------- C1 + D：整句键盘与内联判定 ----------
  section('C1 整句键盘');
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:3', 1800);
  const typingDom = await query(`
    return {
      thumb: !!document.querySelector('.thumb-zone'),
      state: document.querySelector('main.dict-page')?.dataset.state,
      typingBar: getComputedStyle(document.querySelector('.shortcuts--typing')).display,
      checkedBar: getComputedStyle(document.querySelector('.shortcuts--checked')).display,
    };
  `);
  T('C1-1 无 .thumb-zone / 拇指三钮', !typingDom?.thumb && !(await query(`return !!document.querySelector('[data-act="check"],[data-act="rewrite"],[data-act="next-seg"]')`)), JSON.stringify(typingDom));
  T('C1-2 打字态键位提示条可见', typingDom?.state === 'typing' && typingDom.typingBar !== 'none' && typingDom.checkedBar === 'none', JSON.stringify(typingDom));
  await shot('C1-typing');
  await focusInput();
  await typeText('The cat');
  await sleep(180);
  await ENTER();
  await sleep(350);
  const check1 = await query(`
    const banner = document.querySelector('[data-ref="result-banner"]');
    const missedAnswers = [...document.querySelectorAll('.slot-miss .ans')].map(node => node.textContent?.trim() ?? '');
    return {
      state: document.querySelector('main.dict-page')?.dataset.state,
      bannerHidden: banner?.hidden, bannerText: banner?.textContent?.replace(/\\s+/g, ' ').trim(),
      undoHidden: document.querySelector('[data-act="undo-judge"]')?.hidden,
      missedAnswers,
      typingBar: getComputedStyle(document.querySelector('.shortcuts--typing')).display,
      checkedBar: getComputedStyle(document.querySelector('.shortcuts--checked')).display,
    };
  `);
  T('C1-3 回车 = 判分，页面进入 checking', check1?.state === 'checking', JSON.stringify(check1));
  T('C1-4 检查态键位提示条切换', check1?.typingBar === 'none' && check1?.checkedBar !== 'none' && JSON.stringify(check1?.missedAnswers) === JSON.stringify(['brown', 'fox', 'jumps']), JSON.stringify(check1));
  await shot('D-miss-answer');
  await shot('C1-checking');
  const beforeUndoJudge = await query(`
    const banner = document.querySelector('[data-ref="result-banner"]');
    return { state: document.querySelector('main.dict-page')?.dataset.state, bannerHidden: banner?.hidden };
  `);
  await query(`document.querySelector('[data-act="undo-judge"]')?.click()`);
  await sleep(350);
  const undoClicked = await query(`
    return {
      state: document.querySelector('main.dict-page')?.dataset.state,
      value: document.querySelector('.slot-input-field')?.value,
      cur: document.querySelector('.slot-cur')?.dataset.cur,
      bannerHidden: document.querySelector('[data-ref="result-banner"]')?.hidden,
    };
  `);
  T('D1 撤销判定入口恢复判分前内容', undoClicked?.state === 'typing' && undoClicked.value === 'The cat' && undoClicked.cur === '0' && undoClicked.bannerHidden === true, JSON.stringify({ before: beforeUndoJudge, after: undoClicked }));
  await ENTER();
  await sleep(350);
  await BACKSPACE();
  await sleep(350);
  const restoreState = await query(`
    const cur = document.querySelector('.slot-cur');
    return {
      state: document.querySelector('main.dict-page')?.dataset.state,
      value: document.querySelector('.slot-input-field')?.value,
      cur: cur?.dataset.cur, typing: cur?.querySelector('.typing')?.textContent,
      bad: !!cur?.classList.contains('slot-bad'),
    };
  `);
  T('C1-5 检查态退格回打字态并定位首错词', restoreState?.state === 'typing' && restoreState.value === 'cat' && restoreState.cur === '1' && restoreState.typing === 'cat' && !!restoreState.bad, JSON.stringify(restoreState));
  await ENTER();
  await sleep(350);
  const undoVisible = await query(`return document.querySelector('[data-act="undo-judge"]')?.hidden === false`);
  await sleep(5300);
  const undoAfterFive = await query(`return document.querySelector('[data-act="undo-judge"]')?.hidden`);
  T('D2 撤销入口 5 秒后消失', undoVisible === true && undoAfterFive === true, `before=${undoVisible} after=${undoAfterFive}`);
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:3', 1800);
  await focusInput();
  await typeText('Time');
  await sleep(180);
  await SPACE();
  await sleep(300);
  await query(`document.querySelector('.slots > .slot[data-act="slot-rewrite"]')?.click()`);
  await sleep(300);
  const rewrite = await query(`
    const cur = document.querySelector('.slot-cur');
    return { cur: cur?.dataset.cur, value: document.querySelector('.slot-input-field')?.value, typing: cur?.querySelector('.typing')?.textContent };
  `);
  T('C1-7 点已填槽回改并同步 input.value', rewrite?.cur === '0' && rewrite.value === 'time' && rewrite.typing === 'time', JSON.stringify(rewrite));
  await typeText('Time');
  await sleep(150);
  await SPACE();
  await sleep(250);

  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:3', 1800);
  await focusInput();
  for (let i = 0; i < 12; i++) {
    if (await query(`return document.querySelector('.media-error')?.hidden === false`)) {
      await query(`document.querySelector('[data-act="dismiss-media-error"]')?.click()`);
      await sleep(250);
      await focusInput();
      break;
    }
    await sleep(120);
  }
  const stageRect = await rect('.video-stage');
  if (stageRect) {
    const cx = Math.round(stageRect.left + stageRect.width / 2);
    const cy = Math.round(stageRect.top + stageRect.height / 2);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    await sleep(350);
  }
  const afterStageClick = await query(`
    const active = document.activeElement;
    const input = document.querySelector('.slot-input-field');
    const root = document.querySelector('.slot-input');
    return {
      activeClass: active?.className ?? active?.tagName,
      stillInput: active === input || !!root?.contains(active),
      value: input?.value,
    };
  `);
  await typeText('x');
  await sleep(250);
  const afterStageType = await query(`
    const input = document.querySelector('.slot-input-field');
    return { value: input?.value, typing: document.querySelector('.slot-cur .typing')?.textContent };
  `);
  T('C1-9 点视频画面不夺焦，随后输入仍进缓冲',
    afterStageClick?.stillInput === true && afterStageType?.value === 'x' && afterStageType?.typing === 'x',
    JSON.stringify({ afterStageClick, afterStageType }));

  section('C1 整句键盘');
  await reloadNav('#/dictation/e2e-media-long/e2e-media-long:0', 1800);
  await focusInput();
  await typeText('The');
  await sleep(180);
  await ENTER();
  await sleep(350);
  const beforeSpaceNext = await query(`
    return {
      state: document.querySelector('main.dict-page')?.dataset.state,
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      bannerHidden: document.querySelector('[data-ref="result-banner"]')?.hidden,
    };
  `);
  await SPACE();
  await sleep(900);
  const afterSpaceNext = await query(`
    return {
      state: document.querySelector('main.dict-page')?.dataset.state,
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      bannerHidden: document.querySelector('[data-ref="result-banner"]')?.hidden,
    };
  `);
  T('C1-10 检查态空格 = 下一句',
    beforeSpaceNext?.state === 'checking' && afterSpaceNext?.segNo === '2' && afterSpaceNext?.bannerHidden === true,
    JSON.stringify({ before: beforeSpaceNext, after: afterSpaceNext }));

  await reloadNav('#/dictation/e2e-media-long/e2e-media-long:1', 1800);
  if (await query(`return document.querySelector('.media-error')?.hidden === false`)) {
    await query(`document.querySelector('[data-act="dismiss-media-error"]')?.click()`);
    await sleep(250);
  }
  await focusInput();
  await typeText('Time');
  await sleep(180);
  await SPACE();
  await sleep(300);
  await TAB();
  await sleep(120);
  const filledSlotFocus = await query(`
    return {
      slot: document.activeElement?.dataset?.slot ?? null,
      cls: document.activeElement?.className ?? document.activeElement?.tagName,
    };
  `);
  T('C1-11a Time + 空格后 Tab 聚焦已填槽',
    filledSlotFocus?.slot === '0' && /slot--filled/.test(filledSlotFocus.cls ?? ''),
    JSON.stringify(filledSlotFocus));
  await ENTER();
  await sleep(300);
  const filledSlotRewrite = await query(`
    return {
      cur: document.querySelector('.slot-cur')?.dataset.cur,
      value: document.querySelector('.slot-input-field')?.value,
      focused: document.activeElement?.className === 'slot-input-field',
    };
  `);
  T('C1-11b 已填槽 Enter 回改：cur=0 / value=time / 焦点回输入框',
    filledSlotRewrite?.cur === '0' && filledSlotRewrite.value === 'time' && filledSlotRewrite.focused === true,
    JSON.stringify(filledSlotRewrite));
  await reloadNav('#/dictation/e2e-media-long/e2e-media-long:1', 1800);
  if (await query(`return document.querySelector('.media-error')?.hidden === false`)) {
    await query(`document.querySelector('[data-act="dismiss-media-error"]')?.click()`);
    await sleep(250);
  }
  await focusInput();
  await typeText('Time');
  await sleep(180);
  await SPACE();
  await sleep(300);
  await SPACE();
  await sleep(300);
  await TAB();
  await sleep(120);
  const firstTabFocus = await query(`
    return {
      slot: document.activeElement?.dataset?.slot ?? null,
      cls: document.activeElement?.className ?? document.activeElement?.tagName,
    };
  `);
  T('C1-11c 空槽跳过后 Tab① 按视觉顺序落在已填槽',
    firstTabFocus?.slot === '0' && /slot--filled/.test(firstTabFocus.cls ?? ''),
    JSON.stringify(firstTabFocus));
  await TAB();
  await sleep(120);
  const skipSlotFocus = await query(`
    return {
      slot: document.activeElement?.dataset?.slot ?? null,
      cls: document.activeElement?.className ?? document.activeElement?.tagName,
    };
  `);
  T('C1-11d Tab② 聚焦跳过槽', skipSlotFocus?.slot === '1' && /slot--skip/.test(skipSlotFocus.cls ?? ''),
    JSON.stringify(skipSlotFocus));
  await ENTER();
  await sleep(300);
  const skipSlotRewrite = await query(`
    return {
      cur: document.querySelector('.slot-cur')?.dataset.cur,
      value: document.querySelector('.slot-input-field')?.value,
      focused: document.activeElement?.className === 'slot-input-field',
    };
  `);
  T('C1-11e 跳过槽 Enter 回改：cur=1 / 焦点回输入框',
    skipSlotRewrite?.cur === '1' && skipSlotRewrite.value === '' && skipSlotRewrite.focused === true,
    JSON.stringify(skipSlotRewrite));

  section('D 内联判定');
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:3', 1800);
  await focusInput();
  await typeText('The');
  await sleep(180);
  await SPACE();
  await sleep(250);
  await typeText('catt');
  await sleep(180);
  await SPACE();
  await sleep(250);
  await typeText('brown');
  await sleep(150);
  await SPACE();
  await sleep(250);
  await typeText('fox');
  await sleep(150);
  await SPACE();
  await sleep(250);
  await typeText('jumps');
  await sleep(150);
  await SPACE();
  await sleep(350);
  await ENTER();
  await sleep(350);
  const failedBanner = await query(`
    const banner = document.querySelector('[data-ref="result-banner"]');
    return { state: document.querySelector('main.dict-page')?.dataset.state, hidden: banner?.hidden, cls: banner?.className, text: banner?.textContent?.replace(/\\s+/g, ' ').trim(), undo: document.querySelector('[data-act="undo-judge"]')?.hidden };
  `);
  const attemptsBeforeNext = (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:3').length;
  const progBefore = await query(`
    const bar = document.querySelector('#bar-slot');
    return { done: bar?.querySelector('[data-ref="bar-done"]')?.textContent, width: document.querySelector('[data-ref="prog"]')?.style?.width };
  `);
  T('D3 判分不落库：检查态 attempts 行数不变', failedBanner?.state === 'checking' && attemptsBeforeNext === 0, `attempts=${attemptsBeforeNext} state=${JSON.stringify(failedBanner)}`);
  T('D4 判分前进度仍 3/5', progBefore?.done === '3' && progBefore?.width === '60%', JSON.stringify(progBefore));
  await ENTER();
  await sleep(900);
  const afterNext = await query(`
    return {
      hash: location.hash, segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      bannerHidden: document.querySelector('[data-ref="result-banner"]')?.hidden,
      done: document.querySelector('#bar-slot [data-ref="bar-done"]')?.textContent,
      width: document.querySelector('[data-ref="prog"]')?.style?.width,
    };
  `);
  T('C1-6 检查态回车 = 下一句，横幅清空', afterNext?.segNo === '5' && afterNext.bannerHidden === true, JSON.stringify(afterNext));
  T('D5 下一句落库后进度同步 4/5', afterNext?.done === '4' && afterNext?.width === '80%', JSON.stringify(afterNext));
  const seg3Rows = (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:3');
  const seg3 = (await readRows('segments')).find(r => r.id === 'e2e-media-active:3');
  T('D6 下一句后 attempts +1 且 outcome 更新', seg3Rows.length === 1 && seg3?.outcome === 'failed' && seg3Rows[0]?.outcome === 'failed', JSON.stringify({ rows: seg3Rows.length, outcome: seg3?.outcome }));
  await focusInput();
  await typeText('Time flies.');
  await sleep(180);
  await ENTER();
  await sleep(350);
  const passBanner = await query(`
    const banner = document.querySelector('[data-ref="result-banner"]');
    return { hidden: banner?.hidden, cls: banner?.className, text: banner?.textContent?.replace(/\\s+/g, ' ').trim(), undo: document.querySelector('[data-act="undo-judge"]')?.hidden };
  `);
  T('D7 听对横幅带对/错/漏计数', passBanner?.hidden === false && /听对/.test(passBanner.text) && /对 2/.test(passBanner.text) && /错 0/.test(passBanner.text) && /漏 0/.test(passBanner.text), JSON.stringify(passBanner));
  const attemptsSeg4Before = (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:4').length;
  T('D8 通过判分仍未落库', attemptsSeg4Before === 0, `attempts=${attemptsSeg4Before}`);
  await query(`document.querySelector('[data-act="undo-judge"]')?.click()`);
  await sleep(250);
  const passUndo = await query(`
    return { state: document.querySelector('main.dict-page')?.dataset.state, value: document.querySelector('.slot-input-field')?.value };
  `);
  T('D9 通过判定也可撤销回打字态', passUndo?.state === 'typing' && passUndo.value === 'Time flies.', JSON.stringify(passUndo));
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:4', 1800);
  await focusInput();
  await typeText('Time flies.');
  await sleep(180);
  await ENTER();
  await sleep(350);
  let passReady = await query(`
    return { state: document.querySelector('main.dict-page')?.dataset.state, focused: document.activeElement?.className, banner: !document.querySelector('[data-ref="result-banner"]')?.hidden };
  `);
  if (passReady?.state !== 'checking') {
    await focusInput();
    await ENTER();
    await sleep(350);
    passReady = await query(`
      return { state: document.querySelector('main.dict-page')?.dataset.state, focused: document.activeElement?.className, banner: !document.querySelector('[data-ref="result-banner"]')?.hidden };
    `);
  }
  T('D10a 通过判分进入检查态', passReady?.state === 'checking', JSON.stringify(passReady));
  await focusInput();
  await ENTER();
  await sleep(1200);
  const finalHash = await evl('location.hash');
  const seg4Rows = (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:4');
  const seg4 = (await readRows('segments')).find(r => r.id === 'e2e-media-active:4');
  T('D10 最后一句下一句后落库并转复盘', finalHash === '#/review/e2e-media-active' && seg4Rows.length === 1 && seg4?.outcome === 'first-pass', JSON.stringify({ hash: finalHash, rows: seg4Rows.length, outcome: seg4?.outcome }));

  // ---------- I′ 遮挡区两入口 ----------
  section('I′ 遮挡区');
  await reloadNav('#/dictation/e2e-media-active/e2e-media-active:0', 1800);
  const dictationVideoZone = await waitFor(
    () => query(`
      const zone = document.querySelector('.video-zone');
      return {
        mounted: !!zone,
        media: zone?.dataset.media ?? null,
        hasControls: !!document.querySelector('.player-controls'),
        hasMask: !!document.querySelector('.player-controls [data-control="mask"]'),
        errorText: document.querySelector('.media-error')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
        videoWidth: document.querySelector('.video-zone video')?.videoWidth ?? 0,
      };
    `),
    value => value?.mounted === true && value.videoWidth > 0, 5000,
  );
  T('I′-6a 听写页视频区控制条含遮挡入口', dictationVideoZone?.hasMask === true, JSON.stringify(dictationVideoZone));
  const dictationReplay = await query(`
    const btn = document.querySelector('.player-controls [data-control="replay"]');
    const r = btn?.getBoundingClientRect();
    return { exists: !!btn, left: Math.round(r?.left + r.width / 2), top: Math.round(r?.top + r.height / 2) };
  `);
  if (dictationReplay?.exists) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dictationReplay.left, y: dictationReplay.top, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dictationReplay.left, y: dictationReplay.top, button: 'left', clickCount: 1 });
    await sleep(200);
  }
  const dictationToggle = await query(`
    const btn = document.querySelector('.player-controls [data-control="toggle"]');
    const r = btn?.getBoundingClientRect();
    return { exists: !!btn, left: Math.round(r?.left + r.width / 2), top: Math.round(r?.top + r.height / 2) };
  `);
  for (let i = 0; i < 5; i++) {
    const playing = await query(`return document.querySelector('.video-zone video')?.paused === false`);
    if (playing) break;
    if (dictationToggle?.exists) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dictationToggle.left, y: dictationToggle.top, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dictationToggle.left, y: dictationToggle.top, button: 'left', clickCount: 1 });
    }
    await sleep(250);
  }
  const dictationBeforePlayback = await queryAsync(`
    const video = document.querySelector('.video-zone video');
    return { paused: video?.paused ?? null, currentSrc: video?.currentSrc ?? '', currentTime: video?.currentTime ?? 0 };
  `);
  const i6Segment = (await readRows('segments')).find(r => r.id === 'e2e-media-active:0');
  await query(`document.querySelector('.player-controls [data-control="mask"]')?.click()`);
  await sleep(600);
  const dictationMask = await queryAsync(`
    const btn = document.querySelector('[data-control="mask"]');
    btn?.click();
    await new Promise(r => setTimeout(r, 700));
    const dialog = document.querySelector('.mask-dialog[role="dialog"]');
    return { btn: !!btn, dialog: !!dialog, bodyHas: !!document.body.querySelector('.mask-dialog'), role: dialog?.getAttribute('role') };
  `);
  T('I′-6b 听写控制条打开遮挡弹窗', dictationMask?.dialog === true, JSON.stringify(dictationMask));
  const maskPlaybackExists = await query(`return !!document.querySelector('.mask-dialog .mask-playback')`);
  T('I′-6c 遮挡弹窗有播放行', maskPlaybackExists === true, String(maskPlaybackExists));
  const maskPlaybackControls = await query(`
    const video = document.querySelector('.mask-dialog video');
    const range = document.querySelector('.mask-dialog [data-mp="seek"]');
    const toggle = document.querySelector('.mask-dialog [data-mp="toggle"]');
    const r = toggle?.getBoundingClientRect();
    if (range && !range.disabled) {
      range.value = '200';
      range.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return {
      seekDisabled: range?.disabled ?? null,
      toggle: { exists: !!toggle, left: Math.round(r?.left + r.width / 2), top: Math.round(r?.top + r.height / 2) },
      video: { paused: video?.paused ?? null, currentTime: video?.currentTime ?? 0 },
    };
  `);
  await sleep(180);
  const maskPlaybackStart = await query(`
    const video = document.querySelector('.mask-dialog video');
    return { paused: video?.paused ?? null, currentTime: video?.currentTime ?? 0 };
  `);
  if (maskPlaybackControls?.toggle.exists) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: maskPlaybackControls.toggle.left, y: maskPlaybackControls.toggle.top, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: maskPlaybackControls.toggle.left, y: maskPlaybackControls.toggle.top, button: 'left', clickCount: 1 });
  }
  let maskPlaying = null;
  for (let i = 0; i < 20; i++) {
    await sleep(40);
    maskPlaying = await query(`
      const video = document.querySelector('.mask-dialog video');
      return { paused: video?.paused ?? null, currentTime: video?.currentTime ?? 0 };
    `);
    if (maskPlaying?.paused === false && maskPlaying.currentTime >= 0.35 && maskPlaying.currentTime <= 0.55) break;
  }
  const maskPlayingLater = maskPlaying;
  T('I′-6d 弹窗播放且 currentTime 前进',
    maskPlaying?.paused === false && maskPlayingLater?.paused === false
      && maskPlayingLater.currentTime > maskPlaybackStart.currentTime,
    JSON.stringify({ seek: maskPlaybackControls, start: maskPlaybackStart, playing: maskPlayingLater }));
  if (maskPlaybackControls?.toggle.exists) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: maskPlaybackControls.toggle.left, y: maskPlaybackControls.toggle.top, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: maskPlaybackControls.toggle.left, y: maskPlaybackControls.toggle.top, button: 'left', clickCount: 1 });
  }
  await sleep(250);
  const maskPaused = await query(`return document.querySelector('.mask-dialog video')?.paused`);
  T('I′-6e 弹窗再点 toggle 暂停', maskPaused === true, String(maskPaused));
  await shot('I-prime-mask-dictation');
  const maskCancel = await query(`
    const btn = document.querySelector('.mask-dialog [data-mask="cancel"]');
    const r = btn?.getBoundingClientRect();
    return { exists: !!btn, left: Math.round(r?.left + r.width / 2), top: Math.round(r?.top + r.height / 2) };
  `);
  const i6ClosedAt = Date.now();
  if (maskCancel?.exists) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: maskCancel.left, y: maskCancel.top, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: maskCancel.left, y: maskCancel.top, button: 'left', clickCount: 1 });
  }
  const dictationAfterPlayback = await query(`
    const video = document.querySelector('.video-zone video');
    const mediaError = document.querySelector('.media-error');
    return {
      paused: video?.paused ?? null,
      currentTime: video?.currentTime ?? 0,
      mediaErrorText: mediaError?.textContent ?? '',
    };
  `);
  const i6ClosedAfterMs = Date.now() - i6ClosedAt;
  const i6Diagnostics = {
    before: dictationBeforePlayback,
    playbackStart: maskPlaybackStart,
    playingBeforePause: maskPlayingLater,
    pausedInDialog: maskPaused,
    closed: { ...dictationAfterPlayback, closedAfterMs: i6ClosedAfterMs },
    segment: { id: i6Segment?.id, startMs: i6Segment?.startMs, endMs: i6Segment?.endMs },
  };
  console.log(`I′-6f diagnostics: ${JSON.stringify(i6Diagnostics)}`);
  T('I′-6f 取消后听写页播放状态恢复',
    dictationAfterPlayback?.paused === false
      && (await query(`return document.querySelector('.video-zone video')?.currentSrc`)) === dictationBeforePlayback.currentSrc
      && dictationAfterPlayback.currentTime >= dictationBeforePlayback.currentTime,
    JSON.stringify(i6Diagnostics));
  await nav('#/home', 1200);

  // I′-8 课程卡入口：真实鼠标点「设置遮挡区」。课程卡的 <video.card-video> 平时是隐形数据节点
  // （opacity:0 / position:absolute / 1×1），被搬进 .mask-dialog-stage 后类名保留；舞台规则必须完整接管
  // （position:absolute; inset:0; opacity:1），否则弹窗舞台空白、视频在透明播放。
  const i8CardVideoBefore = await query(`
    const v = document.querySelector('article.course[data-media-id="e2e-media-active"] video.card-video');
    return {
      exists: !!v,
      readyState: v?.readyState ?? null,
      networkState: v?.networkState ?? null,
      videoWidth: v?.videoWidth ?? 0,
      opacity: v ? getComputedStyle(v).opacity : null,
      position: v ? getComputedStyle(v).position : null,
    };
  `);
  console.log(`I′-8 card video before open: ${JSON.stringify(i8CardVideoBefore)}`);
  await waitFor(
    () => query(`return !!document.querySelector('[data-act="mask"][data-media-id="e2e-media-active"]')`),
    value => value === true, 5000,
  );
  await realClick('[data-act="mask"][data-media-id="e2e-media-active"]');
  await sleep(700);
  const i8StageVideo = await queryAsync(`
    const stage = document.querySelector('.mask-dialog-stage');
    const v = stage?.querySelector('video') ?? null;
    if (!v) return { exists: false, stageExists: !!stage };
    // 课程卡 video 是 preload="metadata"，搬入舞台时可能还没 loadedmetadata：事件驱动等待，5 s 兜底
    let waitResult = 'ready';
    if (v.readyState < 1) {
      waitResult = await Promise.race([
        new Promise(resolve => {
          v.addEventListener('loadedmetadata', () => resolve('loadedmetadata'), { once: true });
          v.addEventListener('error', () => resolve('error'), { once: true });
        }),
        new Promise(resolve => setTimeout(() => resolve('timeout'), 5000)),
      ]);
    }
    const cs = getComputedStyle(v);
    const sr = stage.getBoundingClientRect();
    const vr = v.getBoundingClientRect();
    const editor = document.querySelector('.mask-dialog .mask-editor');
    const er = editor?.getBoundingClientRect();
    const TOL = 1;
    return {
      exists: true,
      waitResult,
      readyState: v.readyState,
      networkState: v.networkState,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      errorCode: v.error?.code ?? null,
      currentSrc: (v.currentSrc ?? '').slice(0, 40),
      cls: v.className,
      mediaId: v.dataset.mediaId ?? null,
      opacity: cs.opacity,
      position: cs.position,
      pointerEvents: cs.pointerEvents,
      stageRect: { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom, width: sr.width, height: sr.height },
      videoRect: { left: vr.left, top: vr.top, right: vr.right, bottom: vr.bottom, width: vr.width, height: vr.height },
      insideStage: vr.width > 0 && vr.height > 0
        && vr.left >= sr.left - TOL && vr.top >= sr.top - TOL
        && vr.right <= sr.right + TOL && vr.bottom <= sr.bottom + TOL,
      editor: { exists: !!editor, hidden: editor?.hidden ?? null, width: er?.width ?? 0, height: er?.height ?? 0 },
    };
  `);
  await shot('I-prime-mask-card');
  const i8CancelBtn = await query(`return !!document.querySelector('.mask-dialog [data-mask="cancel"]')`);
  if (i8CancelBtn) await realClick('.mask-dialog [data-mask="cancel"]');
  await sleep(500);
  const i8Closed = await query(`
    const layer = document.querySelector('.layer.mask-dialog');
    const card = document.querySelector('article.course[data-media-id="e2e-media-active"]');
    const restored = card?.querySelector('video.card-video') ?? null;
    return {
      dialogGone: !document.querySelector('.mask-dialog[role="dialog"]'),
      layerHidden: !layer || layer.hidden === true,
      card: !!card,
      restoredVideo: !!restored,
      restoredOpacity: restored ? getComputedStyle(restored).opacity : null,
    };
  `);
  T('I′-8 课程卡入口打开遮挡弹窗：舞台视频可见',
    i8StageVideo?.exists === true && i8StageVideo.mediaId === 'e2e-media-active'
      && i8StageVideo.cls?.includes('card-video') === true
      && i8StageVideo.opacity === '1' && i8StageVideo.position === 'absolute'
      && i8StageVideo.videoWidth > 0 && i8StageVideo.insideStage === true
      && i8StageVideo.editor?.exists === true && i8StageVideo.editor.hidden === false
      && i8StageVideo.editor.width > 0 && i8StageVideo.editor.height > 0
      && i8CancelBtn === true
      && i8Closed?.dialogGone === true && i8Closed.layerHidden === true
      && i8Closed.card === true && i8Closed.restoredVideo === true,
    JSON.stringify({ before: i8CardVideoBefore, open: i8StageVideo, closed: i8Closed }));

  const cardMask = await queryAsync(`
    const btn = document.querySelector('article.course[data-media-id="e2e-media-active"] [data-act="mask"]');
    btn?.click();
    await new Promise(r => setTimeout(r, 900));
    const dialog = document.querySelector('.mask-dialog[role="dialog"]');
    return { btn: !!btn, dialog: !!dialog, role: dialog?.getAttribute('role'), editor: !!document.querySelector('.mask-dialog .mask-editor') };
  `);
  const editorReady = await query(`
    const editor = document.querySelector('.mask-dialog .mask-editor');
    const save = document.querySelector('.mask-dialog [data-mask="save"]');
    const video = document.querySelector('.mask-dialog video');
    return { ready: !!editor, saveDisabled: save?.disabled, vw: video?.videoWidth ?? 0 };
  `);
  // 操作栏已在画面区外；无 data-tab 的纸页弹窗不再渲染左上角书签伪元素。
  const footBar = await query(`
    const stage = document.querySelector('.mask-dialog-stage');
    const save = document.querySelector('.mask-dialog [data-mask="save"]');
    const card = document.querySelector('.paper-dialog.mask-dialog-card');
    if (!stage || !save || !card) return { ready: false };
    const sr = stage.getBoundingClientRect();
    const br = save.getBoundingClientRect();
    return { ready: true, saveBelowStage: br.top >= sr.bottom, bookmark: getComputedStyle(card, '::before').content };
  `);
  await shot('I-prime-foot-bar');
  T('I′-2 素材卡入口打开同一弹窗且编辑器就绪', cardMask?.dialog === true && editorReady?.ready === true && editorReady.saveDisabled === false && editorReady.vw > 0
    && footBar?.ready === true && footBar.saveBelowStage === true
    && (footBar.bookmark === 'none' || footBar.bookmark === 'normal'), JSON.stringify({ cardMask, editorReady, footBar }));
  const maskSeekState = await query(`
    const video = document.querySelector('.mask-dialog video');
    const seek = document.querySelector('.mask-dialog [data-mp="seek"]');
    return {
      duration: video?.duration ?? null,
      currentTime: video?.currentTime ?? 0,
      seekDisabled: seek?.disabled ?? null,
    };
  `);
  const finiteDuration = Number.isFinite(maskSeekState?.duration) && maskSeekState.duration > 0;
  T('I′-7 课程卡入口定位素材中点或禁用拖动',
    finiteDuration
      ? Math.abs(maskSeekState.currentTime - maskSeekState.duration / 2) <= 0.1
      : maskSeekState.seekDisabled === true,
    JSON.stringify(maskSeekState));
  if (editorReady?.ready && editorReady.saveDisabled === false) {
    const stageRect = await rect('.mask-dialog .mask-editor');
    const cx = Math.round(stageRect.left + stageRect.width / 2);
    const cy = Math.round(stageRect.top + stageRect.height / 2);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    await sleep(200);
    await query(`document.querySelector('.mask-dialog [data-mask="save"]')?.click()`);
    await sleep(900);
    T('I′-3 保存后 media.maskRect 落库', await query(`return !!document.querySelector('.undo-toast')`) && ((await readRows('media')).find(r => r.id === 'e2e-media-active')?.maskRect ?? null) !== null);
    await reloadNav('#/dictation/e2e-media-active/e2e-media-active:0', 1800);
    T('I′-4 听写页遮挡层出现', await query(`return document.querySelector('.mask-region')?.style?.display`) === 'block', await query(`return document.querySelector('.mask-region')?.style?.display`));
    // I′-4b 遮挡层 = 深色毛玻璃：背景用 --mask-tint（浅色主题 rgba(18,15,11,0.74)，解析 alpha ≥ 0.73 容差；
    // RGB 任一通道 ≤ 80 保证是深色底），backdrop-filter 为 blur(Npx)，且盒子真实渲染（rect > 0）。
    // 「含 -webkit- 前缀」：Chromium 把 -webkit-backdrop-filter 当别名，computed / CSSOM 都不暴露（实测 Chrome/148：null / ''），
    // 只能核对实际下发到页面的 CSS 源文本（vite dev 注入的 <style>，<link> 则抓取）里 .mask-region 块是否声明了前缀 blur。
    const maskFrosted = await queryAsync(`
      const el = document.querySelector('.mask-region');
      if (!el) return { exists: false };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const m = cs.backgroundColor.match(/rgba?\\(([^)]+)\\)/);
      const parts = m ? m[1].split(',').map(s => s.trim()) : [];
      const rgb = parts.slice(0, 3).map(Number);
      const alpha = parts.length >= 4 ? Number(parts[3]) : 1;
      let cssSource = [...document.querySelectorAll('style')].map(s => s.textContent ?? '').join('\\n');
      for (const link of document.querySelectorAll('link[rel="stylesheet"][href]')) {
        try { cssSource += '\\n' + await (await fetch(link.href)).text(); } catch { /* 取不到的样式表跳过 */ }
      }
      const blocks = cssSource.match(/\\.mask-region\\s*\\{[^}]*\\}/g) ?? [];
      return {
        exists: true,
        display: cs.display,
        rect: { top: r.top, left: r.left, width: r.width, height: r.height },
        backgroundColor: cs.backgroundColor,
        rgb,
        alpha,
        backdropFilter: cs.backdropFilter,
        webkitBackdropFilterCamel: cs.webkitBackdropFilter ?? null,
        maskRegionBlocks: blocks.length,
        webkitBackdropAuthored: blocks.some(b => /-webkit-backdrop-filter\\s*:\\s*blur\\(/.test(b)),
        supportsBackdropFilter: CSS.supports('backdrop-filter', 'blur(1px)'),
      };
    `);
    await shot('I-prime-mask-frosted');
    T('I′-4b 遮挡层为深色毛玻璃',
      maskFrosted?.exists === true && maskFrosted.display !== 'none'
        && maskFrosted.rect.width > 0 && maskFrosted.rect.height > 0
        && /blur\(\d+px\)/.test(maskFrosted.backdropFilter ?? '')
        && maskFrosted.webkitBackdropAuthored === true
        && maskFrosted.alpha >= 0.73
        && maskFrosted.rgb.length === 3 && maskFrosted.rgb.every(Number.isFinite) && Math.max(...maskFrosted.rgb) <= 80,
      JSON.stringify(maskFrosted));

    // I′-9 已有遮挡区时，空白点击语义是“搬过去”，不是丢框重画。
    await query(`document.querySelector('[data-control="mask"]')?.click()`);
    await sleep(700);
    const blankMoveBefore = await queryAsync(`
      const editor = document.querySelector('.mask-dialog .mask-editor');
      const rect = document.querySelector('.mask-dialog .mask-editor-rect');
      if (!editor || !rect) return { ready: false };
      const er = editor.getBoundingClientRect();
      const rr = rect.getBoundingClientRect();
      const point = { x: Math.round(er.left + er.width / 2), y: Math.round(er.top + er.height * 0.2) };
      return {
        ready: true,
        point,
        before: {
          left: rr.left, top: rr.top, width: rr.width, height: rr.height,
          centerX: rr.left + rr.width / 2,
          centerY: rr.top + rr.height / 2,
          cursor: getComputedStyle(rect).cursor,
        },
      };
    `);
    if (blankMoveBefore?.ready) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: blankMoveBefore.point.x, y: blankMoveBefore.point.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: blankMoveBefore.point.x, y: blankMoveBefore.point.y, button: 'left', clickCount: 1 });
      await sleep(250);
    }
    const blankMoveAfter = await query(`
      const rect = document.querySelector('.mask-dialog .mask-editor-rect');
      if (!rect) return { exists: false };
      const r = rect.getBoundingClientRect();
      return {
        exists: true,
        left: r.left, top: r.top, width: r.width, height: r.height,
        centerX: r.left + r.width / 2,
        centerY: r.top + r.height / 2,
        cursor: getComputedStyle(rect).cursor,
      };
    `);
    await shot('I-prime-blank-move');
    T('I′-9 已有遮挡区点空白移动且光标为 move',
      blankMoveBefore?.ready === true && blankMoveAfter?.exists === true
        && Math.abs(blankMoveAfter.centerX - blankMoveBefore.point.x) <= 2
        && Math.abs(blankMoveAfter.centerY - blankMoveBefore.point.y) <= 2
        && Math.abs(blankMoveAfter.width - blankMoveBefore.before.width) <= 1
        && Math.abs(blankMoveAfter.height - blankMoveBefore.before.height) <= 1
        && blankMoveBefore.before.cursor === 'move' && blankMoveAfter.cursor === 'move',
      JSON.stringify({ before: blankMoveBefore, after: blankMoveAfter }));
    await realClick('.mask-dialog [data-mask="cancel"]');
    await sleep(500);

    await query(`document.querySelector('[data-control="mask"]')?.click()`);
    await sleep(600);
    await query(`document.querySelector('.mask-dialog [data-mask="clear"]')?.click()`);
    await sleep(900);
    T('I′-5 清除后不再遮挡', ((await readRows('media')).find(r => r.id === 'e2e-media-active')?.maskRect ?? null) === null && await query(`return document.querySelector('.mask-region')?.style?.display`) === 'none');
  }

  if (process.env.E2E_STOP_GROUP === currentGroup) {
    const partialPassed = results.filter(r => r.ok).length;
    const partialFailed = results.filter(r => !r.ok);
    const partialGroups = [...groupCounts.entries()].map(([group, count]) => `${group}:${count}`).join(' ');
    console.log(`\nE2E partial stop after ${currentGroup}`);
    console.log(`Ran ${results.length} cases · ${partialPassed} passed · ${partialFailed.length} failed · groups ${partialGroups} · ${((Date.now() - startedAtMs) / 1000).toFixed(1)}s`);
    if (partialFailed.length) {
      console.log('\nPartial failed cases:');
      partialFailed.forEach(r => console.log(`❌ [${r.group}] ${r.name}\n   detail: ${r.detail}`));
    }
    throw new Error('E2E_STOP_GROUP');
  }

  // ---------- E 复盘 ----------
  section('E 复盘');
  await reloadNav('#/review/e2e-media-active', 1800);
  const review0 = await query(`
    return {
      pass: document.querySelector('.t-pass')?.style?.width,
      failed: document.querySelector('.t-failed')?.style?.width,
      tiers: [...document.querySelectorAll('.tier')].map(x => x.textContent.replace(/\\s+/g, ' ').trim()),
      detail: document.querySelector('.distribution-detail')?.textContent?.replace(/\\s+/g, ' ').trim(),
      title: document.querySelector('.score-head h2')?.textContent,
      wordRows: [...document.querySelectorAll('.word-row')].map(a => ({ word: a.querySelector('.word')?.textContent, href: a.getAttribute('href'), segId: a.dataset.segId })),
      retryRows: [...document.querySelectorAll('.retry-row')].map(r => ({ segId: r.querySelector('input')?.dataset.segId, checked: r.querySelector('input')?.checked })),
      selected: document.querySelector('[data-ref="dictate-selected"]')?.textContent?.replace(/\\s+/g, ' ').trim(),
      dictateDisabled: document.querySelector('[data-ref="dictate-selected"]')?.disabled ?? null,
    };
  `);
  T('E1 两态堆叠条占比正确', review0?.pass === '60%' && review0?.failed === '40%', JSON.stringify(review0));
  T('E2 两态计数与次级听对来源', review0?.title === '课程复盘'
    && /听对.*3/.test(review0?.tiers?.join(' ') ?? '')
    && /没听对.*2/.test(review0?.tiers?.join(' ') ?? '')
    && review0?.detail === '直接听对 2 · 改后听对 1', JSON.stringify(review0));
  const quickRow = review0?.wordRows?.find(r => r.word === 'quick');
  T('E3 错词整行跳回出处句', quickRow?.href === '#/dictation/e2e-media-active/e2e-media-active%3A3' && quickRow.segId === 'e2e-media-active:3', JSON.stringify(quickRow));
  T('E4 听写选中候选只含 failed 且默认全选',
    review0?.retryRows?.length === 2
      && review0.retryRows.map(r => r.segId).join(',') === 'e2e-media-active:2,e2e-media-active:3'
      && review0.retryRows.every(r => r.checked)
      && review0.selected === '听写选中（2）', JSON.stringify(review0?.retryRows));
  await shot('E-review');
  const attemptsBeforeSelect = (await readRows('attempts')).length;
  const dictateClicked = await query(`
    const button = document.querySelector('[data-act="dictate-selected"]');
    button?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = button?.getBoundingClientRect();
    return { exists: !!button, disabled: button?.disabled ?? null, text: button?.textContent.replace(/\\s+/g, ' ').trim() ?? null, left: Math.round(r?.left + r.width / 2), top: Math.round(r?.top + r.height / 2) };
  `);
  if (dictateClicked?.exists) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dictateClicked.left, y: dictateClicked.top, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dictateClicked.left, y: dictateClicked.top, button: 'left', clickCount: 1 });
  }
  await sleep(1100);
  const selectHash = decodeURIComponent(await evl('location.hash'));
  const attemptsAfterSelect = (await readRows('attempts')).length;
  T('E5 听写选中跳转带 ids 且不写库',
    selectHash.includes('#/dictation/e2e-media-active?ids=') && selectHash.includes('e2e-media-active:2')
      && selectHash.includes('e2e-media-active:3') && attemptsAfterSelect === attemptsBeforeSelect,
    JSON.stringify({ clicked: dictateClicked, hash: selectHash, attempts: [attemptsBeforeSelect, attemptsAfterSelect] }));
  await nav('#/home', 1200);

  // ---------- J 听写范围与游标 ----------
  section('J 范围与游标');
  await reloadNav('#/dictation/e2e-media-scope?scope=failed', 1800);
  await focusInput();
  await typeText('Deep bleu oceans cover earth');
  await sleep(200);
  await ENTER();
  await sleep(350);
  const j1First = await query(`
    return {
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      chip: document.querySelector('[data-ref="scope-chip"]')?.textContent,
    };
  `);
  T('J1a failed 范围第一句 chip 1/2', j1First?.segNo === '1' && j1First.chip === '只听写没听对的 · 1/2', JSON.stringify(j1First));
  await ENTER();
  await sleep(900);
  await focusInput();
  await typeText('Student voyces echo loudly');
  await sleep(200);
  await ENTER();
  await sleep(350);
  const j1Second = await query(`
    return {
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      chip: document.querySelector('[data-ref="scope-chip"]')?.textContent,
    };
  `);
  T('J1b failed 范围第二句 chip 2/2', j1Second?.segNo === '2' && j1Second.chip === '只听写没听对的 · 2/2', JSON.stringify(j1Second));
  await ENTER();
  await sleep(1200);
  T('J1c failed 范围走完转复盘', await evl('location.hash') === '#/review/e2e-media-scope', await evl('location.hash'));

  await reloadNav('#/dictation/e2e-media-scope?scope=all', 1800);
  await focusInput();
  await typeText('Deep bleu oceans cover earth.');
  await sleep(200);
  await ENTER();
  await sleep(350);
  await ENTER();
  await sleep(900);
  await focusInput();
  await typeText('Student voyces echo loudly.');
  await sleep(200);
  await ENTER();
  await sleep(350);
  await ENTER();
  await sleep(900);
  const j2Third = await query(`
    return {
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      chip: document.querySelector('[data-ref="scope-chip"]')?.textContent,
    };
  `);
  T('J2a all 范围推进到第 3 句', j2Third?.segNo === '3' && j2Third.chip === '重新听写 · 3/5', JSON.stringify(j2Third));
  await nav('#/home', 1200);
  const j2Resume = await query(`
    const a = document.querySelector('.resume a');
    return { href: a?.getAttribute('href'), text: a?.textContent.replace(/\\s+/g, ' ').trim() };
  `);
  T('J2b 续读带带 all 范围游标', j2Resume?.href === '#/dictation/e2e-media-scope?scope=all' && /继续 · 第 3 句/.test(j2Resume.text), JSON.stringify(j2Resume));
  await query(`document.querySelector('.resume a')?.click()`);
  await sleep(1200);
  const j2Resumed = await query(`
    return {
      hash: decodeURIComponent(location.hash),
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      chip: document.querySelector('[data-ref="scope-chip"]')?.textContent,
    };
  `);
  T('J2c all 范围续到第 3 句', j2Resumed?.hash.includes('?scope=all') && j2Resumed.segNo === '3' && j2Resumed.chip === '重新听写 · 3/5', JSON.stringify(j2Resumed));

  await reloadNav('#/dictation/e2e-media-scope/e2e-media-scope:3', 1800);
  const j3Deep = await query(`return document.querySelector('[data-ref="seg-no"]')?.textContent`);
  T('J3a 第 4 句深链优先', j3Deep === '4', j3Deep);
  await sleep(350);
  await nav('#/home', 900);
  await nav('#/dictation/e2e-media-scope', 1200);
  const j3Resumed = await query(`return document.querySelector('[data-ref="seg-no"]')?.textContent`);
  T('J3b 不带 segId 从游标第 4 句续听', j3Resumed === '4', j3Resumed);

  await reloadNav('#/review/e2e-media-scope', 1800);
  const j4Rows = await query(`
    return [...document.querySelectorAll('.retry-row input')].map(r => r.dataset.segId);
  `);
  const j4AttemptsBefore = (await readRows('attempts')).length;
  await query(`document.querySelector('[data-ref="dictate-selected"]')?.click()`);
  await sleep(1100);
  const j4State = await query(`
    return {
      hash: decodeURIComponent(location.hash),
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent,
      chip: document.querySelector('[data-ref="scope-chip"]')?.textContent,
    };
  `);
  const j4AttemptsAfter = (await readRows('attempts')).length;
  T('J4 听写选中候选按句序进入且 IDB 不变',
    j4Rows?.join(',') === 'e2e-media-scope:0,e2e-media-scope:1'
      && j4State.hash.includes('?ids=e2e-media-scope:0,e2e-media-scope:1')
      && j4State.segNo === '1' && j4State.chip === '听写选中 · 1/2'
      && j4AttemptsAfter === j4AttemptsBefore,
    JSON.stringify({ rows: j4Rows, state: j4State, attempts: [j4AttemptsBefore, j4AttemptsAfter] }));

  // ---------- G 设置 ----------
  section('G 设置');
  await query(`document.getElementById('settings-btn')?.click()`);
  await sleep(500);
  const settingsDom = await query(`
    const panel = document.querySelector('.settings-panel');
    return {
      open: !!panel, role: panel?.getAttribute('role'), activeIn: panel?.contains(document.activeElement),
      loop: [...panel.querySelectorAll('[data-set-key="loopTimes"]')].map(b => b.dataset.setVal),
      gaps: [...panel.querySelectorAll('[data-set-key="loopGapMs"]')].map(b => b.dataset.setVal),
      rates: [...panel.querySelectorAll('[data-set-key="rate"]')].map(b => b.dataset.setVal),
      rules: [...panel.querySelectorAll('[data-set-key^="normRules."]')].length,
      hasMode: /听写模式|defaultMode/.test(panel.textContent ?? ''),
      text: panel.textContent?.slice(0, 120),
    };
  `);
  T('G1 齿轮打开 role=dialog', settingsDom?.open === true && settingsDom.role === 'dialog', JSON.stringify(settingsDom));
  T('G2 播放档位完整：1/2/3/5/∞、300/600/1000/1500、0.75/1/1.25',
    settingsDom?.loop?.join(',') === '1,2,3,5,0' && settingsDom?.gaps?.join(',') === '300,600,1000,1500' && settingsDom?.rates?.join(',') === '0.75,1.00,1.25', JSON.stringify(settingsDom));
  T('G3 判定组四规则开关且无听写模式项', settingsDom?.rules === 4 && settingsDom?.hasMode === false, JSON.stringify({ rules: settingsDom?.rules, hasMode: settingsDom?.hasMode }));
  const settingsHighlight = await query(`
    const panel = document.querySelector('.settings-panel');
    return ['loopTimes', 'loopGapMs', 'rate'].map(key => {
      const buttons = [...panel.querySelectorAll('[data-set-key="' + key + '"]')];
      return {
        key,
        onChecked: buttons.filter(b => b.classList.contains('on') && b.getAttribute('aria-checked') === 'true').length,
        checked: buttons.filter(b => b.getAttribute('aria-checked') === 'true').length,
      };
    });
  `);
  T('G9 设置面板打开即高亮：三组各恰 1 个 on 且 aria-checked=true',
    settingsHighlight?.length === 3 && settingsHighlight.every(g => g.onChecked === 1 && g.checked === 1),
    JSON.stringify(settingsHighlight));
  await shot('G-settings');
  const focusPath = [];
  for (let i = 0; i < 8; i++) {
    await TAB();
    await sleep(60);
    focusPath.push(await query(`return document.querySelector('.settings-panel').contains(document.activeElement)`));
  }
  T('G4 Tab 焦点陷阱不出弹层', focusPath.length === 8 && focusPath.every(Boolean), focusPath.join(','));
  await query(`document.querySelector('[data-set-key="strictNorm"]')?.click()`);
  await sleep(250);
  const strictState = await query(`
    return {
      strict: document.querySelector('[data-set-key="strictNorm"]')?.getAttribute('aria-checked'),
      disabledRules: [...document.querySelectorAll('[data-set-key^="normRules."]')].filter(b => b.disabled).length,
    };
  `);
  T('G5 严格模式开启后四开关 disabled', strictState?.strict === 'true' && strictState.disabledRules === 4, JSON.stringify(strictState));
  const strictRows = await readRows('settings');
  T('G6 改动即存 settings.strictNorm', strictRows.some(r => r.key === 'strictNorm' && r.value === true), JSON.stringify(strictRows.find(r => r.key === 'strictNorm')));
  await query(`document.querySelector('[data-set-key="strictNorm"]')?.click()`);
  await sleep(250);
  await query(`document.querySelector('[data-set-key="autoJudge"]')?.click()`);
  await sleep(250);
  const autoRows = await readRows('settings');
  T('G7 填满自动判分开关改动即存', autoRows.some(r => r.key === 'autoJudge' && r.value === true), JSON.stringify(autoRows.find(r => r.key === 'autoJudge')));
  await ESC();
  await sleep(350);
  const afterEsc = await query(`
    return {
      open: !!document.querySelector('.settings-panel.open'),
      expanded: document.getElementById('settings-btn')?.getAttribute('aria-expanded'),
      activeGear: document.activeElement === document.getElementById('settings-btn'),
      activeTag: document.activeElement?.tagName,
    };
  `);
  T('G8 Esc 关闭并还原焦点到齿轮', afterEsc?.open === false && afterEsc.expanded === 'false' && afterEsc.activeGear === true, JSON.stringify(afterEsc));

  // ---------- F 句单核对 ----------
  section('F 句单核对');
  await reloadNav('#/sentences/e2e-media-pending', 1800);
  const fRows = await query(`
    return [...document.querySelectorAll('.paper-row')].map(r => ({
      id: r.dataset.segId,
      current: r.dataset.current === 'true',
      play: !!r.querySelector('[data-act="play"]'),
      edit: !!r.querySelector('[data-act="edit"]'),
      split: !!r.querySelector('[data-act="split"]'),
      merge: !!r.querySelector('[data-act="merge"]'),
      mergeDisabled: !!r.querySelector('button[aria-label="第一句不能并句"]:disabled'),
    }));
  `);
  const fPill = await query(`return document.querySelector('.check-pill')?.textContent?.replace(/\s+/g, ' ').trim()`);
  T('F1 行数/seg-id/默认当前行/第 1 / N 句',
    fRows?.length === 3 && fRows.every(r => r.id) && fRows[0]?.current === true && fPill === '第 1 / 3 句',
    JSON.stringify({ rows: fRows, pill: fPill }));
  T('F2 行工具 play/edit/split/merge（首行并句禁用）',
    fRows?.length === 3 && fRows.every(r => r.play && r.edit && r.split)
      && fRows[0]?.merge === false && fRows[0]?.mergeDisabled === true
      && fRows.slice(1).every(r => r.merge === true),
    JSON.stringify(fRows));
  const fDock = await query(`
    return {
      dock: !!document.querySelector('[data-ref="video-dock"]'),
      zone: !!document.querySelector('[data-ref="video-dock"] .video-zone'),
      floating: !!document.querySelector('.fwin'),
    };
  `);
  T('F4 视频停靠且无浮窗', fDock?.dock === true && fDock?.zone === true && fDock?.floating === false, JSON.stringify(fDock));

  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.value = 'Saved by F5.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await sleep(420);
  const fEditDraft = await query(`
    return {
      row: [...document.querySelectorAll('.paper-row')].find(r => r.dataset.segId === 'e2e-media-pending:0')?.querySelector('.tx')?.textContent,
      toast: !!document.querySelector('.undo-toast'),
      panel: !!document.querySelector('.edit-panel'),
    };
  `);
  const fDraftIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0')?.text;
  await query(`document.querySelector('.edit-panel [data-act="save"]')?.click()`);
  await sleep(700);
  const fSaved = await query(`
    return {
      row: [...document.querySelectorAll('.paper-row')].find(r => r.dataset.segId === 'e2e-media-pending:0')?.querySelector('.tx')?.textContent,
      panel: !!document.querySelector('.edit-panel'),
      toast: !!document.querySelector('.undo-toast'),
    };
  `);
  const fSavedIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0')?.text;
  T('F5 文本只在保存后落库，全程无撤销条',
    fEditDraft?.row?.includes('Open the door.') === true && fEditDraft?.panel === true && fEditDraft.toast === false
      && fDraftIdb === 'Open the door.'
      && fSaved?.row?.includes('Saved by F5.') === true && fSaved.panel === false && fSaved.toast === false
      && fSavedIdb === 'Saved by F5.',
    JSON.stringify({ draft: { dom: fEditDraft, idb: fDraftIdb }, saved: { dom: fSaved, idb: fSavedIdb } }));

  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.focus();
    ta.value = 'Enter saved this text.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await ENTER();
  await sleep(700);
  const fNext = await query(`
    return {
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId,
      pill: document.querySelector('.check-pill')?.textContent?.replace(/\s+/g, ' ').trim(),
      toast: !!document.querySelector('.undo-toast'),
    };
  `);
  const fNextIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0')?.text;
  T('F6 Enter = 保存并下一句',
    fNext?.current === 'e2e-media-pending:1' && fNext?.pill === '第 2 / 3 句'
      && fNext.toast === false && fNextIdb === 'Enter saved this text.',
    JSON.stringify({ dom: fNext, idb: fNextIdb }));
  await query(`document.querySelector('.edit-panel [data-act="nav-prev"]')?.click()`);
  await sleep(500);
  const fPrev = await query(`
    return {
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId,
      pill: document.querySelector('.check-pill')?.textContent?.replace(/\s+/g, ' ').trim(),
    };
  `);
  T('F7 nav-prev 回上一句',
    fPrev?.current === 'e2e-media-pending:0' && fPrev?.pill === '第 1 / 3 句', JSON.stringify(fPrev));

  const beforeSplitRows = await query(`return document.querySelectorAll('.paper-row').length`);
  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="split"]')?.click()`);
  await sleep(450);
  const afterOpenSplit = await query(`
    return {
      panel: !!document.querySelector('[data-ref="split-panel"]'),
      rows: document.querySelectorAll('.paper-row').length,
      input: document.querySelector('input[data-ref="split-time"]')?.value,
      preview: document.querySelector('.split-preview')?.textContent ?? '',
    };
  `);
  await query(`document.querySelector('[data-act="split-step"][data-dir="1"]')?.click()`);
  await sleep(300);
  const afterStepSplit = await query(`
    return {
      panel: !!document.querySelector('[data-ref="split-panel"]'),
      rows: document.querySelectorAll('.paper-row').length,
      input: document.querySelector('input[data-ref="split-time"]')?.value,
      preview: document.querySelector('.split-preview')?.textContent ?? '',
    };
  `);
  await query(`document.querySelector('[data-act="split-confirm"]')?.click()`);
  await sleep(800);
  const splitDomRows = await query(`return document.querySelectorAll('.paper-row').length`);
  const splitToast = await query(`return !!document.querySelector('.undo-toast')`);
  const splitIdbRows = (await readRows('segments')).filter(r => r.setId === 'e2e-media-pending').length;
  T('F8 拆分即时落库且无撤销条',
    beforeSplitRows === 3 && afterOpenSplit?.panel === true && afterOpenSplit.rows === 3
      && afterStepSplit?.panel === true && afterStepSplit.rows === 3
      && /^\d:\d\d(\.\d)?$/.test(afterOpenSplit.input ?? '') && afterStepSplit.input !== afterOpenSplit.input
      && afterStepSplit.preview !== afterOpenSplit.preview
      && splitDomRows === 4 && splitToast === false && splitIdbRows === 4,
    JSON.stringify({ before: beforeSplitRows, open: afterOpenSplit, step: afterStepSplit, domRows: splitDomRows, idbRows: splitIdbRows, toast: splitToast }));

  const fBoundaryBefore = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0');
  await query(`
    [...document.querySelectorAll('[data-act="step"]')]
      .find(b => b.dataset.field === 'start' && b.dataset.dir === '1')?.click();
  `);
  await sleep(450);
  const fBoundaryDom = await query(`
    return {
      input: document.querySelector('.edit-panel .time-input[data-field="start"]')?.value,
      time: document.querySelector('.paper-row[data-current="true"] .time')?.textContent,
    };
  `);
  const fBoundaryDraft = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0');
  T('F9a ±100ms 只改草稿和时间显示',
    /^\d:\d\d\.\d$/.test(fBoundaryDom?.input ?? '')
      && fBoundaryDom?.time?.includes('0:00.1 – 0:00.6') === true
      && fBoundaryDraft.startMs === fBoundaryBefore.startMs && fBoundaryDraft.endMs === fBoundaryBefore.endMs,
    JSON.stringify({ dom: fBoundaryDom, idb: fBoundaryDraft, before: fBoundaryBefore }));
  await query(`document.querySelector('.edit-panel [data-act="save"]')?.click()`);
  await sleep(700);
  const fBoundarySaved = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0');
  T('F9b 保存后 startMs = 原值 +100ms',
    fBoundarySaved?.startMs === fBoundaryBefore.startMs + 100
      && fBoundarySaved?.endMs === fBoundaryBefore.endMs,
    JSON.stringify({ before: fBoundaryBefore, saved: fBoundarySaved }));

  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.value = 'Cancel discards this.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await sleep(300);
  await query(`document.querySelector('.edit-panel [data-act="cancel"]')?.click()`);
  await sleep(450);
  const fEditCancel = await query(`
    return {
      row: [...document.querySelectorAll('.paper-row')].find(r => r.dataset.segId === 'e2e-media-pending:0')?.querySelector('.tx')?.textContent,
      panel: !!document.querySelector('.edit-panel'),
    };
  `);
  const fCancelIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0')?.text;
  T('F11 取消丢弃草稿',
    fEditCancel?.panel === false && fEditCancel?.row?.includes('Enter saved') === true
      && fCancelIdb === 'Enter saved',
    JSON.stringify({ dom: fEditCancel, idb: fCancelIdb }));

  const fTimeBefore = (await readRows('segments')).find(r => r.id === 'e2e-media-long:1');
  await reloadNav('#/sentences/e2e-media-long', 1800);
  await realClick('.paper-row[data-seg-id="e2e-media-long:1"] [data-act="edit"]');
  await sleep(400);
  await realClick('.edit-panel .time-input[data-field="start"]');
  await sleep(150);
  await query(`
    const input = document.querySelector('.edit-panel .time-input[data-field="start"]');
    input.setSelectionRange(0, input.value.length);
  `);
  await typeText('0:01.7');
  await sleep(300);
  const fTimeDraft = await query(`
    return {
      panel: !!document.querySelector('.edit-panel'),
      input: document.querySelector('.edit-panel .time-input[data-field="start"]')?.value,
      focused: document.activeElement === document.querySelector('.edit-panel .time-input[data-field="start"]'),
      time: document.querySelector('.paper-row[data-current="true"] .time')?.textContent,
      dirtyBar: !!document.querySelector('.dirty-bar'),
    };
  `);
  await realClick('.edit-panel [data-act="save"]');
  await sleep(700);
  const fTimeSavedDom = await query(`
    return {
      panel: !!document.querySelector('.edit-panel'),
      dirtyBar: !!document.querySelector('.dirty-bar'),
      time: document.querySelector('.paper-row[data-current="true"] .time')?.textContent,
    };
  `);
  const fTimeSaved = (await readRows('segments')).find(r => r.id === 'e2e-media-long:1');
  T('F12a 输入时间后单击保存一次即落库并收面板',
    fTimeDraft?.panel === true && fTimeDraft.input === '0:01.7' && fTimeDraft.focused === true
      && fTimeDraft.time?.includes('0:01.7 – 0:02.0') === true && fTimeDraft.dirtyBar === false
      && fTimeSavedDom?.panel === false && fTimeSavedDom.dirtyBar === false
      && fTimeSavedDom.time?.includes('0:01.7 – 0:02.0') === true
      && fTimeSaved?.startMs === 1700 && fTimeSaved?.endMs === 2000,
    JSON.stringify({ draft: fTimeDraft, savedDom: fTimeSavedDom, before: fTimeBefore, savedIdb: fTimeSaved }));

  const fEscStayBefore = (await readRows('segments')).find(r => r.id === 'e2e-media-long:0')?.text;
  await nav('#/home', 900);
  await nav('#/sentences/e2e-media-long', 1600);
  await realClick('.paper-row[data-seg-id="e2e-media-long:0"] [data-act="edit"]');
  await sleep(400);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
  `);
  await typeText('Dirty Esc stays.');
  await sleep(250);
  const fEscStayBeforeBack = await query(`
    return {
      hash: location.hash,
      panel: !!document.querySelector('.edit-panel'),
      text: document.querySelector('textarea[data-ref="text-in"]')?.value,
      dirtyBar: !!document.querySelector('.dirty-bar'),
    };
  `);
  await realClick('#bar-lead [data-act="back"]');
  await sleep(500);
  const fEscStayGuard = await query(`
    return {
      hash: location.hash,
      panel: !!document.querySelector('.edit-panel'),
      text: document.querySelector('textarea[data-ref="text-in"]')?.value,
      dirtyBar: !!document.querySelector('.dirty-bar'),
    };
  `);
  await ESC();
  await sleep(500);
  const fEscStayAfter = await query(`
    return {
      hash: location.hash,
      panel: !!document.querySelector('.edit-panel'),
      text: document.querySelector('textarea[data-ref="text-in"]')?.value,
      dirtyBar: !!document.querySelector('.dirty-bar'),
      sentencePage: !!document.querySelector('.sentence-page'),
    };
  `);
  const fEscStayAfterIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-long:0')?.text;
  T('F12b 确认条可见时 Esc 留下',
    fEscStayBeforeBack?.panel === true && fEscStayBeforeBack.dirtyBar === false
      && fEscStayBeforeBack.text === 'Dirty Esc stays.'
      && fEscStayGuard?.dirtyBar === true && fEscStayGuard.panel === true
      && fEscStayAfter?.hash === fEscStayBeforeBack.hash
      && fEscStayAfter.dirtyBar === false && fEscStayAfter.panel === true
      && fEscStayAfter.sentencePage === true && fEscStayAfter.text === 'Dirty Esc stays.'
      && fEscStayAfterIdb === fEscStayBefore,
    JSON.stringify({
      before: fEscStayBeforeBack, guard: fEscStayGuard, after: fEscStayAfter,
      idb: { before: fEscStayBefore, after: fEscStayAfterIdb },
    }));

  const fEscDiscardBeforeIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-long:0')?.text;
  // F12c 直接续 F12b 的末态（Esc 留下：确认条已消失、面板仍开、textarea 仍是草稿）。
  // 不重载、不再点「编辑」：重载会触发 pagehide 把草稿存进 sessionStorage，恢复后再点「编辑」
  // 会走 guardDirty 弹出确认条，此时 Esc 按规范 = 「留下」，就不是本用例要验的「无确认条」场景了。
  const fEscDiscardPre = await query(`
    return {
      hash: location.hash,
      panel: !!document.querySelector('.edit-panel'),
      dirtyBar: !!document.querySelector('.dirty-bar'),
      text: document.querySelector('textarea[data-ref="text-in"]')?.value,
    };
  `);
  const fEscDiscardRowOriginal = await query(`
    return [...document.querySelectorAll('.paper-row')]
      .find(r => r.dataset.segId === 'e2e-media-long:0')?.querySelector('.tx')?.textContent ?? '';
  `);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
  `);
  await typeText('Esc discards this.');
  await sleep(250);
  const fEscDiscardBefore = await query(`
    return {
      hash: location.hash,
      panel: !!document.querySelector('.edit-panel'),
      text: document.querySelector('textarea[data-ref="text-in"]')?.value,
      dirtyBar: !!document.querySelector('.dirty-bar'),
    };
  `);
  await ESC();
  await sleep(500);
  const fEscDiscardAfter = await query(`
    return {
      panel: !!document.querySelector('.edit-panel'),
      dirtyBar: !!document.querySelector('.dirty-bar'),
      row: [...document.querySelectorAll('.paper-row')]
        .find(r => r.dataset.segId === 'e2e-media-long:0')?.querySelector('.tx')?.textContent,
      hash: location.hash,
    };
  `);
  const fEscDiscardAfterIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-long:0')?.text;
  T('F12c 无确认条时 Esc 丢弃并关闭（续 F12b 末态）',
    fEscDiscardPre?.panel === true && fEscDiscardPre.dirtyBar === false
      && fEscDiscardPre.hash === fEscStayAfter.hash && fEscDiscardPre.text === 'Dirty Esc stays.'
      && fEscDiscardBefore?.panel === true && fEscDiscardBefore.text === 'Esc discards this.'
      && fEscDiscardBefore.dirtyBar === false
      && fEscDiscardAfter?.panel === false && fEscDiscardAfter.dirtyBar === false
      && fEscDiscardAfter.row === fEscDiscardRowOriginal
      && fEscDiscardAfter.hash === fEscDiscardBefore.hash
      && fEscDiscardAfterIdb === fEscDiscardBeforeIdb && fEscDiscardAfterIdb === fEscStayBefore,
    JSON.stringify({
      pre: fEscDiscardPre, rowOriginal: fEscDiscardRowOriginal,
      before: fEscDiscardBefore, after: fEscDiscardAfter,
      idb: { before: fEscDiscardBeforeIdb, after: fEscDiscardAfterIdb },
    }));

  await nav('#/home', 900);
  await nav('#/sentences/e2e-media-pending', 1600);
  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.value = 'Dirty before route leave.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await sleep(250);
  await query(`document.querySelector('#bar-lead [data-act="back"]')?.click()`);
  await sleep(500);
  const fLeaveGuard = await query(`
    return {
      dirtyBar: !!document.querySelector('.dirty-bar'),
      sentencePage: !!document.querySelector('.sentence-page'),
    };
  `);
  T('F12 dirty + 顶栏离开出现站内确认条', fLeaveGuard?.dirtyBar === true, JSON.stringify(fLeaveGuard));
  await query(`document.querySelector('.dirty-bar [data-act="leave-discard"]')?.click()`);
  await sleep(800);
  const fDiscardLeft = await query(`
    return {
      dirtyBar: !!document.querySelector('.dirty-bar'),
      sentencePage: !!document.querySelector('.sentence-page'),
      hash: location.hash,
    };
  `);
  T('F12d 放弃修改后离开', fDiscardLeft?.dirtyBar === false && fDiscardLeft.sentencePage === false, JSON.stringify(fDiscardLeft));
  await reloadNav('#/sentences/e2e-media-pending', 1800);

  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:0"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await query(`
    const ta = document.querySelector('textarea[data-ref="text-in"]');
    ta.value = 'Dirty saved to next row.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await sleep(250);
  await query(`document.querySelector('.paper-row[data-seg-id="e2e-media-pending:1"] [data-act="edit"]')?.click()`);
  await sleep(500);
  const fSwitchGuard = await query(`
    return {
      dirtyBar: !!document.querySelector('.dirty-bar'),
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId,
    };
  `);
  await query(`document.querySelector('.dirty-bar [data-act="leave-save"]')?.click()`);
  await sleep(900);
  const fSwitchSaved = await query(`
    return {
      dirtyBar: !!document.querySelector('.dirty-bar'),
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId,
    };
  `);
  const fSwitchIdb = (await readRows('segments')).find(r => r.id === 'e2e-media-pending:0')?.text;
  T('F13 dirty 切行可保存并继续',
    fSwitchGuard?.dirtyBar === true && fSwitchSaved?.dirtyBar === false
      && fSwitchSaved?.current === 'e2e-media-pending:1' && fSwitchIdb === 'Dirty saved to next row.',
    JSON.stringify({ guard: fSwitchGuard, saved: fSwitchSaved, idb: fSwitchIdb }));

  await query(`document.querySelector('[data-act="confirm"]')?.click()`);
  await sleep(900);
  const fConfirmed = (await readRows('sets')).find(r => r.id === 'e2e-media-pending');
  const fHash = await evl('location.hash');
  T('F10 确认句单跳听写且 confirmed=true',
    fHash === '#/dictation/e2e-media-pending' && fConfirmed?.confirmed === true,
    JSON.stringify({ hash: fHash, set: fConfirmed }));
  await shot('F-sentences');

  // ---------- F14 删除此句（IMP-017）----------
  // 放在 F 组末尾：e2e-media-active 在后续（F′ / I / H）不再被引用，删句不影响后面的用例。
  await reloadNav('#/sentences/e2e-media-active', 1800);
  const f14Target = 'e2e-media-active:1'; // 第 2 句：种子带 2 条 attempts，可断级联删除
  const f14Before = {
    segs: (await readRows('segments')).filter(r => r.setId === 'e2e-media-active').sort((a, b) => a.index - b.index),
    attempts: (await readRows('attempts')).filter(r => r.segmentId.startsWith('e2e-media-active:')),
    set: (await readRows('sets')).find(r => r.id === 'e2e-media-active'),
  };
  const f14DomBefore = await query(`
    return {
      rows: [...document.querySelectorAll('.paper-row')].map(r => ({
        id: r.dataset.segId,
        no: r.querySelector('.no')?.textContent?.trim(),
        current: r.dataset.current === 'true',
      })),
      listHead: document.querySelector('.list-head b')?.textContent?.trim(),
    };
  `);
  // 先真实点「编辑」把第 2 句设为当前行（草稿不动 → 不 dirty），这样删的就是当前选中行，可断「选中落到同序号后一行」
  await realClick('.paper-row[data-seg-id="e2e-media-active:1"] [data-act="edit"]');
  await sleep(400);
  const f14Selected = await query(`
    return {
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null,
      panel: !!document.querySelector('.edit-panel'),
      dirtyBar: !!document.querySelector('.dirty-bar:not(.delete-bar)'),
    };
  `);
  await realClick('.paper-row[data-seg-id="e2e-media-active:1"] [data-act="delete"]');
  await sleep(350);
  const f14Ask = await query(`
    const bar = document.querySelector('.dirty-bar.delete-bar[role="alert"]');
    const ae = document.activeElement;
    return {
      bar: !!bar,
      role: bar?.getAttribute('role') ?? null,
      text: bar?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
      confirm: bar?.querySelector('[data-act="delete-confirm"]')?.textContent?.trim() ?? null,
      cancel: bar?.querySelector('[data-act="delete-cancel"]')?.textContent?.trim() ?? null,
      rowStill: !!document.querySelector('.paper-row[data-seg-id="e2e-media-active:1"]'),
      // 焦点诊断：确认条出现后 activeElement 若掉到 body，Esc 的 keydown 到不了 root.onkeydown
      active: { tag: ae?.tagName ?? null, act: ae?.dataset?.act ?? null, inPage: !!ae?.closest?.('.sentence-page') },
    };
  `);
  const f14AskIdb = {
    seg: (await readRows('segments')).find(r => r.id === 'e2e-media-active:1') ?? null,
    attempts: (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:1').length,
  };
  await ESC();
  await sleep(350);
  const f14Esc = await query(`
    const ae = document.activeElement;
    return {
      bar: !!document.querySelector('.dirty-bar.delete-bar'),
      rowStill: !!document.querySelector('.paper-row[data-seg-id="e2e-media-active:1"]'),
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null,
      active: { tag: ae?.tagName ?? null, act: ae?.dataset?.act ?? null, inPage: !!ae?.closest?.('.sentence-page') },
    };
  `);
  const f14EscIdb = {
    seg: (await readRows('segments')).find(r => r.id === 'e2e-media-active:1') ?? null,
    attempts: (await readRows('attempts')).filter(r => r.segmentId === 'e2e-media-active:1').length,
  };
  await realClick('.paper-row[data-seg-id="e2e-media-active:1"] [data-act="delete"]');
  await sleep(350);
  const f14AskAgain = await query(`return !!document.querySelector('.dirty-bar.delete-bar[role="alert"] [data-act="delete-confirm"]')`);
  await realClick('.dirty-bar.delete-bar [data-act="delete-confirm"]');
  // 轮询等目标行从 DOM 消失（落库 → reload → 重渲染），最多 4 s；超时也继续快照，让断言报出实际值
  let f14AfterDom = null;
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    f14AfterDom = await query(`
      return {
        rows: [...document.querySelectorAll('.paper-row')].map(r => ({
          id: r.dataset.segId,
          no: r.querySelector('.no')?.textContent?.trim(),
          current: r.dataset.current === 'true',
          tx: r.querySelector('.tx')?.textContent?.trim(),
        })),
        listHead: document.querySelector('.list-head b')?.textContent?.trim(),
        toast: document.querySelector('.undo-toast .undo-toast-message')?.textContent?.trim() ?? null,
        bar: !!document.querySelector('.dirty-bar.delete-bar'),
        panel: !!document.querySelector('.edit-panel'),
      };
    `);
    if (!f14AfterDom.rows.some(r => r.id === 'e2e-media-active:1')) break;
  }
  const f14AfterSegs = (await readRows('segments')).filter(r => r.setId === 'e2e-media-active').sort((a, b) => a.index - b.index);
  const f14AfterAttempts = (await readRows('attempts')).filter(r => r.segmentId.startsWith('e2e-media-active:'));
  const f14AfterSet = (await readRows('sets')).find(r => r.id === 'e2e-media-active');
  const f14After = {
    dom: f14AfterDom,
    idb: {
      ids: f14AfterSegs.map(r => r.id),
      indexes: f14AfterSegs.map(r => r.index),
      targetAttempts: f14AfterAttempts.filter(r => r.segmentId === 'e2e-media-active:1').length,
      totalAttempts: f14AfterAttempts.length,
      sentenceCount: f14AfterSet?.sentenceCount,
    },
  };
  T('F14a 删除此句：确认条 → Esc 取消不落库 → 确认后行与记录一并删除、序号连续、选中后移',
    f14Before.segs.length === 5
      && f14Before.attempts.filter(r => r.segmentId === f14Target).length === 2
      && f14Before.set?.sentenceCount === 5
      && f14DomBefore?.rows.length === 5 && f14DomBefore.rows[0]?.current === true
      && f14Selected?.current === f14Target && f14Selected.dirtyBar === false
      && f14Ask?.bar === true && f14Ask.role === 'alert'
      && f14Ask.text.includes('第 2 句') && f14Ask.text.includes('听写记录')
      && f14Ask.confirm === '删除' && f14Ask.cancel === '取消' && f14Ask.rowStill === true
      && f14AskIdb.seg?.id === f14Target && f14AskIdb.attempts === 2
      && f14Esc?.bar === false && f14Esc.rowStill === true && f14Esc.current === f14Target
      && f14EscIdb.seg?.id === f14Target && f14EscIdb.attempts === 2
      && f14AskAgain === true
      && f14After.dom?.rows.length === 4 && !f14After.dom.rows.some(r => r.id === f14Target)
      && JSON.stringify(f14After.dom.rows.map(r => r.no)) === JSON.stringify(['01', '02', '03', '04'])
      && f14After.dom.rows[1]?.id === 'e2e-media-active:2' && f14After.dom.rows[1]?.no === '02'
      && f14After.dom.rows.find(r => r.current)?.id === 'e2e-media-active:2'
      && f14After.dom.toast === '已删除第 2 句' && f14After.dom.bar === false
      && f14After.dom.listHead === '句单 · 4 句'
      && JSON.stringify(f14After.idb.indexes) === JSON.stringify([0, 1, 2, 3])
      && !f14After.idb.ids.includes(f14Target)
      && f14After.idb.targetAttempts === 0
      && f14After.idb.totalAttempts === f14Before.attempts.length - 2
      && f14After.idb.sentenceCount === 4,
    JSON.stringify({
      before: {
        segs: f14Before.segs.length, targetAttempts: f14Before.attempts.filter(r => r.segmentId === f14Target).length,
        totalAttempts: f14Before.attempts.length, sentenceCount: f14Before.set?.sentenceCount, dom: f14DomBefore,
      },
      selected: f14Selected, ask: f14Ask, askIdb: { hasSeg: !!f14AskIdb.seg, attempts: f14AskIdb.attempts },
      esc: f14Esc, escIdb: { hasSeg: !!f14EscIdb.seg, attempts: f14EscIdb.attempts }, askAgain: f14AskAgain, after: f14After,
    }));
  await shot('F14a-delete-sentence');

  // F14b 种子无单句课程 → 续 F14a 把 e2e-media-active 从 4 句删到只剩 1 句（每次都走确认条），2 句时入口仍可用、1 句时禁用
  const f14bSteps = [];
  let f14bTwoState = null;
  for (let round = 0; round < 3; round++) {
    const rowsNow = await query(`
      return [...document.querySelectorAll('.paper-row')].map(r => ({
        id: r.dataset.segId,
        deleteBtn: !!r.querySelector('[data-act="delete"]'),
        deleteDisabled: !!r.querySelector('.tools button[aria-label="至少保留一句"]:disabled'),
      }));
    `);
    if (rowsNow.length === 2) {
      f14bTwoState = { rows: rowsNow.length, deleteEnabled: rowsNow.every(r => r.deleteBtn && !r.deleteDisabled) };
    }
    const last = rowsNow[rowsNow.length - 1];
    if (!last?.deleteBtn) break;
    await realClick(`.paper-row[data-seg-id="${last.id}"] [data-act="delete"]`);
    await sleep(300);
    const asked = await query(`return !!document.querySelector('.dirty-bar.delete-bar[role="alert"] [data-act="delete-confirm"]')`);
    if (!asked) {
      f14bSteps.push({ id: last.id, asked, gone: false });
      break;
    }
    await realClick('.dirty-bar.delete-bar [data-act="delete-confirm"]');
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      await sleep(200);
      gone = await query(`return !document.querySelector('.paper-row[data-seg-id="${last.id}"]')`);
    }
    f14bSteps.push({ id: last.id, asked, gone });
  }
  const f14bFinal = await query(`
    const rows = [...document.querySelectorAll('.paper-row')];
    const trash = rows[0]?.querySelector('.tools button[aria-label="至少保留一句"]') ?? null;
    return {
      rows: rows.length,
      rowId: rows[0]?.dataset.segId ?? null,
      trash: { exists: !!trash, disabled: trash?.disabled ?? null, title: trash?.getAttribute('title') ?? null, act: trash?.dataset.act ?? null },
      anyDeleteAct: !!document.querySelector('[data-act="delete"]'),
      anyDanger: !!document.querySelector('.paper-row .tools .tool-danger'),
      listHead: document.querySelector('.list-head b')?.textContent?.trim(),
      bar: !!document.querySelector('.dirty-bar.delete-bar'),
    };
  `);
  // 真实鼠标点禁用的垃圾桶：不应弹确认条、行仍在
  const f14bTrashRect = await rect('.paper-row .tools button[aria-label="至少保留一句"]');
  if (f14bTrashRect) {
    const cx = Math.round(f14bTrashRect.left + f14bTrashRect.width / 2);
    const cy = Math.round(f14bTrashRect.top + f14bTrashRect.height / 2);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    await sleep(350);
  }
  const f14bAfterClick = await query(`
    return { bar: !!document.querySelector('.dirty-bar.delete-bar'), rows: document.querySelectorAll('.paper-row').length };
  `);
  const f14bSegs = (await readRows('segments')).filter(r => r.setId === 'e2e-media-active');
  const f14bSet = (await readRows('sets')).find(r => r.id === 'e2e-media-active');
  T('F14b 只剩一句时删除入口禁用（继续删到 1 句；2 句时仍可删）',
    f14bTwoState?.rows === 2 && f14bTwoState.deleteEnabled === true
      && f14bSteps.length === 3 && f14bSteps.every(s => s.asked === true && s.gone === true)
      && f14bFinal?.rows === 1
      && f14bFinal.trash.exists === true && f14bFinal.trash.disabled === true
      && (f14bFinal.trash.title ?? '').includes('至少保留一句') && (f14bFinal.trash.act ?? null) === null
      && f14bFinal.anyDeleteAct === false && f14bFinal.anyDanger === false
      && f14bFinal.listHead === '句单 · 1 句' && f14bFinal.bar === false
      && f14bAfterClick?.bar === false && f14bAfterClick.rows === 1
      && f14bSegs.length === 1 && f14bSegs[0]?.index === 0 && f14bSet?.sentenceCount === 1,
    JSON.stringify({
      two: f14bTwoState, steps: f14bSteps, final: f14bFinal, afterClick: f14bAfterClick,
      idb: { segs: f14bSegs.map(r => ({ id: r.id, index: r.index })), sentenceCount: f14bSet?.sentenceCount },
    }));
  await shot('F14b-delete-disabled');

  // ---------- F′ 导入 ----------
  section('F′ 导入');
  await send('Fetch.enable', {
    patterns: [
      { urlPattern: 'http://127.0.0.1:8765/*', requestStage: 'Request' },
      { urlPattern: 'http://localhost:8765/*', requestStage: 'Request' },
    ],
  });
  cliStub = {
    jobId: 'j-e2e', pingMode: 'ok', parseResponses: [], jobResponses: [],
    jobResponse: { phase: 'transcribe', pct: 40 }, resultStatus: 200, resultBody: e2eJson,
  };
  cliStub.jobResponses = [
    { phase: 'queued', pct: 0 },
    { phase: 'transcribe', pct: 40 },
    { phase: 'build', pct: 70 },
    { phase: 'done', pct: 100 },
  ];
  // importShellHtml 缺 data-ref="page"，renderCard 只能更新 card；流程状态改用 card 读，
  // main.import-page[data-state] 同步另在 F′-2 断言，避免缺陷阻断后续守卫。
  const importCardState = () => query(`
    return document.querySelector('[data-ref="card"]')?.dataset.state
      ?? document.querySelector('main.import-page')?.dataset.state;
  `);
  await reloadNav('#/import', 1200);
  // 页内布局探针（F′-2c 用）：预览舞台 / 视频 rect、页面高度、解析进度区（aside.spine-progress）、
  // 解析中 phase list + 进度条、完成态操作区。元素不存在时对应字段为 null（idle 态没有舞台）。
  await evl(`(() => {
    window.__e2eImportLayout = () => {
      const TOL = 1;
      const de = document.documentElement;
      const r = el => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { top: b.top, left: b.left, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
      };
      const zone = document.querySelector('[data-ref="player"] .video-zone');
      const sr = r(document.querySelector('.video-zone[data-media="video"] .video-stage'));
      const vr = r(document.querySelector('[data-ref="player"] video'));
      const actions = document.querySelector('.import-sheet [data-act="sentences"]')?.closest('.action-row') ?? null;
      return {
        state: document.querySelector('[data-ref="card"]')?.dataset.state ?? null,
        media: zone?.dataset.media ?? null,
        stage: sr,
        video: vr,
        inside: !!sr && !!vr && vr.width > 0 && vr.height > 0
          && vr.left >= sr.left - TOL && vr.top >= sr.top - TOL
          && vr.right <= sr.right + TOL && vr.bottom <= sr.bottom + TOL,
        sh: de.scrollHeight,
        ih: window.innerHeight,
        iw: window.innerWidth,
        spine: r(document.querySelector('aside.spine-progress[aria-label="解析进度"]')),
        phaseList: r(document.querySelector('[data-progress-list]')),
        meter: r(document.querySelector('[data-progress]')),
        actions: r(actions),
      };
    };
  })()`);
  const fPrimeIdle = await query(`
    const de = document.documentElement;
    return {
      state: document.querySelector('main.import-page')?.dataset.state,
      dropZone: !!document.querySelector('.drop-zone[data-act="pick"]'),
      overlay: !!document.querySelector('.fwin,.mask-dialog,.settings-panel.open,[data-act="mask"]'),
      // 无视频态基线：F′-2c 用它对照「有视频后页面是否多出滚动」
      sh: de.scrollHeight,
      ih: window.innerHeight,
    };
  `);
  T('F′-1 idle 入口无遮挡',
    fPrimeIdle?.state === 'idle' && fPrimeIdle?.dropZone === true && fPrimeIdle?.overlay === false,
    JSON.stringify(fPrimeIdle));
  await shot('F-prime-import-idle');
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-main.webm');
  const fProbeHint = await waitFor(
    () => query(`
      return {
        hint: !!document.querySelector('.probe-hint'),
        card: document.querySelector('[data-ref="card"]')?.dataset.state ?? null,
      };
    `),
    value => value?.hint === true, 1200,
  );
  T('F′-2a 选素材先出现播放探测提示', fProbeHint?.hint === true, JSON.stringify(fProbeHint));
  const fPhases = [];
  for (let i = 0; i < 4; i++) {
    fPhases.push(await query(`
      const page = document.querySelector('main.import-page');
      const card = document.querySelector('[data-ref="card"]');
      return {
        state: card?.dataset.state,
        main: page?.dataset.state,
        phase: document.querySelector('.phase.run')?.dataset.phase,
        pct: document.querySelector('[data-meter]')?.textContent,
        zone: !!document.querySelector('[data-ref="player"] .video-zone'),
        layout: window.__e2eImportLayout?.() ?? null,
      };
    `));
    if (fPhases.at(-1)?.state === 'done') break;
    await sleep(1050);
  }
  const fPrimeDone = await waitFor(
    () => importCardState(),
    value => value === 'done', 5000,
  );
  T('F′-2 选文件自动解析：三步推进 + 媒体区出现',
    fPrimeDone === 'done' && ['waiting', 'transcribe', 'segment'].every(phase => fPhases.some(p => p?.phase === phase))
      && fPhases.some(p => p?.state === 'parsing' && p?.zone === true)
      && fPhases.some(p => p?.main === 'parsing'),
    JSON.stringify({ phases: fPhases, done: fPrimeDone }));
  await shot('F-prime-import-done');
  const fPrimeDoneLayout = await query(`
    const video = document.querySelector('[data-ref="player"] video');
    const de = document.documentElement;
    return {
      dropZone: !!document.querySelector('.drop-zone'),
      videoZone: !!document.querySelector('[data-ref="player"] .video-zone'),
      currentSrc: video?.currentSrc ?? '',
      videoWidth: video?.videoWidth ?? 0,
      sw: de.scrollWidth,
      iw: window.innerWidth,
      ...window.__e2eImportLayout(),
    };
  `);
  T('F′-2b 预览已加载源且有画面',
    fPrimeDoneLayout?.currentSrc !== '' && fPrimeDoneLayout?.videoWidth > 0,
    JSON.stringify(fPrimeDoneLayout));
  // F′-2c 预览限高：舞台 height 必须 = clamp(260px, 40vh, 400px) 生效（上限取 400 与 40vh 较小者），
  // 画面落在舞台内、页面无竖向滚动、解析进度区在视口内。解析中（用户现场：视频撑满全宽把进度挤出屏幕）
  // 与完成态各测一次。E2E 视口 1180×820；F′-1 idle 基线 sh = ih（A07-1180 import idle 实测 820/820），
  // 故用绝对口径 sh ≤ ih + 2，并同时要求不比 idle 基线多出滚动。
  const fPrimeClampOk = layout => !!layout?.stage && layout.stage.height >= 260 - 1
    && layout.stage.height <= 400 + 1 && layout.stage.height <= Math.round(layout.ih * 0.4) + 1;
  const fPrimeNoScroll = layout => !!layout && layout.sh <= layout.ih + 2 && layout.sh <= fPrimeIdle.sh + 2;
  const fPrimeRectVisible = (rect, ih) => !!rect && rect.width > 0 && rect.height > 0 && rect.top < ih;
  const fPrimeDoneProgressVisible = !!fPrimeDoneLayout
    && fPrimeRectVisible(fPrimeDoneLayout.spine, fPrimeDoneLayout.ih)
    && fPrimeRectVisible(fPrimeDoneLayout.actions, fPrimeDoneLayout.ih);
  const fPrimeParsingLayout = [...fPhases].reverse().find(p => p?.state === 'parsing' && p?.zone === true)?.layout ?? null;
  const fPrimeParsingProgressVisible = !!fPrimeParsingLayout
    && fPrimeRectVisible(fPrimeParsingLayout.spine, fPrimeParsingLayout.ih)
    && fPrimeRectVisible(fPrimeParsingLayout.phaseList, fPrimeParsingLayout.ih)
    && fPrimeRectVisible(fPrimeParsingLayout.meter, fPrimeParsingLayout.ih);
  const fPrimeLayoutBrief = (layout, progressVisible) => layout && {
    media: layout.media, stage: layout.stage, video: layout.video, inside: layout.inside,
    sh: layout.sh, ih: layout.ih, spine: layout.spine, phaseList: layout.phaseList, meter: layout.meter,
    actions: layout.actions, clampOk: fPrimeClampOk(layout), noScroll: fPrimeNoScroll(layout), progressVisible,
  };
  T('F′-2c 导入页预览限高、画面落在舞台内、无页面滚动',
    fPrimeDoneLayout?.media === 'video' && fPrimeClampOk(fPrimeDoneLayout) && fPrimeDoneLayout?.inside === true
      && fPrimeNoScroll(fPrimeDoneLayout) && fPrimeDoneProgressVisible === true
      && fPrimeParsingLayout?.media === 'video' && fPrimeClampOk(fPrimeParsingLayout) && fPrimeParsingLayout?.inside === true
      && fPrimeNoScroll(fPrimeParsingLayout) && fPrimeParsingProgressVisible === true,
    JSON.stringify({
      idle: { sh: fPrimeIdle.sh, ih: fPrimeIdle.ih },
      done: fPrimeLayoutBrief(fPrimeDoneLayout, fPrimeDoneProgressVisible),
      parsing: fPrimeLayoutBrief(fPrimeParsingLayout, fPrimeParsingProgressVisible),
      parsingSamples: fPhases.map(p => ({ state: p?.state, zone: p?.zone, hasStage: !!p?.layout?.stage })),
    }));
  const mainMedia = (await readRows('media')).find(m => m.fileName === 'e2e-import-main.webm');
  const fPrimeDoneDom = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      summary: document.querySelector('.summary')?.textContent ?? '',
      sentences: !!document.querySelector('[data-act="sentences"]'),
      dictation: !!document.querySelector('[data-act="dictation"]'),
    };
  `);
  await query(`document.querySelector('[data-act="sentences"]')?.click()`);
  await sleep(900);
  const fPrimeSet = (await readRows('sets')).find(s => s.mediaId === mainMedia?.id);
  const fPrimeNav = await query(`
    return {
      hash: location.hash,
      summary: document.querySelector('.summary')?.textContent ?? '',
      sentences: !!document.querySelector('[data-act="sentences"]'),
      dictation: !!document.querySelector('[data-act="dictation"]'),
    };
  `);
  T('F′-3 done 摘要/双出口跳句单且 set 未确认',
    fPrimeDoneDom?.state === 'done'
      && fPrimeDoneDom?.summary.includes('3 句') === true
      && fPrimeDoneDom?.summary.includes('faster-whisper · e2e-small') === true
      && fPrimeDoneDom?.sentences === true
      && fPrimeDoneDom?.dictation === true
      && fPrimeNav?.hash === `#/sentences/${mainMedia?.id}`
      && fPrimeSet?.confirmed === false,
    JSON.stringify({ done: fPrimeDoneDom, nav: fPrimeNav, set: fPrimeSet }));
  cliStub.jobResponses = [];
  cliStub.jobResponse = { phase: 'transcribe', pct: 40 };
  await reloadNav('#/import', 1200);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-cancel-1.webm');
  await waitFor(() => importCardState(), value => value === 'parsing', 3000);
  await shot('F-prime-import-parsing');
  await query(`document.querySelector('[data-act="cancel"]')?.click()`);
  await sleep(300);
  const fCancel = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      notice: document.querySelector('[data-notice]')?.textContent ?? '',
      zone: !!document.querySelector('[data-ref="player"] .video-zone'),
    };
  `);
  cliJobStatusCalls = 0;
  await sleep(1600);
  T('F′-4 取消立即回 ready、保留文件且停止轮询',
    fCancel?.state === 'ready' && fCancel?.notice.includes('已取消') === true
      && fCancel?.zone === true && cliJobStatusCalls === 0,
    JSON.stringify({ dom: fCancel, jobCalls: cliJobStatusCalls }));
  const fDraft = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      status: document.querySelector('[data-status]')?.textContent ?? '',
      phaseList: !!document.querySelector('[data-progress-list]'),
      meter: document.querySelector('[data-meter]')?.textContent,
      meterBar: !!document.querySelector('[data-progress]'),
    };
  `);
  T('F′-5 草稿态不显示解析进度',
    fDraft?.state === 'ready' && fDraft?.status.includes('未开始解析') === true
      && fDraft?.phaseList === false && fDraft?.meterBar === false,
    JSON.stringify(fDraft));
  cliStub.parseResponses = [{ status: 500, body: { error: '解析排队失败：E2E 注入' } }];
  const retryParseCallsBefore = cliParseCalls;
  await reloadNav('#/import', 1200);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-retry.webm');
  await waitFor(() => importCardState(), value => value === 'error', 3000);
  const fRetryError = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      error: document.querySelector('[data-error]')?.textContent ?? '',
      file: document.querySelector('[data-ref="file-in"]')?.files?.length ?? -1,
    };
  `);
  const retrySetBrowserFileCalls = setBrowserFileCalls;
  cliStub.parseResponses = [];
  await query(`document.querySelector('[data-act="parse"]')?.click()`);
  await waitFor(() => importCardState(), value => value === 'parsing', 3000);
  const retryParseCallsDelta = cliParseCalls - retryParseCallsBefore;
  const fRetryReady = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      file: document.querySelector('[data-ref="file-in"]')?.files?.length ?? -1,
      parseCalls: ${retryParseCallsDelta},
    };
  `);
  T('F′-6 解析失败重试复用文件',
    fRetryError?.state === 'error' && fRetryError?.error.includes('解析排队失败') === true
      && setBrowserFileCalls === retrySetBrowserFileCalls && fRetryReady?.state === 'parsing'
      && fRetryReady?.file === fRetryError?.file,
    JSON.stringify({ error: fRetryError, ready: fRetryReady, setBrowserFileCalls }));
  cliStub.pingMode = 'fail';
  await reloadNav('#/import', 1400);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-cancel-2.webm');
  await waitFor(() => importCardState(), value => value === 'cli-off', 3000);
  // cli-off 是 ready 上的叠加态：卡片刚翻到 cli-off 时文件可能仍在播放探测（媒体区是 .probe-hint、无视频区），
  // 立刻量布局会偶发量到探测态（run9 实测 videoZone:false）。这里等「探测结束、预览视频区挂上」再量，断言本身不变。
  for (let i = 0; i < 20; i++) {
    const zoneMounted = await query(`return !!document.querySelector('[data-ref="player"] .video-zone')`);
    if (zoneMounted === true) break;
    await sleep(200);
  }
  const fCliOff = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      text: document.body.textContent ?? '',
      json: !!document.querySelector('[data-act="json"]'),
      reconnect: !!document.querySelector('[data-act="reconnect"]'),
    };
  `);
  const fCliOffLayout = await query(`
    const de = document.documentElement;
    return {
      dropZone: !!document.querySelector('.drop-zone'),
      videoZone: !!document.querySelector('[data-ref="player"] .video-zone'),
      sw: de.scrollWidth,
      iw: window.innerWidth,
    };
  `);
  await shot('F-prime-import-cli-off');
  T('F′-14 done/cli-off 无选择占位',
    fPrimeDoneLayout?.dropZone === false && fPrimeDoneLayout?.videoZone === true
      && fPrimeDoneLayout?.sw <= fPrimeDoneLayout?.iw
      && fCliOffLayout?.dropZone === false && fCliOffLayout?.videoZone === true
      && fCliOffLayout?.sw <= fCliOffLayout?.iw,
    JSON.stringify({ done: fPrimeDoneLayout, cliOff: fCliOffLayout }));
  cliStub.pingMode = 'ok';
  await query(`document.querySelector('[data-act="reconnect"]')?.click()`);
  await sleep(500);
  const fReconnectProbe = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      error: document.querySelector('[data-error]')?.textContent ?? '',
      notice: document.querySelector('[data-notice]')?.textContent ?? '',
      cliChip: document.querySelector('.chip-good,.chip-bad')?.textContent ?? '',
    };
  `);
  await waitFor(() => importCardState(), value => value === 'parsing', 6000);
  T('F′-7 CLI 离线提示与恢复自动解析',
    fCliOff?.state === 'cli-off' && fCliOff?.text.includes('cd cli && ./serve.sh') === true
      && fCliOff?.json === true && fCliOff?.reconnect === true,
    JSON.stringify({ cliOff: fCliOff, reconnect: fReconnectProbe }));
  await setBrowserFile('[data-ref="json-in"]', 'e2e-import.sentences.json', 'json');
  await waitFor(() => importCardState(), value => value === 'done', 3000);
  T('F′-8 cli-off 手动 JSON 兜底到 done', await importCardState() === 'done');
  const cancelMedia = (await readRows('media')).find(m => m.fileName === 'e2e-import-cancel-2.webm');
  const cancelSet = (await readRows('sets')).find(s => s.mediaId === cancelMedia?.id);
  await query(`document.querySelector('[data-act="dictation"]')?.click()`);
  await sleep(900);
  const fDictationSet = (await readRows('sets')).find(s => s.id === cancelSet?.id);
  const fDictationHash = await evl('location.hash');
  T('F′-9 直接听写确认句单',
    fDictationHash === `#/dictation/${cancelMedia?.id}` && fDictationSet?.confirmed === true,
    JSON.stringify({ hash: fDictationHash, set: fDictationSet }));

  cliStub.jobResponses = [];
  cliStub.jobResponse = { phase: 'transcribe', pct: 25 };
  cliStub.parseResponses = [];
  await reloadNav('#/import', 1200);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-offline.webm');
  await waitFor(() => importCardState(), value => value === 'parsing', 3000);
  cliStub.pingMode = 'fail';
  cliStub.jobMode = 'offline';
  await waitFor(() => importCardState(), value => value === 'cli-off', 5000);
  const fOffline = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      reconnect: !!document.querySelector('[data-act="reconnect"]'),
      cliChip: document.querySelector('.chip-bad')?.textContent ?? '',
    };
  `);
  cliStub.pingMode = 'ok';
  delete cliStub.jobMode;
  await waitFor(() => importCardState(), value => value === 'parsing', 6000);
  const fOfflineRestored = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      reconnect: !!document.querySelector('[data-act="reconnect"]'),
    };
  `);
  T('F′-10 解析中 serve 掉线可恢复并自动重开',
    fOffline?.state === 'cli-off' && fOffline?.reconnect === true
      && fOffline?.cliChip.includes('CLI 未连接') === true
      && fOfflineRestored?.state === 'parsing' && fOfflineRestored?.reconnect === false,
    JSON.stringify({ offline: fOffline, restored: fOfflineRestored }));

  cliStub.pingMode = 'ok';
  delete cliStub.jobMode;
  cliStub.parseResponses = [];
  cliStub.jobResponse = { phase: 'done', pct: 100 };
  cliStub.jobResponses = [
    { phase: 'queued', pct: 0 },
    { phase: 'transcribe', pct: 40 },
    { phase: 'build', pct: 70 },
    { phase: 'done', pct: 100 },
  ];
  const brokenParseCallsBefore = cliParseCalls;
  const brokenMediaBefore = (await readRows('media')).length;
  await setBrowserFile('[data-ref="file-in"]', 'e2e-broken.mp4', 'broken');
  await waitFor(() => importCardState(), value => value === 'unplayable', 5000);
  const fBroken = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      media: document.querySelector('[data-ref="player"] .video-zone')?.dataset.media ?? null,
      stageVisible: getComputedStyle(document.querySelector('[data-ref="player"] .video-stage') ?? document.body).display !== 'none',
      controls: !!document.querySelector('[data-ref="player"] .player-controls'),
      file: document.querySelector('[data-ref="file-in"]')?.files?.length ?? -1,
      parseCalls: ${cliParseCalls - brokenParseCallsBefore},
      mediaRows: ${(await readRows('media')).length},
    };
  `);
  T('F′-15a 不可播放文件拦截且不建草稿 / 不调解析',
    fBroken?.state === 'unplayable' && fBroken.media === 'none' && fBroken.stageVisible === false
      && fBroken.controls === false
      && fBroken.parseCalls === 0 && fBroken.mediaRows === brokenMediaBefore,
    JSON.stringify({ dom: fBroken, mediaBefore: brokenMediaBefore, parseBefore: brokenParseCallsBefore }));
  await query(`document.querySelector('[data-act="parse-anyway"]')?.click()`);
  await waitFor(() => importCardState(), value => value === 'done', 6500);
  const fBrokenParsed = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      title: document.querySelector('.work-head h2')?.textContent ?? '',
      parseCalls: ${cliParseCalls - brokenParseCallsBefore},
      mediaRows: ${(await readRows('media')).length},
      summary: document.querySelector('.summary')?.textContent ?? '',
    };
  `);
  T('F′-15b 仍然解析后可完成',
    fBrokenParsed?.state === 'done' && fBrokenParsed.parseCalls === 1
      && fBrokenParsed.mediaRows === brokenMediaBefore + 1
      && fBrokenParsed.title.includes('解析完成') === true
      && fBrokenParsed.summary.includes('句单来源') === true,
    JSON.stringify(fBrokenParsed));

  cliStub.jobMode = 'missing';
  cliStub.jobResponse = null;
  cliStub.jobResponses = [];
  await reloadNav('#/import', 1200);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-missing.webm');
  await waitFor(() => importCardState(), value => value === 'error', 5200);
  const fMissing = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      error: document.querySelector('[data-error]')?.textContent ?? '',
    };
  `);
  T('F′-11 连续 404 判任务丢失',
    fMissing?.state === 'error' && fMissing?.error.includes('任务丢失') === true,
    JSON.stringify(fMissing));

  cliStub.pingMode = 'ok';
  cliStub.jobMode = 'missing';
  cliStub.jobResponse = null;
  cliStub.jobResponses = [];
  await reloadNav('#/import', 1200);
  await setBrowserFile('[data-ref="file-in"]', 'e2e-import-missing-real-text.webm');
  await waitFor(() => importCardState(), value => value === 'error', 5200);
  const fMissingReal = await query(`
    return {
      state: document.querySelector('[data-ref="card"]')?.dataset.state,
      error: document.querySelector('[data-error]')?.textContent ?? '',
    };
  `);
  T('F′-12 404 status + 真实 serve 文案判任务丢失',
    fMissingReal?.state === 'error' && fMissingReal?.error.includes('任务丢失') === true
      && fMissingReal?.error.includes('本机 CLI 里已找不到这个解析任务') === true,
    JSON.stringify(fMissingReal));
  T('F′-13 导入流程无 JS 异常', jsExceptions.length === 0 && jsLogErrors.length === 0,
    [...jsExceptions, ...jsLogErrors].join(' | ').slice(0, 240));
  await send('Fetch.disable');
  cliStub = null;

  // ---------- I Console + 批 2 冒烟 ----------
  section('I Console');
  await nav('#/sentences/e2e-media-pending', 1000);
  T('I2 #/sentences/:setId 可加载无异常', await evl('document.title') === 'DictBee · 句单核对', await evl('document.title'));
  T('I3 全程无 JS 异常', jsExceptions.length === 0 && jsLogErrors.length === 0, [...jsExceptions, ...jsLogErrors].join(' | ').slice(0, 240));

  // ---------- H 持久化 ----------
  section('H 持久化');
  const beforeReloadCounts = await dbCounts();
  await nav('#/home', 1200);
  const beforeCards = await query(`
    return [...document.querySelectorAll('article.course')].map(c => c.dataset.mediaId).sort();
  `);
  await nav('#/home', 700);
  await reloadNav('#/home', 1600);
  const afterReloadCounts = await dbCounts();
  const afterCards = await query(`
    return [...document.querySelectorAll('article.course')].map(c => c.dataset.mediaId).sort();
  `);
  T('H1 刷新后素材卡仍在', JSON.stringify(beforeCards) === JSON.stringify(afterCards) && afterCards.length >= 4, JSON.stringify({ before: beforeCards, after: afterCards }));
  T('H2 刷新后 segments / attempts / settings 行数不变', JSON.stringify(beforeReloadCounts) === JSON.stringify(afterReloadCounts), JSON.stringify({ before: beforeReloadCounts, after: afterReloadCounts }));
  await shot('H-home');

  // ---------- K5 批 5 行为回归 ----------
  section('K5 批 5 行为回归');
  const k5Seeded = await seedK5Courses();
  await reloadNav('#/home', 1800);
  const k5Card = async id => query(`
    const card = document.querySelector('article.course[data-media-id="${id}"]');
    const go = card?.querySelector('.go a');
    return {
      exists: !!card, meta: card?.querySelector('.meta')?.textContent ?? '',
      pageNo: card?.querySelector('.course-page-no')?.textContent.trim() ?? '',
      progress: card?.querySelector('.prog-row span')?.textContent ?? '',
      href: go?.getAttribute('href') ?? null, goText: go?.textContent.trim() ?? '',
    };
  `);

  // DIC-025：检查态离开先落库，且不重复保存。
  await reloadNav('#/dictation/k5-check', 1800);
  await focusInput();
  await typeText('not right');
  await ENTER();
  await waitFor(async () => query(`
    return { state: document.querySelector('.dict-page')?.dataset.state, banner: !document.querySelector('[data-ref="result-banner"]')?.hidden };
  `), value => value.state === 'checking' && value.banner === true, 5000);
  await query(`document.querySelector('a[href="#/review/k5-check"]')?.click()`);
  const k5CheckLeave = await waitFor(async () => ({
    hash: await evl('location.hash'),
    attempts: (await readRows('attempts')).filter(r => r.segmentId === 'k5-check:0'),
  }), value => value.hash === '#/review/k5-check' && value.attempts.length === 1, 6000);
  const k5ReviewText = await waitFor(async () => evl('document.body.textContent'),
    text => text.includes('1 / 1 句已听写') && text.includes('没听对'), 5000);
  T('K5-DIC-025a 检查态结束复盘先保存且恰一次',
    k5CheckLeave.hash === '#/review/k5-check' && k5CheckLeave.attempts.length === 1
      && k5ReviewText.includes('1 / 1 句已听写') && k5ReviewText.includes('没听对'),
    JSON.stringify({ hash: k5CheckLeave.hash, attempts: k5CheckLeave.attempts.length, review: k5ReviewText.slice(0, 180) }));
  await shot('K5-DIC-025-checking-leave');

  await reloadNav('#/dictation/k5-typing', 1800);
  await focusInput();
  await typeText('still typing');
  await query(`document.querySelector('a[href="#/review/k5-typing"]')?.click()`);
  await waitFor(async () => evl('location.hash'), value => value === '#/review/k5-typing', 5000);
  const k5TypingAttempts = (await readRows('attempts')).filter(r => r.segmentId === 'k5-typing:0');
  T('K5-DIC-025b 打字态离开不落库', k5TypingAttempts.length === 0, k5TypingAttempts.length);

  // DIC-024：游标只在 remaining 范围内的句子上更新。
  await reloadNav('#/dictation/k5-cursor?segId=k5-cursor:0', 1800);
  const k5OutOfScopeSet = (await readRows('sets')).find(r => r.id === 'k5-cursor');
  T('K5-DIC-024a 范围外深链不改游标', k5OutOfScopeSet?.cursor?.segId === 'k5-cursor:2' && k5OutOfScopeSet?.cursor?.scopeKey === 'remaining',
    JSON.stringify(k5OutOfScopeSet?.cursor));
  await reloadNav('#/dictation/k5-cursor?segId=k5-cursor:1', 1800);
  const k5InScopeSet = (await readRows('sets')).find(r => r.id === 'k5-cursor');
  T('K5-DIC-024b 范围内句更新游标', k5InScopeSet?.cursor?.segId === 'k5-cursor:1' && k5InScopeSet?.cursor?.scopeKey === 'remaining',
    JSON.stringify(k5InScopeSet?.cursor));

  // NAV-012 / IMP-018：0 词句不进听写总量，句单页显示固定标签。
  await reloadNav('#/home', 1800);
  const k5EmptyCard = await waitFor(() => k5Card('k5-empty'), value => value.exists === true, 5000);
  await reloadNav('#/dictation/k5-empty', 1800);
  const k5EmptyBar = await query(`
    return {
      text: document.querySelector('.bar-progress')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
      done: document.querySelector('[data-ref="bar-done"]')?.textContent ?? '',
      total: document.querySelector('[data-ref="seg-total"]')?.textContent ?? '',
      segNo: document.querySelector('[data-ref="seg-no"]')?.textContent ?? '',
    };
  `);
  T('K5-NAV-012a 课程卡与听写页不计 0 词句',
    k5EmptyCard.progress === '0 / 1 句' && k5EmptyCard.goText.includes('继续 · 第 1 句')
      && k5EmptyBar.done === '0' && k5EmptyBar.total === '1' && k5EmptyBar.segNo === '1'
      && /^已听\s*0\s*\/\s*1$/.test(k5EmptyBar.text),
    JSON.stringify({ card: k5EmptyCard, bar: k5EmptyBar }));
  await reloadNav('#/sentences/k5-empty', 1600);
  const k5NoText = await query(`
    const row = document.querySelector('.paper-row[data-seg-id="k5-empty:0"]');
    return {
      exists: !!row, no: row?.querySelector('.no')?.textContent.trim() ?? '',
      label: row?.querySelector('.no-text')?.textContent ?? null,
    };
  `);
  T('K5-IMP-018 0 词句保留原始序号并显示固定标签',
    k5NoText.exists === true && k5NoText.no === '01' && k5NoText.label === '无文字 · 不进入听写',
    JSON.stringify(k5NoText));
  await shot('K5-IMP-018-no-text');

  // HOME-002：已完成但有 all 游标的课仍进入续读带。
  await idb(`
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('dictbee', 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('sets', 'readwrite');
      const req = tx.objectStore('sets').get('k5-home-done');
      req.onsuccess = () => {
        if (!req.result) { tx.abort(); return; }
        tx.objectStore('sets').put({ ...req.result, lastActiveAt: Date.now() + 1000 });
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  `);
  await reloadNav('#/home', 1800);
  const k5Resume = await query(`
    const a = document.querySelector('.resume a');
    return { href: a?.getAttribute('href') ?? null, text: a?.textContent.replace(/\\s+/g, ' ').trim() ?? '' };
  `);
  T('K5-HOME-002 已完成带游标进入续读带', k5Resume.href === '#/dictation/k5-home-done?scope=all' && k5Resume.text.includes('继续 · 第 2 句'),
    JSON.stringify(k5Resume));

  // REV-005 / REV-011：完成态复盘也按 all 游标给续听入口。
  await reloadNav('#/review/k5-home-done', 1800);
  const k5ReviewResume = await waitFor(async () => query(`
    const a = document.querySelector('.bar-actions a');
    return { href: a?.getAttribute('href') ?? null, text: a?.textContent.replace(/\\s+/g, ' ').trim() ?? '' };
  `), value => value.href !== null && value.text !== '', 5000);
  const k5ReviewBody = await evl('document.body.textContent');
  T('K5-REV-005 复盘顶栏按游标续听',
    k5ReviewResume.href === '#/dictation/k5-home-done?scope=all' && k5ReviewResume.text.includes('继续 · 第 2 句')
      && !k5ReviewBody.includes('继续听写 ·'),
    JSON.stringify({ resume: k5ReviewResume, body: k5ReviewBody.slice(0, 220) }));

  // ids 游标：课程卡续听入口保留显式 ids。
  await reloadNav('#/home', 1800);
  const k5IdsCard = await k5Card('k5-ids');
  T('K5-IDS 游标课程卡 href 带 ids', k5IdsCard.href === '#/dictation/k5-ids?ids=k5-ids%3A0,k5-ids%3A1',
    JSON.stringify(k5IdsCard));

  // KEY-005 / IMP-007：列表层 Enter、保存后焦点、脏草稿确认。
  await reloadNav('#/sentences/k5-key', 1800);
  await waitFor(() => query(`return document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null`),
    value => value === 'k5-key:0', 5000);
  await evl(`document.querySelector('.paper-row[data-current="true"]')?.focus()`);
  await ENTER();
  const k5AfterEnter = await query(`
    return { current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null };
  `);
  T('K5-KEY-005 页体 Enter 选中下一句', k5AfterEnter.current === 'k5-key:1', JSON.stringify(k5AfterEnter));
  await query(`
    if (!document.querySelector('[data-ref="text-in"]')) {
      document.querySelector('.paper-row[data-seg-id="k5-key:1"] [data-act="edit"]')?.click();
    }
  `);
  await sleep(350);
  await evl(`(() => {
    const area = document.querySelector('[data-ref="text-in"]');
    area.value = 'Saved by K5.';
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await query(`document.querySelector('[data-act="save"]')?.click()`);
  const k5AfterSave = await waitFor(async () => query(`
    return {
      panel: !!document.querySelector('.edit-panel'),
      activeMatchesRow: document.activeElement?.matches('.paper-row[data-current]') ?? false,
      activeRow: document.activeElement?.dataset.segId ?? null,
    };
  `), value => value.panel === false && value.activeMatchesRow === true && value.activeRow === 'k5-key:1', 5000);
  await ENTER();
  const k5NextRow = (await readRows('segments')).find(r => r.id === 'k5-key:2');
  const k5AfterSaveEnter = await waitFor(() => query(`
    return {
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null,
      panel: !!document.querySelector('.edit-panel'),
      panelRow: document.querySelector('.edit-panel')?.closest('.paper-row')?.dataset.segId ?? null,
      areaValue: document.querySelector('.paper-row[data-current] .edit-panel textarea[data-ref="text-in"]')?.value ?? null,
      oldEditFocused: document.activeElement === document.querySelector('.paper-row[data-seg-id="k5-key:1"] [data-act="edit"]'),
      activeTag: document.activeElement?.tagName.toLowerCase() ?? '',
      activeRow: document.activeElement?.closest('.paper-row')?.dataset.segId ?? null,
    };
  `), value => value.current === 'k5-key:2' && value.panel === true
    && value.panelRow === 'k5-key:2' && value.areaValue === k5NextRow?.text, 5000);
  const k5SavedRow = (await readRows('segments')).find(r => r.id === 'k5-key:1');
  T('K5-IMP-007 保存后焦点回当前句行，再 Enter 下一句',
    k5AfterSave.panel === false && k5AfterSave.activeMatchesRow === true && k5AfterSave.activeRow === 'k5-key:1'
      && k5AfterSaveEnter.current === 'k5-key:2' && k5AfterSaveEnter.panel === true
      && k5AfterSaveEnter.panelRow === 'k5-key:2'
      && k5AfterSaveEnter.areaValue === k5NextRow?.text
      && k5AfterSaveEnter.oldEditFocused === false
      && k5SavedRow?.text === 'Saved by K5.',
    JSON.stringify({ dom: k5AfterSave, afterEnter: k5AfterSaveEnter, idb: { saved: k5SavedRow?.text, next: k5NextRow?.text } }));
  await query(`document.querySelector('.paper-row[data-seg-id="k5-key:1"] [data-act="edit"]')?.click()`);
  await sleep(350);
  await evl(`(() => {
    const area = document.querySelector('[data-ref="text-in"]');
    area.value = 'Dirty K5 draft.';
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evl(`document.querySelector('.paper-row[data-current="true"]')?.focus()`);
  await ENTER();
  const k5Dirty = await query(`
    return {
      bar: !!document.querySelector('.dirty-bar'),
      current: document.querySelector('.paper-row[data-current="true"]')?.dataset.segId ?? null,
    };
  `);
  T('K5-KEY-005b 脏草稿页体 Enter 出确认条且不改行', k5Dirty.bar === true && k5Dirty.current === 'k5-key:1',
    JSON.stringify(k5Dirty));

  // IMP-019：同名媒体内容不同导入为两门课，并保留原课。
  const k5JsonA = {
    ...e2eJson, media: { ...e2eJson.media, fileName: 'k5-duplicate-name.wav', durationMs: 100 },
    sentences: [{ index: 0, startMs: 120, endMs: 1800, text: 'First duplicate import.', confidence: 0.94, source: 'asr' }],
  };
  const k5JsonB = {
    ...e2eJson, media: { ...e2eJson.media, fileName: 'k5-duplicate-name.wav', durationMs: 100 },
    sentences: [{ index: 0, startMs: 120, endMs: 1800, text: 'Second duplicate import.', confidence: 0.93, source: 'asr' }],
  };
  await send('Fetch.enable', { patterns: [{ urlPattern: 'http://127.0.0.1:8765/*', requestStage: 'Request' }] });
  cliStub = { jobId: 'j-e2e', pingMode: 'ok', parseResponses: [], jobResponses: [], jobResponse: { phase: 'done', pct: 100 }, resultStatus: 200, resultBody: k5JsonA };
  cliStub.jobResponses = [{ phase: 'queued', pct: 0 }, { phase: 'transcribe', pct: 40 }, { phase: 'build', pct: 70 }, { phase: 'done', pct: 100 }];
  await reloadNav('#/import', 1200);
  const k5ImportCardState = () => query(`
    return document.querySelector('[data-ref="card"]')?.dataset.state
      ?? document.querySelector('main.import-page')?.dataset.state;
  `);
  const k5ImportBefore = (await readRows('sets')).length;
  await setBrowserFile('[data-ref="file-in"]', 'k5-duplicate-name.wav', 'wav', 'K5 A');
  await waitFor(() => k5ImportCardState(), value => value === 'done', 8000);
  cliStub.resultBody = k5JsonB;
  cliStub.jobResponses = [{ phase: 'queued', pct: 0 }, { phase: 'transcribe', pct: 40 }, { phase: 'build', pct: 70 }, { phase: 'done', pct: 100 }];
  await setBrowserFile('[data-ref="file-in"]', 'k5-duplicate-name.wav', 'wav', 'K5 B');
  await waitFor(() => k5ImportCardState(), value => value === 'done', 8000);
  const k5ImportSummary = await query(`
    return {
      summary: document.querySelector('.summary')?.textContent ?? '',
      warning: document.querySelector('.guide-warn p')?.textContent ?? '',
    };
  `);
  const k5DuplicateMedia = (await readRows('media')).filter(r => r.fileName === 'k5-duplicate-name.wav');
  T('K5-IMP-019 同名不同内容新建课程并提示',
    k5DuplicateMedia.length === 2 && (await readRows('sets')).length === k5ImportBefore + 2
      && k5ImportSummary.warning.includes('同名文件内容不同：已新建课程，原课程保留'),
    JSON.stringify({ media: k5DuplicateMedia.map(r => ({ id: r.id, hash: r.fileHash })), dom: k5ImportSummary }));

  // IMP-019 去重：同名同内容回旧课，不新建课程。
  cliStub.resultBody = k5JsonA;
  cliStub.jobResponses = [{ phase: 'queued', pct: 0 }, { phase: 'transcribe', pct: 40 }, { phase: 'build', pct: 70 }, { phase: 'done', pct: 100 }];
  const k5SameMediaBefore = (await readRows('media')).filter(r => r.fileName === 'k5-duplicate-name.wav').length;
  const k5SameSetsBefore = (await readRows('sets')).length;
  await setBrowserFile('[data-ref="file-in"]', 'k5-duplicate-name.wav', 'wav', 'K5 A');
  await waitFor(() => k5ImportCardState(), value => value === 'done', 8000);
  const k5SameSummary = await query(`
    return {
      warning: document.querySelector('.guide-warn p')?.textContent ?? '',
    };
  `);
  const k5SameMedia = (await readRows('media')).filter(r => r.fileName === 'k5-duplicate-name.wav');
  const k5SameSetsAfter = (await readRows('sets')).length;
  T('K5-IMP-019b 同名同内容导入去重回旧课',
    k5SameMediaBefore === 2 && k5SameMedia.length === 2
      && k5SameSetsBefore === k5SameSetsAfter
      && !k5SameSummary.warning.includes('同名文件内容不同：已新建课程，原课程保留'),
    JSON.stringify({ media: k5SameMedia.map(r => ({ id: r.id, hash: r.fileHash })), dom: k5SameSummary, sets: { before: k5SameSetsBefore, after: k5SameSetsAfter } }));
  await send('Fetch.disable');
  cliStub = null;

  // M2.6：> 4 MiB 文件用 sizeLe64 || 头/中/尾各 1MiB 的内容指纹做同名校验。
  section('K6 · M2.6 指纹配对口径（> 4 MiB）');
  await send('Fetch.enable', { patterns: [{ urlPattern: 'http://127.0.0.1:8765/*', requestStage: 'Request' }] });
  cliStub = { jobId: 'j-e2e', pingMode: 'ok', parseResponses: [], jobResponses: [], jobResponse: { phase: 'done', pct: 100 }, resultStatus: 200, resultBody: null };
  cliStub.jobResponses = [{ phase: 'queued', pct: 0 }, { phase: 'transcribe', pct: 40 }, { phase: 'build', pct: 70 }, { phase: 'done', pct: 100 }];
  await reloadNav('#/import', 1200);
  const k6ImportCardState = () => query(`
    return document.querySelector('[data-ref="card"]')?.dataset.state
      ?? document.querySelector('main.import-page')?.dataset.state;
  `);
  const k6PositiveJson = {
    ...e2eJson, media: { fileName: 'k6-big.wav', durationMs: K6_MS, sizeBytes: K6_SIZE, fileHash: K6_FP },
    sentences: e2eJson.sentences,
  };
  const k6SetsBefore = (await readRows('sets')).length;
  cliStub.resultBody = k6PositiveJson;
  await setBrowserFile('[data-ref="file-in"]', 'k6-big.wav', 'bigwav');
  await waitFor(() => k6ImportCardState(), value => value === 'done', 8000);
  const k6PositiveDom = await query(`
    return {
      head: document.querySelector('.work-head h2')?.textContent?.trim() ?? '',
      warning: document.querySelector('.guide-warn')?.textContent?.trim() ?? null,
    };
  `);
  const k6PositiveMedia = (await readRows('media')).filter(r => r.fileName === 'k6-big.wav');
  T('K6-IMP-020a 大文件抽样指纹一致导入无警告',
    (await k6ImportCardState()) === 'done'
      && k6PositiveDom?.head === '解析完成'
      && k6PositiveDom?.warning === null
      && k6PositiveMedia.length === 1
      && k6PositiveMedia[0]?.fileHash === K6_FP && k6PositiveMedia[0]?.sizeBytes === K6_SIZE
      && (await readRows('sets')).length === k6SetsBefore + 1,
    JSON.stringify({ media: { hash: k6PositiveMedia[0]?.fileHash, size: k6PositiveMedia[0]?.sizeBytes }, dom: k6PositiveDom }));

  const k6NegativeJson = {
    // 旧句单来自 W，媒体换成同大小不同内容的 W-alt → 必须警告；
    // 若把 W-alt 自己的整文件哈希当旧句单则属合法配对、不应警告（单测 ② 覆盖）。
    ...e2eJson, media: { fileName: 'k6-big-alt.wav', durationMs: K6_MS, sizeBytes: K6_SIZE, fileHash: K6_WHOLE },
    sentences: e2eJson.sentences,
  };
  cliStub.resultBody = k6NegativeJson;
  cliStub.jobResponses = [{ phase: 'queued', pct: 0 }, { phase: 'transcribe', pct: 40 }, { phase: 'build', pct: 70 }, { phase: 'done', pct: 100 }];
  await setBrowserFile('[data-ref="file-in"]', 'k6-big-alt.wav', 'bigwav-alt');
  await waitFor(() => k6ImportCardState(), value => value === 'done', 8000);
  const k6NegativeDom = await query(`
    return {
      warning: document.querySelector('.guide-warn p')?.textContent?.trim() ?? '',
    };
  `);
  const k6NegativeMedia = (await readRows('media')).filter(r => r.fileName === 'k6-big-alt.wav');
  T('K6-IMP-020b 大文件同大小同时长不同内容提示指纹不一致',
    (await k6ImportCardState()) === 'done'
      && k6NegativeDom?.warning?.includes('句单指纹与当前视频不一致') === true
      && k6NegativeMedia[0]?.fileHash !== K6_FP,
    JSON.stringify({ media: { hash: k6NegativeMedia[0]?.fileHash }, dom: k6NegativeDom }));
  await send('Fetch.disable');
  cliStub = null;

  const passed = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok);
  const groups = [...groupCounts.entries()].map(([group, count]) => `${group}:${count}`).join(' ');
  console.log('\n════════ E2E summary ════════');
  console.log(`Ran ${results.length} cases · ${passed} passed · ${failed.length} failed · groups ${groups} · ${((Date.now() - startedAtMs) / 1000).toFixed(1)}s`);
  if (failed.length) {
    console.log('\nFailed cases:');
    failed.forEach(r => console.log(`❌ [${r.group}] ${r.name}\n   detail: ${r.detail}`));
  }
  if (networkErrors.length) console.log(`Network/console noise (not asserted): ${networkErrors.slice(0, 5).join(' | ')}`);
} catch (err) {
  if (err?.message !== 'E2E_STOP_GROUP') {
    console.error('\nFATAL E2E ERROR');
    console.error(err?.stack ?? err);
    if (jsExceptions.length) console.error('JS exceptions:', jsExceptions.join(' | '));
    process.exitCode = 1;
  }
} finally {
  try { ws.close(); } catch { /* already closed */ }
  proc.kill('SIGTERM');
}

if (results.length && results.some(r => !r.ok)) process.exitCode = 1;
