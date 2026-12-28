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
  it('两态事实源读 segment 终态；null 只计入 remaining', () => {
    expect(countOutcomes(segments)).toEqual({
      outcomes: { firstPass: 1, rewrittenPass: 1, failed: 1 },
      judged: 3,
      remaining: 1,
    })
  })

  it('空课程两态为 0，无剩余', () => {
    expect(countOutcomes([])).toEqual({
      outcomes: { firstPass: 0, rewrittenPass: 0, failed: 0 },
      judged: 0,
      remaining: 0,
    })
  })
})

describe('buildReviewModel', () => {
  const model = buildReviewModel({ setId: 'set-1', title: 'Unit 4', segments, attempts, rules: { ...DEFAULT_NORM_RULES } })

  it('汇总句数、已听写数、剩余、听写次数与总用时', () => {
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

  it('每句聚合听写次数、用时，且错词数只取最新一次 attempt（REV-001）', () => {
    expect(model.segments.map((seg) => [seg.id, seg.attempts, seg.elapsedMs, seg.wrongCount])).toEqual([
      ['s0', 1, 4_000, 0],
      ['s1', 2, 8_000, 0],
      ['s2', 1, 8_000, 2],
      ['s3', 0, 0, 0],
    ])
  })

  it('错词本只算每句 seq 最大的 attempt；旧 attempt 错、新 attempt 对则不进错词本', () => {
    expect(model.words.map((word) => [word.word, word.count, word.missed, word.forms])).toEqual([
      ['Failed', 1, 0, ['failed']],
      ['Third', 1, 1, []],
    ])
    expect(model.wrongCount).toBe(2)
    expect(model.words.some((word) => word.word === 'Second')).toBe(false)
  })

  it('extraCount 不进错词本', () => {
    const model = buildReviewModel({
      setId: 'set-extra',
      title: 'Extra',
      segments: [{ ...segments[2], id: 'extra-seg' }],
      attempts: [{ segmentId: 'extra-seg', seq: 1, outcome: 'failed', wordAttempts: [], elapsedMs: 1_000, at: 1 }],
      rules: { ...DEFAULT_NORM_RULES },
    })
    expect(model.words).toEqual([])
  })

  it('retryIds 只包含 failed；rewritten-pass、first-pass 和 null 不在重练候选（REV-004）', () => {
    expect(model.retryIds).toEqual(['s2'])
    expect(model.retryItems.map((item) => [item.segId, item.outcome, item.wrongCount])).toEqual([
      ['s2', 'failed', 2],
    ])
  })

  it('最难题取前 3 并按次数/用时/序号排序', () => {
    expect(model.hardest.map((seg) => [seg.segId, seg.attempts, seg.elapsedMs])).toEqual([
      ['s1', 2, 8_000],
      ['s2', 1, 8_000],
      ['s0', 1, 4_000],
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

  it('partIndex/partCount 保留在 segment 和重练 item 中', () => {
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
      segments: [{ id: 'form-seg', index: 0, text: 'Repeat Answer.', outcome: 'failed', lastActiveAt: 1 }],
      attempts: [
        { segmentId: 'form-seg', seq: 1, outcome: 'failed', wordAttempts: [wa(0, 'secund', 'wrong')], elapsedMs: 1_000, at: 1 },
        { segmentId: 'form-seg', seq: 2, outcome: 'failed', wordAttempts: [wa(0, 'secund', 'wrong'), wa(0, 'seccnd', 'wrong')], elapsedMs: 1_000, at: 2 },
      ],
      rules: { ...DEFAULT_NORM_RULES },
    })
    expect(model.words[0]).toMatchObject({ word: 'Repeat', count: 2, missed: 0, forms: ['secund', 'seccnd'] })
  })
})
