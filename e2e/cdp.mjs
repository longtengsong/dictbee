#!/usr/bin/env node
// DictBee E2E 冒烟：Chromium headless-shell + CDP（零 npm 依赖）。
// 只验证新路由壳、设置弹层和 Console；完整种子 / 交互验收走 acceptance.mjs。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME_BIN ?? '/Users/longtengsong/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const PORT = 9222;
const BASE = 'http://127.0.0.1:5180';
const OUT = '/tmp/dictbee-e2e/shots';
mkdirSync(OUT, { recursive: true });

const proc = spawn(CHROME, [
  '--headless', '--no-first-run', '--disable-gpu',
  `--remote-debugging-port=${PORT}`, '--window-size=1180,820', 'about:blank',
], { stdio: 'ignore' });
for (let i = 0; i < 40; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
  await new Promise(r => setTimeout(r, 250));
}
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json());
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', () => reject(new Error('WS error')), { once: true });
});
let id = 0;
const pending = new Map();
const jsExceptions = [];
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    jsExceptions.push(m.params.exceptionDetails?.exception?.description ?? 'JS exception');
  }
});
const send = (method, params = {}) => {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params }));
  return new Promise((resolve, reject) => pending.set(msgId, { resolve, reject }));
};
const evl = async expression => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'JS error');
  return r.result?.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const navigate = async (hash, ms = 1000) => {
  await send('Page.navigate', { url: `${BASE}/${hash}` });
  await sleep(ms);
};
const screenshot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
  console.log(`[shot] ${name}.png`);
};
await send('Page.enable');
await send('Runtime.enable');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

console.log('\n── T1 · 新路由壳 ──');
await navigate('#/home');
check('home title', await evl('document.title') === 'DictBee · 素材库', await evl('document.title'));
check('#view 存在', !!await evl('document.getElementById("view")'));
await screenshot('smoke-home');

console.log('\n── T2 · 五条路由 title ──');
for (const [hash, expected] of [
  ['#/import', 'DictBee · 新建课程'],
  ['#/dictation/e2e-smoke', 'DictBee · 听写'],
  ['#/sentences/e2e-smoke', 'DictBee · 句单核对'],
  ['#/review/e2e-smoke', 'DictBee · 复盘'],
]) {
  await navigate(hash, 700);
  check(`${hash} title`, await evl('document.title') === expected, await evl('document.title'));
}
await navigate('#/e2e-not-a-route', 500);
check('未知路由回 #/home', await evl('location.hash') === '#/home', await evl('location.hash'));

console.log('\n── T3 · 设置弹层 ──');
await navigate('#/home', 700);
await evl('document.getElementById("settings-btn")?.click()');
await sleep(500);
check('设置 role=dialog 打开', await evl('document.querySelector(".settings-panel")?.getAttribute("role")') === 'dialog');
await screenshot('smoke-settings');
await evl('document.querySelector(".settings-panel [data-set-act=\\"close\\"]")?.click()');
await sleep(250);

console.log('\n── T4 · Console 无 JS 异常 ──');
check('无页面 JS 异常', jsExceptions.length === 0, jsExceptions.join(' | ').slice(0, 160));

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length} 通过`);
ws.close();
proc.kill('SIGTERM');
process.exit(pass === results.length ? 0 : 1);
