/**
 * 句单核对页 controller：句子行 + 显式保存面板 + 停靠播放区。
 * - 文本与边界先留在草稿，保存按钮 / 回车才落库；拆分与并句本身是显式确认动作。
 * - view 是纯模板，试听封装保留在 ./sentences-edit.audition，导出出口在 ./sentences-edit.io。
 */
import '../styles/screens/sentences-edit.css'
import { mountVideoZone, type VideoZoneHandle } from '../components/video-zone'
import { LOOP_GAP_MS, LOOP_TIMES } from '../core/settings'
import { cancelPendingNavigation, proceedPendingNavigation, setLeaveGuard, type LeaveGuard, type View } from '../router'
import { backHtml, setBarActHandler, setBarContent, setBarLead } from './app-bar'
import {
  RepoError,
  deleteSegment,
  getCourse,
  getSettings,
  mergeSegments,
  setSetting,
  splitSegment,
  updateSegment,
} from '../storage/repo'
import type { SettingsRecord } from '../storage/repo'
import { Audition } from './sentences-edit.audition'
import { showUndoToast } from '../components/undo-toast'
import { confirmAndGo, exportAndDownload } from './sentences-edit.io'
import {
  auditionRangeOf,
  clampSplitMs,
  clampBoundaryStep,
  contextRangeOf,
  draftPatch,
  initialSplitMs,
  neighborRows,
  parseTimeInput,
  splitPreviewOf,
  validateDraft,
  wordsOf,
} from './sentences-edit.state'
import { barHtml, fmtPrecise, screenHtml } from './sentences-edit.view'
import type { EditState, SegmentRow, TimeDraft } from './sentences-edit.view'

const STEP_MS = 100

/** 「带前后衔接试听」的会话内记忆：路由重入 freshState 后恢复 */
let sessionCtxOn = false

let state: EditState = freshState()
let host: HTMLElement | null = null
let videoZone: VideoZoneHandle | null = null
let appSettings: SettingsRecord | null = null
/** 屏内事件生命周期；路由真正离开时中断，避免常驻模块级监听。 */
let screenEvents: AbortController | null = null

function freshState(): EditState {
  return {
    course: null,
    selectedId: null,
    panelOpen: false,
    textDraft: '',
    timeDraft: null,
    timeRaw: {},
    editError: null,
    saving: false,
    leave: null,
    confirmDelete: null,
    splitId: null,
    splitWordIndex: 1,
    splitMs: null,
    splitRaw: undefined,
    playingId: null,
    loopOn: false,
    ctxOn: sessionCtxOn,
    error: null,
    notice: null,
  }
}

const byId = (id: string): SegmentRow | undefined => state.course?.segments.find((seg) => seg.id === id)
const selectedSeg = (): SegmentRow | undefined => (state.selectedId ? byId(state.selectedId) : undefined)
const draftOf = (seg: SegmentRow): TimeDraft => state.timeDraft ?? { startMs: seg.startMs, endMs: seg.endMs }

function isDirty(): boolean {
  const seg = selectedSeg()
  return state.panelOpen && seg !== undefined && draftPatch(seg, state.textDraft, state.timeDraft) !== null
}

function showErrorMessage(message: string): void {
  state.error = message
  render()
}

function showError(err: unknown): void {
  showErrorMessage(err instanceof RepoError ? err.errors.join('；') : err instanceof Error ? err.message : String(err))
}

function syncSegmentRow(saved: SegmentRow): void {
  const row = byId(saved.id)
  if (row) Object.assign(row, saved)
}

// ---------- 渲染快照（时间调整等重渲染时保焦点 / 滚动） ----------

interface FocusSnap {
  key: 'text' | 'time:start' | 'time:end' | 'split-time' | 'act'
  caretStart?: number
  caretEnd?: number
  act?: string
  attrs?: string
}

interface RenderSnapshot {
  viewTop: number
  listTop: number
  focus: FocusSnap | null
}

function focusSnapOf(el: Element | null): FocusSnap | null {
  if (!(el instanceof HTMLElement) || !el.isConnected) return null
  if (el instanceof HTMLTextAreaElement && el.dataset.ref === 'text-in') return { key: 'text' }
  if (el instanceof HTMLInputElement) {
    if (el.classList.contains('time-input') && el.dataset.ref === 'split-time') return { key: 'split-time' }
    if (el.classList.contains('time-input')) return { key: el.dataset.field === 'end' ? 'time:end' : 'time:start' }
    return null
  }
  const act = el.dataset.act
  if (!act) return null
  const parts = ['id', 'field', 'dir', 'word', 'half', 'idx']
    .filter((key) => el.dataset[key] !== undefined)
    .map((key) => `[data-${key}="${CSS.escape(el.dataset[key]!)}"]`)
    .join('')
  return { key: 'act', act, attrs: parts }
}

