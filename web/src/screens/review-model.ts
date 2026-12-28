/**
 * 复盘聚合模型（纯函数，零 DOM / 零 storage）。
 *
 * 口径（architecture-plan §D.4）：
 * - 两态听对 / 没听对事实源是 segments.outcome；null 不计入，占比分母 = 已听写句数。
 * - 听写选中候选 = failed；听对句不在列。
 * - 错词本只看每句最近一次 attempt.wordAttempts，用 buildSlots(seg.text, rules) 按 slotIndex 回查归一化 key，
 *   展示用 segment.text 的原始词（保留大小写，首尾标点剥离）；
 *   extraCount 不进错词本。
 * - 总用时 / 最难题 / 听写次数来自全部 attempts。
 */
import { resumeHref } from '../core/dictation-plan'
import { buildSlots, isDictatable } from '../core/judge'
import type { NormRules, Outcome, WordAttempt } from '../core/types'

/** 复盘模型需要的 segment 输入（结构化，调用方可直接传 SegmentRow） */
export interface ReviewSegmentInput {
  id: string
  index: number
  text: string
  outcome: Outcome | null
  lastActiveAt: number
  partIndex?: number
  partCount?: number
}

/** 复盘模型需要的 attempt 输入（结构化，调用方可直接传 AttemptRow） */
export interface ReviewAttemptInput {
  segmentId: string
  seq: number
  outcome: Outcome
  wordAttempts: readonly WordAttempt[]
  elapsedMs: number
  at: number
}

export interface OutcomeCounts {
  firstPass: number
  rewrittenPass: number
  failed: number
}

export interface ReviewSegmentAgg {
  id: string
  index: number
  text: string
  outcome: Outcome | null
  lastActiveAt: number
  partIndex?: number
  partCount?: number
  attempts: number
  elapsedMs: number
  /** 最近一次 attempt 中 final !== 'correct' 的词次（不含 extraCount） */
  wrongCount: number
}

export interface RetryItem {
  segId: string
  index: number
  text: string
  outcome: 'failed'
  wrongCount: number
  partIndex?: number
  partCount?: number
}

export interface WordBookEntry {
  /** 正确词 = segment.text 原词；聚合 key 是归一化 answer token */
  word: string
  /** 用户最终输入（去重、保序） */
  forms: string[]
  missed: number
  /** wrong + missed 词次 */
  count: number
  /** 最近一次出错的出处句 */
  segId: string
  segIndex: number
  partIndex?: number
  partCount?: number
}

export interface HardestSeg {
  segId: string
  index: number
  attempts: number
  elapsedMs: number
}

export interface ReviewModel {
  setId: string
  title: string
  /** 复盘重建槽位与导出错词共用的归一化规则。 */
  rules: NormRules
  /** 继续入口目标句在「可听写句」中的 1-based 序号；无目标时为 null。 */
  resumeIndex: number | null
  /** 继续入口深链；保留游标的听写范围。 */
  resumeHref: string | null
  segments: readonly ReviewSegmentAgg[]
  outcomes: OutcomeCounts
  /** 已听写句数（两态分布分母） */
  judged: number
  total: number
  /** outcome === null 的未听写句数 */
  remaining: number
  attemptsTotal: number
  totalMs: number
  words: readonly WordBookEntry[]
  wrongCount: number
  hardest: readonly HardestSeg[]
  /** 没听对句候选 id（failed） */
  retryIds: readonly string[]
  retryItems: readonly RetryItem[]
}

export interface BuildReviewModelInput {
  setId: string
  title: string
  segments: readonly ReviewSegmentInput[]
  attempts: readonly ReviewAttemptInput[]
  rules: NormRules
  /** 课程续听游标；存在时优先作为继续入口目标。 */
  cursor?: { segId: string; scopeKey: string } | null
}

interface WordAccumulator extends WordBookEntry {
  formSet: Set<string>
  lastAt: number
  lastSeq: number
}

