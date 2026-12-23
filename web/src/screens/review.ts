/**
 * U11 · 复盘页（#/review/:setId · S7 + BR-12 收尾）。
 * 样式源 design/dictation/review.html（类名照抄，css 在 styles/screens/review.css）。
 * 编排层：状态对象 + 显式 render（§1.1）；聚合模型与模板纯函数在 ./review-view。
 *
 * 数据面：该课全部 attempts 经 storage/db 只读薄封装读取（同 U9 先例，repo 未暴露
 * 课程级 attempt 读 API），segments/media 经 repo 公开 API；写操作只经 repo 公开 API：
 * resetSegment（错句重练，重置终态回听写）、deleteMedia（级联清除，BR-12 入口）。
 * 导出 = 内存聚合产物 Blob 下载（错词 CSV / 成绩 JSON），零云端。
 */
import '../styles/screens/review.css'
import type { View } from '../router'
import { STORE, allRows, withTransaction } from '../storage/db'
import type { AttemptRow } from '../storage/db'
import { RepoError, deleteMedia, getCourse, getSettings, listMedia, resetSegment } from '../storage/repo'
import type { Course } from '../storage/repo'
import { aggregateReview, buildExportPayload, wrongWordsCsv } from './review-model'
import type { ReviewModel } from './review-model'
import { barHtml, emptyHtml, leadHtml, screenHtml } from './review-view'
import type { StorageInfo } from './review-view'
import { setBarActHandler, setBarContent, setBarLead } from './app-bar'

const fmtBytes = (bytes: number): string =>
  bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`

interface ReviewState {
  setId: string
  course: Course | null
  model: ReviewModel | null
  storage: StorageInfo
  error: string | null
  notice: string | null
  busy: boolean
}

let state: ReviewState = freshState('')
let host: HTMLElement | null = null

function freshState(setId: string): ReviewState {
  return {
    setId,
    course: null,
    model: null,
    storage: { ok: true, persisted: null, usage: '存储检测中…', quota: '' },
    error: null,
    notice: null,
    busy: false,
  }
}

function showError(err: unknown): void {
  state.error = err instanceof RepoError ? err.errors.join('；') : err instanceof Error ? err.message : String(err)
}

// ---------- 数据装载 ----------

/** 该课全部 attempts（repo 未暴露课程级读 API，按 U9 先例走 db 只读薄封装；getAll 一次 + 按 setId 过滤） */
async function loadAttemptsOfSet(segIds: ReadonlySet<string>): Promise<AttemptRow[]> {
  const rows = await withTransaction([STORE.attempts], 'readonly', (tx) => allRows<AttemptRow>(tx, STORE.attempts))
  return rows.filter((a) => segIds.has(a.segmentId))
}

/** BR-12：存储用量估算（navigator.storage.estimate）+ persist 状态（同 home 侧栏口径） */
async function loadStorage(): Promise<StorageInfo> {
  try {
    const persisted =
      typeof navigator.storage?.persisted === 'function' ? await navigator.storage.persisted() : null
    const est = typeof navigator.storage?.estimate === 'function' ? await navigator.storage.estimate() : null
    const usage = est?.usage != null ? fmtBytes(est.usage) : '存储可用'
    const quota = est?.quota != null ? fmtBytes(est.quota) : ''
    return { ok: true, persisted, usage, quota }
  } catch {
    return { ok: false, persisted: null, usage: '存储不可用', quota: '' }
  }
}

async function bootstrap(): Promise<void> {
  try {
    const course = await getCourse(state.setId)
    if (!host?.isConnected) return
    if (!course || !course.set) {
      state.course = null
      render()
      return
    }
    const [settings, attempts, storage] = await Promise.all([
      getSettings(),
      loadAttemptsOfSet(new Set(course.segments.map((s) => s.id))),
      loadStorage(),
    ])
    if (!host?.isConnected) return
    state.course = course
    state.storage = storage
    const title = course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName
    state.model = aggregateReview(course.set.id, title, course.segments, attempts, settings.normRules)
    render()
  } catch (err) {
    if (!host?.isConnected) return
    showError(err)
    render()
  }
}

// ---------- 渲染 ----------

function render(): void {
  if (!host || !host.isConnected) return
  // 顶栏件收编进壳 app-bar（收尾批次 A · 单顶栏统一）：返回键 + crumb/状态/出口
  setBarLead(leadHtml())
  if (!state.model) {
    setBarContent(`<div class="bar-crumb"><span>复盘</span></div><span class="bar-grow"></span>`)
    host.innerHTML = `<div class="review-host"><main class="review">${emptyHtml(
      state.error ? '复盘载入失败' : '载入中…',
      state.error ? state.error : '',
    )}</main></div>`
    return
  }
  setBarContent(barHtml(state.model, { error: state.error, notice: state.notice, busy: state.busy }))
  host.innerHTML = `
    <div class="review-host">
      <main class="review">${screenHtml(state.model, state.storage)}</main>
    </div>`
}

// ---------- 动作 ----------

function download(name: string, mime: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 错句重练：放弃档句子重置终态（resetSegment，历史不回溯）→ 听写页落点 = 首个重置句（FR-5.3） */
async function retryWrong(): Promise<void> {
  const model = state.model
  if (!model || state.busy || model.retryIds.length === 0) return
  state.busy = true
  state.error = null
  render()
  try {
    for (const id of model.retryIds) await resetSegment(id)
    state.busy = false
    location.hash = `#/dictation/${encodeURIComponent(model.setId)}`
  } catch (err) {
    state.busy = false
    showError(err)
    render()
  }
}

