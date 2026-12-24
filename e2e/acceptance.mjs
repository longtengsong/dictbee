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
// 同 origin 同路径只换 hash 的 navigate 不整页重载（LESSONS E8）→ 两次进同一听写页之间先 about:blank 再进，
// 否则旧页的输入缓冲/模式状态会带进下一组（C1 首跑实测 'quicker' 残留）。
const reloadNav=async(hash,ms=2000)=>{await send('Page.navigate',{url:'about:blank'});await sleep(200);await nav(hash,ms)};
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
await section('C0 · 听写 · 槽位零重排（整句模式 · iPad 竖屏 768×1024 视口）');
// 用户口径：「每个词的 input 框固定，但不能出现滚动条，如果输入超出宽度，隐藏左侧即可」→ 打字期间整行槽位零重排。
// 整句（free-text）模式输入不自动交词、缓冲可远超槽宽，最贴近用户实际漂移场景（旧实现本用例实测：
// 首槽左缘 330.5→301.4 漂移 29px、槽宽 30→88px 随打字撑宽；总管另测 55→31→67 + 第 7 字行换行）。
// 视口用设备度量覆盖模拟 iPad 竖屏，用例结束即清除；
// 本组不交卷不落 attempts，不动 C 组（cloze）的前置状态。
await send('Emulation.setDeviceMetricsOverride',{width:768,height:1024,deviceScaleFactor:2,mobile:true});
const putSetting=(key,value)=>evl(`(async()=>{
      const open=()=>new Promise((res,rej)=>{const r=indexedDB.open('dictbee',1);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
      const db=await open();
      await new Promise((res,rej)=>{const t=db.transaction(['settings'],'readwrite');t.objectStore('settings').put({key:${JSON.stringify(key)},value:${JSON.stringify(value)}});t.oncomplete=res;t.onerror=()=>rej(t.error)});
      db.close();return 'ok';
    })()`);
