/**
 * Home 渲染层（纯模板，零 DOM / 零 storage / 零副作用）：
 * 只由 screens/home.ts 的 render(state) 调用；格式化、状态 chip、书页预览都在这里。
 */
import { phaseToStep } from '../cli/client'
import type { JobPhase, ParseStep, UnfinishedJob } from '../cli/client'
import { isDesktop } from '../cli/desktop'
import type { Course } from '../storage/repo'
import { iconHref } from '../components/icons'

export type MediaRow = Course['media']
export type SetRow = NonNullable<Course['set']>
export type SegmentRow = Course['segments'][number]

/** 六态事实源：IDB 行 + 本轮 job 轮询结果；不新增持久化字段。 */
export type CardState = 'waiting' | 'parsing' | 'failed' | 'pending' | 'active' | 'done'
export type FilterKey = 'all' | 'ongoing' | 'done' | 'todo'
export type CardFailure = 'cli' | 'lost' | 'job' | null

export interface CardModel {
  media: MediaRow
  set: SetRow | null
  segments: SegmentRow[]
  state: CardState
  /** outcome !== null 的句数（v2 事实源，不读旧 status）。 */
  doneCount: number
  total: number
  /** 首个 outcome === null 的序号；全部已有听写记录 = null。 */
  nextIndex: number | null
  /** outcome === failed 的句数；只在 > 0 时渲染「只听写没听对的」。 */
  failedCount: number
  /** 续听句号：优先游标句；无游标时沿用首个未完成句。 */
  resumeIndex: number
  /** 续听链接：all / failed 范围保留游标；ids 或无游标回到整课。 */
  resumeHref: string
  lastActiveAt: number
  job: UnfinishedJob | null
  /** 'cli' = 不可达；'lost' = 已知任务连续消失；'job' = CLI 报 error。 */
  failure: CardFailure
  /** 失败的人话/原始原因；只在 failure 非空时展示。 */
  failureDetail: string | null
}

export interface HomeState {
  cards: CardModel[]
  filter: FilterKey
  /** CLI 探测结果：true 可达 / false 不可达 / null 未探测。 */
  cliUp: boolean | null
  /** 素材列表或课程读取失败；null = 加载正常。 */
  loadError: string | null
  storage: { ok: boolean; persisted: boolean | null; usage: string }
}

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)

const dot = '<span class="dot" aria-hidden="true"></span>'

const displayTitle = (m: MediaRow): string => m.fileName.replace(/\.[^.]+$/, '') || m.fileName

const fmtDur = (ms: number): string => {
  if (ms <= 0) return ''
  const seconds = Math.round(ms / 1000)
  const h = Math.floor(seconds / 3600)
  const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')
  const s = String(seconds % 60).padStart(2, '0')
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`
}

const fmtClock = (d: Date): string =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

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
  const at = m.fileName.lastIndexOf('.')
  return at > 0 ? m.fileName.slice(at + 1) : m.kind
}

const stepLabels: Record<ParseStep, string> = {
  waiting: '等待解析开始',
  transcribe: '转写',
  segment: '断句',
  align: '对齐',
  failed: '失败',
  cancelled: '已取消',
}

const phaseText = (job: UnfinishedJob): string => stepLabels[phaseToStep(job.phase as JobPhase)]

const stateChip = (c: CardModel, cliUp: HomeState['cliUp']): string => {
  if (c.failure === 'lost' || c.failure === 'job') {
    return `<span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-help')}"/></svg>解析失败</span>`
  }
  switch (c.state) {
    case 'waiting':
      return `<span class="chip chip-ink">${dot}${cliUp === false ? '等待 CLI' : '等待解析'}</span>`
    case 'parsing':
      return `<span class="chip chip-ink">${dot}解析中 ${c.job ? Math.round(c.job.pct) : 0}%</span>`
    case 'pending':
      return `<span class="chip chip-ink">${dot}待核对</span>`
    case 'active':
      return `<span class="chip chip-honey">${dot}进行中</span>`
    case 'failed':
      return `<span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-help')}"/></svg>解析失败</span>`
    case 'done':
      return `<span class="chip chip-good"><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>已完成</span>`
  }
}

const pageLabel = (c: CardModel): string => {
  if (c.failure === 'lost' || c.failure === 'job') return '失败'
  if (c.state === 'waiting') return '等待'
  if (c.state === 'parsing') return c.job ? phaseText(c.job) : '排队'
  if (c.state === 'pending') return 'p. 1'
  if (c.state === 'active') return `p. ${(c.nextIndex ?? 0) + 1}`
  return '完'
}