/** 两态 / 剩余句数全部读 segment 终态，不从 attempts 推导。 */
export function countOutcomes(
  segments: readonly Pick<ReviewSegmentInput, 'outcome'>[],
): { outcomes: OutcomeCounts; judged: number; remaining: number } {
  const outcomes: OutcomeCounts = { firstPass: 0, rewrittenPass: 0, failed: 0 }
  let remaining = 0
  for (const seg of segments) {
    if (seg.outcome === null) remaining++
    else if (seg.outcome === 'first-pass') outcomes.firstPass++
    else if (seg.outcome === 'rewritten-pass') outcomes.rewrittenPass++
    else outcomes.failed++
  }
  return { outcomes, judged: segments.length - remaining, remaining }
}

export function buildReviewModel(input: BuildReviewModelInput): ReviewModel {
  const segments = [...input.segments].sort((a, b) => a.index - b.index)
  const bySeg = new Map<string, ReviewAttemptInput[]>()
  for (const attempt of input.attempts) {
    const list = bySeg.get(attempt.segmentId)
    if (list) list.push(attempt)
    else bySeg.set(attempt.segmentId, [attempt])
  }

  const segmentAgg = segments.map((seg): ReviewSegmentAgg => {
    const attempts = [...(bySeg.get(seg.id) ?? [])].sort((a, b) => a.seq - b.seq)
    const latest = attempts[attempts.length - 1] ?? null
    const wrongCount = latest ? latest.wordAttempts.filter((word) => word.final !== 'correct').length : 0
    return {
      id: seg.id,
      index: seg.index,
      text: seg.text,
      outcome: seg.outcome,
      lastActiveAt: seg.lastActiveAt,
      ...(seg.partIndex !== undefined ? { partIndex: seg.partIndex } : {}),
      ...(seg.partCount !== undefined ? { partCount: seg.partCount } : {}),
      attempts: attempts.length,
      elapsedMs: attempts.reduce((n, attempt) => n + attempt.elapsedMs, 0),
      wrongCount,
    }
  })

  const { outcomes, judged, remaining } = countOutcomes(segments)
  const attemptsTotal = input.attempts.length
  const totalMs = input.attempts.reduce((n, attempt) => n + attempt.elapsedMs, 0)

  const words = collectWrongWords(segmentAgg, bySeg, input.rules)
  const dictatableSegments = segmentAgg.filter((seg) => isDictatable(seg.text, input.rules))
  const nextSegment = dictatableSegments.find((seg) => seg.outcome === null) ?? null
  const cursorSegment = input.cursor
    ? dictatableSegments.find((seg) => seg.id === input.cursor?.segId) ?? null
    : null
  const resumeSegment = cursorSegment ?? nextSegment
  const resumeIndex = resumeSegment
    ? dictatableSegments.findIndex((seg) => seg.id === resumeSegment.id) + 1
    : null
  const resumeLink = resumeSegment ? resumeHref(input.setId, input.cursor) : null
  const hardest: HardestSeg[] = segmentAgg
    .filter((seg) => seg.attempts > 0)
    .map((seg) => ({
      segId: seg.id,
      index: seg.index,
      attempts: seg.attempts,
      elapsedMs: seg.elapsedMs,
    }))
    .sort((a, b) => b.attempts - a.attempts || b.elapsedMs - a.elapsedMs || a.index - b.index)
    .slice(0, 3)

  const retryItems: RetryItem[] = segmentAgg
    .filter(
      (seg): seg is ReviewSegmentAgg & { outcome: 'failed' } => seg.outcome === 'failed',
    )
    .map((seg) => ({
      segId: seg.id,
      index: seg.index,
      text: seg.text,
      outcome: seg.outcome,
      wrongCount: seg.wrongCount,
      ...(seg.partIndex !== undefined ? { partIndex: seg.partIndex } : {}),
      ...(seg.partCount !== undefined ? { partCount: seg.partCount } : {}),
    }))

  return {
    setId: input.setId,
    title: input.title,
    rules: input.rules,
    resumeIndex,
    resumeHref: resumeLink,
    segments: segmentAgg,
    outcomes,
    judged,
    total: segmentAgg.length,
    remaining,
    attemptsTotal,
    totalMs,
    words,
    wrongCount: words.reduce((n, word) => n + word.count, 0),
    hardest,
    retryIds: retryItems.map((item) => item.segId),
    retryItems,
  }
}

