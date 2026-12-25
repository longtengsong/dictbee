/**
 * 复盘页 controller（#/review/:setId）。
 * 状态对象 + 显式 render；模板 ./review-view、聚合 ./review-model。
 * 写操作只走 repo：resetSegments（勾选重练 / 清成绩）、deleteMedia（删课程）。
 */
import '../styles/screens/review.css'
import { armDanger, type DangerArmHandle } from '../components/confirm'
import { resolveRules } from '../core/normalize'
import { showUndoToast } from '../components/undo-toast'
import type { View } from '../router'
import { STORE, allRows, withTransaction } from '../storage/db'
import type { AttemptRow } from '../storage/db'
import {
  RepoError,
  deleteMedia,
  exportReviewJson,
  getCourse,
  getSettings,
  resetSegments,
} from '../storage/repo'
import type { Course } from '../storage/repo'
import { backHtml, setBarActHandler, setBarContent, setBarLead } from './app-bar'
import { buildReviewModel, wrongWordsCsv } from './review-model'
import type { ReviewModel } from './review-model'
import { barHtml, emptyHtml, screenHtml } from './review-view'
import type { StorageInfo } from './review-view'

const fmtBytes = (bytes: number): string =>
  bytes >= 1_073_741_824
    ? `${(bytes / 1_073_741_824).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1_048_576))} MB`

interface ReviewState {
  setId: string
  course: Course | null
  model: ReviewModel | null
  selectedIds: Set<string>
  storage: StorageInfo
  error: string | null
  notice: string | null
  busy: boolean
}

function freshState(setId: string): ReviewState {
  return {
    setId,
    course: null,
    model: null,
    selectedIds: new Set(),
    storage: { ok: true, persisted: null, usage: '存储检测中…', quota: '' },
    error: null,
    notice: null,
    busy: false,
  }
}

function showError(error: unknown): string {
  return error instanceof RepoError
    ? error.errors.join('；')
    : error instanceof Error
      ? error.message
      : String(error)
}

let state = freshState('')
let host: HTMLElement | null = null
let screenEl: HTMLElement | null = null
let eventSignal: AbortController | null = null
let dangerHandles: DangerArmHandle[] = []
let generation = 0
let unmountObserver: MutationObserver | null = null
let detachFn: (() => void) | null = null

function detach(): void {
  detachFn?.()
  detachFn = null
}

/** 挂载：清旧全局监听 / armDanger handle；router replaceChildren 时由 observer 触发卸载。 */
function attach(root: HTMLElement): number {
  detach()
  generation += 1
  host = root
  state = freshState('')
  eventSignal = new AbortController()
  const signal = eventSignal.signal
  root.addEventListener('click', onClick, { signal })
  root.addEventListener('change', onChange, { signal })

  detachFn = () => {
    eventSignal?.abort()
    eventSignal = null
    for (const handle of dangerHandles) handle.revert()
    dangerHandles = []
    unmountObserver?.disconnect()
    unmountObserver = null
    screenEl = null
    host = null
    setBarActHandler(null)
  }

  unmountObserver = new MutationObserver(() => {
    if (!screenEl?.isConnected) detach()
  })
  return generation
}

async function loadAttemptsOfSet(segIds: ReadonlySet<string>): Promise<AttemptRow[]> {
  if (segIds.size === 0) return []
  const rows = await withTransaction([STORE.attempts], 'readonly', (tx) =>
    allRows<AttemptRow>(tx, STORE.attempts),
  )
  return rows.filter((attempt) => segIds.has(attempt.segmentId)).sort((a, b) => a.seq - b.seq)
}

async function loadStorage(): Promise<StorageInfo> {
  try {
    const persisted =
      typeof navigator.storage?.persisted === 'function' ? await navigator.storage.persisted() : null
    const estimate =
      typeof navigator.storage?.estimate === 'function' ? await navigator.storage.estimate() : null
    return {
      ok: true,
      persisted,
      usage: estimate?.usage != null ? fmtBytes(estimate.usage) : '存储可用',
      quota: estimate?.quota != null ? fmtBytes(estimate.quota) : '',
    }
  } catch {
    return { ok: false, persisted: null, usage: '本地存储不可用', quota: '' }
  }
}