/** 桌面态读取 ?desktop=1（只读，无副作用）；浏览器直开 / 测试环境保持原文案。 */
const metaHtml = (c: CardModel): string => {
  if (c.state === 'waiting' || c.state === 'parsing' || c.state === 'failed') {
    const parts =
      c.failure === 'cli'
        ? isDesktop()
          ? ['听写服务未连接', '请重新打开 DictBee']
          : ['本机 CLI 未连接', 'cd cli && ./serve.sh']
        : c.failure === 'lost'
          ? [c.failureDetail ? `任务丢失：${c.failureDetail}` : isDesktop() ? '任务丢失' : '本机 CLI 未连接或任务丢失']
          : c.failure === 'job'
            ? [c.failureDetail ? `解析失败：${c.failureDetail}` : '解析任务返回错误']
            : c.job
              ? [`${phaseText(c.job)} · 本机 CLI`]
              : ['已保存草稿 · 未解析']
    return parts.map((p) => `<span>${esc(p)}</span>`).join(`<span class="dot" aria-hidden="true"></span>`)
  }
  const base = c.state === 'pending' ? ['解析完成', `${c.total} 句`, `${esc(c.set?.generator.model ?? '')} 模型`] : [esc(extLabel(c.media)), fmtDur(c.media.durationMs), `${c.total} 句`]
  return base.filter(Boolean).join(`<span class="dot" aria-hidden="true"></span>`)
}

const progressHtml = (c: CardModel): string => {
  if (c.state === 'waiting') return '<div class="progress"><i style="width:0%"></i></div><span>—</span>'
  if (c.state === 'failed') return ''
  const pct =
    c.state === 'parsing'
      ? (c.job ? Math.round(c.job.pct) : 0)
      : c.state === 'done'
        ? 100
        : Math.round((c.doneCount / Math.max(1, c.total)) * 100)
  return `<div class="progress"><i style="width:${pct}%"></i></div><span>${
    c.state === 'parsing' ? `${pct}%` : `${c.doneCount} / ${c.total} 句`
  }</span>`
}

const previewHtml = (c: CardModel): string => {
  if (!c.set || c.segments.length === 0) {
    return '<p class="pg-pending">正在转写音频…</p><p class="pg-pending">句单生成后显示句子预览</p>'
  }
  return c.segments
    .slice(0, 3)
    .map((s) => `<p>${esc(s.text)}</p>`)
    .join('')
}

const goHtml = (c: CardModel): string => {
  if (c.state === 'waiting' || c.state === 'failed') {
    const label = c.state === 'failed' ? '重试解析' : '重新解析'
    return `<button type="button" class="btn btn-ghost" data-act="retry" data-media-id="${esc(c.media.id)}"><svg aria-hidden="true"><use href="${iconHref('i-replay')}"/></svg>${label}</button>`
  }
  if (c.state === 'parsing') {
    const jobId = c.job?.jobId ?? ''
    return `<button type="button" class="btn btn-ghost" data-act="cancel" data-media-id="${esc(c.media.id)}"${jobId ? ` data-job-id="${esc(jobId)}"` : ''}>取消</button>`
  }
  if (c.state === 'pending') {
    const setId = esc(c.set?.id ?? '')
    return `
      <a class="btn btn-primary" href="#/sentences/${setId}"><svg aria-hidden="true"><use href="${iconHref('i-list')}"/></svg>核对句单</a>
      <a class="btn btn-ghost" href="#/dictation/${setId}">直接听写</a>`
  }
  if (c.state === 'done') {
    const setId = esc(c.set?.id ?? '')
    return `
      <a class="btn btn-primary" href="#/review/${setId}"><svg aria-hidden="true"><use href="${iconHref('i-chart')}"/></svg>查看复盘</a>
      <a class="btn btn-ghost" href="#/dictation/${setId}?scope=all">重新听写</a>`
  }
  return `<a class="btn btn-primary" href="${esc(c.resumeHref)}"><svg aria-hidden="true"><use href="${iconHref('i-play')}"/></svg>继续 · 第 ${c.resumeIndex} 句</a>`
}

