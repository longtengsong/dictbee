/**
 * U5 · Home 渲染层（纯模板，零副作用）：设计稿 home.html 的类名照抄拼装，
 * 由 screens/home.ts 的 render(state) 调用。格式化工具 + 卡片/布局模板 + 类型。
 * 「实现补充」样式见 styles/screens/home.css 注释。
 */
import type { InstallEntry } from './a2hs'
import type { UnfinishedJob } from '../cli/client'
import type { Course } from '../storage/repo'

export type MediaRow = Course['media']
export type SetRow = NonNullable<Course['set']>
export type SegmentRow = Course['segments'][number]

export type CardState = 'parsing' | 'pending' | 'active' | 'done'
export type FilterKey = 'all' | 'ongoing' | 'done' | 'todo'

/** 课程卡的渲染模型（job 仅解析中卡填充） */
export interface CardModel {
  media: MediaRow
  set: SetRow | null
  segments: SegmentRow[]
  state: CardState
  passed: number
  total: number
  /** 首个非终态句 index（无 = null） */
  nextIndex: number | null
  firstTry: number
  lastActiveAt: number
  job: UnfinishedJob | null
  /** 解析中卡：连续 PARSE_MISS_LIMIT 次轮询在 /api/jobs 无对应 job（serve 重启丢任务）→ true = 转解析失败 */
  jobLost: boolean
}

export interface HomeState {
  cards: CardModel[]
  filter: FilterKey
  /** CLI 探测结果：true 可达 / false 不可达 / null 未探测（无解析中卡时不探测） */
  cliUp: boolean | null
  /** storage.ok=false = 写-读-删探针（§3.3）失败 → 存储卡警示态（usage 承载人话警示句） */
  storage: { ok: boolean; persisted: boolean | null; usage: string }
  /** 错词本入口落点：最近一次练习课程的 setId（复盘页聚合错词本）；无已建课程 = ''（入口不渲染） */
  latestSetId: string
  /** A2HS 侧栏入口形态（a2hs.ts 判定）：一键安装 / iOS 手动引导 / 不出 */
  install: InstallEntry
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)

const dot = '<span class="dot"></span>'

// ---------- 小工具 ----------

const displayTitle = (m: MediaRow): string => m.fileName.replace(/\.[^.]+$/, '') || m.fileName

