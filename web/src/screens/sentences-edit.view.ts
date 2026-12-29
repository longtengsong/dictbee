/**
 * 句单核对页渲染层（方向 B「目录行 + 编辑面板」）。
 * view 只做 (state) → HTML：零 DOM、零 storage、零副作用；controller 在 ./sentences-edit.ts。
 */
import type { MaskRect, Outcome } from '../core/types'
import type { NormRules } from '../core/types'
import { isDictatable } from '../core/judge'
import { resolveRules } from '../core/normalize'
import type { SentenceGenerator, SentenceOptions } from '../core/sentences'
import { checkedProgressOf, neighborRows, wordsOf } from './sentences-edit.state'
import { iconHref } from '../components/icons'

export type TextSource = 'asr' | 'user'
export type MediaKind = 'video' | 'audio'

export interface MediaRow {
  id: string
  fileName: string
  kind: MediaKind
  mime: string
  durationMs: number
  sizeBytes: number
  blob: Blob
  fileHash?: string
  maskRect?: MaskRect
  createdAt: number
}

export interface SetRow {
  id: string
  mediaId: string
  format: 'dictbee.sentences'
  version: number
  generator: SentenceGenerator
  options: SentenceOptions
  sentenceCount: number
  confirmed: boolean
  createdAt: number
  lastActiveAt: number
}

export interface SegmentRow {
  id: string
  setId: string
  mediaId: string
  index: number
  startMs: number
  endMs: number
  text: string
  textSource: TextSource
  boundaryAdjusted: boolean
  confidence?: number
  groupId?: string
  partIndex?: number
  partCount?: number
  outcome: Outcome | null
  lastActiveAt: number
}

export interface Course {
  media: MediaRow
  set: SetRow | null
  segments: SegmentRow[]
}

/** 起止时间草稿（±100ms 步进与数值输入共用） */
export interface TimeDraft {
  startMs: number
  endMs: number
}

/** 时间框的未解析原文；仅输入过程保存，任何整块重渲染前清空。 */
export interface TimeRawState {
  start?: string
  end?: string
}

export interface EditState {
  course: Course | null
  /** 当前句 id；null = 尚未进入某一句 */
  selectedId: string | null
  /** 当前句可以只用于顺序进度；编辑草稿面板单独开合。 */
  panelOpen: boolean
  /** 选中行文本草稿；显式保存才落库。 */
  textDraft: string
  timeDraft: TimeDraft | null
  timeRaw?: TimeRawState
  /** 面板内保存 / 时间解析错误；route=站内确认条拦截路由，action=确认后执行的被暂留动作。 */
  editError: string | null
  saving: boolean
  leave: { kind: 'route' } | { kind: 'action'; run: () => void } | null
  /** 删除确认：独立于 leave，避免「保存并继续 / 放弃修改」误触发删除。 */
  confirmDelete: { id: string; index: number } | null
  splitId: string | null
  splitWordIndex: number
  splitMs?: number | null
  splitRaw?: string
  playingId: string | null
  loopOn: boolean
  ctxOn: boolean
  error: string | null
  notice: string | null
  /** 0 词句标签的归一化口径；controller 从 settings 注入。 */
  normRules?: Partial<NormRules>
  strictNorm?: boolean
}

const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)

export const fmtRow = fmtPrecise

/** 精确时间 0:08.0（目录行 / 拆分预览 / 试听按钮口径） */
export function fmtPrecise(ms: number): string {
  const t = ms / 1000
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
}

