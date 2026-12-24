/**
 * B2 · 整句自由模式 core 纯决策单测（core/free-text.ts）：
 * AlignOp[] → WordAttempt[] 契约映射（types.ts:56-64：wrong 词 input=用户词，
 * answer 槽位按 slotIndex 回查；extra 无槽不入 wordAttempts）+ judgeFreeTextAttempt 聚合。
 * 判定本身复用 judgeFreeText/alignWords（judge.test.ts / align.test.ts 已钉），此处不重测 DP。
 */
import { describe, expect, it } from 'vitest'
import { judgeFreeTextAttempt, opsToWordAttempts } from './free-text'

describe('opsToWordAttempts（AlignOp[] → WordAttempt[] 契约映射）', () => {
  it('全 match：逐槽 correct，input = 用户归一化 token，slotIndex = answerIdx 升序', () => {
    const was = opsToWordAttempts(
      [
        { kind: 'match', answerIdx: 0, inputIdx: 0 },
        { kind: 'match', answerIdx: 1, inputIdx: 1 },
        { kind: 'match', answerIdx: 2, inputIdx: 2 },
      ],
      ['i', 'love', 'bees'],
      ['i', 'love', 'bees'],
    )
    expect(was).toEqual([
      { slotIndex: 0, input: 'i', missCount: 0, hintUsed: false, final: 'correct' },
      { slotIndex: 1, input: 'love', missCount: 0, hintUsed: false, final: 'correct' },
      { slotIndex: 2, input: 'bees', missCount: 0, hintUsed: false, final: 'correct' },
    ])
  })

  it('wrong：input = 用户错词（answer 槽位词由 slotIndex 回查），miss：input = 空串', () => {
    const was = opsToWordAttempts(
      [
        { kind: 'match', answerIdx: 0, inputIdx: 0 },
        { kind: 'wrong', answerIdx: 1, inputIdx: 1 },
        { kind: 'miss', answerIdx: 2 },
        { kind: 'match', answerIdx: 3, inputIdx: 2 },
      ],
      ['i', 'love', 'the', 'cat'],
      ['i', 'luv', 'cat'],
    )
    expect(was).toEqual([
      { slotIndex: 0, input: 'i', missCount: 0, hintUsed: false, final: 'correct' },
      { slotIndex: 1, input: 'luv', missCount: 0, hintUsed: false, final: 'wrong' },
      { slotIndex: 2, input: '', missCount: 0, hintUsed: false, final: 'missed' },
      { slotIndex: 3, input: 'cat', missCount: 0, hintUsed: false, final: 'correct' },
    ])
  })

  it('extra（多余词）无答案槽 → 不入 wordAttempts（只留 ops 给 diff 行展示）', () => {
    const was = opsToWordAttempts(
      [
        { kind: 'match', answerIdx: 0, inputIdx: 0 },
        { kind: 'extra', inputIdx: 1 },
        { kind: 'match', answerIdx: 1, inputIdx: 2 },
      ],
      ['good', 'day'],
      ['good', 'very', 'day'],
    )
    expect(was.map((w) => [w.slotIndex, w.final])).toEqual([
      [0, 'correct'],
      [1, 'correct'],
    ])
    expect(was).toHaveLength(2)
  })

  it('防御：answerIdx 越界（token 表与 ops 不配套）按 missed 兜底，不抛错', () => {
    const was = opsToWordAttempts([{ kind: 'match', answerIdx: 5, inputIdx: 0 }], ['a'], ['a'])
    expect(was).toEqual([{ slotIndex: 5, input: '', missCount: 0, hintUsed: false, final: 'missed' }])
  })
})

describe('judgeFreeTextAttempt（检查一次出齐：ops + tokens + wordAttempts + 计数 + passed）', () => {
  it('正确句：passed、全 match、计数对齐（D9 一字不差口径）', () => {
    const r = judgeFreeTextAttempt("i  don't  know!", 'I do not know.', { n3: true })
    expect(r.passed).toBe(true)
    expect(r.ops.every((op) => op.kind === 'match')).toBe(true)
    expect(r.wordAttempts.map((w) => w.final)).toEqual(['correct', 'correct', 'correct', 'correct'])
    expect([r.correctCount, r.wrongCount, r.missedCount, r.extraCount]).toEqual([4, 0, 0, 0])
  })

  it('含错句：wrong attempt input=用户词、answerTokens[slotIndex]=正确词（verdict 契约可回查）', () => {
    const r = judgeFreeTextAttempt('i love teh cat', 'I love the cat')
    expect(r.passed).toBe(false)
    expect(r.wrongCount).toBe(1)
    const wrong = r.wordAttempts.find((w) => w.final === 'wrong')!
    expect([wrong.slotIndex, wrong.input]).toEqual([2, 'teh'])
    expect(r.answerTokens[wrong.slotIndex]).toBe('the')
    expect(wrong).not.toHaveProperty('inputIdx') // wordAttempts 契约只有槽位（types.ts:56-64），索引只留 ops
    expect(r.ops.find((op) => op.kind === 'wrong')).toEqual({ kind: 'wrong', answerIdx: 2, inputIdx: 2 })
  })

  it('零宽/软连字符不粘词：museum 同词判对，仅 go 错', () => {
    const answer = 'Susu goes straight on to the museum.'
    for (const input of [
      'susu go straight on to the museum\u200b',
      'susu go straight on to the mus\u00adeum',
    ]) {
      const r = judgeFreeTextAttempt(input, answer)
      expect(r.passed).toBe(false)
      expect(r.wrongCount).toBe(1)
      expect(r.wordAttempts.at(-1)).toMatchObject({ final: 'correct', input: 'museum' })
    }
  })

  it('漏词：missed attempt input=空串，wordAttempts 仍覆盖全部答案槽且按 slotIndex 升序', () => {
    const r = judgeFreeTextAttempt('i love cat', 'I love the cat')
    expect(r.missedCount).toBe(1)
    expect(r.passed).toBe(false)
    expect(r.wordAttempts.map((w) => w.slotIndex)).toEqual([0, 1, 2, 3])
    expect(r.wordAttempts[2]).toMatchObject({ input: '', final: 'missed' })
  })

  it('多余词：extraCount 计入且 passed=false，wordAttempts 不含多余词', () => {
    const r = judgeFreeTextAttempt('i love the fat cat', 'I love the cat')
    expect(r.extraCount).toBe(1)
    expect(r.passed).toBe(false)
    expect(r.wordAttempts.every((w) => w.final === 'correct')).toBe(true)
    expect(r.wordAttempts).toHaveLength(4)
  })

  it('空句 vs 空句：无 op、无槽、passed（与 judgeAttempt total=0 同口径）', () => {
    const r = judgeFreeTextAttempt('   ', '')
    expect(r.ops).toEqual([])
    expect(r.wordAttempts).toEqual([])
    expect(r.passed).toBe(true)
  })
})
