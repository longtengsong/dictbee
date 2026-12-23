/**
 * U11 复盘页聚合层纯函数用例：三档分布（D2/H4 口径）、错词本聚合排序与出处句、
 * 提示用量（attempt 只存最高档 → 按到达档聚合）、最费力句、CSV/成绩 JSON 导出内容。
 * DOM 呈现本体靠无头浏览器种子走查（模板纯字符串拼装）。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_NORM_RULES } from '../core/normalize'
import type { WordAttempt } from '../core/types'
import type { AttemptRow, SegmentRow } from '../storage/db'
import { aggregateReview, buildExportPayload, tierOf, wrongWordsCsv } from './review-model'

// ---------- 夹具 ----------

const setId = 'set-1'

const seg = (index: number, text: string, status: SegmentRow['status'] = 'passed'): SegmentRow => ({
  id: `${setId}:${index}`,
  setId,
  mediaId: setId,
  index,
  startMs: index * 10_000,
  endMs: index * 10_000 + 9_000,
  text,
  textSource: 'asr',
  boundaryAdjusted: false,
  status,
  attemptsCount: 0,
  hintsUsed: 0,
  lastActiveAt: 0,
})

const wa = (slotIndex: number, input: string, final: WordAttempt['final'], missCount = 0): WordAttempt => ({
  slotIndex,
  input,
  missCount,
  hintUsed: false,
  final,
})

const att = (
  segIndex: number,
  seq: number,
  passed: boolean,
  hintLevel: number,
  words: WordAttempt[],
  elapsedMs: number,
  at: number,
): AttemptRow => ({
  id: `${setId}:${segIndex}#${seq}`,
  segmentId: `${setId}:${segIndex}`,
  seq,
  mode: 'cloze',
  wordAttempts: words,
  passed,
  hintLevel,
  elapsedMs,
  at,
})

/** 6 句混合：s0 一次过(先错后对)、s1 提示后过、s2 H4 放弃、s3 反复未过、s4 未练、s5 一次过(重练升级) */
const segments = [
  seg(0, 'The weather is nice today'),
  seg(1, 'We ate at the restaurant near the park'),
  seg(2, 'I study English every morning', 'given-up'),
  seg(3, 'She suddenly started to laugh', 'given-up'),
  seg(4, 'This is the fourth sentence', 'unstarted'),
  seg(5, 'They waited until the rain stopped'),
]

const all = (slotCount: number): WordAttempt[] =>
  Array.from({ length: slotCount }, (_, i) => wa(i, 'x', 'correct'))

const attempts = [
  // s0：两次失败（weather 写错 ×2、nice 漏 ×2），第三次无提示通过 → 一次过（D2 改对不降档）
  att(0, 1, false, 0, [wa(0, 'the', 'correct'), wa(1, 'wheather', 'wrong', 1), wa(2, 'is', 'correct'), wa(3, '', 'missed'), wa(4, 'today', 'correct')], 30_000, 1_000),
  att(0, 2, false, 0, [wa(0, 'the', 'correct'), wa(1, 'wether', 'wrong', 1), wa(2, 'is', 'correct'), wa(3, '', 'missed'), wa(4, 'today', 'correct')], 25_000, 2_000),
  att(0, 3, true, 0, all(5), 20_000, 3_000),
  // s1：H2 失败 → H3 后通过 → 提示后过
  att(1, 1, false, 2, [wa(0, 'we', 'correct'), wa(1, 'ate', 'correct'), wa(2, 'at', 'correct'), wa(3, 'the', 'correct'), wa(4, 'resturant', 'wrong', 1), wa(5, 'near', 'correct'), wa(6, 'the', 'correct'), wa(7, '', 'missed')], 40_000, 4_000),
  att(1, 2, true, 3, all(8), 30_000, 5_000),
  // s2：看一眼 H4 → 放弃
  att(2, 1, false, 4, [wa(0, 'i', 'correct'), wa(1, 'stduy', 'wrong', 1), wa(2, 'englsh', 'wrong', 1), wa(3, 'every', 'correct'), wa(4, 'morning', 'correct')], 52_000, 6_000),
  // s3：反复未过（suddenly 写成 sudenly ×2、laugh 漏 ×2）→ 放弃档（无通过尝试）
  att(3, 1, false, 0, [wa(0, 'she', 'correct'), wa(1, 'sudenly', 'wrong', 1), wa(2, 'started', 'correct'), wa(3, 'to', 'correct'), wa(4, '', 'missed')], 44_000, 7_000),
  att(3, 2, false, 0, [wa(0, 'she', 'correct'), wa(1, 'sudenly', 'wrong', 1), wa(2, 'started', 'correct'), wa(3, 'to', 'correct'), wa(4, '', 'missed')], 39_000, 8_000),
  // s4：未练
  // s5：H2 失败 → 重练无提示通过 → 一次过（重练升级：首个 passed 落在新历史）
  att(5, 1, false, 2, [wa(0, 'they', 'correct'), wa(1, 'waited', 'correct'), wa(2, 'untill', 'wrong', 1), wa(3, 'the', 'correct'), wa(4, 'rain', 'correct'), wa(5, 'stopped', 'correct')], 46_000, 9_000),
  att(5, 2, true, 0, all(6), 20_000, 10_000),
]