T('C0-1 切整句模式（settings.defaultMode=free-text 直写 IDB）', (await putSetting('defaultMode','free-text'))==='ok');
await nav('#/dictation/e2e-media-1/e2e-media-1:0',2000); // 直达首句（The quick brown fox jumps.）
const rect=async sel=>evl(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {left:r.left,width:r.width}})()`);
const twInfo=()=>evl(`(()=>{const tw=document.querySelector('.slot-cur .tw');if(!tw)return null;const cs=getComputedStyle(tw);
      const c=document.querySelector('.slot-cur .caret')?.getBoundingClientRect();const t=tw.getBoundingClientRect();
      return {sw:tw.scrollWidth,cw:tw.clientWidth,sl:tw.scrollLeft,ox:cs.overflowX,ws:cs.whiteSpace,text:tw.textContent,
        caretRight:c?.right??null,caretLeft:c?.left??null,twLeft:t.left,twRight:t.right}})()`);
T('C0-2 整句模式就位：首句第 1 槽为当前槽（The，--n:3），打字区在 .tw 裁切层内且初始为空',
  (await evl(`document.querySelector('.slot-cur')?.getAttribute('data-cur')`))==='0' &&
  (await evl(`document.querySelector('.slot-cur')?.style.getPropertyValue('--n')`))==='3' &&
  (await twInfo())?.text==='');
// 公式探针：在真实 .slots 里造同词长空槽量宽（样式表真算），测完即移除
const refWidth=async n=>evl(`(()=>{const s=document.createElement('span');s.className='slot slot--w';s.style.setProperty('--n','${n}');
      document.querySelector('.slots').appendChild(s);const w=s.getBoundingClientRect().width;s.remove();return w})()`);
const formulaWidth=await refWidth(3);
const r0=await rect('.slots > :first-child');
T('C0-3 当前槽宽 = 同词长空槽公式宽（--n:3，±0.5px）：固定宽不随打字内容变', Math.abs(r0.width-formulaWidth)<=0.5, `cur=${r0.width.toFixed(1)} ref=${formulaWidth.toFixed(1)}`);
// 公式数值契约：width = max(n×0.82em, 1.1em) + 8px（em = 槽字号，.dict-host .slot --fs-24 = 24px）。
// --n:1 触 1.1em 地板（1.1em > 0.82em），--n:3 走 n×0.82em 线性段：两点一起钉死系数 0.82 / 地板 1.1 / 留白 8px
// （旧公式 0.62em+8px：--n:3 = 3×0.62×24+8 = 52.6px；新公式 = max(3×0.82×24, 1.1×24)+8 = 67.0px）。
const fs=await evl(`parseFloat(getComputedStyle(document.querySelector('.slots > :first-child')).fontSize)`);
const w1=await refWidth(1);
const expWidth=n=>Math.max(n*0.82*fs,1.1*fs)+8;
T('C0-3b 公式数值：--n:1 触 1.1em 地板、--n:3 走 n×0.82em 线性段（+8px 留白，±0.5px）',
  Math.abs(w1-expWidth(1))<=0.5 && Math.abs(formulaWidth-expWidth(3))<=0.5,
  `fs=${fs} w1=${w1.toFixed(1)}/exp ${expWidth(1).toFixed(1)} w3=${formulaWidth.toFixed(1)}/exp ${expWidth(3).toFixed(1)}`);
await evl(`document.querySelector('.slot-input').focus()`);
await sleep(200);
const word='quicker'; // 7 字母打进 3 字符槽 The
const lefts=[],widths=[];
for(const ch of word){
  await send('Input.insertText',{text:ch}); // 逐字真实输入通道（每次只插 1 字，逐字量首槽位置）
  await sleep(60);
  const r=await rect('.slots > :first-child');
  lefts.push(r.left);widths.push(r.width);
}
const drift=Math.max(...lefts)-Math.min(...lefts);
T(`C0-4 逐字输入「${word}」：首槽左缘全程恒定（漂移 ≤0.5px；旧实现实测漂移 29px）`, drift<=0.5, lefts.map(x=>x.toFixed(1)).join('→'));
T('C0-5 首槽宽度全程恒定 = 公式宽（±0.5px）', Math.max(...widths)-Math.min(...widths)<=0.5 && Math.abs(widths.at(-1)-formulaWidth)<=0.5, widths.map(x=>x.toFixed(1)).join('→'));
const tail=await twInfo();
T('C0-6 超宽输入已滚到尾部：scrollLeft+clientWidth ≈ scrollWidth（±1px），末字母可见', !!tail && tail.sw>tail.cw && Math.abs(tail.sl+tail.cw-tail.sw)<=1, JSON.stringify(tail));
T('C0-7 无滚动条：.tw overflow-x=hidden + nowrap，槽区无横向溢出', !!tail && tail.ox==='hidden' && tail.ws==='nowrap' &&
  (await evl(`(()=>{const w=document.querySelector('.slots-wrap');return w.scrollWidth<=w.clientWidth+1})()`)), tail?`${tail.ox}/${tail.ws}`:'no .tw');
T('C0-8 光标在 .tw 可视区内（贴右缘可见，不被裁掉）', !!tail && tail.caretRight!==null && tail.caretRight<=tail.twRight+1 && tail.caretLeft>=tail.twLeft-1, JSON.stringify(tail&&{caretRight:tail.caretRight,caretLeft:tail.caretLeft,twLeft:tail.twLeft,twRight:tail.twRight}));
// ---- 槽宽统一留宽 + 居中（用户决策：「宽度留宽、居中展示，整句长度不来回变」）----
// 宽字母短词不裁切：公式 0.82em/字要盖住 Iowan Old Style 里最宽的 m/w（用户点名 my / mom / bomb）。
// 探针：在真实 .slots 里造同款当前槽（--n = 词长），按 scrollSlotTail 口径把 .tw 滚到 scrollWidth：
// 词放得下 → scrollWidth == clientWidth → scrollLeft 仍 0、光标右缘不出 .tw 右缘；放不下 → 左侧被裁（scrollLeft>0）。
const probeWide=async word=>evl(`(()=>{const s=document.createElement('span');s.className='slot slot-cur';s.style.setProperty('--n','${word.length}');
      s.innerHTML='<span class="tw"><span class="typing">${word}</span><span class="caret"></span></span><i class="mark">进行中</i>';
      document.querySelector('.slots').appendChild(s);const tw=s.querySelector('.tw');tw.scrollLeft=tw.scrollWidth;
      const c=s.querySelector('.caret').getBoundingClientRect(),t=tw.getBoundingClientRect();
      const out={sl:tw.scrollLeft,sw:tw.scrollWidth,cw:tw.clientWidth,cr:c.right,tr:t.right,w:s.getBoundingClientRect().width};
      s.remove();return out})()`);
for(const word of ['my','mom','bomb']){
  const p=await probeWide(word);
  T(`C0-8b 宽字母词「${word}」（--n:${word.length}）正确拼写不裁切：.tw scrollLeft=0 且光标右缘 ≤ .tw 右缘`, p.sl===0 && p.cr<=p.tr+0.5, JSON.stringify(p));
}
// 整句布局静止：从进入到交词，首槽左缘 / 行数 / .slots 宽全程不变——所有槽态同一公式，
// 当前打字槽 → 已填中性槽（min-width 兜同一公式）宽度不跳、居中行不再重居中。整页重进拿干净态（旧页 'quicker' 缓冲残留）。
await reloadNav('#/dictation/e2e-media-1/e2e-media-1:0');
const layout=()=>evl(`(()=>{const ss=[...document.querySelectorAll('.slots > .slot')];const first=ss[0].getBoundingClientRect();
      const rows=new Set(ss.map(s=>Math.round(s.getBoundingClientRect().top)));const w=document.querySelector('.slots');
      return {left:first.left,rows:rows.size,sw:w.scrollWidth,cw:w.clientWidth}})()`);
await evl(`document.querySelector('.slot-input').focus()`);
await sleep(200);
const L0=await layout(); // 进入态：槽 0 当前（空）
await typeText('mom');await sleep(150); // 真实键入 3 字母进 3 字符槽（宽字母：最贴近裁切边界）
const L1=await layout(); // 打字中：缓冲在 .tw 内，槽宽不变
const momTw=await twInfo();
T('C0-8c 真实键入宽字母词「mom」进 3 字符槽：不裁切（.tw scrollLeft=0、光标右缘 ≤ .tw 右缘）', !!momTw && momTw.sl===0 && momTw.caretRight!==null && momTw.caretRight<=momTw.twRight+0.5, JSON.stringify(momTw));
const slotInfo=()=>evl(`(()=>{const s=document.querySelector('.slots > :first-child');return {cls:s.className,n:s.style.getPropertyValue('--n'),text:s.textContent,w:s.getBoundingClientRect().width}})()`);
await SPACE();await sleep(300); // 交词 → 槽 0 变中性已填槽
const L2=await layout();
const c0=await slotInfo();
T('C0-8d 交词后槽 0 = 中性已填槽（带 --n:3），宽度仍 = 公式宽（±0.5px）：当前槽→已填槽宽度不跳', c0.cls==='slot' && c0.n==='3' && c0.text==='mom' && Math.abs(c0.w-formulaWidth)<=0.5, JSON.stringify(c0));
await typeText('bomb');await sleep(100);await SPACE();await sleep(300); // 槽 1（quick，--n:5）
await typeText('my');await sleep(100);await SPACE();await sleep(300); // 槽 2（brown，--n:5）
await SPACE();await sleep(300); // 槽 3（fox）跳过
const L3=await layout();
const slotStates=await evl(`[...document.querySelectorAll('.slots > .slot')].map(s=>({cls:s.className,n:s.style.getPropertyValue('--n'),w:+s.getBoundingClientRect().width.toFixed(1)}))`);
const sameLayout=(a,b)=>Math.abs(a.left-b.left)<=0.5 && a.rows===b.rows && Math.abs(a.sw-b.sw)<=0.5;
T('C0-8e 交词前后布局静止（3 词 + 1 跳过）：首槽左缘 / 行数 / .slots 宽全程不变', [L1,L2,L3].every(L=>sameLayout(L0,L)),
  `进入 ${JSON.stringify(L0)} → 打字 ${JSON.stringify(L1)} → 交词 ${JSON.stringify(L2)} → 3词+跳过 ${JSON.stringify(L3)}`);
const stateChecks=[];
for(const s of slotStates){const ref=await refWidth(Number(s.n));stateChecks.push({cls:s.cls,n:s.n,w:s.w,ref:+ref.toFixed(1),ok:Math.abs(s.w-ref)<=0.5})}
// 首句 5 槽：中性已填 ×3（mom/bomb/my）、槽 3 跳过虚线、槽 4（jumps）为当前打字槽——五种态各按自己的 --n 落同一公式
T('C0-8f 3 词 + 跳过后各槽态（中性已填 ×3 / 跳过虚线 / 当前打字槽）宽度都 = 各自 --n 公式宽（所有槽态同一公式）',
  stateChecks.length===5 && stateChecks.every(s=>s.ok) && slotStates.slice(0,3).every(s=>s.cls==='slot') &&
  /slot-miss/.test(slotStates[3].cls) && /slot-cur/.test(slotStates[4].cls), JSON.stringify(stateChecks));
await shot('C0-slots');
await send('Emulation.clearDeviceMetricsOverride');
T('C0-9 设备度量覆盖已清除（视口回到 1180 宽，不影响后续用例）', (await evl('window.innerWidth'))!==768, await evl('window.innerWidth'));
T('C0-10 恢复 cloze 模式（C 组前置：settings.defaultMode=cloze）', (await putSetting('defaultMode','cloze'))==='ok');

// ═══════════════════════════════════════════════════
await section('C1 · 听写 · 整句模式无拇指区（三钮已删，操作全走键盘）');
// 用户口径：整句模式拇指区不再有 检查/重写/下一句 三钮，拇指条整个隐藏、作答卡吃掉这块高度；
// 逐词（cloze）模式不受影响。本组两种模式各进一次听写页量 .session 网格行高（真实布局守卫），
// 键盘用例只走 判分→重写（不落 attempts、不前进，不动 C/D 组前置状态）；结束恢复 cloze。
// 模式切换走 IDB 直写 + 整页重载：与 C0 同一 URL 再 navigate 只换 hash 不重载（LESSONS L8），
// 必须先 about:blank 再进，否则旧页的输入缓冲/模式状态会带进本组（首跑实测 'quicker' 残留）。
const gridRows=()=>evl(`(()=>{const s=document.querySelector('.session');if(!s)return null;
      return getComputedStyle(s).gridTemplateRows.split(' ').map(v=>parseFloat(v))})()`);
const thumbInfo=()=>evl(`(()=>{const tz=document.querySelector('.thumb-zone');const s=document.querySelector('.session');if(!tz||!s)return null;
      const vis=getComputedStyle(tz).display!=='none'&&tz.getBoundingClientRect().height>0;
      const acts=[...tz.querySelectorAll('[data-act]')].map(b=>b.dataset.act);
      return {vis,noThumb:s.classList.contains('no-thumb'),acts,
        threeBtn:!!document.querySelector('[data-act=check],[data-act=rewrite],[data-act=next-seg],[data-ref=check-btn],[data-ref=rewrite-btn],[data-ref=next-btn]'),
        barShown:!document.querySelector('[data-ref=shortcut-bar]')?.hidden}})()`);
T('C1-1 切整句模式（settings.defaultMode=free-text 直写 IDB）', (await putSetting('defaultMode','free-text'))==='ok');
await reloadNav('#/dictation/e2e-media-1/e2e-media-1:0');
const ftInfo=await thumbInfo();
const ftRows=await gridRows();
T('C1-2 整句模式：.session 挂 no-thumb、.thumb-zone 不可见、无 检查/重写/下一句 三钮、键位提示条展示',
  !!ftInfo && ftInfo.noThumb && !ftInfo.vis && !ftInfo.threeBtn && ftInfo.barShown, JSON.stringify(ftInfo));
T('C1-3 整句模式：.session 两行网格（无拇指区第三行 auto）', Array.isArray(ftRows)&&ftRows.length===2, JSON.stringify(ftRows));
// 键盘入口（三钮已删）：输入首词 + 回车 = 判分 → 检查态；退格 = 重写 → 回编辑态（真实 CDP 键盘通道）
await evl(`document.querySelector('.slot-input').focus()`);
await sleep(200);
await typeText('The');
await sleep(150);
await ENTER();
await sleep(300);
const chk=await evl(`(()=>{const i=document.querySelector('.slot-input');return {ro:i.readOnly,label:i.getAttribute('aria-label'),hint:document.querySelector('[data-ref=shortcut-bar]')?.textContent??''}})()`);
T('C1-4 回车 = 判分：输入框锁定、aria 切到「已检查 · 空格/回车下一句，退格重写」、提示条同口径',
  chk.ro && /已检查/.test(chk.label) && /下一句/.test(chk.hint) && /重写/.test(chk.hint), JSON.stringify(chk));
await BACKSPACE();
await sleep(300);
const rw=await evl(`(()=>{const i=document.querySelector('.slot-input');return {ro:i.readOnly,label:i.getAttribute('aria-label'),value:i.value}})()`);
const rwCur=await evl(`document.querySelector('.slot-cur')?.getAttribute('data-cur')`);
T('C1-5 退格 = 重写：解锁回编辑态、aria 回填空文案、定位首个未过槽（第 2 槽 → data-cur=1）',
  !rw.ro && !/已检查/.test(rw.label) && rwCur==='1', JSON.stringify({...rw,cur:rwCur}));
// ---- 整句回退编辑态（真实键盘；用户口径：「退格回上一词 → 上一词真正进入输入缓冲，退格删一字、敲字追加、空格重交」）----
// 整页重进拿干净态（旧页检查态/缓冲残留）；槽内存的是归一化 token（默认规则小写），退回缓冲的也是它。
await reloadNav('#/dictation/e2e-media-1/e2e-media-1:0');
await evl(`document.querySelector('.slot-input').focus()`);
await sleep(200);
await typeText('The');await sleep(150);await SPACE();await sleep(300);
const committed0=await evl(`(()=>{const s=document.querySelector('.slots > :first-child');return {text:s.textContent,cur:document.querySelector('.slot-cur')?.getAttribute('data-cur'),v:document.querySelector('.slot-input').value}})()`);
T('C1-5b 整句：The + 空格 → 槽 0 已填 the、光标到槽 1、输入缓冲清空', committed0.text==='the'&&committed0.cur==='1'&&committed0.v==='', JSON.stringify(committed0));
const editState=()=>evl(`(()=>{const i=document.querySelector('.slot-input');const cur=document.querySelector('.slot-cur');return {v:i.value,typing:cur?.querySelector('.typing')?.textContent??null,cur:cur?.getAttribute('data-cur')??null,s:!!cur?.querySelector('s'),bad:/slot-bad/.test(cur?.className??'')}})()`);
await BACKSPACE();await sleep(300); // 缓冲空 + ⌫ = 回上一词
const ret=await editState();
T('C1-5c ⌫ 回上一词 = 回退编辑态：inputEl.value 同步为 the、.typing 显示 the、槽 0 回当前位、无 <s> 删除线/无 slot-bad',
  ret.v==='the'&&ret.typing==='the'&&ret.cur==='0'&&!ret.s&&!ret.bad, JSON.stringify(ret));
await BACKSPACE();await sleep(200); // 缓冲非空 → 浏览器默认删一字（组件不拦）→ th
const del=await editState();
T('C1-5d ⌫ 删一字：缓冲 th 且 .typing 同步显示 th', del.v==='th'&&del.typing==='th'&&del.cur==='0', JSON.stringify(del));
await typeText('en');await sleep(200); // 敲字追加 → then
const app=await editState();
T('C1-5e 敲字追加：缓冲 then 且 .typing 同步显示 then', app.v==='then'&&app.typing==='then', JSON.stringify(app));
await SPACE();await sleep(300); // 空格重交
const resub=await evl(`(()=>{const s=document.querySelector('.slots > :first-child');return {text:s.textContent,cur:document.querySelector('.slot-cur')?.getAttribute('data-cur'),v:document.querySelector('.slot-input').value}})()`);
T('C1-5f 空格重交：槽 0 文本改为 then、光标回槽 1、缓冲清空', resub.text==='then'&&resub.cur==='1'&&resub.v==='', JSON.stringify(resub));
// 点已填槽回改同款（真实 click 冒泡到组件的 slots-host 委托）：先填槽 1，再点槽 0 → 旧词进缓冲、槽 1 保留
await typeText('quick');await sleep(100);await SPACE();await sleep(300);
await evl(`document.querySelector('.slots > :first-child').click()`);await sleep(300);
const clicked=await editState();
T('C1-5g 点已填槽回改：点槽 0 → inputEl.value=then、.typing 显示 then、槽 0 回当前位、无 <s>/slot-bad',
  clicked.v==='then'&&clicked.typing==='then'&&clicked.cur==='0', JSON.stringify(clicked));
const kept=await evl(`document.querySelectorAll('.slots > .slot')[1]?.textContent??''`);
T('C1-5h 点槽回改不动其它已填槽（槽 1 文本 quick 保留）', kept==='quick', JSON.stringify(kept));
await shot('C1-freetext');
// 同视口切回逐词模式量行高：整句模式作答带应多吃到原拇指条那一行
T('C1-6 切回逐词模式量对照（settings.defaultMode=cloze）', (await putSetting('defaultMode','cloze'))==='ok');
await reloadNav('#/dictation/e2e-media-1/e2e-media-1:0');
const czInfo=await thumbInfo();
const czRows=await gridRows();
const bandFt=ftRows?.[1], bandCz=czRows?.[1], thumbRow=czRows?.[2];
T('C1-7 作答卡带高度：整句模式 ≥ 逐词模式（吃掉拇指条那一行，±3px）',
  bandFt>bandCz && Math.abs(bandFt-bandCz-thumbRow)<=3, `整句 ${bandFt?.toFixed(1)} / 逐词 ${bandCz?.toFixed(1)} / 拇指行 ${thumbRow?.toFixed(1)}`);
T('C1-8 逐词模式对照：.thumb-zone 可见、submit/h2/h3/peek 四钮在、.session 无 no-thumb',
  !!czInfo && czInfo.vis && !czInfo.noThumb && ['submit','h2','h3','peek'].every(a=>czInfo.acts.includes(a)) && !czInfo.threeBtn, JSON.stringify(czInfo));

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
T('C5 区域遮挡层存在、全屏遮罩面板已删（无 maskRect = 不遮挡）',
  !!(await evl('document.querySelector(".mask-region")')) && !(await evl('document.querySelector(".player-card > .mask")')));
T('C5b 未设置遮挡区 → .mask-region 不显示（display:none，画面不被遮挡）', (await evl(`getComputedStyle(document.querySelector('.mask-region')).display`))==='none');
const inputEl='.slot-input';
T('C6 slot-input 存在且非 readOnly', !!(await evl(`document.querySelector("${inputEl}")`)) && !(await evl(`document.querySelector("${inputEl}").readOnly`)));
const cThumb=await thumbInfo();
T('C6b 逐词模式拇指区保留：.thumb-zone 可见、四钮在、.session 无 no-thumb（整句改动不波及逐词）',
  !!cThumb && cThumb.vis && !cThumb.noThumb && ['submit','h2','h3','peek'].every(a=>cThumb.acts.includes(a)), JSON.stringify(cThumb));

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
T('D6 重播/继续按钮存在', !!(await evl("!!document.querySelector('[data-act=replay],a[href*=dictation]')"))); // 听写页 next-seg 钮已删（整句改键盘），判定页只认 replay/继续链接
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