function caretOf(input: HTMLTextAreaElement | HTMLInputElement, snap: FocusSnap): FocusSnap {
  return {
    ...snap,
    caretStart: input.selectionStart ?? input.value.length,
    caretEnd: input.selectionEnd ?? input.value.length,
  }
}

function captureRenderSnapshot(): RenderSnapshot {
  const active = document.activeElement
  const snap = focusSnapOf(active)
  return {
    viewTop: host?.scrollTop ?? 0,
    listTop: host?.querySelector<HTMLElement>('.list-body')?.scrollTop ?? 0,
    focus: snap && (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) ? caretOf(active, snap) : snap,
  }
}

function restoreRenderSnapshot(before: RenderSnapshot): void {
  if (!host?.isConnected) return
  host.scrollTop = before.viewTop
  const listBody = host.querySelector<HTMLElement>('.list-body')
  if (listBody) listBody.scrollTop = before.listTop
  const focus = before.focus
  if (!focus) return
  const el =
    focus.key === 'act' && focus.act != null
      ? (() => {
          const matches = host!.querySelectorAll<HTMLElement>(`[data-act="${CSS.escape(focus.act!)}"]${focus.attrs ?? ''}`)
          return matches.length === 1 ? matches[0] : null
        })()
      : focus.key === 'text'
        ? host!.querySelector<HTMLTextAreaElement>('textarea[data-ref="text-in"]')
        : focus.key === 'split-time'
          ? host!.querySelector<HTMLInputElement>('input[data-ref="split-time"]')
          : host!.querySelector<HTMLInputElement>(`.time-input[data-field="${focus.key.slice(5)}"]`)
  if (!el) return
  el.focus({ preventScroll: true })
  if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && focus.caretStart !== undefined) {
    try {
      el.setSelectionRange(Math.min(focus.caretStart, el.value.length), Math.min(focus.caretEnd ?? focus.caretStart, el.value.length))
    } catch {
      /* 非文本输入 / 浏览器限制不致命 */
    }
  }
}

function render(): void {
  if (!host?.isConnected) return
  const edit = host.querySelector<HTMLElement>('[data-ref="edit"]')
  if (!edit) return
  state.timeRaw = {}
  state.splitRaw = undefined
  const before = captureRenderSnapshot()
  edit.innerHTML = screenHtml(state)
  restoreRenderSnapshot(before)
  if (state.leave) host.querySelector<HTMLElement>('[data-act="leave-save"]')?.focus({ preventScroll: true })
  else if (state.confirmDelete) host.querySelector<HTMLElement>('[data-act="delete-cancel"]')?.focus({ preventScroll: true })
}

function setBar(): void {
  setBarContent(barHtml(state))
}

function scrollSelected(): void {
  if (!host || !state.selectedId) return
  host.querySelector<HTMLElement>(`[data-seg-id="${CSS.escape(state.selectedId)}"]`)?.scrollIntoView({ block: 'nearest' })
}

async function reload(): Promise<void> {
  if (!state.course) return
  const course = await getCourse(state.course.media.id)
  if (!host?.isConnected || !course) return
  state.course = course
  if (state.selectedId && !byId(state.selectedId)) {
    state.selectedId = null
    state.panelOpen = false
    state.textDraft = ''
    state.timeDraft = null
    state.editError = null
    state.splitId = null
    state.splitMs = null
  }
  const seg = selectedSeg()
  state.timeDraft = seg ? { startMs: seg.startMs, endMs: seg.endMs } : null
  setBar()
  render()
}

// ---------- 停靠视频区 + 同一 SegmentPlayer ----------

const audition = new Audition(
  () => host,
  () => host?.querySelector<HTMLElement>('.edit-video .video-stage') ?? null,
  () => {
    if (state.playingId !== null) {
      state.playingId = null
      render()
    }
  },
  (message) => {
    state.playingId = null
    state.error = `无法试听：${message}`
    render()
  },
)

/**
 * Audition 是本屏唯一的 SegmentPlayer 持有者。VideoZone 经公开访问器接同一实例。
 */

function stopPlayback(): void {
  if (state.playingId !== null) {
    state.playingId = null
    render()
  }
  audition.stop()
}

