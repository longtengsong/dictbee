/**
 * 句单核对页的纯状态决策：文本与时间都先留在草稿里，只有显式保存才落库。
 * 拆分 / 并句本身是显式确认动作，仍即时生效；行切换、导出、确认与路由离开前先处理未保存草稿。
 * 这里只做决策（纯函数、零副作用、无运行时依赖），DOM 执行在 ./sentences-edit.ts。
 */
import type { LoopPlan } from '../media/player'
import type { SegmentRow, TimeDraft } from './sentences-edit.view'

/** 循环轮次之间的句尾静默（§4.4 气口口径，与 CLI 端 300ms pad 语义对齐的循环间停顿） */
export const AUDITION_LOOP_GAP_MS = 600

/** 「带前后衔接试听」的上下文延展量：区间前后各展 ~1s，听这句的起止切得是否自然（邻句有没有切进来） */
export const AUDITION_CONTEXT_MS = 1000

/** 按空白切词（导入与句单页共用口径）：纯状态预览与拆分词界都依赖它。 */
export function wordsOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

/**
 * 「循环本段」开关 → SegmentPlayer 循环计划（回归：./sentences-edit.state.test）：
 * 关 = null（单次区间播放，playRange 语义原样）；开 = ∞ 次 + 句尾气口，stop() 可随时打断。
 */
export function loopPlanOf(on: boolean): LoopPlan | null {
  return on ? { times: Number.POSITIVE_INFINITY, gapMs: AUDITION_LOOP_GAP_MS } : null
}

/**
 * 试听目标区间（回归：选中行的行内 ▶ 与面板试听都按当前时间草稿放，改完边界立刻听新值）：
 * 该句正被选中且有草稿 → 草稿区间；其余行（含草稿尚未建立的行）→ 落库边界。
 */
export function auditionRangeOf(
  seg: Pick<SegmentRow, 'id' | 'startMs' | 'endMs'>,
  timeDraft: TimeDraft | null,
  selectedId: string | null,
): TimeDraft {
  return selectedId === seg.id && timeDraft ? { ...timeDraft } : { startMs: seg.startMs, endMs: seg.endMs }
}

/**
 * 「带前后衔接试听」开关 → 实际播放区间（回归：./sentences-edit.state.test）：
 * 开 = 区间前后各展 AUDITION_CONTEXT_MS，前钳 0（句首贴头不多放）、后钳媒体总长
 * （句尾贴尾不越界，<video> 越界 seek 会被浏览器截到实际时长）；durationMs ≤ 0
 * （总长未知）时不钳尾 —— 不能把区间钳成 0。关 = 原样返回（副本，与 auditionRangeOf
 * 同口径：决策结果被调用方持有，不共享可变引用）。只改试听区间，循环计划/浮窗同步照旧。
 */
export function contextRangeOf(range: TimeDraft, durationMs: number, withContext: boolean): TimeDraft {
  if (!withContext) return { ...range }
  return {
    startMs: Math.max(0, range.startMs - AUDITION_CONTEXT_MS),
    endMs: durationMs > 0 ? Math.min(durationMs, range.endMs + AUDITION_CONTEXT_MS) : range.endMs + AUDITION_CONTEXT_MS,
  }
}

/** 当前草稿相对落库行要写入的补丁；没有可保存的差异时返回 null。 */
export function draftPatch(
  seg: Pick<SegmentRow, 'id' | 'text' | 'startMs' | 'endMs'>,
  textDraft: string,
  timeDraft: TimeDraft | null,
): { text?: string; startMs?: number; endMs?: number } | null {
  const patch: { text?: string; startMs?: number; endMs?: number } = {}
  if (textDraft !== seg.text) patch.text = textDraft
  if (timeDraft && (timeDraft.startMs !== seg.startMs || timeDraft.endMs !== seg.endMs)) {
    patch.startMs = timeDraft.startMs
    patch.endMs = timeDraft.endMs
  }
  return Object.keys(patch).length > 0 ? patch : null
}

/** 显式保存前的人话校验；返回 null 表示补丁可以交给 storage。 */
export function validateDraft(
  patch: { text?: string; startMs?: number; endMs?: number },
  mediaDurationMs: number,
): string | null {
  if (patch.text !== undefined && patch.text.trim().length === 0) return '句文本不能为空'
  const hasTime = patch.startMs !== undefined || patch.endMs !== undefined
  if (!hasTime) return null
  const startMs = patch.startMs
  const endMs = patch.endMs
  if (
    startMs === undefined ||
    endMs === undefined ||
    !Number.isInteger(startMs) ||
    !Number.isInteger(endMs)
  ) {
    return '时间必须是整数毫秒'
  }
  if (startMs < 0) return '起点不能小于 0'
  if (startMs >= endMs) return '起点必须早于终点'
  if (mediaDurationMs > 0 && endMs > mediaDurationMs) return `终点不能超出课程时长 ${mediaDurationMs}ms`
  return null
}