const fmtDur = (ms: number): string => {
  if (ms <= 0) return ''
  const s = Math.round(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${m}:${ss}` : `${m}:${ss}`
}

const fmtClock = (d: Date): string =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/** 最近练习：今天/昨天 HH:MM，更早 N 天前 */
function fmtRel(ts: number): string {
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const days = Math.round((startOfToday - new Date(ts).setHours(0, 0, 0, 0)) / 86400000)
  if (days <= 0) return `今天 ${fmtClock(new Date(ts))}`
  if (days === 1) return `昨天 ${fmtClock(new Date(ts))}`
  return `${days} 天前`
}

const extLabel = (m: MediaRow): string => {
  const sub = m.mime.split('/')[1]
  if (sub) return sub
  const dotAt = m.fileName.lastIndexOf('.')
  return dotAt > 0 ? m.fileName.slice(dotAt + 1) : m.kind
}

// ---------- 卡片模板 ----------

/** 解析失败 = CLI 不可达，或可达但任务确认丢失（连续 PARSE_MISS_LIMIT 次无对应 job，§4.6 serve 重启丢 job） */
const isParseFailed = (c: CardModel, cliUp: HomeState['cliUp']): boolean =>
  cliUp === false || (cliUp === true && c.job === null && c.jobLost)

/**
 * 删除入口公共属性（可用性修复：入口显式化）：data-del/data-name 供 home.ts 的二次确认与级联；
 * 解析中卡带 data-job（jobId）→ home.ts 删除前先 cancelJob 停掉本机解析任务。
 */
const delAttrs = (c: CardModel, title: string): string =>
  `data-del="${esc(c.media.id)}" data-name="${esc(title)}"${c.job ? ` data-job="${esc(c.job.jobId)}"` : ''}`

/**
 * 「⬇ 导出」入口（素材库直接导出句单）：仅已建句单的卡渲染（待核对/进行中/已完成；
 * 解析中/失败态 set 未建或在建，无可导）。data-act="export-json" + data-set-id/data-base
 * 仿 delAttrs 交 home.ts 的 root.onclick 委托 → exportAndDownload(setId, baseName)；
 * data-base 与句单编辑页 doExport 同口径（媒体文件名去扩展名，空名兜底 sentences），
 * 下载文件即该页导出的同一 exportSetJson 契约产物。样式内联（home.css 在允许清单外）：
 * 全局 .btn .btn-ghost 令牌 + 尺寸对齐 .del-btn 胶囊（44px 触点、同排右侧）。
 */
const exportBtnHtml = (c: CardModel): string =>
  c.state === 'parsing' || !c.set
    ? ''
    : `<button type="button" class="btn btn-ghost" data-act="export-json" data-set-id="${esc(c.set.id)}" data-base="${esc(c.media.fileName.replace(/\.[^.]+$/, '') || 'sentences')}" title="导出句单 JSON" aria-label="导出课程 ${esc(displayTitle(c.media))} 的句单 JSON" style="min-height:44px;padding:0 12px;gap:5px;font-size:var(--fs-13);font-weight:600;color:var(--muted);border-radius:var(--r-full)"><svg><use href="/icons.svg#i-download"/></svg><span>导出</span></button>`

/**
 * 直接听写出口（U8）：句单已建 → #/dictation/:setId；草稿无句单（解析中）→ 置灰禁用并提示「先完成解析」。
 * 禁用态样式内联（实现补充，缺省 .btn 无 disabled 规则可复用）。
 */
const dictationCta = (setId: string, cls: string, inner: string): string =>
  setId
    ? `<a class="${cls}" href="#/dictation/${esc(setId)}">${inner}</a>`
    : `<button type="button" class="${cls}" disabled title="先完成解析" style="opacity:.45;cursor:not-allowed">${inner}</button>`

function cardHtml(c: CardModel, cliUp: HomeState['cliUp']): string {
  const title = displayTitle(c.media)
  const setId = c.set?.id ?? ''
  const fail = c.state === 'parsing' && isParseFailed(c, cliUp)
  const waiting = c.state === 'parsing' && !fail && c.job === null
  const pct = c.job ? Math.round(c.job.pct) : null
  const chip =
    fail
      ? '<span class="chip chip-bad">解析失败</span>'
      : c.state === 'parsing'
        ? waiting
          ? '<span class="chip chip-accent">等待解析开始…</span>'
          : `<span class="chip chip-accent">解析中 ${pct === null ? '…' : pct}%</span>`
        : c.state === 'pending'
          ? '<span class="chip chip-accent">待核对</span>'
          : c.state === 'done'
            ? '<span class="chip chip-good">已完成</span>'
            : '<span class="chip chip-accent">进行中</span>'
  const meta =
    c.state === 'parsing'
      ? fail
        ? '本机 CLI 未连接或任务丢失 · 可重试解析'
        : waiting
          ? '已提交本机 CLI · 等待任务进入解析队列'
          : 'faster-whisper 转写 + 断句 · 本机 CLI'
      : c.state === 'pending'
        ? `自动解析完成 · ${c.total} 句 · ${esc(c.set?.generator.model ?? '')} 模型`
        : [extLabel(c.media), fmtDur(c.media.durationMs), `${c.total} 句`].filter(Boolean).join(dot)
  const prog =
    c.state === 'done'
      ? `<div class="progress"><i style="width:100%;background:var(--good)"></i></div><span>${c.total}/${c.total} 句</span>`
      : `<div class="progress"><i style="width:${
          c.state === 'parsing' ? (pct ?? 0) : Math.round((c.passed / Math.max(1, c.total)) * 100)
        }%"></i></div><span>${c.state === 'parsing' ? `${pct ?? '…'}%` : `${c.passed}/${c.total} 句`}</span>`
  const go =
    c.state === 'parsing'
      ? fail
        ? `<a class="btn btn-ghost" href="#/import"><svg><use href="/icons.svg#i-replay"/></svg>重试解析</a>`
        : `<span class="chip">完成后：核对句单或直接听写</span>${dictationCta(setId, 'btn btn-ghost', '直接听写')}`
      : c.state === 'pending'
        ? `<a class="btn btn-primary" href="#/sentences/${esc(setId)}"><svg><use href="/icons.svg#i-list"/></svg>核对句单</a>
           ${dictationCta(setId, 'btn btn-ghost', '直接听写')}
           <a class="icon-btn" href="#/sentences/${esc(setId)}" aria-label="编辑句单" title="编辑句单"><svg><use href="/icons.svg#i-list"/></svg></a>`
        : c.state === 'done'
          ? `<a class="btn btn-soft" href="#/review/${esc(setId)}"><svg><use href="/icons.svg#i-chart"/></svg>查看复盘</a>${
              c.firstTry > 0
                ? `<span class="chip chip-honey"><svg><use href="/icons.svg#i-bee"/></svg>一次过 ${c.firstTry}</span>`
                : ''
            }`
          : `${dictationCta(
              setId,
              'btn btn-primary',
              `<svg><use href="/icons.svg#i-play"/></svg>${
                c.nextIndex !== null ? `继续 · 第 ${c.nextIndex + 1} 句` : '继续听写'
              }`,
            )}${c.lastActiveAt > 0 ? `<span class="chip">${fmtRel(c.lastActiveAt)}</span>` : ''}`
  const thumb =
    c.state === 'parsing'
      ? '<p class="pg-pending">正在转写音频…</p><p class="pg-pending">句单生成后显示课文预览</p>'
      : c.segments
          .slice(0, 3)
          .map((s) => `<p>${esc(s.text)}</p>`)
          .join('')
  const thumbRight = c.media.durationMs > 0 ? fmtDur(c.media.durationMs) : c.media.kind.toUpperCase()
  return `
    <article class="card course">
      <div class="thumb">
        <div class="mini-page page-frame">
          <div class="pg-head"><span>${esc(title)}</span><span>${esc(thumbRight)}</span></div>
          ${thumb}
        </div>
      </div>
      <div class="body">
        <div class="row1">${chip}<h2 title="${esc(title)}">${esc(title)}</h2></div>
        <div class="meta">${meta}</div>
        <div class="prog-row">${prog}</div>
        <div class="go">${go}</div>
        <!-- 删除入口显式化（可用性修复）：图标+文字按钮独立成行收在操作行下方右侧，
             不与状态徽章/课名/CTA 抢宽度（右上角方案在窄卡会把课名挤没），四种状态一致可见 -->
        <!-- 卡底操作行：导出（仅已建句单的卡）与删除同排收在右侧（导出 .btn .btn-ghost / 删除 .del-btn，样式内联/实现补充见 home-view.ts 注释） -->
        <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px">${exportBtnHtml(c)}<button type="button" class="del-btn" ${delAttrs(c, title)} aria-label="删除课程：${esc(title)}" title="删除课程"><svg><use href="/icons.svg#i-trash"/></svg><span>删除</span></button></div>
      </div>
    </article>`
}