function cardHtml(c: CardModel, cliUp: HomeState['cliUp']): string {
  const title = displayTitle(c.media)
  const maskSet = c.media.maskRect ? 'true' : 'false'
  const maskLabel = c.media.maskRect ? '设置遮挡区，已设' : '设置遮挡区'
  const maskTool =
    c.media.kind === 'audio'
      ? ''
      : `
          <button type="button" class="tool tool-mask" data-act="mask" data-media-id="${esc(c.media.id)}" data-title="${esc(title)}" data-mask="${maskSet}" aria-haspopup="dialog" aria-label="${esc(maskLabel)}">
            <svg aria-hidden="true"><use href="${iconHref('i-mask')}"/></svg>设置遮挡区<span class="tool-check" aria-hidden="true"><svg><use href="${iconHref('i-check')}"/></svg></span>
          </button>`
  const exportTool =
    c.set
      ? `<button type="button" class="tool" data-act="export" data-set-id="${esc(c.set.id)}" data-base="${esc(displayTitle(c.media) || 'sentences')}"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出</button>`
      : ''
  const failedTool =
    c.set && c.failedCount > 0 && (c.state === 'active' || c.state === 'done')
      ? `<a class="tool" href="#/dictation/${esc(c.set.id)}?scope=failed"><svg aria-hidden="true"><use href="${iconHref('i-target')}"/></svg>只听写没听对的</a>`
      : ''
  const editTool =
    c.set && (c.state === 'active' || c.state === 'done')
      ? `<a class="tool" href="#/sentences/${esc(c.set.id)}"><svg aria-hidden="true"><use href="${iconHref('i-list')}"/></svg>修改句单</a>`
      : ''
  return `
    <article class="course state-${c.state}" data-state="${c.state}" data-media-id="${esc(c.media.id)}">
      <span class="spine" aria-hidden="true"></span>
      <div class="course-top">${stateChip(c, cliUp)}<span class="course-page-no">${esc(pageLabel(c))}</span></div>
      <div class="mini-page">
        <div class="mp-head"><span>${esc(title)}</span><span>${esc(fmtDur(c.media.durationMs) || '—')}</span></div>
        ${previewHtml(c)}
      </div>
      <div class="course-body">
        <video class="card-video" data-media-id="${esc(c.media.id)}" preload="metadata" playsinline aria-hidden="true"></video>
        <h2 title="${esc(title)}">${esc(title)}</h2>
        <div class="meta">${metaHtml(c)}</div>
        <div class="prog-row">${progressHtml(c)}</div>
        <div class="go">${goHtml(c)}</div>
        <div class="card-tools">
          ${exportTool}
          ${failedTool}
          ${editTool}
          ${maskTool}
          <button type="button" class="tool tool-danger" data-act="delete" data-media-id="${esc(c.media.id)}" data-title="${esc(title)}">
            <svg aria-hidden="true"><use href="${iconHref('i-trash')}"/></svg>删除
          </button>
        </div>
      </div>
    </article>`
}

function resumeHtml(resume: CardModel | null): string {
  if (!resume || !resume.set) return ''
  const no = resume.resumeIndex
  const pct = Math.round((resume.doneCount / Math.max(1, resume.total)) * 100)
  return `
    <section class="resume" aria-label="接着上次">
      <div class="resume-mark"><svg aria-hidden="true"><use href="${iconHref('i-bee')}"/></svg></div>
      <div class="resume-body">
        <div class="eyebrow">接着上次</div>
        <h2>${esc(displayTitle(resume.media))}</h2>
        <p>第 ${no} 句 / 共 ${resume.total} 句${resume.lastActiveAt > 0 ? ` · ${esc(fmtRel(resume.lastActiveAt))}` : ''}</p>
      </div>
      <div class="resume-progress">
        <div class="progress"><i style="width:${pct}%"></i></div>
        <span>${resume.doneCount} / ${resume.total} 句</span>
      </div>
      <a class="btn btn-primary btn-lg" href="${esc(resume.resumeHref)}">继续 · 第 ${no} 句<svg aria-hidden="true"><use href="${iconHref('i-arrow-r')}"/></svg></a>
    </section>`
}

/** active 课可续读；已完成但重练到一半（仍有游标）的课也可续读。 */
function isResumeCandidate(card: CardModel): boolean {
  return card.state === 'active' || (card.state === 'done' && card.set?.cursor?.segId !== undefined)
}

function storageHtml(storage: HomeState['storage']): string {
  if (!storage.ok) {
    return `
      <div class="side-storage" role="alert">
        <div class="storage-title">版权页 · 本地存储</div>
        <div class="storage-row is-bad"><svg><use href="${iconHref('i-x')}"/></svg><span>${esc(storage.usage)}</span></div>
        <div class="storage-row"><svg><use href="${iconHref('i-help')}"/></svg><span>可退出无痕模式后刷新</span></div>
      </div>`
  }
  return `
    <div class="side-storage">
      <div class="storage-title">版权页 · 本地存储</div>
      <div class="storage-row"><svg><use href="${iconHref('i-check')}"/></svg><span>正常 · 数据全在本机浏览器</span></div>
      <div class="storage-row"><svg><use href="${iconHref('i-lock')}"/></svg><span>${storage.persisted ? 'persistent storage 已开启' : storage.persisted === false ? '持久化未开启' : 'persistent storage 检测中'}</span></div>
      <div class="storage-row"><svg><use href="${iconHref('i-clock')}"/></svg><span>${esc(storage.usage)}</span></div>
    </div>`
}

