/**
 * 句单核对页 controller（IMP-007～011）：目录行 + 编辑面板 + 停靠视频区。
 * - 文本、边界、拆、并都即时落库；撤销走 undo-toast / 面板内快照。
 * - view 是纯模板，试听封装保留在 ./sentences-edit.audition，导出出口在 ./sentences-edit.io。
 */
import '../styles/screens/sentences-edit.css'
import { mountVideoZone, type VideoZoneHandle } from '../components/video-zone'
import { showUndoToast } from '../components/undo-toast'
import { LOOP_GAP_MS, LOOP_TIMES } from '../core/settings'
import type { View } from '../router'
import { backHtml, setBarActHandler, setBarContent, setBarLead } from './app-bar'
import {
  RepoError,
  getCourse,
  getSettings,
  mergeSegments,
  setSetting,
  splitSegment,
  updateSegmentBoundary,
  updateSegmentText,
} from '../storage/repo'
import type { SettingsRecord } from '../storage/repo'
import { Audition } from './sentences-edit.audition'
import { confirmAndGo, exportAndDownload } from './sentences-edit.io'
import {
  auditionRangeOf,
  clampSplitMs,
  contextRangeOf,
  initialSplitMs,
  neighborRows,
  pendingTextWrite,
  splitPreviewOf,
  wordsOf,
} from './sentences-edit.state'
import { barHtml, screenHtml } from './sentences-edit.view'
import type { EditState, SegmentRow, TimeDraft } from './sentences-edit.view'

const STEP_MS = 100

/** 「带前后衔接试听」的会话内记忆：路由重入 freshState 后恢复 */
let sessionCtxOn = false

let state: EditState = freshState()
let host: HTMLElement | null = null
let videoZone: VideoZoneHandle | null = null
let appSettings: SettingsRecord | null = null
/** 文本写库串行记账：blur 与“下一句”等动作竞态时复用同一笔在途写 */
let textWritePromise: Promise<boolean> | null = null
/** 路由离开时被空文本校验拒绝的草稿，回屏后还原到输入框 */
let orphanDraft: { setId: string; segId: string; text: string } | null = null

