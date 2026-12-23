/**
 * U11 · 复盘页聚合模型（纯函数，零 DOM）：该课 attempts 内存聚合（WordStat 不做 store，
 * §3.2）+ 错词 CSV / 成绩 JSON 导出产物；模板在 ./review-view，可单测（./review-view.test.ts）。
 *
 * 聚合口径（docs/design/mvp.md §5.3 / §6 U11）：
 *  - 三档分布：一次过 = 首个 passed attempt 且 hintLevel==0（D2；当场改对不降档，missCount
 *    只进错词统计）；提示后过 = 首个 passed attempt hintLevel 1–3；放弃 = 无 passed attempt
 *    或首个 passed attempt hintLevel>=4（H4 看一眼 = 放弃）。无 attempts 的句不计入三档
 *    （未开始/听写中，由屏层在 score-top 单独呈现）。
 *  - 重练升级（resetSegment 只重置 status，§3.2 历史不可变）：句子重练后通过 → 首个 passed
 *    attempt 落在新历史里，档位随历史升级，符合「复盘按历史证据记账」。
 *  - 错词本：wordAttempts 中 wrong/missed 的词 → 正确词（buildSlots 从 segment.text 取答案
 *    token），按出现次数降序；同一词的多句出处取最近一次（attempt.at）。
 *  - 提示用量：attempt 只存最高档（hintLevel），故 H2/H3/H4 按到达该档的句次聚合
 *    （count(hintLevel>=n)），H1 免费常驻 = 句次总数；条宽以 H1 为分母（对齐设计稿比例）。
 */
import { buildSlots } from '../core/judge'
import type { NormRules } from '../core/types'
import type { AttemptRow, SegmentRow } from '../storage/db'

export type Tier = 't1' | 't2' | 't3'

export interface SegAgg {
  seg: SegmentRow
  /** seq 升序（saveAttempt 的写入顺序） */
  attempts: AttemptRow[]
  /** null = 无 attempts（未开始/听写中，不计入三档） */
  tier: Tier | null
  elapsedMs: number
}

export interface WordBookEntry {
  /** 正确词（答案 token，归一化展示口径） */
  word: string
  /** 错误形式（用户输入，去重、保序） */
  forms: string[]
  /** 未填（missed）次数 */
  missed: number
  /** 出现次数（wrong + missed 词次） */
  count: number
  /** 出处句（最近一次出现），点击跳回原句听写 */
  segId: string
  segIndex: number
  /** 出处句的同语法句段位（CLI v2.1 组标记；仅拆分段 >1 时有值） */
  partIndex?: number
  partCount?: number
}

export interface HintUsage {
  /** 免费常驻（词数·时长）= 句次总数 */
  h1: number
  /** 到达该档的句次（attempt.hintLevel >= n，attempt 只存最高档） */
  h2: number
  h3: number
  h4: number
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
  segs: SegAgg[]
  tiers: Record<Tier, number>
  total: number
  /** 有 attempts 的句数（三档分母） */
  completed: number
  unfinished: number
  attemptsTotal: number
  totalMs: number
  /** 错词本（count 降序，同数次序按词名升序） */
  words: WordBookEntry[]
  /** 错词词次总数（听写错 chip） */
  wrongCount: number
  hints: HintUsage
  hardest: HardestSeg[]
  /** 错句重练 = 放弃档句子（t3），重置终态回听写 */
  retryIds: string[]
}

/** 单句三档口径（§5.3 D2 / H4）；attempts 须 seq 升序 */
export function tierOf(attempts: readonly AttemptRow[]): Tier | null {
  if (attempts.length === 0) return null
  const firstPassed = attempts.find((a) => a.passed)
  if (!firstPassed) return 't3' // 无通过尝试：含 H4 看一眼 / 看答案 / 反复未过
  if (firstPassed.hintLevel === 0) return 't1' // D2：首个 passed 且无 H2–H4 提示
  if (firstPassed.hintLevel >= 4) return 't3' // 靠「看一眼」交卷 = 放弃口径
  return 't2'
}

interface WordAcc extends WordBookEntry {
  formSet: Set<string>
  lastAt: number
}