/**
 * A2HS 侧栏入口（批次 B）：prompt = Chromium beforeinstallprompt 在手 → 一键安装按钮；
 * manual = iOS Safari 无该事件 → 「分享 → 添加到主屏幕」引导行（信息性，不可点）；
 * hidden（standalone 已装 / 环境不支持）→ 不渲染。homes.css 不含按钮变体规则，样式内联（实现补充）。
 */
const installItemHtml = (kind: InstallEntry): string => {
  if (kind === 'prompt') {
    return `<button type="button" data-act="install" title="把 DictBee 装成应用（独立窗口打开，数据仍全在本机）" style="display:flex;align-items:center;gap:12px;min-height:44px;padding:0 14px;border:0;border-radius:var(--r-m);background:none;font:inherit;font-size:var(--fs-15);font-weight:500;color:var(--muted);cursor:pointer;text-align:left;width:100%">
      <svg style="width:20px;height:20px;flex:none"><use href="/icons.svg#i-download"/></svg>安装到主屏幕</button>`
  }
  if (kind === 'manual') {
    return `<span title="在 Safari 底部工具栏点「分享」，再选「添加到主屏幕」" style="display:block;padding:8px 14px 0">
      <span style="display:flex;align-items:center;gap:12px;min-height:32px;font-size:var(--fs-15);font-weight:500;color:var(--ink)">
        <svg style="width:20px;height:20px;flex:none"><use href="/icons.svg#i-download"/></svg>安装到主屏幕</span>
      <small style="display:block;font-size:var(--fs-12);color:var(--muted);padding:2px 0 0 32px">iOS Safari：分享 → 添加到主屏幕</small>
    </span>`
  }
  return ''
}

/**
 * 存储状态卡（批次 B 接线 §3.3 探针）：ok=false = 写-读-删探针失败（无痕 / 配额被禁 / 打不开
 * IndexedDB）→ 警示态「本地存储不可用，进度无法保存」；ok=true 沿用 estimate/persisted 展示。
 * 样式内联（styles/screens/home.css 在本批次允许清单外）。
 */