const model = aggregateReview(setId, 'Seed Lesson', segments, attempts, { ...DEFAULT_NORM_RULES })

// ---------- 三档分布 ----------

describe('tierOf 三档口径（D2 / H4）', () => {
  it('无 attempts → null（未开始/听写中，不计入三档）', () => {
    expect(tierOf([])).toBeNull()
  })
  it('首个 passed attempt hintLevel=0 → 一次过（此前失败不改判，改对不降档）', () => {
    expect(tierOf(attempts.filter((a) => a.segmentId === `${setId}:0`))).toBe('t1')
  })
  it('首个 passed attempt hintLevel 1–3 → 提示后过', () => {
    expect(tierOf([att(9, 1, true, 2, [], 1, 1)])).toBe('t2')
  })
  it('无通过尝试 → 放弃；靠 H4 交卷（passed 且 hintLevel>=4）同为放弃', () => {
    expect(tierOf([att(9, 1, false, 0, [], 1, 1)])).toBe('t3')
    expect(tierOf([att(9, 1, true, 4, [], 1, 1)])).toBe('t3')
  })
})

describe('aggregateReview 三档分布与汇总', () => {
  it('三档数字逐一正确；未练句不计入 completed', () => {
    expect(model.tiers).toEqual({ t1: 2, t2: 1, t3: 2 })
    expect(model.total).toBe(6)
    expect(model.completed).toBe(5)
    expect(model.unfinished).toBe(1)
    expect(model.attemptsTotal).toBe(10)
    expect(model.totalMs).toBe(346_000)
    expect(model.retryIds).toEqual([`${setId}:2`, `${setId}:3`])
  })
  it('重练升级：s5 首个 passed 是重练后的无提示 attempt → 一次过', () => {
    const s5 = model.segs.find((s) => s.seg.index === 5)
    expect(s5?.tier).toBe('t1')
  })
  it('输入不被突变（attempts/segments 原样）', () => {
    expect(attempts).toHaveLength(10)
    expect(segments).toHaveLength(6)
  })
})

// ---------- 错词本 ----------

describe('aggregateReview 错词本（聚合 + 排序 + 出处句）', () => {
  it('wrong/missed 词按正确词聚合；correct 不入本；同词错误形式去重保序', () => {
    const weather = model.words.find((w) => w.word === 'weather')
    expect(weather).toMatchObject({ count: 2, missed: 0, forms: ['wheather', 'wether'], segIndex: 0 })
    const suddenly = model.words.find((w) => w.word === 'suddenly')
    expect(suddenly).toMatchObject({ count: 2, missed: 0, forms: ['sudenly'] })
    const laugh = model.words.find((w) => w.word === 'laugh')
    expect(laugh).toMatchObject({ count: 2, missed: 2, forms: [] })
  })
  it('按出现次数降序，同次数按词名升序', () => {
    expect(model.words.map((w) => w.word)).toEqual([
      'laugh',
      'nice',
      'suddenly',
      'weather',
      'english',
      'park',
      'restaurant',
      'study',
      'until',
    ])
    expect(model.wrongCount).toBe(13)
  })
  it('出处句取最近一次出现（attempt.at 较新者）', () => {
    const suddenly = model.words.find((w) => w.word === 'suddenly')
    expect(suddenly?.segId).toBe(`${setId}:3`)
  })
})