export function aggregateReview(
  setId: string,
  title: string,
  segments: readonly SegmentRow[],
  attempts: readonly AttemptRow[],
  rules: NormRules,
): ReviewModel {
  const bySeg = new Map<string, AttemptRow[]>()
  for (const a of attempts) {
    const list = bySeg.get(a.segmentId)
    if (list) list.push(a)
    else bySeg.set(a.segmentId, [a])
  }
  const segs: SegAgg[] = [...segments]
    .sort((a, b) => a.index - b.index)
    .map((seg) => {
      const list = (bySeg.get(seg.id) ?? []).sort((a, b) => a.seq - b.seq)
      return {
        seg,
        attempts: list,
        tier: tierOf(list),
        elapsedMs: list.reduce((n, a) => n + a.elapsedMs, 0),
      }
    })
  const tiers: Record<Tier, number> = { t1: 0, t2: 0, t3: 0 }
  for (const s of segs) if (s.tier) tiers[s.tier]++

  // 错词本：wrong/missed 词次 → 正确词（答案 token）；attempts 只存 slotIndex，
  // 答案经编辑修正后历史 attempt 的槽位可能越界 → 该词次无法归属，跳过不崩（§5.3 不回溯）
  const acc = new Map<string, WordAcc>()
  const slotsCache = new Map<string, ReturnType<typeof buildSlots>>()
  for (const s of segs) {
    if (s.attempts.length === 0) continue
    let slots = slotsCache.get(s.seg.id)
    if (!slots) {
      slots = buildSlots(s.seg.text, rules)
      slotsCache.set(s.seg.id, slots)
    }
    for (const a of s.attempts) {
      for (const w of a.wordAttempts) {
        if (w.final === 'correct') continue
        const slot = slots[w.slotIndex]
        if (!slot) continue
        let e = acc.get(slot.key)
        if (!e) {
          e = {
            word: slot.answer,
            forms: [],
            formSet: new Set(),
            missed: 0,
            count: 0,
            segId: s.seg.id,
            segIndex: s.seg.index,
            partIndex: s.seg.partIndex,
            partCount: s.seg.partCount,
            lastAt: 0,
          }
          acc.set(slot.key, e)
        }
        e.count++
        if (w.final === 'missed' || w.input.trim() === '') e.missed++
        else if (!e.formSet.has(w.input)) {
          e.formSet.add(w.input)
          e.forms.push(w.input)
        }
        if (a.at >= e.lastAt) {
          e.lastAt = a.at
          e.segId = s.seg.id
          e.segIndex = s.seg.index
          e.partIndex = s.seg.partIndex
          e.partCount = s.seg.partCount
        }
      }
    }
  }
  const words: WordBookEntry[] = [...acc.values()]
    .sort((a, b) => (b.count - a.count) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0))
    .map(({ formSet: _f, lastAt: _t, ...e }) => e)

  const withAttempts = segs.filter((s) => s.attempts.length > 0)
  const attemptsTotal = withAttempts.reduce((n, s) => n + s.attempts.length, 0)
  const hints: HintUsage = {
    h1: attemptsTotal,
    h2: attempts.filter((a) => a.hintLevel >= 2).length,
    h3: attempts.filter((a) => a.hintLevel >= 3).length,
    h4: attempts.filter((a) => a.hintLevel >= 4).length,
  }
  const hardest: HardestSeg[] = withAttempts
    .map((s) => ({ segId: s.seg.id, index: s.seg.index, attempts: s.attempts.length, elapsedMs: s.elapsedMs }))
    .sort((a, b) => (b.attempts - a.attempts) || (b.elapsedMs - a.elapsedMs) || (a.index - b.index))
    .slice(0, 3)
  const completed = withAttempts.length
  return {
    setId,
    title,
    segs,
    tiers,
    total: segs.length,
    completed,
    unfinished: segs.length - completed,
    attemptsTotal,
    totalMs: withAttempts.reduce((n, s) => n + s.elapsedMs, 0),
    words,
    wrongCount: words.reduce((n, w) => n + w.count, 0),
    hints,
    hardest,
    retryIds: segs.filter((s) => s.tier === 't3').map((s) => s.seg.id),
  }
}

// ---------- 导出（⑤ 错词 CSV / 成绩 JSON，按设计稿按钮） ----------

const csvCell = (v: string | number): string => `"${String(v).replace(/"/g, '""')}"`

/** 错词 CSV（Excel/Numbers 中文兼容带 BOM；列：词/词次/错误形式/漏填/出处句序号） */
export function wrongWordsCsv(words: readonly WordBookEntry[]): string {
  const head = ['word', 'count', 'wrong_forms', 'missed_blanks', 'segment_no'].map(csvCell).join(',')
  const rows = words.map((w) =>
    [w.word, w.count, w.forms.join(' / '), w.missed, w.segIndex + 1].map(csvCell).join(','),
  )
  return `\uFEFF${[head, ...rows].join('\r\n')}`
}

export interface ReviewExport {
  format: 'dictbee.review'
  version: 1
  exportedAt: string
  setId: string
  course: string
  totals: {
    sentences: number
    completed: number
    unfinished: number
    attempts: number
    totalMs: number
    firstTry: number
    hintedPass: number
    givenUp: number
    passRatePct: number
  }
  hints: HintUsage
  wrongWords: { word: string; count: number; wrongForms: string[]; missedBlanks: number; segmentNo: number }[]
  hardest: { segmentNo: number; attempts: number; seconds: number }[]
}

export function buildExportPayload(m: ReviewModel, exportedAt = new Date()): ReviewExport {
  return {
    format: 'dictbee.review',
    version: 1,
    exportedAt: exportedAt.toISOString(),
    setId: m.setId,
    course: m.title,
    totals: {
      sentences: m.total,
      completed: m.completed,
      unfinished: m.unfinished,
      attempts: m.attemptsTotal,
      totalMs: m.totalMs,
      firstTry: m.tiers.t1,
      hintedPass: m.tiers.t2,
      givenUp: m.tiers.t3,
      passRatePct: m.completed > 0 ? Math.round((m.tiers.t1 / m.completed) * 100) : 0,
    },
    hints: { ...m.hints },
    wrongWords: m.words.map((w) => ({
      word: w.word,
      count: w.count,
      wrongForms: [...w.forms],
      missedBlanks: w.missed,
      segmentNo: w.segIndex + 1,
    })),
    hardest: m.hardest.map((h) => ({
      segmentNo: h.index + 1,
      attempts: h.attempts,
      seconds: Math.round(h.elapsedMs / 1000),
    })),
  }
}