function playRange(startMs: number, endMs: number, id: string): void {
  const blob = state.course?.media.blob
  if (!blob) return
  state.playingId = id
  render()
  audition.play(blob, startMs, endMs)
}

function auditionTarget(seg: SegmentRow): TimeDraft {
  const range = auditionRangeOf(seg, state.timeDraft, state.selectedId)
  const durationMs = state.course?.media.durationMs ?? 0
  return contextRangeOf(range, durationMs, state.ctxOn)
}

const playSegment = (id: string): void => {
  const seg = byId(id)
  if (!seg) return
  const range = auditionTarget(seg)
  playRange(range.startMs, range.endMs, id)
}

function onVideoControl(control: string, value: number | 'play' | 'pause' | null): void {
  if (!appSettings || !videoZone) return
  if (control === 'rate' && typeof value === 'number') {
    appSettings.rate = value as SettingsRecord['rate']
    void setSetting('rate', appSettings.rate).catch(showError)
  } else if (control === 'loop' && typeof value === 'number') {
    const loopTimes = LOOP_TIMES.find((candidate) => candidate === value)
    if (loopTimes === undefined) return
    appSettings.loopTimes = loopTimes
    void setSetting('loopTimes', loopTimes).catch(showError)
  } else if (control === 'gap' && typeof value === 'number') {
    const loopGapMs = LOOP_GAP_MS.find((candidate) => candidate === value)
    if (loopGapMs === undefined) return
    appSettings.loopGapMs = loopGapMs
    void setSetting('loopGapMs', loopGapMs).catch(showError)
  }
}

function mountVideoDock(): void {
  const dock = host?.querySelector<HTMLElement>('[data-ref="video-dock"]')
  const course = state.course
  if (!dock || !course) return
  videoZone?.destroy()
  videoZone = null
  audition.refreshSurface() // 先让 Audition 建立 / 取回 player；VideoZone 再把同一 video 挂进停靠容器
  const player = audition.player
  if (!player) {
    showErrorMessage('无法初始化播放器，请刷新后重试。')
    return
  }
  const settings = appSettings ?? { rate: 1, loopTimes: 3, loopGapMs: 600 }
  videoZone = mountVideoZone(dock, {
    player,
    settings: { playbackRate: settings.rate, loopTimes: settings.loopTimes, loopGapMs: settings.loopGapMs },
    mediaKind: course.media.kind,
    onControl: onVideoControl,
    onError: (message) => showErrorMessage(message),
  })
  videoZone.video.className = ''
  audition.refreshSurface() // video 挂回停靠 stage，并复用 Audition 的 class / metadata 监听
}

// ---------- 显式保存 ----------

function draftStorageKey(setId: string): string {
  return `dictbee.sentenceDraft.${setId}`
}

function clearSavedDraft(): void {
  const setId = state.course?.media.id
  if (!setId) return
  try {
    sessionStorage.removeItem(draftStorageKey(setId))
  } catch {
    /* 隐私模式 / storage 被禁时只丢失刷新恢复，不影响保存。 */
  }
}

function closePanelAfterSave(preserveSplit = false): void {
  state.panelOpen = false
  if (!preserveSplit) {
    state.splitId = null
    state.splitMs = null
  }
  state.textDraft = ''
  state.timeDraft = null
  state.timeRaw = {}
  state.editError = null
  state.splitRaw = undefined
}

function focusCurrentRow(): void {
  if (!state.selectedId) return
  host
    ?.querySelector<HTMLElement>(`[data-seg-id="${CSS.escape(state.selectedId)}"] [data-act="edit"]`)
    ?.focus({ preventScroll: true })
}

/** 保存成功后聚焦行容器，让回车继续走列表层「下一句」，不触发行内编辑按钮。 */
function focusCurrentRowContainer(): void {
  const row = host?.querySelector<HTMLElement>('.paper-row[data-current]')
  if (row) {
    row.focus({ preventScroll: true })
    return
  }
  focusCurrentRow()
}

/** 保存成功后收起面板；若保存正服务于确认条，就继续那条被暂留的路由 / 动作。 */
function finishLeaveAfterSave(): void {
  const leave = state.leave
  state.leave = null
  if (leave?.kind === 'action') {
    leave.run()
    return
  }
  if (leave?.kind === 'route') {
    teardownScreen()
    proceedPendingNavigation()
    return
  }
  render()
  focusCurrentRowContainer()
}

