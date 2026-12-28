/**
 * Home 课程库控制器：IDB 行 + 本轮 job 轮询推导六态书架卡。
 * 本屏不持久化 jobId / 状态；knownJobs 只是为“job 完成即离开 /api/jobs”补一次收尾。
 */
import {
  CliError,
  POLL_INTERVAL_MS,
  cancelJob,
  getJob,
  getJobResult,
  listJobs,
  serveBase,
  startParse,
} from '../cli/client'
import type { JobProgress, UnfinishedJob } from '../cli/client'
import { resumeHref } from '../core/dictation-plan'
import { isDictatable } from '../core/judge'
import { resolveRules } from '../core/normalize'
import { validateSentenceJson } from '../core/sentences'
import { probeStorage } from '../storage/db'
import {
  deleteMedia,
  exportSetJson,
  getCourse,
  getSettings,
  importCourse,
  listMedia,
  setMediaMaskRect,
} from '../storage/repo'
import type { Course } from '../storage/repo'
import { openMaskDialog } from '../components/mask-dialog'
import { showUndoToast } from '../components/undo-toast'
import { template } from './home-view'
import type { CardModel, FilterKey, HomeState } from './home-view'

/** 已知任务连续 N 次不在 /api/jobs，且按 id 也取不到 → 判定任务丢失。 */
export const PARSE_MISS_LIMIT = 5
const DELETE_UNDO_MS = 5000

const state: HomeState = {
  cards: [],
  filter: 'all',
  cliUp: null,
  loadError: null,
  storage: { ok: true, persisted: null, usage: '' },
}

let pollTimer: ReturnType<typeof setInterval> | undefined
let renderSig = ''
let mountSeq = 0
let shell: HTMLElement | null = null
let lifecycle: AbortController | null = null
let ticking = false
/** 本屏渲染过的媒体 Blob URL；路由离开统一释放。 */
const objectUrls = new Map<string, string>()
/** mediaId → 本轮已提交/匹配到的 jobId（不进 IDB）。 */
const knownJobs = new Map<string, string>()
/** mediaId → 连续无对应 job 的轮询次数。 */
const parseMisses = new Map<string, number>()
/** mediaId → 失败原因与详情；刷新重推导，不落库。 */
const failureReasons = new Map<string, { kind: 'cli' | 'lost' | 'job'; detail: string | null }>()
/** 删除撤销期间从渲染列表排除；到期才真正级联删除。 */
const hiddenDeletes = new Set<string>()
const pendingDeletes = new Map<string, { timer: number; jobId: string }>()
let deleteToast: ReturnType<typeof showUndoToast> | null = null

// ---------- 数据装载与六态推导 ----------

function toCard(course: Course, rules: ReturnType<typeof resolveRules>): CardModel {
  const { media, set, segments } = course
  const dictatableSegments = segments.filter((s) => isDictatable(s.text, rules))
  const total = dictatableSegments.length
  const doneCount = dictatableSegments.filter((s) => s.outcome !== null).length
  const next = dictatableSegments.find((s) => s.outcome === null) ?? null
  const cursorSeg = course.set?.cursor
    ? dictatableSegments.find((s) => s.id === course.set?.cursor?.segId) ?? null
    : null
  const resumeSeg = cursorSeg ?? next
  const resumeIndex = resumeSeg ? dictatableSegments.findIndex((s) => s.id === resumeSeg.id) + 1 : total
  const resumeLink = resumeHref(course.set?.id ?? '', course.set?.cursor ?? null)
  const lastActiveAt = Math.max(
    set?.lastActiveAt ?? 0,
    segments.reduce((n, s) => Math.max(n, s.lastActiveAt), 0),
  )
  const failed = failureReasons.get(media.id) ?? null
  const known = knownJobs.has(media.id)
  const parseState: CardModel['state'] = !set
      ? failed
      ? 'failed'
      : state.cliUp === false
        ? 'waiting'
        : known
          ? 'parsing'
          : 'waiting'
    : !set.confirmed
      ? 'pending'
      : total > 0 && doneCount === total
        ? 'done'
        : 'active'
  return {
    media,
    set,
    segments,
    state: parseState,
    doneCount,
    total,
    nextIndex: next ? next.index : null,
    failedCount: dictatableSegments.filter((s) => s.outcome === 'failed').length,
    resumeIndex,
    resumeHref: resumeLink,
    lastActiveAt,
    job: null,
    failure: failed?.kind ?? null,
    failureDetail: failed?.detail ?? null,
  }
}