const EDGE_NON_WORD = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu

/** 按空白取原词，剥首尾非字母数字字符；词内 ' 与 - 保留。 */
function originalAnswerWord(text: string, slotIndex: number, fallback: string): string {
  const token = text.trim().split(/\s+/)[slotIndex] ?? ''
  const word = token.replace(EDGE_NON_WORD, '')
  return word || fallback
}

function collectWrongWords(
  segments: readonly ReviewSegmentAgg[],
  bySeg: ReadonlyMap<string, readonly ReviewAttemptInput[]>,
  rules: NormRules,
): WordBookEntry[] {
  const acc = new Map<string, WordAccumulator>()
  const slotCache = new Map<string, ReturnType<typeof buildSlots>>()

  for (const seg of segments) {
    const attempts = bySeg.get(seg.id) ?? []
    const latest = attempts.length === 0 ? null : attempts.reduce((a, b) => (b.seq > a.seq ? b : a))
    if (!latest) continue
    let slots = slotCache.get(seg.id)
    if (!slots) {
      slots = buildSlots(seg.text, rules)
      slotCache.set(seg.id, slots)
    }

    const attempt = latest
    for (const word of attempt.wordAttempts) {
      if (word.final === 'correct') continue
      const slot = slots[word.slotIndex]
      if (!slot) continue
      const entry = acc.get(slot.answer) ?? {
        word: originalAnswerWord(seg.text, word.slotIndex, slot.answer),
        forms: [],
        formSet: new Set<string>(),
        missed: 0,
        count: 0,
        segId: seg.id,
        segIndex: seg.index,
        ...(seg.partIndex !== undefined ? { partIndex: seg.partIndex } : {}),
        ...(seg.partCount !== undefined ? { partCount: seg.partCount } : {}),
        lastAt: Number.NEGATIVE_INFINITY,
        lastSeq: Number.NEGATIVE_INFINITY,
      }
      entry.count++
      if (word.final === 'missed' || word.input.trim() === '') entry.missed++
      else if (!entry.formSet.has(word.input)) {
        entry.formSet.add(word.input)
        entry.forms.push(word.input)
      }
      if (attempt.at > entry.lastAt || (attempt.at === entry.lastAt && attempt.seq > entry.lastSeq)) {
        entry.lastAt = attempt.at
        entry.lastSeq = attempt.seq
        entry.segId = seg.id
        entry.segIndex = seg.index
        if (seg.partIndex !== undefined) entry.partIndex = seg.partIndex
        else delete entry.partIndex
        if (seg.partCount !== undefined) entry.partCount = seg.partCount
        else delete entry.partCount
      }
      acc.set(slot.answer, entry)
    }
  }

  return [...acc.values()]
    .sort((a, b) => (b.count - a.count) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0))
    .map(({ formSet: _formSet, lastAt: _lastAt, lastSeq: _lastSeq, ...entry }) => entry)
}

// ---------- 错词 CSV（听写记录 JSON 走 storage/exportReviewJson v2） ----------

const csvCell = (value: string | number): string => {
  const raw = String(value)
  const safe = typeof value === 'string' && /^[=+-@]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replace(/"/g, '""')}"`
}

/** Excel / Numbers 中文兼容带 BOM；导出产物可单测。 */
export function wrongWordsCsv(words: readonly WordBookEntry[]): string {
  const head = ['word', 'count', 'wrong_forms', 'missed', 'segment_no'].map(csvCell).join(',')
  const rows = words.map((word) =>
    [word.word, word.count, word.forms.join(' / '), word.missed, word.segIndex + 1]
      .map(csvCell)
      .join(','),
  )
  return `\uFEFF${[head, ...rows].join('\r\n')}`
}