async function saveCurrentDraft(): Promise<boolean> {
  if (state.saving || !state.panelOpen) return false
  const seg = selectedSeg()
  if (!seg) return false
  if (state.timeRaw?.start || state.timeRaw?.end || state.splitRaw) return false
  const patch = draftPatch(seg, state.textDraft, state.timeDraft)
  if (!patch) {
    state.error = null
    clearSavedDraft()
    closePanelAfterSave()
    finishLeaveAfterSave()
    return true
  }
  const invalid = validateDraft(patch, state.course?.media.durationMs ?? 0)
  if (invalid) {
    state.editError = invalid
    render()
    return false
  }
  state.saving = true
  render()
  try {
    const saved = await updateSegment(seg.id, patch)
    syncSegmentRow(saved)
    if (state.selectedId === seg.id) {
      state.textDraft = saved.text
      state.timeDraft = { startMs: saved.startMs, endMs: saved.endMs }
    }
    state.saving = false
    state.error = null
    clearSavedDraft()
    closePanelAfterSave(state.leave?.kind === 'action')
    finishLeaveAfterSave()
    return true
  } catch (err) {
    state.saving = false
    state.editError = err instanceof RepoError ? err.errors.join('；') : err instanceof Error ? err.message : String(err)
    render()
    return false
  }
}

// ---------- 顺序核对与选择（IMP-007） ----------

let selectSeq = 0

async function selectRow(id: string | null, force = false, openPanel = true): Promise<void> {
  const seq = ++selectSeq
  if (state.saving) return
  if (seq !== selectSeq) return
  stopPlayback()
  const collapse = !force && state.selectedId === id && state.panelOpen
  if (!collapse) state.selectedId = id
  state.panelOpen = !collapse && openPanel
  state.splitId = null
  state.splitMs = null
  state.error = null
  state.notice = null
  const seg = selectedSeg()
  state.textDraft = state.panelOpen ? seg?.text ?? '' : ''
  state.timeDraft = state.panelOpen && seg ? { startMs: seg.startMs, endMs: seg.endMs } : null
  state.editError = null
  setBar()
  render()
  scrollSelected()
}

async function moveRelative(direction: 1 | -1): Promise<void> {
  const segs = state.course?.segments ?? []
  const current = selectedSeg()
  if (!current) return
  const target = direction > 0 ? neighborRows(segs, current.id).next : neighborRows(segs, current.id).prev
  if (!target) {
    state.notice = direction > 0 ? '已是最后一句' : '已是第一句'
    state.error = null
    render()
    return
  }
  await selectRow(target.id, true)
}

// ---------- 边界编辑（只改草稿） ----------

/** 回车：有草稿先保存；保存失败留在本句，成功 / 无改动再去下一句。 */
async function saveAndNext(): Promise<void> {
  if (state.saving) return
  if (isDirty()) {
    const saved = await saveCurrentDraft()
    if (!saved) return
  }
  await moveRelative(1)
}

function stepBoundary(field: 'start' | 'end', dir: number): void {
  const seg = selectedSeg()
  if (!seg) return
  const d = draftOf(seg)
  const delta = dir * STEP_MS
  const patch = clampBoundaryStep(d.startMs, d.endMs, field, delta)
  if (!patch.ok) {
    state.editError = patch.reason === 'negative-start' ? '起点不能小于 0' : '起点必须早于终点'
    render()
    return
  }
  state.timeDraft = { startMs: patch.startMs, endMs: patch.endMs }
  state.editError = null
  render()
}

function onTimeInput(input: HTMLInputElement): void {
  const seg = selectedSeg()
  if (!seg) return
  const field = input.dataset.field === 'end' ? 'end' : 'start'
  const raw = input.value.trim()
  const value = parseTimeInput(raw)
  if (value === null) {
    state.timeRaw = { ...state.timeRaw, [field]: raw }
    state.editError = raw.length === 0 ? '请输入 m:ss.s 时间' : `时间格式应为 m:ss.s（收到「${raw}」）`
    syncTimeDerivedViews()
    return
  }
  const d = draftOf(seg)
  state.timeRaw = { ...state.timeRaw, [field]: undefined }
  state.timeDraft = field === 'end' ? { startMs: d.startMs, endMs: value } : { startMs: value, endMs: d.endMs }
  if (state.timeDraft.startMs >= state.timeDraft.endMs) {
    state.editError = '起点必须早于终点'
  } else {
    state.editError = null
  }
  syncTimeDerivedViews()
}