async function loadReview(token: number): Promise<void> {
  try {
    const course = await getCourse(state.setId)
    if (token !== generation || !screenEl?.isConnected) return
    if (!course || !course.set) {
      state.course = null
      state.model = null
      render()
      return
    }

    const [settings, attempts, storage] = await Promise.all([
      getSettings(),
      loadAttemptsOfSet(new Set(course.segments.map((segment) => segment.id))),
      loadStorage(),
    ])
    if (token !== generation || !screenEl?.isConnected) return

    const title = course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName
    state.course = course
    state.storage = storage
    state.model = buildReviewModel({
      setId: course.set.id,
      title,
      segments: course.segments,
      attempts,
      // 与听写判分同源（dictation.ts:96/177/328）：严格模式下复盘重建槽位必须用同一规则
      rules: resolveRules(settings.normRules, settings.strictNorm),
    })
    state.selectedIds = new Set(state.model.retryIds)
    state.busy = false
    render()
  } catch (error) {
    if (token !== generation || !screenEl?.isConnected) return
    state.error = showError(error)
    state.busy = false
    render()
  }
}

function render(): void {
  if (!host || !host.isConnected) return
  unmountObserver?.disconnect()
  for (const handle of dangerHandles) handle.revert()
  dangerHandles = []

  setBarLead(backHtml('返回素材库'))
  if (!state.model) {
    setBarContent('<div class="bar-crumb"><span>复盘</span></div><span class="bar-grow"></span>')
    host.innerHTML = `<div class="review-host">${emptyHtml(
      state.error ? '复盘载入失败' : '载入中…',
      state.error ?? '',
    )}</div>`
    screenEl = host.querySelector<HTMLElement>('.review-host')
  } else {
    setBarContent(barHtml(state.model, state))
    host.innerHTML = `<div class="review-host">${screenHtml(state.model, state.storage, state)}</div>`
    screenEl = host.querySelector<HTMLElement>('main.review-page')
  }

  wireDangerActions()
  syncSelection()
  unmountObserver?.observe(host, { childList: true })
}

function wireDangerActions(): void {
  const token = generation
  const clearScores = screenEl?.querySelector<HTMLButtonElement>('[data-danger="clear-scores"]')
  if (clearScores) {
    dangerHandles.push(
      armDanger(clearScores, {
        confirmLabel: '确认清除全部成绩',
        onConfirm: () => clearAllScores(token),
      }),
    )
  }
  const deleteCourse = screenEl?.querySelector<HTMLButtonElement>('[data-danger="delete-course"]')
  if (deleteCourse) {
    dangerHandles.push(
      armDanger(deleteCourse, {
        confirmLabel: '确认删除课程',
        onConfirm: () => deleteCurrentCourse(token),
      }),
    )
  }
}

function syncSelection(): void {
  const retryButton = screenEl?.querySelector<HTMLButtonElement>('[data-ref="retry-selected"]')
  const selectAll = screenEl?.querySelector<HTMLInputElement>('[data-ref="select-all"]')
  if (!retryButton || !state.model) return
  const candidates = state.model.retryIds
  const selectedCount = candidates.filter((id) => state.selectedIds.has(id)).length
  retryButton.disabled = selectedCount === 0 || state.busy
  retryButton.innerHTML = `<svg aria-hidden="true"><use href="/icons.svg#i-replay"/></svg>重练选中（${selectedCount}）`
  if (selectAll) {
    selectAll.checked = candidates.length > 0 && selectedCount === candidates.length
    selectAll.indeterminate = selectedCount > 0 && selectedCount < candidates.length
  }
}