async function loadCards(): Promise<{ cards: CardModel[]; courseErrors: string[] }> {
  const [allRows, settings] = await Promise.all([listMedia(), getSettings()])
  const rules = resolveRules(settings.normRules, settings.strictNorm)
  const rows = allRows.filter((m) => !hiddenDeletes.has(m.id))
  const courses = await Promise.all(
    rows.map(async (media): Promise<Course | { error: string } | null> => {
      try {
        return await getCourse(media.id)
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
      }
    }),
  )
  const courseErrors = courses
    .filter((course): course is { error: string } => course !== null && 'error' in course)
    .map((failed) => failed.error)
  return {
    cards: courses
      .filter((course): course is Course => course !== null && !('error' in course))
      .map((course) => toCard(course, rules))
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.media.createdAt - a.media.createdAt),
    courseErrors,
  }
}

async function loadStorage(): Promise<HomeState['storage']> {
  try {
    const probe = await probeStorage()
    if (!probe.ok) return { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' }
    const [estimate, persisted] = await Promise.all([
      navigator.storage?.estimate?.(),
      navigator.storage?.persisted?.() ?? null,
    ])
    const usage = estimate?.usage
    return {
      ok: true,
      persisted,
      usage:
        usage != null
          ? `已用 ${usage >= 1073741824 ? `${(usage / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(usage / 1048576))} MB`}`
          : '存储可用',
    }
  } catch {
    return { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' }
  }
}

// ---------- 挂载判活与轮询 ----------

function alive(): boolean {
  return shell !== null && shell.isConnected
}

function stale(seq: number): boolean {
  return seq !== mountSeq || lifecycle?.signal.aborted === true || !alive()
}

function stopPolling(): void {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}

function ensurePolling(root: HTMLElement, seq: number): void {
  const need = seq === mountSeq && alive() && state.cards.some((c) => c.state === 'parsing')
  if (need && pollTimer === undefined) {
    pollTimer = setInterval(() => void tick(root, seq), POLL_INTERVAL_MS)
  } else if (!need) {
    stopPolling()
  }
}

async function fetchJobs(): Promise<UnfinishedJob[] | null> {
  if (lifecycle?.signal.aborted) return null
  try {
    return await listJobs(serveBase(), lifecycle?.signal)
  } catch (err) {
    if (!(err instanceof CliError)) throw err
    return null
  }
}

/** serve 清洗过 fileName；同名多个 job 取进度最高者。 */
function matchJob(fileName: string, jobs: readonly UnfinishedJob[]): UnfinishedJob | null {
  const bare = (s: string): string => s.replace(/[^a-z0-9]+/gi, '')
  const keys = new Set([fileName, fileName.replace(/[^\w.\- ]+/g, '_'), bare(fileName)])
  let best: UnfinishedJob | null = null
  for (const j of jobs) {
    if (!keys.has(j.fileName) && bare(j.fileName) !== bare(fileName)) continue
    if (!best || j.pct > best.pct) best = j
  }
  return best
}

function applyJobs(jobs: readonly UnfinishedJob[] | null): void {
  for (const c of state.cards) {
    if (c.set) continue
    const knownId = knownJobs.get(c.media.id)
    const job = jobs ? (knownId ? jobs.find((j) => j.jobId === knownId) ?? null : matchJob(c.media.fileName, jobs)) : null
    if (!job) {
      c.job = null
      continue
    }
    if (job.phase === 'cancelled') {
      c.job = null
      c.state = 'waiting'
      c.failure = null
      knownJobs.delete(c.media.id)
      parseMisses.delete(c.media.id)
      continue
    }
    if (job.phase === 'error') {
      c.job = job
      c.state = 'failed'
      c.failure = 'job'
      failureReasons.set(c.media.id, { kind: 'job', detail: null })
      knownJobs.delete(c.media.id)
      parseMisses.delete(c.media.id)
      continue
    }
    knownJobs.set(c.media.id, job.jobId)
    parseMisses.delete(c.media.id)
    failureReasons.delete(c.media.id)
    c.job = job
    c.state = 'parsing'
    c.failure = null
  }
}

function applyCliState(): void {
  for (const c of state.cards) {
    if (c.set) continue
    if (state.cliUp === false && c.failure !== 'lost' && c.failure !== 'job') {
      c.state = 'waiting'
      c.failure = 'cli'
      c.job = null
      failureReasons.set(c.media.id, { kind: 'cli', detail: '本机 CLI 未连接' })
    } else if (state.cliUp === true && c.failure === 'cli') {
      failureReasons.delete(c.media.id)
      c.failure = null
      c.state = knownJobs.has(c.media.id) ? 'parsing' : 'waiting'
    }
  }
}

/** job 从未完成列表消失时，先按记住的 id 收终态；取不到才交给 miss 计数。 */
async function recoverJob(seq: number, card: CardModel): Promise<boolean> {
  const jobId = knownJobs.get(card.media.id)
  if (!jobId) return false
  let progress: JobProgress
  try {
    progress = await getJob(serveBase(), jobId, lifecycle?.signal)
  } catch (err) {
    // 不可达保持任务记账；其余（含 404）交 applyMisses 按连续丢失计数。
    return false
  }
  if (stale(seq)) return false
  if (progress.phase === 'cancelled') {
    knownJobs.delete(card.media.id)
    parseMisses.delete(card.media.id)
    return true
  }
  if (progress.phase === 'error') {
    failureReasons.set(card.media.id, { kind: 'job', detail: progress.error ?? null })
    knownJobs.delete(card.media.id)
    parseMisses.delete(card.media.id)
    return true
  }
  if (progress.phase !== 'done') return false
  try {
    const raw = await getJobResult(serveBase(), jobId, lifecycle?.signal)
    if (stale(seq)) return false
    const validated = validateSentenceJson(raw)
    if (!validated.ok) throw new Error(validated.errors.join('；'))
    await importCourse(card.media.id, validated.data)
    knownJobs.delete(card.media.id)
    parseMisses.delete(card.media.id)
    return true
  } catch (err) {
    failureReasons.set(card.media.id, {
      kind: 'job',
      detail: err instanceof Error ? err.message : String(err),
    })
    knownJobs.delete(card.media.id)
    parseMisses.delete(card.media.id)
    return true
  }
}

function applyMisses(parsing: readonly CardModel[]): void {
  const live = new Set(parsing.map((c) => c.media.id))
  for (const id of parseMisses.keys()) if (!live.has(id)) parseMisses.delete(id)
  for (const c of parsing) {
    if (c.job) {
      parseMisses.delete(c.media.id)
      continue
    }
    const next = (parseMisses.get(c.media.id) ?? 0) + 1
    parseMisses.set(c.media.id, next)
    if (next > PARSE_MISS_LIMIT) {
      c.state = 'failed'
      c.failure = 'lost'
      failureReasons.set(c.media.id, { kind: 'lost', detail: null })
    }
  }
}

const uiSig = (): string => JSON.stringify(state)

// ---------- 渲染 ----------

function syncVideos(root: HTMLElement): void {
  root.querySelectorAll<HTMLVideoElement>('video[data-media-id]').forEach((video) => {
    const id = video.dataset.mediaId ?? ''
    if (!id) return
    let url = objectUrls.get(id)
    if (!url) {
      const media = state.cards.find((c) => c.media.id === id)?.media
      if (!media) return
      url = URL.createObjectURL(media.blob)
      objectUrls.set(id, url)
    }
    if (video.src !== url) video.src = url
  })
}

function render(root: HTMLElement): void {
  if (!alive()) return
  root.innerHTML = template(state)
  shell = root.firstElementChild as HTMLElement
  renderSig = uiSig()
  syncVideos(root)
}

function renderIfChanged(root: HTMLElement): void {
  const sig = uiSig()
  if (sig !== renderSig) render(root)
}

function bindEvents(root: HTMLElement): void {
  const signal = lifecycle?.signal
  if (!signal) return
  root.addEventListener(
    'click',
    (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-filter],[data-act]')
      if (!target || target.hasAttribute('disabled')) return
      if (target.dataset.filter) {
        state.filter = (target.dataset.filter ?? 'all') as FilterKey
        render(root)
        return
      }
      const mediaId = target.dataset.mediaId ?? ''
      switch (target.dataset.act) {
        case 'retry-load':
          state.loadError = null
          render(root)
          void refresh(root, mountSeq)
          break
        case 'retry':
          void handleRetry(root, mediaId)
          break
        case 'cancel':
          void handleCancel(root, mediaId, target.dataset.jobId ?? '')
          break
        case 'mask':
          void handleMask(root, mediaId, target.dataset.title ?? '')
          break
        case 'export':
          void handleExport(target.dataset.setId ?? '', target.dataset.base ?? '')
          break
        case 'delete':
          handleDelete(root, mediaId, target.dataset.title ?? '')
          break
      }
    },
    { signal },
  )
}

// ---------- 动作 ----------

async function refresh(root: HTMLElement, seq: number): Promise<void> {
  let cards: CardModel[] = []
  let loadError: string | null = null
  try {
    const loaded = await loadCards()
    cards = loaded.cards
    loadError =
      loaded.courseErrors.length > 0
        ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
        : null
  } catch (error) {
    loadError = `读取课程库失败：${error instanceof Error ? error.message : String(error)}`
  }
  const storage = await loadStorage().catch(() => ({ ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' }))
  if (stale(seq)) return
  state.cards = cards
  state.loadError = loadError
  state.storage = storage
  if (cards.some((c) => !c.set)) {
    const jobs = await fetchJobs()
    if (stale(seq)) return
    state.cliUp = jobs !== null
    if (jobs !== null) for (const [id, reason] of failureReasons) if (reason.kind === 'cli') failureReasons.delete(id)
    try {
      const loaded = await loadCards()
      cards = loaded.cards
      loadError =
        loaded.courseErrors.length > 0
          ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
          : null
    } catch (error) {
      loadError = `读取课程库失败：${error instanceof Error ? error.message : String(error)}`
    }
    if (stale(seq)) return
    state.cards = cards
    state.loadError = loadError
    applyJobs(jobs)
    applyCliState()
  } else {
    state.cliUp = null
    applyJobs(null)
  }
  render(root)
  ensurePolling(root, seq)
}

async function tick(root: HTMLElement, seq: number): Promise<void> {
  if (seq !== mountSeq || ticking || lifecycle?.signal.aborted) return
  if (!alive()) return stopPolling()
  ticking = true
  try {
    if (state.cliUp === true) for (const [id, reason] of failureReasons) if (reason.kind === 'cli') failureReasons.delete(id)
    try {
      const loaded = await loadCards()
      state.cards = loaded.cards
      state.loadError = loaded.courseErrors.length > 0
        ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
        : null
    } catch (error) {
      state.loadError = `读取课程库失败：${error instanceof Error ? error.message : String(error)}`
      renderIfChanged(root)
      return
    }
    if (stale(seq)) return
    const parsing = state.cards.filter((c) => c.state === 'parsing')
    if (parsing.length === 0) {
      parseMisses.clear()
      state.cliUp = null
      applyJobs(null)
      stopPolling()
      renderIfChanged(root)
      return
    }
    const jobs = await fetchJobs()
    if (stale(seq)) return
    if (jobs === null) {
      state.cliUp = false
      applyCliState()
      renderIfChanged(root)
      return
    }
    state.cliUp = true
    try {
      const loaded = await loadCards()
      state.cards = loaded.cards
      state.loadError = loaded.courseErrors.length > 0
        ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
        : null
    } catch (error) {
      state.loadError = `读取课程库失败：${error instanceof Error ? error.message : String(error)}`
      renderIfChanged(root)
      return
    }
    if (stale(seq)) return
    applyJobs(jobs)
    let recovered = false
    for (const card of state.cards.filter((c) => !c.job && !c.set && knownJobs.has(c.media.id))) {
      if (await recoverJob(seq, card)) recovered = true
      if (stale(seq)) return
    }
    if (recovered) {
      const loaded = await loadCards()
      state.cards = loaded.cards
      state.loadError =
        loaded.courseErrors.length > 0
          ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
          : null
      if (stale(seq)) return
    }
    const live = state.cards.filter((c) => c.state === 'parsing')
    applyMisses(live)
    renderIfChanged(root)
    ensurePolling(root, seq)
  } finally {
    ticking = false
  }
}

async function handleRetry(root: HTMLElement, mediaId: string): Promise<void> {
  if (!mediaId || hiddenDeletes.has(mediaId)) return
  const course = await getCourse(mediaId).catch(() => null)
  if (!course || course.set || hiddenDeletes.has(mediaId) || stale(mountSeq)) return
  parseMisses.delete(mediaId)
  failureReasons.delete(mediaId)
  try {
    const { jobId } = await startParse(serveBase(), course.media.blob, course.media.fileName, {}, lifecycle?.signal)
    knownJobs.set(mediaId, jobId)
  } catch (err) {
    if (err instanceof CliError && err.kind === 'unavailable') {
      state.cliUp = false
    } else {
      failureReasons.set(mediaId, {
        kind: 'job',
        detail: err instanceof Error ? err.message : String(err),
      })
      state.cliUp = true
    }
  }
  await refresh(root, mountSeq)
}

async function handleCancel(root: HTMLElement, mediaId: string, jobId = ''): Promise<void> {
  const id = jobId || knownJobs.get(mediaId) || ''
  knownJobs.delete(mediaId)
  parseMisses.delete(mediaId)
  failureReasons.delete(mediaId)
  const card = state.cards.find((c) => c.media.id === mediaId)
  if (card && !card.set) {
    card.job = null
    card.state = 'waiting'
    card.failure = null
    render(root)
  }
  if (id) void cancelJob(serveBase(), id).catch(() => {})
  await refresh(root, mountSeq)
}

async function handleMask(root: HTMLElement, mediaId: string, title: string): Promise<void> {
  if (!mediaId) return
  const course = await getCourse(mediaId).catch(() => null)
  const video = root.querySelector<HTMLVideoElement>(`video[data-media-id="${CSS.escape(mediaId)}"]`)
  if (!course || !video) return
  await openMaskDialog({
    video,
    mediaId,
    title: title || course.media.fileName,
    initial: course.media.maskRect ?? null,
    save: (rect) => setMediaMaskRect(mediaId, rect),
    onDone: () => void refresh(root, mountSeq),
  })
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function handleExport(setId: string, base: string): Promise<void> {
  if (!setId) return
  try {
    const json = await exportSetJson(setId)
    triggerDownload(
      new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }),
      `${base || 'sentences'}.sentences.json`,
    )
  } catch {
    showUndoToast({ message: '导出失败：请稍后重试', durationMs: 5000 })
  }
}

/** 删除 = 视觉先移除 + 5 秒后才级联写库；撤销只清 timer。路由离开不撤销 timer。 */
function handleDelete(root: HTMLElement, mediaId: string, title: string): void {
  if (!mediaId || pendingDeletes.has(mediaId) || hiddenDeletes.has(mediaId)) return
  const jobId = knownJobs.get(mediaId) ?? ''
  hiddenDeletes.add(mediaId)
  state.cards = state.cards.filter((c) => c.media.id !== mediaId)
  render(root)
  const timer = window.setTimeout(() => void finalizeDelete(mediaId), DELETE_UNDO_MS)
  pendingDeletes.set(mediaId, { timer, jobId })
  deleteToast?.dismiss()
  deleteToast = showUndoToast({
    message: `已删除「${title}」`,
    undoLabel: '撤销',
    durationMs: DELETE_UNDO_MS,
    onUndo: async () => {
      const entry = pendingDeletes.get(mediaId)
      if (!entry || stale(mountSeq)) return
      window.clearTimeout(entry.timer)
      pendingDeletes.delete(mediaId)
      hiddenDeletes.delete(mediaId)
      await refresh(root, mountSeq)
    },
  })
}

async function finalizeDelete(mediaId: string): Promise<void> {
  const entry = pendingDeletes.get(mediaId)
  if (!entry) return
  if (entry.jobId) void cancelJob(serveBase(), entry.jobId).catch(() => {})
  pendingDeletes.delete(mediaId)
  hiddenDeletes.delete(mediaId)
  parseMisses.delete(mediaId)
  failureReasons.delete(mediaId)
  knownJobs.delete(mediaId)
  const url = objectUrls.get(mediaId)
  if (url) {
    URL.revokeObjectURL(url)
    objectUrls.delete(mediaId)
  }
  const currentRoot = document.getElementById('view')
  try {
    await deleteMedia(mediaId)
  } catch (error) {
    if (entry.jobId) knownJobs.set(mediaId, entry.jobId)
    showUndoToast({
      message: `删除失败：${error instanceof Error ? error.message : String(error)}`,
      durationMs: 5000,
    })
    if (currentRoot && !stale(mountSeq)) await refresh(currentRoot, mountSeq)
    return
  }
  if (!stale(mountSeq) && currentRoot) {
    try {
      const loaded = await loadCards()
      state.cards = loaded.cards
      state.loadError =
        loaded.courseErrors.length > 0
          ? `读取 ${loaded.courseErrors.length} 门课程失败：${loaded.courseErrors.join('；')}`
          : null
      render(currentRoot)
    } catch (error) {
      state.loadError = `读取课程库失败：${error instanceof Error ? error.message : String(error)}`
      render(currentRoot)
    }
  }
}

// ---------- 生命周期 ----------

function releaseObjectUrls(): void {
  for (const url of objectUrls.values()) URL.revokeObjectURL(url)
  objectUrls.clear()
}

export function homeView(root: HTMLElement): void {
  mountSeq++
  const seq = mountSeq
  deleteToast?.dismiss()
  deleteToast = null
  stopPolling()
  lifecycle?.abort()
  lifecycle = new AbortController()
  lifecycle.signal.addEventListener('abort', releaseObjectUrls, { once: true })
  releaseObjectUrls()
  parseMisses.clear()
  state.filter = 'all'
  state.cliUp = null
  state.loadError = null
  renderSig = ''
  root.innerHTML = '<div class="home-shell"></div>'
  shell = root.firstElementChild as HTMLElement
  bindEvents(root)
  window.addEventListener(
    'hashchange',
    () => {
      deleteToast?.dismiss()
      deleteToast = null
    },
    { signal: lifecycle!.signal },
  )
  void refresh(root, seq)
}