function syncEditErrorView(): void {
  const el = host?.querySelector<HTMLElement>('[data-ref="edit-error"]')
  if (!el) return
  el.textContent = state.editError ?? ''
  el.hidden = state.editError === null
}

function draftRangeLabel(d: TimeDraft): string {
  return `${fmtPrecise(d.startMs)} – ${fmtPrecise(d.endMs)}`
}

function syncAuditionLabelView(): void {
  if (state.playingId !== null) return
  const seg = selectedSeg()
  if (!seg) return
  const el = host?.querySelector<HTMLElement>('[data-ref="audition-label"]')
  if (!el) return
  el.textContent = `试听 ${draftRangeLabel(draftOf(seg))}`
}

function syncRowTimeView(): void {
  const seg = selectedSeg()
  if (!seg) return
  const el = host?.querySelector<HTMLElement>('.paper-row[data-current="true"] .time')
  if (!el) return
  el.textContent = draftRangeLabel(draftOf(seg))
}

function syncTimeDerivedViews(): void {
  syncEditErrorView()
  syncAuditionLabelView()
  syncRowTimeView()
}

// ---------- 拆分 / 并句（±100ms 同源预览 + 撤销） ----------

async function openSplit(id: string): Promise<void> {
  if (!byId(id)) return
  if (state.selectedId !== id || !state.panelOpen) await selectRow(id, true)
  const seg = byId(id)
  if (!seg || state.selectedId !== id) return
  state.splitId = id
  state.splitWordIndex = Math.max(1, Math.floor(wordsOf(seg.text).length / 2))
  state.splitMs = initialSplitMs(seg)
  state.error = null
  render()
  host?.querySelector('.split-panel')?.scrollIntoView({ block: 'nearest' })
}

function setSplitMs(value: number): void {
  const seg = state.splitId ? byId(state.splitId) : undefined
  if (!seg) return
  state.splitMs = clampSplitMs(seg, value)
  state.splitRaw = undefined
  syncSplitPreviewView()
}

function syncSplitPreviewView(): void {
  const seg = state.splitId ? byId(state.splitId) : undefined
  if (!seg || state.splitId !== state.selectedId) return
  const preview = splitPreviewOf(seg, state.splitWordIndex, state.splitMs)
  const input = host?.querySelector<HTMLInputElement>('input[data-ref="split-time"]')
  const first = host?.querySelector<HTMLElement>('[data-ref="split-first-range"]')
  const second = host?.querySelector<HTMLElement>('[data-ref="split-second-range"]')
  if (input) input.value = state.splitRaw ?? fmtPrecise(preview.splitMs)
  if (first) first.textContent = `${fmtPrecise(seg.startMs)} – ${fmtPrecise(preview.splitMs)}`
  if (second) second.textContent = `${fmtPrecise(preview.splitMs)} – ${fmtPrecise(seg.endMs)}`
}

function playSplitHalf(half: 'a' | 'b'): void {
  const seg = state.splitId ? byId(state.splitId) : undefined
  if (!seg) return
  const preview = splitPreviewOf(seg, state.splitWordIndex, state.splitMs)
  const range = half === 'a' ? preview.firstRange : preview.secondRange
  playRange(range.startMs, range.endMs, seg.id)
}

function onSplitTimeInput(input: HTMLInputElement): void {
  const raw = input.value.trim()
  const value = parseTimeInput(raw)
  if (value === null) {
    state.splitRaw = raw
    state.editError = raw.length === 0 ? '请输入 m:ss.s 拆分点' : `拆分点格式应为 m:ss.s（收到「${raw}」）`
    syncEditErrorView()
    return
  }
  state.splitRaw = undefined
  state.editError = null
  setSplitMs(value)
}

async function doSplit(): Promise<void> {
  const target = state.splitId ? byId(state.splitId) : undefined
  if (!target) return
  const seg = byId(target.id)
  if (!seg) return
  const preview = splitPreviewOf(seg, state.splitWordIndex, state.splitMs)
  if (!preview.canSplit) return
  try {
    const [first] = await splitSegment(seg.id, preview.wordIndex, preview.splitMs)
    state.playingId = null
    state.splitId = null
    state.splitMs = null
    state.selectedId = first.id
    state.textDraft = first.text
    state.timeDraft = { startMs: first.startMs, endMs: first.endMs }
    state.editError = null
    state.error = null
    state.notice = '已拆为两句 · 序号已重排'
    setBar()
    await reload()
  } catch (err) {
    showError(err)
  }
}