/** 信息条 01:00（两位分钟） */
export function fmtDur(ms: number): string {
  const t = Math.round(ms / 1000)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

export function displayTitle(m: MediaRow): string {
  return m.fileName.replace(/\.[^.]+$/, '') || m.fileName
}

// ---------- 时间轴概览 ----------

export interface TlBlock {
  left: number
  width: number
  label: string
  fixed: boolean
  on: boolean
  firstIndex: number
}

const NARROW_PCT = 3

export function timelineBlocks(segs: readonly SegmentRow[], totalMs: number, selectedId: string | null): TlBlock[] {
  if (segs.length === 0) return []
  const total = totalMs > 0 ? totalMs : Math.max(...segs.map((s) => s.endMs), 1)
  const raw = segs.map((s) => ({
    seg: s,
    left: (s.startMs / total) * 100,
    width: Math.max(((s.endMs - s.startMs) / total) * 100, 0.4),
    fixed: s.textSource === 'user' || s.boundaryAdjusted,
    on: s.id === selectedId,
  }))
  const blocks: TlBlock[] = []
  let run: typeof raw = []
  const flush = (): void => {
    if (run.length === 0) return
    const first = run[0]!
    const last = run[run.length - 1]!
    blocks.push({
      left: first.left,
      width: last.left + last.width - first.left,
      label: run.length === 1 ? String(first.seg.index + 1) : `${first.seg.index + 1}–${last.seg.index + 1}`,
      fixed: run.some((x) => x.fixed),
      on: run.some((x) => x.on),
      firstIndex: first.seg.index,
    })
    run = []
  }
  for (const item of raw) {
    if (item.width < NARROW_PCT) {
      run.push(item)
      continue
    }
    flush()
    blocks.push({
      left: item.left,
      width: item.width,
      label: String(item.seg.index + 1),
      fixed: item.fixed,
      on: item.on,
      firstIndex: item.seg.index,
    })
  }
  flush()
  return blocks
}

function timelineHtml(state: EditState): string {
  const { media, segments } = state.course!
  const blocks = timelineBlocks(segments, media.durationMs, state.selectedId)
  const track = blocks
    .map((b) => {
      const cls = [b.fixed ? 'fixed' : '', b.on ? 'on' : ''].filter(Boolean).join(' ')
      return `<button type="button" class="tl-block${cls ? ` ${cls}` : ''}" data-act="tl" data-idx="${b.firstIndex}" aria-label="定位第 ${b.firstIndex + 1} 句" style="left:${b.left.toFixed(2)}%;width:${Math.min(b.width, 100 - b.left).toFixed(2)}%"><span>${esc(b.label)}</span></button>`
    })
    .join('')
  return `
    <section class="sheet timeline" aria-label="句子时间轴">
      <div class="timeline-head"><span>句子分布 · 点击句子定位</span><span>${media.durationMs > 0 ? `全部句子 ${fmtDur(media.durationMs)}` : `共 ${segments.length} 句`}</span></div>
      <div class="tl-track">${track}</div>
    </section>`
}

function marksHtml(state: EditState, seg: SegmentRow): string {
  const noText = !isDictatable(seg.text, resolveRules(state.normRules, state.strictNorm))
  const part =
    seg.partCount !== undefined && seg.partCount > 1
      ? `<span class="fixed-mark part">第 ${seg.partIndex}/${seg.partCount} 段</span>`
      : ''
  return (
    (noText ? '<span class="fixed-mark no-text">无文字 · 不进入听写</span>' : '') +
    (seg.textSource === 'user' ? '<span class="fixed-mark text">已修正</span>' : '') +
    (seg.boundaryAdjusted ? '<span class="fixed-mark boundary">边界已调</span>' : '') +
    part
  )
}

function stepper(field: 'start' | 'end', value: string, label: string): string {
  return `
    <div class="time-control">
      <button type="button" class="tool" data-act="step" data-field="${field}" data-dir="-1" aria-label="${label}减 100ms">−100ms</button>
      <input class="time-input" type="text" inputmode="text" value="${esc(value)}" data-field="${field}" aria-label="${label}时间（m:ss.s）">
      <button type="button" class="tool" data-act="step" data-field="${field}" data-dir="1" aria-label="${label}加 100ms">＋100ms</button>
    </div>`
}

function splitAreaHtml(state: EditState, seg: SegmentRow): string {
  const words = wordsOf(seg.text)
  const wordIndex = Math.min(Math.max(1, Math.floor(state.splitWordIndex)), Math.max(1, words.length - 1))
  const splitMs =
    state.splitMs === null || state.splitMs === undefined
      ? Math.round((seg.startMs + seg.endMs) / 2)
      : Math.min(Math.max(Math.round(state.splitMs), seg.startMs + 100), seg.endMs - 100)
  const chips = words
    .map((word, i) => {
      const on = wordIndex === i + 1
      return `<button type="button" class="split-word${on ? ' on' : ''}" data-act="split-word" data-word="${i + 1}" aria-pressed="${on}" title="在第 ${i + 1} 个词前拆分">${esc(word)}</button>`
    })
    .join('')
  return `
    <div class="split-panel" data-ref="split-panel">
      <label class="field-label">点词选拆分界 · 默认区间中点</label>
      <div class="split-words">${chips}</div>
      <div class="split-preview">
        <span>前半</span><b>${esc(words.slice(0, wordIndex).join(' '))}</b><span class="tab-num" data-ref="split-first-range">${fmtPrecise(seg.startMs)} – ${fmtPrecise(splitMs)}</span>
        <span class="pc-divider" aria-hidden="true"></span>
        <span>后半</span><b>${esc(words.slice(wordIndex).join(' '))}</b><span class="tab-num" data-ref="split-second-range">${fmtPrecise(splitMs)} – ${fmtPrecise(seg.endMs)}</span>
      </div>
      <div class="split-actions">
        <button type="button" class="tool" data-act="split-step" data-dir="-1" aria-label="拆分点减 100ms">拆分点 −100ms</button>
        <input class="time-input split-time-input" data-ref="split-time" type="text" inputmode="text" value="${esc(state.splitRaw ?? fmtPrecise(splitMs))}" aria-label="拆分点时间（m:ss.s）">
        <button type="button" class="tool" data-act="split-step" data-dir="1" aria-label="拆分点加 100ms">拆分点 ＋100ms</button>
        <button type="button" class="tool" data-act="split-audition" data-half="a"${words.length >= 2 ? '' : ' disabled'} aria-label="试听前半">前半</button>
        <button type="button" class="tool" data-act="split-audition" data-half="b"${words.length >= 2 ? '' : ' disabled'} aria-label="试听后半">后半</button>
        <span class="grow"></span>
        <button type="button" class="btn btn-primary btn-40" data-act="split-confirm"${words.length >= 2 ? '' : ' disabled'}><svg aria-hidden="true"><use href="${iconHref('i-split')}"/></svg>确认拆分</button>
        <button type="button" class="btn btn-ghost btn-40" data-act="split-close">收起拆分</button>
      </div>
    </div>`
}

function editAreaHtml(state: EditState, seg: SegmentRow): string {
  const d = state.timeDraft ?? { startMs: seg.startMs, endMs: seg.endMs }
  const playing = state.playingId === seg.id
  const hasNext = neighborRows(state.course?.segments ?? [], seg.id).next !== null
  return `
    <div class="edit-panel">
      <div class="edit-grid">
        <div>
          <label class="field-label" for="sent-text">文本</label>
          <textarea id="sent-text" class="text-input" data-ref="text-in" rows="2" aria-label="编辑句子文本">${esc(state.textDraft)}</textarea>
        </div>
        <div class="time-row">
          <div><label class="field-label">起点</label>${stepper('start', state.timeRaw?.start ?? fmtPrecise(d.startMs), '起点')}</div>
          <div><label class="field-label">终点</label>${stepper('end', state.timeRaw?.end ?? fmtPrecise(d.endMs), '终点')}</div>
        </div>
        <div class="edit-tools">
          <button type="button" class="tool" data-act="${playing ? 'stop' : 'audition'}"><svg aria-hidden="true"><use href="${iconHref(playing ? 'i-pause' : 'i-play')}"/></svg><span data-ref="audition-label">${playing ? '停止试听' : `试听 ${fmtPrecise(d.startMs)} – ${fmtPrecise(d.endMs)}`}</span></button>
          <span class="grow"></span>
          <button type="button" class="tool" data-act="nav-prev"><svg aria-hidden="true"><use href="${iconHref('i-arrow-l')}"/></svg>上一句</button>
          <button type="button" class="tool" data-act="nav-next"${hasNext ? '' : ' disabled'}>下一句<svg aria-hidden="true"><use href="${iconHref('i-arrow-r')}"/></svg></button>
        </div>
        <p class="edit-error" role="alert" data-ref="edit-error"${state.editError ? '' : ' hidden'}>${esc(state.editError ?? '')}</p>
        <div class="edit-actions">
          <button type="button" class="btn btn-primary btn-40" data-act="save"${state.saving ? ' disabled' : ''}>保存</button>
          <button type="button" class="btn btn-ghost btn-40" data-act="cancel"${state.saving ? ' disabled' : ''}>取消</button>
          <span class="edit-hint">回车 保存并下一句 · Esc 取消</span>
        </div>
      </div>
      ${state.splitId === seg.id ? splitAreaHtml(state, seg) : ''}
    </div>`
}

function rowHtml(state: EditState, seg: SegmentRow, checkedCount: number): string {
  const on = state.selectedId === seg.id
  const expanded = on && state.panelOpen
  const displayedTime = expanded && state.timeDraft ? state.timeDraft : seg
  const checked = seg.index < checkedCount
  const playing = state.playingId === seg.id
  const lastSentence = (state.course?.segments.length ?? 0) <= 1
  return `
    <div class="paper-row${on ? ' on' : ''}" data-seg-id="${esc(seg.id)}"${on ? ' data-current="true"' : ''} tabindex="-1">
      <span class="no${checked ? ' checked' : ''}">${checked ? `<svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>` : ''}${String(seg.index + 1).padStart(2, '0')}</span>
      <span class="time tab-num">${fmtPrecise(displayedTime.startMs)} – ${fmtPrecise(displayedTime.endMs)}</span>
      <span class="tx">${esc(seg.text)}${marksHtml(state, seg)}</span>
      <div class="tools">
        <button type="button" class="tool tool-icon" data-act="${playing ? 'stop' : 'play'}" data-seg-id="${esc(seg.id)}" aria-label="${playing ? '停止试听' : '试听该句'}"><svg aria-hidden="true"><use href="${iconHref(playing ? 'i-pause' : 'i-play')}"/></svg></button>
        <button type="button" class="tool tool-icon" data-act="edit" data-seg-id="${esc(seg.id)}" aria-label="${expanded ? '收起编辑' : '编辑此句'}"><svg aria-hidden="true"><use href="${iconHref(expanded ? 'i-x' : 'i-pencil')}"/></svg></button>
        <button type="button" class="tool tool-icon" data-act="split" data-seg-id="${esc(seg.id)}" aria-label="拆分此句"><svg aria-hidden="true"><use href="${iconHref('i-split')}"/></svg></button>
        ${seg.index === 0
          ? `<button type="button" class="tool tool-icon" disabled aria-label="第一句不能并句"><svg aria-hidden="true"><use href="${iconHref('i-merge')}"/></svg></button>`
          : `<button type="button" class="tool tool-icon" data-act="merge" data-seg-id="${esc(seg.id)}" aria-label="并到上一句" title="并到上一句"><svg aria-hidden="true"><use href="${iconHref('i-merge')}"/></svg></button>`}
        ${lastSentence
          ? `<button type="button" class="tool tool-icon" disabled aria-label="至少保留一句" title="至少保留一句"><svg aria-hidden="true"><use href="${iconHref('i-trash')}"/></svg></button>`
          : `<button type="button" class="tool tool-icon tool-danger" data-act="delete" data-seg-id="${esc(seg.id)}" aria-label="删除此句" title="删除此句"><svg aria-hidden="true"><use href="${iconHref('i-trash')}"/></svg></button>`}
      </div>
      ${expanded ? editAreaHtml(state, seg) : ''}
    </div>`
}

function listHtml(state: EditState): string {
  const segs = state.course?.segments ?? []
  const checked = checkedProgressOf(segs, state.selectedId).checked
  return `
    <section class="sheet list-card" aria-label="句单">
      <div class="list-head">
        <b>句单 · ${segs.length} 句</b>
        <span class="audition-switches">
          <label class="mini-switch"><input type="checkbox" data-ref="loop-toggle"${state.loopOn ? ' checked' : ''} aria-label="循环本句"><i aria-hidden="true"></i><span>循环本句</span></label>
          <label class="mini-switch"><input type="checkbox" data-ref="ctx-toggle"${state.ctxOn ? ' checked' : ''} aria-label="带前后衔接试听"><i aria-hidden="true"></i><span>带前后衔接</span></label>
        </span>
        <span class="check-pill"><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>已核 ${checked} / ${segs.length}</span>
      </div>
      <div class="list-body" data-ref="list-body">${segs.map((seg) => rowHtml(state, seg, checked)).join('')}</div>
    </section>`
}

function confirmBarHtml(state: EditState): string {
  return `
    <div class="confirm-bar">
      <span class="chip chip-honey"><span class="dot"></span>重导入不覆盖已修正句</span>
      <span class="note">建议逐句听边界；确认后开始听写。</span>
      <button type="button" class="btn btn-primary btn-40" data-act="confirm"${state.splitId ? ' disabled' : ''}><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>确认句单 · 开始听写</button>
    </div>`
}

export function emptyHtml(): string {
  return `
    <div class="sheet empty-state">
      <h2>句单还没生成</h2>
      <p>这门课程还在解析中（或解析被取消）。等解析完成、或回课程库重新发起解析后，再来核对句单。</p>
      <a class="btn btn-ghost" href="#/home"><svg aria-hidden="true"><use href="${iconHref('i-back')}"/></svg>回课程库</a>
    </div>`
}

function statusLineHtml(state: EditState): string {
  if (!state.error && !state.notice) return ''
  return `
    <div class="status-line" aria-live="polite">
      ${state.error ? `<span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-x')}"/></svg>${esc(state.error)}</span>` : ''}
      ${state.notice ? `<span class="chip chip-good"><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>${esc(state.notice)}</span>` : ''}
    </div>`
}

/** 未保存修改的站内确认条；出现后由 controller 把焦点移到「保存并继续」。 */
function dirtyBarHtml(state: EditState): string {
  if (!state.leave) return ''
  return `
    <div class="dirty-bar" role="alert">
      <b>有未保存的修改</b>
      <div class="dirty-actions">
        <button type="button" class="btn btn-primary btn-40" data-act="leave-save"${state.saving ? ' disabled' : ''}>保存并继续</button>
        <button type="button" class="btn btn-ghost btn-40" data-act="leave-discard"${state.saving ? ' disabled' : ''}>放弃修改</button>
        <button type="button" class="btn btn-ghost btn-40" data-act="leave-stay">继续编辑</button>
      </div>
    </div>`
}

/** 删除确认条：与未保存确认条同一位置；guardDirty 保证两者不会同时出现。 */
function deleteConfirmBarHtml(state: EditState): string {
  if (!state.confirmDelete) return ''
  return `
    <div class="dirty-bar delete-bar" role="alert">
      <b>删除第 ${state.confirmDelete.index + 1} 句？该句的听写记录会一并删除。</b>
      <div class="dirty-actions">
        <button type="button" class="btn btn-ghost btn-40 delete-danger" data-act="delete-confirm">删除</button>
        <button type="button" class="btn btn-ghost btn-40" data-act="delete-cancel">取消</button>
      </div>
    </div>`
}

/** .edit 内容：未保存确认条 + 状态提示 + 时间轴 + 句单 + 确认栏；视频区由 controller 挂在 .edit 外 */
export function screenHtml(state: EditState): string {
  if (!state.course?.set) return emptyHtml()
  return dirtyBarHtml(state) + deleteConfirmBarHtml(state) + statusLineHtml(state) + timelineHtml(state) + listHtml(state) + confirmBarHtml(state)
}

/** 壳 app-bar 内容：返回键在 lead 槽；导出是轻操作，主操作留在页面底部 */
export function barHtml(state: EditState): string {
  const media = state.course?.media
  const segs = state.course?.segments ?? []
  const progress = checkedProgressOf(segs, state.selectedId)
  const { checked, percent } = progress
  const crumb = media ? `句单核对 · ${esc(displayTitle(media))}` : '句单核对'
  return `
    <div class="bar-crumb"><span>课程准备</span><span class="sep">/</span><b>${crumb}</b></div>
    <span class="bar-grow"></span>
    <div class="bar-progress" role="progressbar" aria-label="核对进度" aria-valuemin="0" aria-valuemax="${segs.length}" aria-valuenow="${checked}">
      <span>已核</span><b>${checked}</b><span>/ ${segs.length}</span><span class="track"><i style="width:${percent}%"></i></span>
    </div>
    <span class="chip ${state.course?.set?.confirmed ? 'chip-good' : 'chip-honey'}">${state.course?.set?.confirmed ? '已核对' : '待核对'}</span>
    <button type="button" class="chip chip-btn" data-act="export"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出句单</button>`
}
