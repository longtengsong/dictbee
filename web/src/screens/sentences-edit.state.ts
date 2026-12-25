/**
 * U10 · 句单编辑屏「编辑面板开合 + 草稿安全」的纯状态决策（回归测试锚点：./sentences-edit.state.test）。
 * 用户实测 bug 背景：面板展开后「保存/取消」只重渲染、从不清 selectedId，面板永远收不回；
 * 且时间步进/数值输入是即时落库（改动即存，editing.ts 写 boundaryAdjusted=true），
 * 所以「取消 = 放弃草稿」必须把边界写回展开前的落库值，而不是只清草稿。
 * 对抗审计补充（文本草稿 vs 即时动作，用户实测 P1–P6）：文本是显式保存草稿，而时间调整、
 * 拆/并、切行、导出、确认、路由离开全是即时动作 —— 一切即时动作前必须先把未落库文本写掉
 * （pendingTextWrite 给出这笔写），否则草稿会被 reload/换行/拆并拼旧文本静默覆盖丢失。
 * 这里只做决策（纯函数、零副作用、无运行时依赖），DOM 执行在 ./sentences-edit.ts。
 */
import type { LoopPlan } from '../media/player'
import type { EditState, SegmentRow, TimeDraft } from './sentences-edit.view'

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

/** 收起面板要复位的字段（selectedId 清空 → 回行态；两类草稿、两类取消锚点与拆分面板一并收起） */
export function collapsedPanel(): Pick<
  EditState,
  'selectedId' | 'textDraft' | 'timeDraft' | 'originDraft' | 'originText' | 'splitId'
> {
  return { selectedId: null, textDraft: '', timeDraft: null, originDraft: null, originText: null, splitId: null }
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

/** 边界当前值相对展开前落库值是否动过（步进/输入即时落库，据此决定要不要回滚/报角标） */
export function boundaryMoved(origin: TimeDraft | null, now: TimeDraft | null): boolean {
  return origin !== null && now !== null && (origin.startMs !== now.startMs || origin.endMs !== now.endMs)
}

/**
 * 未落库文本草稿的写库决策（flush-first 核心，回归：P1 时间步进覆盖文本草稿）：
 * 草稿 ≠ 落库值 → 返回要执行的写（调用方 await 它再继续即时动作）；相同/未选中 → null（无事可做）。
 */
export function pendingTextWrite(
  seg: Pick<SegmentRow, 'id' | 'text'>,
  textDraft: string,
): { id: string; text: string } | null {
  return textDraft !== seg.text ? { id: seg.id, text: textDraft } : null
}

/**
 * 取消的文本回退目标（回归：文本被时间调整顺带落库后，「取消」必须能回到展开前）：
 * 展开后落库文本已偏离展开前锚点 originText → 写回 originText；没偏离（含未展开 null）→ null 只丢弃草稿。
 */
export function cancelTextRevert(originText: string | null, dbText: string): string | null {
  return originText !== null && originText !== dbText ? originText : null
}

/**
 * 保存后的信息条文案。文本改动报「已修正」—— 判定基准是展开前锚点 originText 而不只是落库值：
 * 文本可能已被时间调整顺带落库（textDraft === seg.text），仍要如实报「已修正」（回归：漏报）。
 * 时间动过补「边界已调」，无改动照旧「文本未改动」。
 */
export function saveNotice(
  seg: Pick<SegmentRow, 'index' | 'text'>,
  textDraft: string,
  originText: string | null,
  origin: TimeDraft | null,
  timeDraft: TimeDraft | null,
): string {
  const parts: string[] = []
  if (textDraft !== seg.text || (originText !== null && textDraft !== originText)) {
    parts.push(`第 ${seg.index + 1} 句标「已修正」`)
  }
  if (boundaryMoved(origin, timeDraft)) parts.push('边界已调')
  return parts.length > 0 ? `已保存 · ${parts.join(' · ')}` : '文本未改动'
}

/** 取消的回滚目标：时间动过 → 展开前的落库边界；没动过（或未展开）→ null（只收起，不写库） */
export function cancelRevert(
  origin: TimeDraft | null,
  seg: Pick<SegmentRow, 'startMs' | 'endMs'>,
): TimeDraft | null {
  if (origin === null) return null
  return origin.startMs !== seg.startMs || origin.endMs !== seg.endMs ? { ...origin } : null
}