/** 时间输入统一用 m:ss.s；纯毫秒、秒、缺十位秒与非法分秒都拒绝。分钟放宽到三位，匹配 fmtPrecise 的 60:00.0。 */
export function parseTimeInput(raw: string): number | null {
  const match = /^(\d{1,3}):([0-5]\d)(?:\.(\d))?$/.exec(raw.trim())
  if (!match) return null
  const minutes = Number(match[1])
  const seconds = Number(match[2])
  const tenths = match[3] === undefined ? 0 : Number(match[3])
  return (minutes * 60 + seconds) * 1000 + tenths * 100
}

/** 核对进度（IMP-007）：当前句计入已核，显示 n/N；不新增持久化字段。 */
export interface CheckProgress {
  checked: number
  total: number
  percent: number
}

export function checkedProgressOf(
  segs: readonly Pick<SegmentRow, 'id' | 'index'>[],
  selectedId: string | null,
): CheckProgress {
  const current = selectedId === null ? -1 : segs.findIndex((s) => s.id === selectedId)
  const total = segs.length
  const checked = current >= 0 ? segs[current]!.index + 1 : 0
  return {
    checked,
    total,
    percent: total === 0 ? 0 : Math.round((checked / total) * 100),
  }
}

/** 顺序核对：按落库 index 找相邻句；首句无上一句、末句无下一句。 */
export function neighborRows(
  segs: readonly SegmentRow[],
  selectedId: string | null,
): { prev: SegmentRow | null; next: SegmentRow | null } {
  const current = selectedId === null ? -1 : segs.findIndex((s) => s.id === selectedId)
  if (current < 0) return { prev: null, next: null }
  return { prev: segs[current - 1] ?? null, next: segs[current + 1] ?? null }
}

/** 拆分点默认落在区间中点；±100ms 只在原句开区间内移动。 */
export function initialSplitMs(seg: Pick<SegmentRow, 'startMs' | 'endMs'>): number {
  return Math.round((seg.startMs + seg.endMs) / 2)
}

export function clampSplitMs(
  seg: Pick<SegmentRow, 'startMs' | 'endMs'>,
  value: number,
): number {
  if (!Number.isFinite(value)) return initialSplitMs(seg)
  return Math.min(Math.max(Math.round(value), seg.startMs + 100), seg.endMs - 100)
}

export function clampSplitIndex(text: string, wordIndex: number): number {
  const max = Math.max(1, wordsOf(text).length - 1)
  return Math.min(Math.max(1, Math.floor(wordIndex)), max)
}

/** 拆分面板的即时预览（IMP-009/011）：文本、两半时间与试听范围由同一状态推导。 */
export interface SplitPreview {
  splitMs: number
  wordIndex: number
  firstText: string
  secondText: string
  firstRange: TimeDraft
  secondRange: TimeDraft
  canSplit: boolean
}

export function splitPreviewOf(
  seg: Pick<SegmentRow, 'text' | 'startMs' | 'endMs'>,
  wordIndex: number,
  splitMsInput: number | null | undefined,
): SplitPreview {
  const words = wordsOf(seg.text)
  const index = clampSplitIndex(seg.text, wordIndex)
  const splitMs = clampSplitMs(seg, splitMsInput ?? initialSplitMs(seg))
  return {
    splitMs,
    wordIndex: index,
    firstText: words.slice(0, index).join(' '),
    secondText: words.slice(index).join(' '),
    firstRange: { startMs: seg.startMs, endMs: splitMs },
    secondRange: { startMs: splitMs, endMs: seg.endMs },
    canSplit: words.length >= 2,
  }
}

export type BoundaryStepResult =
  | { ok: true; startMs: number; endMs: number }
  | { ok: false; reason: 'negative-start' | 'empty-range' }

/** ±100ms 的草稿步进；起点变负与区间为空分别返回原因。 */
export function clampBoundaryStep(
  startMs: number,
  endMs: number,
  which: 'start' | 'end',
  delta: number,
): BoundaryStepResult {
  const nextStartMs = which === 'start' ? startMs + delta : startMs
  const nextEndMs = which === 'end' ? endMs + delta : endMs
  if (!Number.isFinite(nextStartMs) || !Number.isFinite(nextEndMs)) return { ok: false, reason: 'empty-range' }
  if (nextStartMs < 0) return { ok: false, reason: 'negative-start' }
  if (nextStartMs >= nextEndMs) return { ok: false, reason: 'empty-range' }
  return { ok: true, startMs: nextStartMs, endMs: nextEndMs }
}