function download(name: string, mime: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

async function resetSelected(token: number, ids: readonly string[], message: string): Promise<void> {
  if (state.busy || ids.length === 0) return
  state.busy = true
  state.error = null
  render()
  try {
    await resetSegments(ids)
    if (token !== generation || !screenEl?.isConnected) return
    state.busy = false
    await loadReview(token)
    showUndoToast({ message, durationMs: 5_000 })
  } catch (error) {
    if (token !== generation || !screenEl?.isConnected) return
    state.busy = false
    state.error = showError(error)
    render()
  }
}

async function retrySelected(token: number): Promise<void> {
  await resetSelected(token, [...state.selectedIds], `已重置 ${state.selectedIds.size} 句，可继续听写`)
}

async function clearAllScores(token: number): Promise<void> {
  const ids = state.model?.segments.map((segment) => segment.id) ?? []
  await resetSelected(token, ids, `已清除 ${ids.length} 句成绩`)
}

async function deleteCurrentCourse(token: number): Promise<void> {
  const course = state.course
  if (!course || state.busy) return
  state.busy = true
  state.error = null
  render()
  try {
    await deleteMedia(course.media.id)
    if (token !== generation || !screenEl?.isConnected) return
    location.hash = '#/home'
  } catch (error) {
    if (token !== generation || !screenEl?.isConnected) return
    state.busy = false
    state.error = showError(error)
    render()
  }
}

async function exportJson(): Promise<void> {
  const model = state.model
  if (!model) return
  try {
    const payload = await exportReviewJson(model.setId, new Date())
    download(
      `dictbee-review-${model.title}.json`,
      'application/json;charset=utf-8',
      JSON.stringify(payload, null, 2),
    )
    state.error = null
    state.notice = '成绩 JSON 已导出'
    render()
  } catch (error) {
    state.error = showError(error)
    state.notice = null
    render()
  }
}

function exportCsv(): void {
  const model = state.model
  if (!model) return
  try {
    download(`dictbee-wrong-words-${model.title}.csv`, 'text/csv;charset=utf-8', wrongWordsCsv(model.words))
    state.error = null
    state.notice = '错词 CSV 已导出'
    render()
  } catch {
    state.error = '导出错词 CSV 失败，请重试'
    state.notice = null
    render()
  }
}

async function requestPersist(): Promise<void> {
  if (typeof navigator.storage?.persist !== 'function') {
    state.notice = '当前浏览器不支持持久化申请'
    render()
    return
  }
  const granted = await navigator.storage.persist()
  state.notice = granted ? '已开启持久化存储' : '浏览器暂未授予持久化（多次使用后通常会放行）'
  state.storage = await loadStorage()
  render()
}

function onClick(event: MouseEvent): void {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!target || target.dataset.act === undefined) return
  const token = generation
  switch (target.dataset.act) {
    case 'retry-selected':
      return void retrySelected(token)
    case 'export-csv':
      return exportCsv()
    case 'export-json':
      return void exportJson()
    case 'persist':
      return void requestPersist().catch((error) => {
        state.error = showError(error)
        state.notice = null
        render()
      })
  }
}

function onChange(event: Event): void {
  if (!state.model) return
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return

  if (target.matches('[data-ref="select-all"]')) {
    state.selectedIds = target.checked ? new Set(state.model.retryIds) : new Set()
    screenEl?.querySelectorAll<HTMLInputElement>('.retry-list .check').forEach((checkbox) => {
      const checked = state.selectedIds.has(checkbox.dataset.segId ?? '')
      checkbox.checked = checked
      checkbox.closest('.retry-row')?.classList.toggle('on', checked)
    })
    syncSelection()
    return
  }

  const segId = target.dataset.segId
  if (!segId) return
  if (target.checked) state.selectedIds.add(segId)
  else state.selectedIds.delete(segId)
  syncSelection()
}

export const reviewView: View = (root, params) => {
  const token = attach(root)
  state.setId = params.setId ?? ''
  root.innerHTML = `<div class="review-host">${emptyHtml('载入中…')}</div>`
  screenEl = root.querySelector<HTMLElement>('.review-host')
  setBarLead(backHtml('返回素材库'))
  setBarContent('<div class="bar-crumb"><span>复盘</span></div><span class="bar-grow"></span>')
  setBarActHandler(onClick)
  unmountObserver?.observe(root, { childList: true })
  void loadReview(token)
}