function sideHtml(storage: HomeState['storage']): string {
  const soon = '<span class="nav-soon">即将开放</span>'
  return `
    <nav class="side" aria-label="主导航">
      <div class="side-eyebrow">目录 · CONTENTS</div>
      <a class="nav-item on" href="#/home" aria-current="page"><span class="nav-no">01</span><svg aria-hidden="true"><use href="${iconHref('i-book')}"/></svg>课程库</a>
      <span class="nav-item is-disabled"><span class="nav-no">02</span><svg aria-hidden="true"><use href="${iconHref('i-target')}"/></svg>错词本${soon}</span>
      <span class="nav-item is-disabled"><span class="nav-no">03</span><svg aria-hidden="true"><use href="${iconHref('i-chart')}"/></svg>统计${soon}</span>
      <span class="nav-item is-disabled"><span class="nav-no">04</span><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>备份导出${soon}</span>
      ${storageHtml(storage)}
    </nav>`
}

function loadErrorHtml(loadError: string): string {
  return `
    <div class="load-error" role="alert">
      <span>${esc(loadError)}</span>
      <button type="button" class="tool" data-act="retry-load"><svg aria-hidden="true"><use href="${iconHref('i-replay')}"/></svg>重试</button>
    </div>`
}

/** 桌面态读取 ?desktop=1（只读，无副作用）；浏览器直开 / 测试环境保持原文案。 */
export function template(s: HomeState): string {
  const n = s.cards.length
  const counts = {
    all: n,
    ongoing: s.cards.filter((c) => c.state === 'active' || c.state === 'parsing').length,
    done: s.cards.filter((c) => c.state === 'done').length,
    todo: s.cards.filter((c) => c.state === 'pending').length,
  }
  const keys = ['all', 'ongoing', 'done', 'todo'] as const
  const labels: Record<FilterKey, string> = { all: '全部', ongoing: '进行中', done: '已完成', todo: '待核对' }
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
  const resume = [...s.cards].filter(isResumeCandidate).sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null
  const body =
    s.loadError
      ? loadErrorHtml(s.loadError)
      : n === 0
      ? `
      <div class="empty">
        <svg aria-hidden="true"><use href="${iconHref('i-film')}"/></svg>
        <h2>还没有课程</h2>
        <p>选一段教材朗读视频，DictBee 在本机自动解析成句单，然后逐句听写。</p>
        <a class="btn btn-primary" href="#/import"><svg aria-hidden="true"><use href="${iconHref('i-plus')}"/></svg>新建课程</a>
        <p class="cli-note">${isDesktop() ? '听写服务已内置于 DictBee，可直接新建课程导入。' : '需要本机 CLI：<code>cd cli && ./serve.sh</code>'}</p>
      </div>`
      : `
      ${resumeHtml(resume)}
      <div class="filters" role="group" aria-label="筛选课程">
        ${keys
          .map(
            (k) =>
              `<button type="button" class="chip-btn${s.filter === k ? ' on' : ''}" data-filter="${k}">${labels[k]} <span class="chip-count">${counts[k]}</span></button>`,
          )
          .join('')}
        <span class="grow"></span>
        <span class="filter-note">按最近听写排序</span>
      </div>
      <div class="grid">
        ${visible.map((c) => cardHtml(c, s.cliUp)).join('')}
        <a class="new-card" href="#/import">
          <svg aria-hidden="true"><use href="${iconHref('i-film')}"/></svg>
          <span>选素材新建课程<br>自动解析成句单</span>
        </a>
      </div>
      <p class="colophon">
        <svg aria-hidden="true"><use href="${iconHref('i-help')}"/></svg>
        <span><b>编者注</b>　CLI 不可达时可手动导入句单 JSON，仍可完成一门课程 → <a class="inline-link" href="#/import">去手动导入</a>。</span>
        <span class="grow"></span>
        <span>数据全在本机浏览器</span>
      </p>`
  return `
    <div class="home-shell">
      ${sideHtml(s.storage)}
      <main class="lib">
        <div class="lib-inner">
          <header class="lib-head">
            <div>
              <div class="eyebrow">LIBRARY · 书架</div>
              <h1>课程库</h1>
              <p class="lede">${n} 门课程 · ${counts.ongoing} 门进行中 · 数据全在本机浏览器</p>
            </div>
            <a class="btn ${n === 0 ? 'btn-ghost' : 'btn-primary'}" href="#/import"><svg aria-hidden="true"><use href="${iconHref('i-plus')}"/></svg>新建课程</a>
          </header>
          ${body}
        </div>
      </main>
    </div>`
}