function freshState(): EditState {
  return {
    course: null,
    selectedId: null,
    panelOpen: false,
    textDraft: '',
    timeDraft: null,
    originText: null,
    originDraft: null,
    splitId: null,
    splitWordIndex: 1,
    splitMs: null,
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
  const before = captureRenderSnapshot()
  edit.innerHTML = screenHtml(state)
  restoreRenderSnapshot(before)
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
    state.originText = null
    state.originDraft = null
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
  dock.classList.toggle('audio', course.media.kind === 'audio')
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

// ---------- 文本自动保存（IMP-008） ----------

function showTextUndoToast(id: string, before: string): void {
  showUndoToast({
    message: '已保存',
    undoLabel: '撤销',
    onUndo: () => undoText(id, before),
  })
}

async function writeText(write: { id: string; text: string }, before: string): Promise<boolean> {
  try {
    const saved = await updateSegmentText(write.id, write.text)
    syncSegmentRow(saved)
    if (state.selectedId === write.id && state.textDraft === write.text) state.textDraft = saved.text
    state.error = null
    state.notice = null
    showTextUndoToast(write.id, before)
    render()
    return true
  } catch (err) {
    showError(err)
    return false
  }
}

async function flushTextDraft(): Promise<boolean> {
  for (;;) {
    if (textWritePromise) {
      // 在途写完成后重算草稿：期间用户可能又改了文本，不能只归还旧 promise 而丢掉新更新。
      if (!(await textWritePromise)) return false
      continue
    }
    const seg = selectedSeg()
    const write = seg && state.panelOpen ? pendingTextWrite(seg, state.textDraft) : null
    if (!write) return true
    const before = seg?.text ?? ''
    const promise = writeText(write, before).finally(() => {
      if (textWritePromise === promise) textWritePromise = null
    })
    textWritePromise = promise
    if (!(await promise)) return false
  }
}

async function undoText(id: string, before: string): Promise<void> {
  await flushTextDraft()
  try {
    const saved = await updateSegmentText(id, before)
    syncSegmentRow(saved)
    if (state.selectedId === id) state.textDraft = saved.text
    state.error = null
    render()
  } catch (err) {
    showError(err)
  }
}

// ---------- 顺序核对与选择（IMP-007） ----------

let selectSeq = 0

async function selectRow(id: string | null, force = false, openPanel = true): Promise<void> {
  const seq = ++selectSeq
  if (!(await flushTextDraft())) return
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
  state.originText = state.panelOpen ? seg?.text ?? null : null
  state.originDraft = state.panelOpen && seg ? { startMs: seg.startMs, endMs: seg.endMs } : null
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
    if (!(await flushTextDraft())) return
    state.notice = direction > 0 ? '已是最后一句' : '已是第一句'
    state.error = null
    render()
    return
  }
  await selectRow(target.id, true)
}

async function undoPanelChanges(): Promise<void> {
  const target = selectedSeg()
  if (!target) return
  await flushTextDraft()
  const seg = byId(target.id)
  if (!seg || state.selectedId !== seg.id) return
  let wrote = false
  try {
    if (state.originText !== null && seg.text !== state.originText) {
      const saved = await updateSegmentText(seg.id, state.originText)
      syncSegmentRow(saved)
      wrote = true
    }
    const origin = state.originDraft
    if (origin && (origin.startMs !== seg.startMs || origin.endMs !== seg.endMs)) {
      const saved = await updateSegmentBoundary(seg.id, { startMs: origin.startMs, endMs: origin.endMs })
      syncSegmentRow(saved)
      wrote = true
    }
    state.textDraft = seg.text
    state.timeDraft = { startMs: seg.startMs, endMs: seg.endMs }
    state.notice = wrote ? '本次编辑已撤销' : '本次编辑没有改动'
    state.error = null
  } catch (err) {
    showError(err)
  }
  render()
}

// ---------- 边界编辑（即时保存 + 单步撤销） ----------

let boundaryOp: Promise<void> | null = null
let opSeq = 0

async function commitBoundary(seg: SegmentRow, patch: TimeDraft): Promise<void> {
  const seq = ++opSeq
  const before = { startMs: seg.startMs, endMs: seg.endMs }
  state.timeDraft = patch
  try {
    const saved = await updateSegmentBoundary(seg.id, { startMs: patch.startMs, endMs: patch.endMs })
    if (seq !== opSeq) return
    syncSegmentRow(saved)
    if (state.selectedId === seg.id) state.timeDraft = { startMs: saved.startMs, endMs: saved.endMs }
    state.error = null
    state.notice = null
    showUndoToast({
      message: '边界已保存',
      undoLabel: '撤销',
      onUndo: () => undoBoundary(seg.id, before),
    })
    render()
  } catch (err) {
    if (seq !== opSeq) return
    showError(err)
    if (state.selectedId === seg.id) state.timeDraft = { ...before }
    render()
  }
}

function applyBoundary(seg: SegmentRow, patch: TimeDraft): Promise<void> {
  boundaryOp = commitBoundary(seg, patch)
  return boundaryOp
}

async function undoBoundary(id: string, before: TimeDraft): Promise<void> {
  await flushTextDraft()
  try {
    const saved = await updateSegmentBoundary(id, { startMs: before.startMs, endMs: before.endMs })
    syncSegmentRow(saved)
    if (state.selectedId === id) state.timeDraft = { startMs: saved.startMs, endMs: saved.endMs }
    state.error = null
    render()
  } catch (err) {
    showError(err)
  }
}

function stepBoundary(field: 'start' | 'end', dir: number): void {
  const seg = selectedSeg()
  if (!seg) return
  const d = draftOf(seg)
  const delta = dir * STEP_MS
  const patch: TimeDraft =
    field === 'end' ? { startMs: d.startMs, endMs: d.endMs + delta } : { startMs: d.startMs + delta, endMs: d.endMs }
  void applyBoundary(seg, patch)
}

function onTimeInput(input: HTMLInputElement): void {
  const seg = selectedSeg()
  if (!seg) return
  const field = input.dataset.field === 'end' ? 'end' : 'start'
  const raw = input.value.trim()
  if (raw.length === 0) {
    showErrorMessage('请输入时间')
    return
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    showErrorMessage(`${field === 'start' ? '起始' : '结束'}时间必须是 ≥0 的整数毫秒（收到「${raw}」）`)
    return
  }
  const d = draftOf(seg)
  void applyBoundary(seg, field === 'end' ? { startMs: d.startMs, endMs: value } : { startMs: value, endMs: d.endMs })
}

// ---------- 拆分 / 并句（±100ms 同源预览 + 撤销） ----------

async function openSplit(id: string): Promise<void> {
  if (!(await flushTextDraft())) return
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
  render()
}

function playSplitHalf(half: 'a' | 'b'): void {
  const seg = state.splitId ? byId(state.splitId) : undefined
  if (!seg) return
  const preview = splitPreviewOf(seg, state.splitWordIndex, state.splitMs)
  const range = half === 'a' ? preview.firstRange : preview.secondRange
  playRange(range.startMs, range.endMs, seg.id)
}

async function doSplit(): Promise<void> {
  const target = state.splitId ? byId(state.splitId) : undefined
  if (!target) return
  if (!(await flushTextDraft())) return
  const seg = byId(target.id)
  if (!seg) return
  const preview = splitPreviewOf(seg, state.splitWordIndex, state.splitMs)
  if (!preview.canSplit) return
  try {
    const [first, second] = await splitSegment(seg.id, preview.wordIndex, preview.splitMs)
    state.playingId = null
    state.splitId = null
    state.splitMs = null
    state.selectedId = first.id
    state.textDraft = first.text
    state.timeDraft = { startMs: first.startMs, endMs: first.endMs }
    state.originText = first.text
    state.originDraft = { startMs: first.startMs, endMs: first.endMs }
    state.error = null
    state.notice = '已拆为两句 · 序号已重排'
    showUndoToast({
      message: '已拆分为两句',
      undoLabel: '撤销',
      onUndo: () => undoSplit(first.id, second.id),
    })
    setBar()
    await reload()
  } catch (err) {
    showError(err)
  }
}

async function undoSplit(firstId: string, secondId: string): Promise<void> {
  if (!(await flushTextDraft())) return
  stopPlayback()
  try {
    const merged = await mergeSegments(firstId, secondId)
    if (state.selectedId === firstId || state.selectedId === secondId) {
      state.selectedId = merged.id
      state.textDraft = merged.text
      state.timeDraft = { startMs: merged.startMs, endMs: merged.endMs }
      state.originText = merged.text
      state.originDraft = { startMs: merged.startMs, endMs: merged.endMs }
    }
    state.error = null
    setBar()
    await reload()
  } catch (err) {
    showError(err)
  }
}

async function doMerge(id: string): Promise<void> {
  if (!(await flushTextDraft())) return
  const seg = byId(id)
  if (!seg) return
  const prev = state.course?.segments.find((candidate) => candidate.index === seg.index - 1)
  if (!prev) {
    state.notice = '第一句没有上一句可合并'
    render()
    return
  }
  const beforeA = { ...prev }
  const beforeB = { ...seg }
  try {
    const merged = await mergeSegments(prev.id, seg.id)
    state.playingId = null
    state.selectedId = merged.id
    state.textDraft = merged.text
    state.timeDraft = { startMs: merged.startMs, endMs: merged.endMs }
    state.originText = merged.text
    state.originDraft = { startMs: merged.startMs, endMs: merged.endMs }
    state.splitId = null
    state.splitMs = null
    state.error = null
    state.notice = '已并入上一句 · 序号已重排'
    showUndoToast({
      message: '已并入上一句',
      undoLabel: '撤销',
      onUndo: () => undoMerge(merged.id, beforeA, beforeB),
    })
    setBar()
    await reload()
  } catch (err) {
    showError(err)
  }
}

async function undoMerge(
  mergedId: string,
  beforeA: SegmentRow,
  beforeB: SegmentRow,
): Promise<void> {
  if (!(await flushTextDraft())) return
  stopPlayback()
  try {
    const wordIndex = Math.max(1, wordsOf(beforeA.text).length)
    const [first, second] = await splitSegment(mergedId, wordIndex, beforeB.startMs)
    if (first.text !== beforeA.text) await updateSegmentText(first.id, beforeA.text)
    if (second.text !== beforeB.text) await updateSegmentText(second.id, beforeB.text)
    const firstRow = byId(first.id)
    const secondRow = byId(second.id)
    if (firstRow) Object.assign(firstRow, { ...beforeA, id: first.id })
    if (secondRow) Object.assign(secondRow, { ...beforeB, id: second.id })
    if (state.selectedId === mergedId) {
      state.selectedId = first.id
      state.textDraft = beforeA.text
      state.timeDraft = { startMs: beforeA.startMs, endMs: beforeA.endMs }
      state.originText = beforeA.text
      state.originDraft = { startMs: beforeA.startMs, endMs: beforeA.endMs }
    }
    state.error = null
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
  if (!(await flushTextDraft())) return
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
  if (!(await flushTextDraft())) return
  try {
    await confirmAndGo(setId)
  } catch (err) {
    showError(err)
  }
}

// ---------- 事件 ----------

function onClick(ev: MouseEvent): void {
  const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!target) return
  const id = target.dataset.segId ?? ''
  switch (target.dataset.act) {
    case 'export':
      return void doExport()
    case 'confirm':
      return void doConfirm()
    case 'tl':
      return void selectRow(byIndexId(Number(target.dataset.idx)), true)
    case 'edit':
      return void selectRow(id)
    case 'play':
      return playSegment(id)
    case 'stop':
      return stopPlayback()
    case 'split':
      return void openSplit(id)
    case 'split-word':
      state.splitWordIndex = Number(target.dataset.word)
      return render()
    case 'split-step':
      return setSplitMs((state.splitMs ?? 0) + Number(target.dataset.dir) * STEP_MS)
    case 'split-audition':
      return playSplitHalf(target.dataset.half === 'b' ? 'b' : 'a')
    case 'split-confirm':
      return void doSplit()
    case 'split-close':
      state.splitId = null
      state.splitMs = null
      return render()
    case 'merge':
      return void doMerge(id)
    case 'nav-prev':
      return void moveRelative(-1)
    case 'nav-next':
      return void moveRelative(1)
    case 'panel-undo':
      return void undoPanelChanges()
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
  if (target.matches('textarea[data-ref="text-in"]')) {
    void flushTextDraft()
    return
  }
  if (target.matches('input.time-input:not(.split-time-input)')) {
    onTimeInput(target as HTMLInputElement)
    return
  }
  if (target.matches('input[data-ref="split-time"]')) {
    const value = Number((target as HTMLInputElement).value.trim())
    if (!Number.isInteger(value) || value < 0) {
      showErrorMessage(`拆分点必须是 ≥0 的整数毫秒（收到「${(target as HTMLInputElement).value.trim()}」）`)
      return
    }
    setSplitMs(value)
    return
  }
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
  }
}

function onKeyDown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement | null
  if (target?.matches('textarea[data-ref="text-in"]')) {
    if (ev.isComposing || ev.keyCode === 229) return
    if (ev.key !== 'Enter') return
    if (ev.shiftKey) return // textarea 原生换行；不触发自动保存
    ev.preventDefault()
    void moveRelative(1)
    return
  }
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const active = target?.closest<HTMLElement>('[data-act]')
  if (!active || active.tagName === 'BUTTON' || active.tagName === 'INPUT' || active.tagName === 'A') return
  ev.preventDefault()
  active.click()
}