// ---------- 提示用量与最费力句 ----------

describe('aggregateReview 提示用量与最费力句', () => {
  it('H1 = 句次总数；H2–H4 = 到达该档的句次（attempt 只存最高档）', () => {
    // ≥2：s1a1(2) s1a2(3) s2a1(4) s5a1(2)=4；≥3：s1a2 s2a1=2；≥4：s2a1=1
    expect(model.hints).toEqual({ h1: 10, h2: 4, h3: 2, h4: 1 })
  })
  it('最费力三句：尝试数降序 → 用时降序 → index 升序', () => {
    expect(model.hardest.map((h) => h.index)).toEqual([0, 3, 1])
    expect(model.hardest[0]).toMatchObject({ attempts: 3, elapsedMs: 75_000 })
  })
})

// ---------- 导出 ----------

describe('wrongWordsCsv 导出内容', () => {
  it('带 BOM、表头与全行字段（含引号转义口径），行序与错词本一致', () => {
    const csv = wrongWordsCsv(model.words)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines[0]).toBe('"word","count","wrong_forms","missed_blanks","segment_no"')
    expect(lines[1]).toBe('"laugh","2","","2","4"')
    expect(lines[4]).toBe('"weather","2","wheather / wether","0","1"')
    expect(lines).toHaveLength(1 + model.words.length)
  })
  it('字段含引号时按 CSV 规则双写', () => {
    const csv = wrongWordsCsv([{ word: 'good', forms: ['g"ood'], missed: 0, count: 1, segId: 'x', segIndex: 0 }])
    expect(csv).toContain('"g""ood"')
  })
})

describe('buildExportPayload 成绩 JSON', () => {
  it('totals/hints/wrongWords/hardest 与聚合模型一致', () => {
    const payload = buildExportPayload(model, new Date('2026-01-01T00:00:00Z'))
    expect(payload.format).toBe('dictbee.review')
    expect(payload.version).toBe(1)
    expect(payload.setId).toBe(setId)
    expect(payload.totals).toEqual({
      sentences: 6,
      completed: 5,
      unfinished: 1,
      attempts: 10,
      totalMs: 346_000,
      firstTry: 2,
      hintedPass: 1,
      givenUp: 2,
      passRatePct: 40,
    })
    expect(payload.hints).toEqual({ h1: 10, h2: 4, h3: 2, h4: 1 })
    expect(payload.wrongWords[0]).toEqual({
      word: 'laugh',
      count: 2,
      wrongForms: [],
      missedBlanks: 2,
      segmentNo: 4,
    })
    expect(payload.hardest.map((h) => h.segmentNo)).toEqual([1, 4, 2])
    expect(JSON.parse(JSON.stringify(payload))).toEqual(payload) // 可安全序列化
  })
})

describe('错词出处句段位（CLI v2.1 组标记透传）', () => {
  it('出处句带段位：words 条目透传 partIndex/partCount，统计口径仍按段不合并', () => {
    const parts = segments.map((s) => (s.index === 1 ? { ...s, groupId: 'g1', partIndex: 1, partCount: 2 } : s))
    const m = aggregateReview(setId, 'Seed Lesson', parts, attempts, { ...DEFAULT_NORM_RULES })
    const rest = m.words.find((w) => w.word === 'restaurant')
    expect(rest?.segIndex).toBe(1)
    expect(rest?.partIndex).toBe(1)
    expect(rest?.partCount).toBe(2)
    expect(wrongWordsCsv(m.words).slice(1).split('\r\n')[1]).toBe('"laugh","2","","2","4"') // CSV 口径不变（segment_no）
  })
  it('出处句无组标记 → 条目不带段位字段', () => {
    const weather = model.words.find((w) => w.word === 'weather')
    expect(weather?.partIndex).toBeUndefined()
    expect(weather?.partCount).toBeUndefined()
  })
})