const storageCardHtml = (st: HomeState['storage']): string => {
  if (!st.ok) {
    return `<div class="storage-card" role="alert" style="border-color:var(--bad)">
      <b style="color:var(--bad)">本地存储 · 不可用</b>
      <div class="row" style="color:var(--bad)"><svg style="color:var(--bad)"><use href="/icons.svg#i-x"/></svg><span>${esc(st.usage)}</span></div>
      <div class="row"><svg style="color:var(--muted)"><use href="/icons.svg#i-help"/></svg><span>可尝试退出无痕模式或清理浏览器存储后刷新</span></div>
    </div>`
  }
  return `
    <div class="storage-card">
      <b>本地存储 · 正常</b>
      <div class="row"><svg><use href="/icons.svg#i-badge"/></svg><span>数据全在本机浏览器 · 无后端</span></div>
      <div class="row"><svg><use href="/icons.svg#i-check"/></svg><span>${st.persisted ? 'persistent storage 已开启' : st.persisted === false ? '持久化未开启' : 'persistent storage 检测中'}</span></div>
      <div class="row"><svg><use href="/icons.svg#i-clock"/></svg><span>${esc(st.usage)}</span></div>
    </div>`
}

function sideHtml(s: HomeState): string {
  return `
    <nav class="side" aria-label="主导航">
      <div class="nav-sec">练习</div>
      <a class="nav-item on" href="#/home"><svg><use href="/icons.svg#i-book"/></svg>素材库</a>
      ${
        s.latestSetId
          ? `<a class="nav-item" href="#/review/${esc(s.latestSetId)}" title="错词本与成绩在最近一次练习课程的复盘页"><svg><use href="/icons.svg#i-target"/></svg>错词本</a>`
          : ''
      }
      ${installItemHtml(s.install)}
      ${storageCardHtml(s.storage)}
    </nav>`
}

/** 整屏模板（§1.1：状态对象 + 显式 render，模板是纯函数） */
export function template(s: HomeState): string {
  const n = s.cards.length
  const ongoing = s.cards.filter((c) => c.state === 'active' || c.state === 'parsing').length
  const visible =
    s.filter === 'all'
      ? s.cards
      : s.cards.filter((c) =>
          s.filter === 'done'
            ? c.state === 'done'
            : s.filter === 'todo'
              ? c.state === 'pending'
              : c.state === 'active' || c.state === 'parsing',
        )
  const keys = ['all', 'ongoing', 'done', 'todo'] as const
  const label: Record<FilterKey, string> = { all: '全部', ongoing: '进行中', done: '已完成', todo: '待核对' }
  const body =
    n === 0
      ? `
      <div class="empty">
        <svg><use href="/icons.svg#i-film"/></svg>
        <h2>还没有课程</h2>
        <p>选一段教材朗读视频，DictBee 在本机自动解析成句单，然后逐句听写。</p>
        <a class="btn btn-primary" href="#/import"><svg><use href="/icons.svg#i-plus"/></svg>新建课程</a>
      </div>`
      : `
      <div class="filters" role="group" aria-label="筛选课程">
        ${keys
          .map(
            (k) =>
              `<button type="button" class="chip${s.filter === k ? ' chip-on' : ''}" data-filter="${k}">${label[k]}</button>`,
          )
          .join('')}
      </div>
      <div class="grid">
        ${visible.map((c) => cardHtml(c, s.cliUp)).join('')}
        <a class="new-card" href="#/import">
          <svg><use href="/icons.svg#i-film"/></svg>
          选视频新建课程 · 自动解析成句单
        </a>
      </div>`
  return `
    <div class="home-shell">
      ${sideHtml(s)}
      <div class="lib">
        <div class="lib-head">
          <h1>素材库</h1>
          <span class="count">${n} 门课 · ${ongoing} 门进行中 · 数据全在本机浏览器</span>
          <span class="grow"></span>
          <a class="btn btn-primary" href="#/import"><svg><use href="/icons.svg#i-plus"/></svg>新建课程</a>
        </div>
        ${body}
        <div class="hint-band">
          <svg><use href="/icons.svg#i-help"/></svg>
          <span>无 CLI 环境的降级兜底（入口已弱化）：手动导入句单 JSON，仍可完成一课 → <a href="#/import">去手动导入</a>。</span>
        </div>
      </div>
    </div>`
}