function leavesSentenceScreen(event?: Event): boolean {
  if (!event) return true // pagehide / 测试直接调用都按“离开”处理
  if (event.type !== 'hashchange') return true
  const url = (event as HashChangeEvent).newURL
  if (!url) return true
  try {
    return !new URL(url).hash.startsWith('#/sentences/')
  } catch {
    return true
  }
}

function flushOnLeave(event?: Event): void {
  if (leavesSentenceScreen(event)) {
    stopPlayback()
    videoZone?.destroy()
    videoZone = null
  }
  const seg = selectedSeg()
  const write = seg ? pendingTextWrite(seg, state.textDraft) : null
  if (!write) return
  const setId = state.course?.media.id
  void flushTextDraft()
    .then((saved) => {
      if (setId && state.textDraft.trim().length === 0 && selectedSeg()?.id === write.id) {
        orphanDraft = { setId, segId: write.id, text: write.text }
      }
      if (!saved) showUndoToast({ message: `有一句未保存：${write.text}` })
    })
    .catch(() => {
      showUndoToast({ message: `有一句未保存：${write.text}` })
    })
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', flushOnLeave)
  window.addEventListener('pagehide', flushOnLeave)
}

// ---------- 入口 ----------

export const sentencesEditScreen: View = (root: HTMLElement, params: { setId?: string } & Record<string, string>): void => {
  stopPlayback()
  videoZone?.destroy()
  videoZone = null
  host = root
  state = freshState()
  state.ctxOn = sessionCtxOn
  appSettings = null
  const mediaId = params.setId ?? ''
  setBarLead(backHtml('返回上一页'))
  setBarContent(barHtml(state))
  setBarActHandler(onClick)
  root.innerHTML = `
    <main class="page sentence-page">
      <section class="edit-video" data-ref="video-dock" aria-label="课程视频区"></section>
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
      state.error = `找不到素材 ${mediaId}：回素材库重新进入。`
      return render()
    }
    mountVideoDock()
    await selectRow(course.segments[0]?.id ?? null, true, false)
    const orphan = orphanDraft && orphanDraft.setId === mediaId ? orphanDraft : null
    orphanDraft = null
    if (!orphan) return
    const row = course.segments.find((seg) => seg.id === orphan.segId)
    if (!row) return
    await selectRow(row.id, true)
    if (state.selectedId !== row.id) return
    state.textDraft = orphan.text
    state.notice = '上次离开时有一份未保存文本（内容为空无法落库），已还原到输入框——修改后会自动保存'
    render()
  })()
}