async function doMerge(id: string): Promise<void> {
  const seg = byId(id)
  if (!seg) return
  const prev = state.course?.segments.find((candidate) => candidate.index === seg.index - 1)
  if (!prev) {
    state.notice = '第一句没有上一句可合并'
    render()
    return
  }
  try {
    const merged = await mergeSegments(prev.id, seg.id)
    state.playingId = null
    state.selectedId = merged.id
    state.textDraft = merged.text
    state.timeDraft = { startMs: merged.startMs, endMs: merged.endMs }
    state.editError = null
    state.splitId = null
    state.splitMs = null
    state.error = null
    state.notice = '已并入上一句 · 序号已重排'
    setBar()
    await reload()
  } catch (err) {
    showError(err)
  }
}

// ---------- 导出 / 确认出口 ----------

async function doExport(): Promise<void> {
  const course = state.course
  if (!course?.set) return
  const base = course.media.fileName.replace(/\.[^.]+$/, '') || 'sentences'
  try {
    const json = await exportAndDownload(course.set.id, base)
    state.error = null
    state.notice = `已导出 ${base}.sentences.json（${json.sentences.length} 句 · v2 契约校验通过）`
  } catch (err) {
    showError(err)
  }
  render()
}

async function doConfirm(): Promise<void> {
  const setId = state.course?.set?.id
  if (!setId || state.splitId) return
  try {
    await confirmAndGo(setId)
  } catch (err) {
    showError(err)
  }
}

// ---------- 事件 ----------

/** 面板 clean 才直接执行；有未保存修改时先出确认条并暂留动作。 */
function guardDirty(run: () => void): void {
  if (state.saving) return
  if (!isDirty()) {
    state.confirmDelete = null
    run()
    return
  }
  state.confirmDelete = null
  state.leave = { kind: 'action', run }
  render()
}

/** KEY-005：「下一句」按钮与列表层回车共用同一脏草稿保护。 */
function goNextGuarded(): void {
  guardDirty(() => void moveRelative(1))
}

function discardDraft(): void {
  if (state.saving) return
  const seg = selectedSeg()
  if (seg) {
    state.textDraft = seg.text
    state.timeDraft = { startMs: seg.startMs, endMs: seg.endMs }
  } else {
    state.textDraft = ''
    state.timeDraft = null
  }
  state.timeRaw = {}
  state.panelOpen = false
  state.editError = null
  state.splitRaw = undefined
  clearSavedDraft()
  const leave = state.leave
  if (leave?.kind !== 'action') {
    state.splitId = null
    state.splitMs = null
  }
  state.leave = null
  if (leave?.kind === 'action') {
    leave.run()
    return
  }
  if (leave?.kind === 'route') {
    proceedPendingNavigation()
    return
  }
  render()
}

function stayOnScreen(): void {
  if (state.saving) return
  const leave = state.leave
  state.leave = null
  state.confirmDelete = null
  if (leave?.kind === 'route') {
    cancelPendingNavigation()
  }
  render()
}

// ---------- 删除句（IMP-017） ----------

function askDelete(id: string): void {
  const seg = byId(id)
  if (!seg) return
  state.confirmDelete = { id, index: seg.index }
  state.error = null
  state.notice = null
  render()
}

function cancelDeleteConfirm(): void {
  if (!state.confirmDelete) return
  state.confirmDelete = null
  render()
}

async function doDelete(target: { id: string; index: number } | null): Promise<void> {
  if (!target) return
  const deletedIndex = target.index
  const wasSelected = state.selectedId === target.id || state.splitId === target.id
  const next =
    state.course?.segments.find((seg) => seg.index === deletedIndex + 1)?.id ??
    state.course?.segments.find((seg) => seg.index === deletedIndex - 1)?.id ??
    null
  state.confirmDelete = null
  try {
    await deleteSegment(target.id)
    state.playingId = null
    if (state.splitId === target.id) {
      state.splitId = null
      state.splitMs = null
    }
    await reload()
    if (wasSelected && next) await selectRow(next, true, false)
    showUndoToast({ message: `已删除第 ${deletedIndex + 1} 句`, durationMs: 5000 })
  } catch (err) {
    showError(err)
  }
}