/** BR-12 清除入口（deleteMedia 单事务级联 media→sets→segments→attempts） */
async function clearCourse(): Promise<void> {
  const course = state.course
  if (!course) return
  const name = course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName
  if (!confirm(`清除课程「${name}」？视频、句单与全部练习记录将一并删除，不可恢复。`)) return
  await deleteMedia(course.media.id)
  location.hash = '#/home'
}

async function clearAll(): Promise<void> {
  const count = (await listMedia()).length
  if (!confirm(`清除全部 ${count} 门课程？所有视频、句单与练习记录将一并删除，不可恢复。`)) return
  for (const m of await listMedia()) await deleteMedia(m.id)
  location.hash = '#/home'
}

async function requestPersist(): Promise<void> {
  if (typeof navigator.storage?.persist !== 'function') {
    state.notice = '当前浏览器不支持持久化申请'
    return render()
  }
  const granted = await navigator.storage.persist()
  state.notice = granted ? '已开启持久化存储' : '浏览器暂未授予持久化（多次使用后通常会放行）'
  state.storage = await loadStorage()
  render()
}

function onClick(ev: MouseEvent): void {
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!t || t.dataset.act === undefined) return
  switch (t.dataset.act) {
    case 'retry':
      return void retryWrong()
    case 'export-csv': {
      const m = state.model
      if (m) download(`dictbee-wrong-words-${m.title}.csv`, 'text/csv;charset=utf-8', wrongWordsCsv(m.words))
      return
    }
    case 'export-json': {
      const m = state.model
      if (m) {
        download(
          `dictbee-review-${m.title}.json`,
          'application/json;charset=utf-8',
          JSON.stringify(buildExportPayload(m), null, 2),
        )
      }
      return
    }
    case 'persist':
      return void requestPersist()
    case 'clear-course':
      return void clearCourse().catch((err) => {
        showError(err)
        render()
      })
    case 'clear-all':
      return void clearAll().catch((err) => {
        showError(err)
        render()
      })
  }
}

// ---------- 入口 ----------

export const reviewView: View = (root, params) => {
  host = root
  state = freshState(params.setId ?? '')
  root.innerHTML = `<div class="review-host"><main class="review">${emptyHtml('载入中…')}</main></div>`
  root.onclick = onClick
  // 顶栏在 #view 外（header.app-bar 是兄弟节点），data-act 点击冒泡不进 root.onclick：
  // 壳槽委托接通本屏 onClick（顶栏「导出成绩 JSON」export-json /「错句重练」retry，与屏内
  // 同名 act 同分支）；路由离开经 resetBar 统一清理，重入覆盖注册不累积（照 sentences-edit 同型接线）
  setBarActHandler(onClick)
  void bootstrap()
}
