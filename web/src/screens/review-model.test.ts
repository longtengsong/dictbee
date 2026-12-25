import { describe, expect, it } from 'vitest'
import { buildReviewModel, countOutcomes, wrongWordsCsv } from './review-model'
import { DEFAULT_NORM_RULES } from '../core/normalize'
import type { Outcome, WordAttempt } from '../core/types'

const wa = (slotIndex: number, input: string, final: WordAttempt['final']): WordAttempt => ({
  slotIndex,
  input,
  final,
})

const segments = [
  { id: 's0', index: 0, text: 'The First Answer.', outcome: 'first-pass' as Outcome, lastActiveAt: 10 },
  { id: 's1', index: 1, text: 'Second Answer here.', outcome: 'rewritten-pass' as Outcome, lastActiveAt: 20 },
  { id: 's2', index: 2, text: 'Third Failed word.', outcome: 'failed' as Outcome, lastActiveAt: 30 },
  { id: 's3', index: 3, text: 'Fourth unfinished.', outcome: null, lastActiveAt: 0 },
]

const attempts = [
  { segmentId: 's1', seq: 1, outcome: 'failed' as Outcome, wordAttempts: [wa(0, 'secund', 'wrong')], elapsedMs: 5_000, at: 10 },
  { segmentId: 's1', seq: 2, outcome: 'rewritten-pass' as Outcome, wordAttempts: [wa(0, 'second', 'correct')], elapsedMs: 3_000, at: 20 },
  { segmentId: 's2', seq: 1, outcome: 'failed' as Outcome, wordAttempts: [wa(0, '', 'missed'), wa(1, 'failed', 'wrong')], elapsedMs: 8_000, at: 30 },
  { segmentId: 's0', seq: 1, outcome: 'first-pass' as Outcome, wordAttempts: [wa(0, 'the', 'correct')], elapsedMs: 4_000, at: 40 },
]

describe('countOutcomes', () => {
  it('三档计数；null 不计入 judged，只计入 remaining', () => {
    expect(countOutcomes(segments)).toEqual({
      outcomes: { firstPass: 1, rewrittenPass: 1, failed: 1 },
      judged: 3,
      remaining: 1,
    })
  })

  it('空课程三档为 0，无剩余', () => {
    expect(countOutcomes([])).toEqual({ outcomes: { firstPass: 0, rewrittenPass: 0, failed: 0 }, judged: 0, remaining: 0 })
  })
})

describe('buildReviewModel', () => {
  const model = buildReviewModel({ setId: 'set-1', title: 'Unit 4', segments, attempts, rules: { ...DEFAULT_NORM_RULES } })

  it('汇总句数、已判分数、剩余、练习次数与总用时', () => {
    expect(model).toMatchObject({
      setId: 'set-1',
      title: 'Unit 4',
      total: 4,
      judged: 3,
      remaining: 1,
      attemptsTotal: 4,
      totalMs: 20_000,
      outcomes: { firstPass: 1, rewrittenPass: 1, failed: 1 },
    })
  })

  it('每句聚合 attempts、用时与非 correct 词次', () => {
    expect(model.segments.map((seg) => [seg.id, seg.attempts, seg.elapsedMs, seg.wrongCount])).toEqual([
      ['s0', 1, 4_000, 0],
      ['s1', 2, 8_000, 1],
      ['s2', 1, 8_000, 2],
      ['s3', 0, 0, 0],
    ])
  })

  it('错词本用原词展示并保留大小写，按归一化 token 聚合', () => {
    expect(model.words.map((word) => [word.word, word.count, word.missed, word.forms])).toEqual([
      ['Failed', 1, 0, ['failed']],
      ['Second', 1, 0, ['secund']],
      ['Third', 1, 1, []],
    ])
    expect(model.wrongCount).toBe(3)
  })

  it('extraCount 不进错词本', () => {
    expect(model.words.some((word) => word.word === 'extra')).toBe(false)
  })

  it('最难题取前 3 并按次数/用时/序号排序', () => {
    expect(model.hardest.map((seg) => [seg.segId, seg.attempts, seg.elapsedMs])).toEqual([
      ['s1', 2, 8_000],
      ['s2', 1, 8_000],
      ['s0', 1, 4_000],
    ])
  })

  it('retryIds 默认包含 failed 与 rewritten-pass，不含 first-pass/null；retryItems 带错词数', () => {
    expect(model.retryIds).toEqual(['s1', 's2'])
    expect(model.retryItems.map((item) => [item.segId, item.outcome, item.wrongCount])).toEqual([
      ['s1', 'rewritten-pass', 1],
      ['s2', 'failed', 2],
    ])
  })

  it('wrongWordsCsv 输出 BOM、标题与引号转义', () => {
    const csv = wrongWordsCsv([{ word: 'say "hi"', forms: ['secund'], missed: 1, count: 2, segId: 's1', segIndex: 1 }])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"word","count","wrong_forms","missed","segment_no"')
    expect(csv).toContain('"say ""hi""","2","secund","1","2"')
  })

  it('CSV 公式注入字符前置单引号', () => {
    const csv = wrongWordsCsv([
      { word: '=SUM(A1)', forms: ['+cmd', '-1', '@x'], missed: 0, count: 4, segId: 's1', segIndex: 0 },
    ])
    expect(csv).toContain('"\'=SUM(A1)","4","\'+cmd / -1 / @x","0","1"')
  })

  it('partIndex/partCount 保留在 segment 和 retry item 中', () => {
    const partModel = buildReviewModel({
      setId: 'set-part',
      title: 'Part',
      segments: [
        { ...segments[0], id: 'p0', partIndex: 1, partCount: 2 },
        { ...segments[1], id: 'p1', partIndex: 2, partCount: 2, outcome: 'failed' },
      ],
      attempts: [],
      rules: { ...DEFAULT_NORM_RULES },
    })
    expect(partModel.segments[0]).toMatchObject({ partIndex: 1, partCount: 2 })
    expect(partModel.retryItems[0]).toMatchObject({ segId: 'p1', partIndex: 2, partCount: 2 })
  })

  it('wrong forms 去重保序；missed 不进 forms', () => {
    const model = buildReviewModel({
      setId: 'set-forms',
      title: 'Forms',
      segments: [{ ...segments[0], outcome: 'failed' }],
      attempts: [
        { segmentId: 's0', seq: 1, outcome: 'failed', wordAttempts: [wa(0, 'B', 'wrong')], elapsedMs: 1000, at: 1 },
        { segmentId: 's0', seq: 2, outcome: 'failed', wordAttempts: [wa(0, 'A', 'wrong')], elapsedMs: 1000, at: 2 },
        { segmentId: 's0', seq: 3, outcome: 'failed', wordAttempts: [wa(0, 'B', 'wrong')], elapsedMs: 1000, at: 3 },
        { segmentId: 's0', seq: 4, outcome: 'failed', wordAttempts: [wa(0, '', 'missed')], elapsedMs: 1000, at: 4 },
      ],
      rules: { ...DEFAULT_NORM_RULES },
    })
    expect(model.words[0]).toMatchObject({ word: 'The', forms: ['B', 'A'], missed: 1, count: 4 })
  })

  it('totalMs 只汇总 attempts；无 attempts hardest 为空', () => {
    const model = buildReviewModel({ setId: 's', title: 't', segments, attempts: [], rules: { ...DEFAULT_NORM_RULES } })
    expect(model.totalMs).toBe(0)
    expect(model.attemptsTotal).toBe(0)
    expect(model.hardest).toEqual([])
    expect(model.words).toEqual([])
  })
})