function onClick(ev: MouseEvent): void {
  const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!target) return
  const id = target.dataset.segId ?? ''
  switch (target.dataset.act) {
    case 'export':
      return guardDirty(() => void doExport())
    case 'confirm':
      return guardDirty(() => void doConfirm())
    case 'tl':
      return guardDirty(() => void selectRow(byIndexId(Number(target.dataset.idx)), true))
    case 'edit': {
      const collapse = state.selectedId === id && state.panelOpen
      return guardDirty(() => void selectRow(id, collapse, !collapse))
    }
    case 'play':
      return playSegment(id)
    case 'stop':
      return stopPlayback()
    case 'split':
      return guardDirty(() => void openSplit(id))
    case 'split-word':
      state.splitWordIndex = Number(target.dataset.word)
      return render()
    case 'split-step':
      return setSplitMs((state.splitMs ?? 0) + Number(target.dataset.dir) * STEP_MS)
    case 'split-audition':
      return playSplitHalf(target.dataset.half === 'b' ? 'b' : 'a')
    case 'split-confirm':
      return guardDirty(() => void doSplit())
    case 'split-close':
      state.splitId = null
      state.splitMs = null
      return render()
    case 'merge':
      return guardDirty(() => void doMerge(id))
    case 'delete':
      return guardDirty(() => askDelete(id))
    case 'delete-confirm': {
      const target = state.confirmDelete
      return guardDirty(() => void doDelete(target))
    }
    case 'delete-cancel':
      return cancelDeleteConfirm()
    case 'nav-prev':
      return guardDirty(() => void moveRelative(-1))
    case 'nav-next':
      return goNextGuarded()
    case 'save':
      return void saveCurrentDraft()
    case 'cancel':
      return discardDraft()
    case 'leave-save':
      return void saveCurrentDraft()
    case 'leave-discard':
      return discardDraft()
    case 'leave-stay':
      return stayOnScreen()
    case 'step':
      return stepBoundary(target.dataset.field === 'end' ? 'end' : 'start', Number(target.dataset.dir))
    case 'audition': {
      const seg = selectedSeg()
      if (seg) {
        const range = auditionTarget(seg)
        playRange(range.startMs, range.endMs, seg.id)
      }
      return
    }
  }
}

function byIndexId(index: number): string | null {
  return state.course?.segments.find((seg) => seg.index === index)?.id ?? null
}

function onChange(ev: Event): void {
  const target = ev.target as HTMLElement
  if (target.matches('input[data-ref="loop-toggle"]')) {
    state.loopOn = (target as HTMLInputElement).checked
    audition.setLoopOn(state.loopOn)
    return
  }
  if (target.matches('input[data-ref="ctx-toggle"]')) {
    state.ctxOn = (target as HTMLInputElement).checked
    sessionCtxOn = state.ctxOn
  }
}

function onInput(ev: Event): void {
  const target = ev.target as HTMLElement
  if (target instanceof HTMLTextAreaElement && target.dataset.ref === 'text-in') {
    state.textDraft = target.value
    state.editError = null
    syncEditErrorView()
    return
  }
  if (target.matches('input.time-input:not(.split-time-input)')) {
    onTimeInput(target as HTMLInputElement)
    return
  }
  if (target.matches('input[data-ref="split-time"]')) {
    onSplitTimeInput(target as HTMLInputElement)
  }
}

function onKeyDown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement | null
  if (target?.matches('textarea[data-ref="text-in"]')) {
    if (ev.isComposing || ev.keyCode === 229) return
    if (ev.key === 'Enter') {
      if (ev.shiftKey) return // textarea 原生换行；显式保存交给回车。
      ev.preventDefault()
      void saveAndNext()
      return
    }
    if (ev.key === 'Escape' && state.panelOpen) {
      ev.preventDefault()
      if (state.leave) stayOnScreen()
      else if (state.confirmDelete) cancelDeleteConfirm()
      else discardDraft()
    }
    return
  }
  if (ev.key === 'Escape' && (state.panelOpen || state.leave || state.confirmDelete)) {
    ev.preventDefault()
    if (state.leave) stayOnScreen()
    else if (state.confirmDelete) cancelDeleteConfirm()
    else discardDraft()
    return
  }
  if (
    ev.key === 'Enter' &&
    !ev.shiftKey &&
    !ev.ctrlKey &&
    !ev.altKey &&
    !ev.metaKey &&
    !ev.isComposing &&
    ev.keyCode !== 229 &&
    !state.leave &&
    !state.confirmDelete &&
    !state.splitId
  ) {
    // KEY-005：列表层回车等价「下一句」；表单 / 按钮 / 链接保持原生行为。
    const editable = target?.closest<HTMLElement>(
      'a, input, textarea, select, button, [contenteditable="true"]',
    )
    const current = selectedSeg()
    const next = current ? neighborRows(state.course?.segments ?? [], current.id).next : null
    if (!editable && next) {
      ev.preventDefault()
      goNextGuarded()
    }
    return
  }
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const active = target?.closest<HTMLElement>('[data-act]')
  if (!active || active.tagName === 'BUTTON' || active.tagName === 'INPUT' || active.tagName === 'A') return
  ev.preventDefault()
  active.click()
}

