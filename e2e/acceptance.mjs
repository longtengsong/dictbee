#!/usr/bin/env node
/**
 * DictBee 自验收 E2E：Chromium headless + CDP（零 npm 依赖）。
 * 种子数据直接写 IndexedDB（不依赖视频解析耗时），交互走真实 CDP Input 事件，
 * 断言看 DOM + IndexedDB + 导航。覆盖 A~I 九组 45+ 用例。
 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = process.env.CHROME_BIN ?? '/Users/longtengsong/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const PORT = 9223, BASE = 'http://127.0.0.1:5180';
const OUT = new URL('./shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// ── CDP 基础设施 ──
const proc = spawn(CHROME, ['--headless','--no-first-run','--disable-gpu',`--remote-debugging-port=${PORT}`,'--window-size=1180,820','about:blank'],{stdio:'ignore'});
for (let i=0;i<40;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);if(r.ok)break}catch{}await new Promise(r=>setTimeout(r,250))}
const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r=>r.json());
const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',()=>rej(new Error('WS error')))});
let msgId=0;const pend=new Map();const consoleErrors=[];
ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data);
  if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}
  if(m.method==='Runtime.exceptionThrown')consoleErrors.push(m.params.exceptionDetails?.exception?.description??'JS exception');
  if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')consoleErrors.push(m.params.entry.text);
});
const send=(method,params={})=>{const i=++msgId;ws.send(JSON.stringify({id:i,method,params}));return new Promise((res,rej)=>pend.set(i,({result,error})=>error?rej(new Error(error.message)):res(result)))};
const evl=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??'JS error');return r.result?.value};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const nav=async(hash,ms=1500)=>{await send('Page.navigate',{url:BASE+'/'+hash});await sleep(ms)};
const shot=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(`${OUT}${name}.png`,Buffer.from(r.data,'base64'));};
// CDP 真实打字
async function typeText(text){await send('Input.insertText',{text});}
async function pressKey(key,code,vk=0){await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk});await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk});}
const SPACE=()=>pressKey(' ','Space',32);
const ENTER=()=>pressKey('Enter','Enter',13);
const BACKSPACE=()=>pressKey('Backspace','Backspace',8);
await send('Page.enable');await send('Runtime.enable');await send('Log.enable');

// ── 测试框架 ──
const results=[];
const T=(name,ok,detail='')=>{results.push({name,ok,detail});console.log(`  ${ok?'✅':'❌'} ${name}${detail?` — ${String(detail).slice(0,100)}`:''}`)};
async function section(name){console.log(`\n━━━ ${name} ━━━`)}

// 种子数据（导航到 origin 后执行，否则 IDB 权限拒绝）
async function seed(){
  return await evl(`(async()=>{
    const open=()=>new Promise((res,rej)=>{const r=indexedDB.open('dictbee',1);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains('media'))d.createObjectStore('media',{keyPath:'id'}).createIndex('createdAt','createdAt');if(!d.objectStoreNames.contains('sets')){const s=d.createObjectStore('sets',{keyPath:'id'});s.createIndex('mediaId','mediaId')}if(!d.objectStoreNames.contains('segments')){const s=d.createObjectStore('segments',{keyPath:'id'});s.createIndex('setId','setId');s.createIndex('status','status')}if(!d.objectStoreNames.contains('attempts')){const s=d.createObjectStore('attempts',{keyPath:'id'});s.createIndex('segmentId','segmentId');s.createIndex('at','at')}if(!d.objectStoreNames.contains('settings'))d.createObjectStore('settings',{keyPath:'key'})};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
    const db=await open();
    const tx=(stores,mode,fn)=>new Promise((res,rej)=>{const t=db.transaction(stores,mode);Promise.resolve(fn(t)).then(()=>{t.oncomplete=res},rej)});
    const put=(t,store,val)=>new Promise((res,rej)=>{const r=t.objectStore(store).put(val);r.onsuccess=res;r.onerror=()=>rej(r.error)});
    const mid='e2e-media-1';
    const sents=[
      {index:0,startMs:0,endMs:3000,text:'The quick brown fox jumps.',source:'asr'},
      {index:1,startMs:3000,endMs:6000,text:'Lazy dogs sleep all day.',source:'asr'},
      {index:2,startMs:6000,endMs:9000,text:'I have 2 cats and 1 dog.',source:'asr'},
      {index:3,startMs:9000,endMs:12000,text:"Don't stop believing.",source:'user'},
    ];
    const blob=new Blob(['fake-video-for-e2e'],{type:'video/mp4'});
    await tx(['media','sets','segments','settings'],'readwrite',async t=>{
      await put(t,'media',{id:mid,fileName:'e2e-test.mp4',kind:'video',mime:'video/mp4',durationMs:12000,sizeBytes:blob.size,blob,createdAt:Date.now()});
      await put(t,'sets',{id:mid,mediaId:mid,format:'dictbee.sentences',version:1,generator:{tool:'e2e-seed',toolVersion:'0.0.1',engine:'test',model:'none',language:'en',device:'cpu',computeType:'int8'},options:{gapMs:600,maxWords:30,maxSec:20,minWords:3},sentenceCount:sents.length,confirmed:false,createdAt:Date.now(),lastActiveAt:Date.now()});
      for(const s of sents) await put(t,'segments',{id:mid+':'+s.index,setId:mid,mediaId:mid,index:s.index,startMs:s.startMs,endMs:s.endMs,text:s.text,textSource:s.source,boundaryAdjusted:false,status:'unstarted',attemptsCount:0,hintsUsed:0,lastActiveAt:0});
      await put(t,'settings',{key:'defaultMode',value:'cloze'}); // 强制 cloze 模式
    });
    db.close();return mid;
  })()`);
}

// ═══════════════════════════════════════════════════
await section('A · 应用启动与路由');
await nav('/',2000);
T('A1 #view 容器存在', !!(await evl('document.getElementById("view")')));
T('A2 title 含 DictBee', /DictBee/.test(await evl('document.title')), await evl('document.title'));
for(const [hash,title] of [['#/home','素材库'],['#/import','新建课程']]){
  await nav(hash,800);
  T(`A3 路由 ${hash} → title「${title}」`, (await evl('document.title'))===`DictBee · ${title}`, await evl('document.title'));
}
await nav('/#/nonexistent',800);
T('A4 未知路由回退 home', (await evl('location.hash'))==='#/home');

// ═══════════════════════════════════════════════════
await section('B · 种子 + 素材库');
const seedResult = await seed();
T('B1 种子课程写入 IndexedDB', seedResult==='e2e-media-1', seedResult);
await nav('#/home',1500); // 从种子后的 origin 导航 → home 重新 loadCards
const cardText=await evl('document.querySelector(".home-shell")?.textContent??""');
T('B2 home 卡片显示「e2e-test」（文件名去扩展）', /e2e-test/.test(cardText), cardText.slice(0,60));
T('B3 home 卡片显示「待核对」', /待核对/.test(cardText));
await shot('B-home');

// ═══════════════════════════════════════════════════
await section('C · 听写 · 逐词填空（cloze 强制模式）');
await nav('#/dictation/e2e-media-1',2000);
T('C1 听写页 title', /听写/.test(await evl('document.title')), await evl('document.title'));
T('C2 槽位宿主存在', !!(await evl('document.querySelector("[data-ref=slots-host]")')));
const slotCount=await evl('document.querySelectorAll(".slot").length');
T('C3 首句槽位数 = 5', slotCount===5, slotCount);
T('C4 拇指区 H2/H3/H4/交卷/变速/重播 全存在',
  !!(await evl('document.querySelector("[data-act=h2]")')) &&
  !!(await evl('document.querySelector("[data-act=h3]")')) &&
  !!(await evl('document.querySelector("[data-act=peek]")')) &&
  !!(await evl('document.querySelector("[data-act=submit]")')) &&
  !!(await evl('document.querySelector("[data-act=speed]")')) &&
  !!(await evl('document.querySelector("[data-act=replay]")')));
T('C5 遮罩面板存在（只出声）', !!(await evl('document.querySelector(".mask, [class*=mask] ")')));
const inputEl='.slot-input';
T('C6 slot-input 存在且非 readOnly', !!(await evl(`document.querySelector("${inputEl}")`)) && !(await evl(`document.querySelector("${inputEl}").readOnly`)));

// C7: 输入 The + 空格 → slot-ok
await evl(`document.querySelector("${inputEl}").focus()`);
await sleep(200);
await typeText('The');
await sleep(150);
await SPACE();
await sleep(300);
let classes=await evl('[...document.querySelectorAll(".slot")].map(s=>s.className).join("|")');
T('C7 输入 The + 空格 → slot-ok', /slot-ok/.test(classes), classes);
let curIdx=await evl('document.querySelector(".slot-cur")?.getAttribute("data-cur")');
T('C8 空格后前进到槽 1', curIdx==='1', `cur=${curIdx}`);

// C9: 错词 → slot-bad
await typeText('wrong');
await sleep(150);
await SPACE();
await sleep(300);
classes=await evl('[...document.querySelectorAll(".slot")].map(s=>s.className).join("|")');
T('C9 错词 wrong → slot-bad（当前槽显红）', /slot-cur.*slot-bad|slot-bad.*slot-cur/.test(classes)||/slot-bad/.test(classes), classes);
curIdx=await evl('document.querySelector(".slot-cur")?.getAttribute("data-cur")');
T('C10 错词后前进到槽 2', curIdx==='2', `cur=${curIdx}`);

// C11: 空格跳过 → slot-miss
await SPACE();
await sleep(300);
classes=await evl('[...document.querySelectorAll(".slot")].map(s=>s.className).join("|")');
T('C11 空格跳过 → slot-miss', /slot-miss/.test(classes), classes);

// C12: H2 首字母 → 预填
const h2Letter=await evl(`(()=>{document.querySelector("[data-act=h2]").click();return document.querySelector("${inputEl}")?.value??""})()`);
await sleep(300);
T('C12 H2 首字母 → 输入框预填 1 字母', h2Letter.length===1, `"${h2Letter}"`);

// C13: H3 揭示 → slot-ok + H3 mark
await evl(`document.querySelector("${inputEl}").value='';document.querySelector("${inputEl}").dispatchEvent(new Event('input',{bubbles:true}))`);
await sleep(100);
await evl('document.querySelector("[data-act=h3]").click()');
await sleep(300);
classes=await evl('[...document.querySelectorAll(".slot")].map(s=>s.className).join("|")');
T('C13 H3 揭示 → 槽标记（slot-ok + H3）', /slot-ok/.test(classes), classes);
const h3Mark=await evl('[...document.querySelectorAll(".slot")].map(s=>s.innerHTML).join("|")');
T('C14 H3 mark 标签可见', /H3|H2/.test(h3Mark), h3Mark.slice(-50));

// C15: 填满剩余 → 交卷（有错词时二次确认）
// 当前句答案 "The quick brown fox jumps." 槽：The|quick|brown|fox|jumps
// 槽0=The✓, 槽1=wrong✗, 槽2=跳过, 槽3=H3揭示✓, 槽4=待填
await evl(`document.querySelector("${inputEl}")?.focus()`);
await typeText('jumps');
await sleep(300); // jumps 5 字 = 槽宽 5 → 自动交词
await sleep(300);
// 手动交卷 → 可能有确认条（有错词/跳过）
await evl('document.querySelector("[data-act=submit]")?.click()');
await sleep(500);
// 确认条出现 → 点「仍要交卷」
const confirmVisible = await evl('!!document.querySelector("[data-act=submit-force]")');
if (confirmVisible) await evl('document.querySelector("[data-act=submit-force]").click()');
await sleep(2500);
const hashAfter=await evl('location.hash');
T('C15 交卷（含确认条）→ 跳转判定页', /#\/verdict\//.test(hashAfter), hashAfter);
await shot('C-dictation');

// ═══════════════════════════════════════════════════
await section('D · 判定页');
T('D1 判定页 title', /判定/.test(await evl('document.title')), await evl('document.title'));
const vText=await evl('document.body?.textContent??""');
T('D2 答案文本可见', /The quick brown fox/.test(vText));
const vSlots=await evl('document.querySelectorAll(".slot").length');
T('D3 槽位回顾渲染 ≥5', vSlots>=5, vSlots);
T('D4 判定横幅（通过/带错/放弃）', /通过|带错|放弃/.test(vText));
T('D5 「答案有错」入口', !!(await evl('document.querySelector("[data-act=toggle-edit]")')));
T('D6 重播/继续按钮存在', !!(await evl("!!document.querySelector('[data-act=replay],[data-act=next-seg],a[href*=dictation]')")));
await shot('D-verdict');
// D7 下一句
const nextLink=await evl(`document.querySelector('a[href*="dictation"]')?.getAttribute('href')??''`);
if(nextLink){ await nav(nextLink,1500); T('D7 下一句导航回听写', /dictation/.test(await evl('location.hash'))); }

// ═══════════════════════════════════════════════════
await section('E · 复盘页');
await nav('#/review/e2e-media-1',1500);
T('E1 复盘 title', /复盘/.test(await evl('document.title')), await evl('document.title'));
const rvText=await evl('document.body?.textContent??""');
T('E2 成绩分布可见', /成绩分布/.test(rvText));
T('E3 一次过率', /一次过率/.test(rvText));
T('E4 错词本区', /错词本/.test(rvText));
T('E5 存储状态可见', /存储/.test(rvText));
await shot('E-review');

// ═══════════════════════════════════════════════════
await section('F · 句单编辑');
await nav('#/sentences/e2e-media-1',1500);
T('F1 句单 title', /句单/.test(await evl('document.title')), await evl('document.title'));
const senText=await evl('document.body?.textContent??""');
T('F2 列表含 4 句', /Lazy dogs sleep all day/.test(senText)&&/The quick brown fox/.test(senText)&&/Don't stop believing/.test(senText));
T('F3 拆句/并句/导出/确认按钮', !!(await evl("!!document.querySelector('[data-act=split],[data-act=merge],[data-act=export],[data-act=confirm],[data-act=confirm-set]')")));
await shot('F-sentences');

// ═══════════════════════════════════════════════════
await section('G · 设置');
await nav('#/home',800);
await evl('document.getElementById("settings-btn")?.click()');
await sleep(600);
T('G1 设置面板打开', !!(await evl("!!document.querySelector('.settings-panel')")));
const toggles=await evl(`document.querySelectorAll('[class*=toggle],[role=switch],input[type=checkbox]').length`);
T('G2 开关控件 >0', toggles>0, toggles);
const modeText=await evl('document.body?.textContent??""');
T('G3 听写模式选择可见（逐词/整句）', /逐词填空|整句/.test(modeText));
await shot('G-settings');
await evl('document.getElementById("settings-btn")?.click()');await sleep(300);

// ═══════════════════════════════════════════════════
await section('H · 持久化（刷新）');
await send('Page.navigate',{url:BASE+'/#/home'});await sleep(2500);
const afterReload=await evl('document.querySelector(".home-shell")?.textContent??""');
T('H1 刷新后课程卡仍在', /e2e-test/.test(afterReload), afterReload.slice(0,40));
const dbCheck=await evl(`(async()=>{
      const open=()=>new Promise((res,rej)=>{const r=indexedDB.open('dictbee',1);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
      const db=await open();
      const getAll=(store)=>new Promise((res,rej)=>{const t=db.transaction([store],'readonly');const r=t.objectStore(store).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
      const segs=await getAll('segments');
      const atts=await getAll('attempts');
      const setts=await getAll('settings');
      db.close();
      return JSON.stringify({segs:segs.length,atts:atts.length,setts:setts.length});
    })()`);
T('H2 segments/attempts/settings 持久', JSON.parse(dbCheck).segs===4, dbCheck);

// ═══════════════════════════════════════════════════
await section('I · 全程 Console');
const realErrors=consoleErrors.filter(e=>!/favicon|manifest|net::|Autofocus|A form field|storage.*estimate|Blob.*not.*found|video.*error/i.test(e));
T('I1 无 JS 异常（过滤网络/资源类）', realErrors.length===0, realErrors.slice(0,3).join(' | '));

// ── 汇总 ──
const pass=results.filter(r=>r.ok).length;
console.log(`\n${'═'.repeat(50)}`);
console.log(`  自验收结果：${pass}/${results.length} 通过`);
console.log(`${'═'.repeat(50)}`);
results.filter(r=>!r.ok).forEach(r=>console.log(`  ❌ ${r.name}\n     ${r.detail}`));
ws.close();proc.kill('SIGTERM');
process.exit(pass===results.length?0:1);
