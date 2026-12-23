#!/usr/bin/env node
// DictBee E2E：Chromium headless + CDP（零 npm 依赖，CDP 返回结构 r.result.result.value）
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = '/Users/longtengsong/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const PORT = 9222, BASE = 'http://127.0.0.1:5180';
const OUT = '/tmp/dictbee-e2e/shots';
mkdirSync(OUT, { recursive: true });

const proc = spawn(CHROME, ['--headless','--no-first-run','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1180,820','about:blank'],{stdio:'ignore'});
for (let i=0;i<40;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);if(r.ok)break}catch{}await new Promise(r=>setTimeout(r,250))}
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r=>r.json());
const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',()=>rej(new Error('WS error')))});
let id=0;const pend=new Map();const consoleErrors=[];
ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data);
  if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}
  if(m.method==='Runtime.exceptionThrown')consoleErrors.push(m.params.exceptionDetails?.exception?.description??'JS exception');
  if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')consoleErrors.push(m.params.entry.text);
});
const send=(method,params={})=>{const i=++id;ws.send(JSON.stringify({id:i,method,params}));return new Promise((res,rej)=>pend.set(i,({result,error})=>error?rej(new Error(error.message)):res(result)))};
const evl=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??'JS error');return r.result?.value};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const navigate=async(url,ms=1500)=>{await send('Page.navigate',{url});await sleep(ms)};
const screenshot=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(`${OUT}/${name}.png`,Buffer.from(r.data,'base64'));console.log(`[shot] ${name}.png`)};
await send('Page.enable');await send('Runtime.enable');
const results=[];const check=(name,ok,detail='')=>{results.push({name,ok,detail});console.log(`  ${ok?'✅':'❌'} ${name}${detail?` — ${detail}`:''}`)};

console.log('\n── T1 · 首页加载 ──');
await navigate(BASE+'/#/home');
let v=await evl('document.title');
check('home 页面加载', v==='DictBee · 素材库', `title="${v}"`);
v=!!(await evl('document.querySelector(".home-shell")'));
check('home 有 .home-shell', v);
await screenshot('T1-home');

console.log('\n── T2 · 素材库空态 ──');
v=(await evl('document.querySelector(".home-shell")?.textContent?.slice(0,300) ?? ""'));
check('空态文案含「导入/新建/没有」',/没有|新建|导入/.test(v), v.slice(0,80));

console.log('\n── T3 · 路由 #/import ──');
await navigate(BASE+'/#/import',1000);
v=!!(await evl('document.querySelector("[class*=import], [class*=file], input[type=file]")'));
check('import 屏有文件入口', v);
v=await evl('document.title');
check('标题翻为新建课程', v==='DictBee · 新建课程', v);
await screenshot('T3-import');

console.log('\n── T4 · 未知路由回退 home ──');
await navigate(BASE+'/#/nonexistent',800);
v=await evl('location.hash');
check('未知路由重定向回 home', v==='#/home', v);

console.log('\n── T5 · 设置面板 ──');
await navigate(BASE+'/#/home',500);
v=!!(await evl('document.getElementById("settings-btn")'));
check('设置按钮存在', v);
if(v){await evl('document.getElementById("settings-btn").click()');await sleep(600);
  v=!!(await evl('document.querySelector("dialog[open],[class*=settings][class*=open],[class*=panel][class*=open],.settings-panel:not([hidden])")'));
  check('设置面板可打开', v);await screenshot('T5-settings');
  await evl('document.getElementById("settings-btn").click()');await sleep(300)}

console.log('\n── T6 · Console 无报错 ──');
await send('Log.enable');
await navigate(BASE+'/#/home',800);
await navigate(BASE+'/#/import',800);
check('无页面 JS 异常/错误日志', consoleErrors.length===0, consoleErrors.join(' | ').slice(0,120));

console.log('\n══ 结果汇总 ══');
const pass=results.filter(r=>r.ok).length;
console.log(`${pass}/${results.length} 通过`);
results.filter(r=>!r.ok).forEach(r=>console.log(`  ❌ ${r.name}: ${r.detail}`));
ws.close();proc.kill('SIGTERM');
process.exit(pass===results.length?0:1);