// ---------- 刷新恢复与屏生命周期 ----------

interface SavedSentenceDraft {
  segId: string
  text: string
  startMs: number
  endMs: number
}

function readSavedDraft(setId: string): SavedSentenceDraft | null {
  const key = draftStorageKey(setId)
  try {
    const raw = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<SavedSentenceDraft>
    if (
      typeof value.segId !== 'string' ||
      typeof value.text !== 'string' ||
      typeof value.startMs !== 'number' ||
      typeof value.endMs !== 'number'
    ) {
      return null
    }
    return { segId: value.segId, text: value.text, startMs: value.startMs, endMs: value.endMs }
  } catch {
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* 无法读取也无需恢复。 */
    }
    return null
  }
}

function saveDraftForReload(): void {
  const setId = state.course?.media.id
  const seg = selectedSeg()
  if (!setId || !seg || !isDirty()) return
  const d = draftOf(seg)
  const value: SavedSentenceDraft = {
    segId: seg.id,
    text: state.textDraft,
    startMs: d.startMs,
    endMs: d.endMs,
  }
  try {
    sessionStorage.setItem(draftStorageKey(setId), JSON.stringify(value))
  } catch {
    /* 刷新恢复是尽力而为，不阻止离开。 */
  }
}

function onPageHide(): void {
  if (isDirty()) saveDraftForReload()
  else clearSavedDraft()
}

function teardownScreen(): void {
  screenEvents?.abort()
  screenEvents = null
  setLeaveGuard(null)
  stopPlayback()
  videoZone?.destroy()
  videoZone = null
  host = null
}

// ---------- 入口 ----------

export const sentencesEditScreen: View = (root: HTMLElement, params: { setId?: string } & Record<string, string>): void => {
  teardownScreen()
  host = root
  state = freshState()
  state.ctxOn = sessionCtxOn
  appSettings = null
  const mediaId = params.setId ?? ''
  screenEvents = new AbortController()
  const { signal } = screenEvents
  const guard: LeaveGuard = () => {
    if (!isDirty()) {
      teardownScreen()
      return true
    }
    state.leave = { kind: 'route' }
    render()
    return false
  }
  guard.onCancel = () => {
    if (state.leave?.kind === 'route') stayOnScreen()
  }
  setLeaveGuard(guard)
  window.addEventListener('pagehide', onPageHide, { signal })
  setBarLead(backHtml('返回上一页'))
  setBarContent(barHtml(state))
  setBarActHandler(onClick)
  root.innerHTML = `
    <main class="page sentence-page">
      <section class="edit-video" data-ref="video-dock" aria-label="课程播放区"></section>
      <div class="edit" data-ref="edit"></div>
    </main>`
  root.onclick = onClick
  root.onchange = onChange
  root.oninput = onInput
  root.onkeydown = onKeyDown

  void (async () => {
    const [settingsResult, courseResult] = await Promise.allSettled([getSettings(), getCourse(mediaId)])
    if (!host?.isConnected) return
    if (settingsResult.status === 'fulfilled') {
      appSettings = settingsResult.value
      state.normRules = appSettings.normRules
      state.strictNorm = appSettings.strictNorm
    } else {
      showError(settingsResult.reason)
    }
    if (courseResult.status === 'rejected') {
      showError(courseResult.reason)
      return render()
    }
    const course = courseResult.value
    state.course = course
    if (!course) {
      state.error = `找不到课程 ${mediaId}：回课程库重新进入。`
      return render()
    }
    mountVideoDock()
    await selectRow(course.segments[0]?.id ?? null, true, false)
    const saved = readSavedDraft(mediaId)
    if (!saved) return
    const row = course.segments.find((seg) => seg.id === saved.segId)
    if (!row) return
    await selectRow(row.id, true)
    if (state.selectedId !== row.id) return
    state.textDraft = saved.text
    state.timeDraft = { startMs: saved.startMs, endMs: saved.endMs }
    state.notice = '已恢复上次未保存的修改——记得点保存'
    render()
  })()
}
