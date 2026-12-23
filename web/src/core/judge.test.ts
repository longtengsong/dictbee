/**
 * U2 单测：判定语义（docs/design/mvp.md §5.3）。
 * 覆盖：槽位生成（RK7 槽数 = 归一化后 token 数，与 N3 开关口径一致）、
 * 逐词 1:1 按槽比对、交卷聚合（correct/wrong/missed）、D4 跳过词按错计、
 * D2 一次过口径（错后改对 attempts 记录不丢一次过）、passRatio 预留接口、
 * 整句自由模式 DP、空槽/纯函数无副作用。
 */
import { describe, expect, it } from 'vitest'
import { buildSlots, computeFirstTryPass, countUnresolved, judgeAttempt, judgeFreeText, judgeSlot } from './judge'
import type { AttemptOutcome, SlotEntry } from './types'

describe('buildSlots 槽位生成', () => {
  it('槽数 = 归一化后答案 token 数，index/key/width 正确', () => {
    const slots = buildSlots('Do not be late.')
    expect(slots).toHaveLength(4)
    expect(slots.map((s) => s.answer)).toEqual(['do', 'not', 'be', 'late'])
    expect(slots.map((s) => s.width)).toEqual([2, 3, 2, 4])
    expect(slots.map((s) => s.key)).toEqual(['do', 'not', 'be', 'late'])
    expect(slots.map((s) => s.index)).toEqual([0, 1, 2, 3])
  })

  it("N3 默认关（一体一槽）：don't 保持 1 token → 3 槽", () => {
    expect(buildSlots("don't be late").map((s) => s.answer)).toEqual([
      "don't", 'be', 'late',
    ])
  })

  it("N3 开启回退旧行为：don't → do not = 2 槽（RK7 展开口径，与开关一致）", () => {
    expect(buildSlots("don't be late", { n3: true }).map((s) => s.answer)).toEqual(['do', 'not', 'be', 'late'])
  })

  it("N3 关（显式）：don't 保持 1 token → 3 槽（与默认口径一致）", () => {
    expect(buildSlots("don't be late", { n3: false }).map((s) => s.answer)).toEqual([
      "don't", 'be', 'late',
    ])
  })

  it('一体一槽默认口径：Don\'t stop, let\'s go. = 4 槽，碎片合并后输入 let\'s 判对', () => {
    const slots = buildSlots("Don't stop, let's go.")
    expect(slots.map((s) => s.answer)).toEqual(["don't", 'stop', "let's", 'go'])
    expect(slots.map((s) => s.width)).toEqual([5, 4, 5, 2])
    expect(judgeSlot("let's", slots[2])).toBe('correct')
    expect(judgeSlot('lets', slots[2])).toBe('wrong')
  })

  it('空答案 / 纯标点 → 无槽位', () => {
    expect(buildSlots('')).toEqual([])
    expect(buildSlots('?!')).toEqual([])
  })

  it('N9：答案含数字词时 key 归一，词形输入也能命中', () => {
    const slots = buildSlots('2 apples')
    expect(slots[0].answer).toBe('2')
    expect(slots[0].key).toBe('2')
    expect(judgeSlot('two', slots[0])).toBe('correct')
  })
})

describe('judgeSlot 逐词 1:1 按槽比对', () => {
  it('key 相等 → correct，否则 wrong', () => {
    expect(judgeSlot('two', 'two')).toBe('correct')
    expect(judgeSlot('three', 'two')).toBe('wrong')
  })

  it('N9 数字等价：2 与 two 同 key；N9 关闭则不等价', () => {
    expect(judgeSlot('2', 'two')).toBe('correct')
    expect(judgeSlot('2', 'two', { n9: false })).toBe('wrong')
    expect(judgeSlot('2', buildSlots('two')[0])).toBe('correct')
  })

  it('大小写由 N6 管道层管：token 层不隐式折叠（The ≠ the）', () => {
    expect(judgeSlot('The', 'the')).toBe('wrong')
    expect(judgeSlot('the', 'the')).toBe('correct')
  })
})

describe('judgeAttempt 交卷聚合', () => {
  const slots = buildSlots('a b c')
  const entry = (input: string | null, missCount = 0, hintUsed = false): SlotEntry => ({
    input,
    missCount,
    hintUsed,
  })

  it('全对 → passed，final 全 correct', () => {
    const r = judgeAttempt(slots, [entry('a'), entry('b'), entry('c')])
    expect(r.passed).toBe(true)
    expect(r.correctCount).toBe(3)
    expect(r.wrongCount).toBe(0)
    expect(r.missedCount).toBe(0)
    expect(r.wordAttempts.map((w) => w.final)).toEqual(['correct', 'correct', 'correct'])
  })

  it('红且未改 → wrong，passed = false', () => {
    const r = judgeAttempt(slots, [entry('a'), entry('x'), entry('c')])
    expect(r.passed).toBe(false)
    expect(r.wrongCount).toBe(1)
    expect(r.wordAttempts[1]).toMatchObject({ final: 'wrong', input: 'x', slotIndex: 1 })
  })

  it('D4 口径：跳过/未填按 missed 计，整句不通过', () => {
    const r = judgeAttempt(slots, [entry(null), entry('  '), entry('c')])
    expect(r.wordAttempts.map((w) => w.final)).toEqual(['missed', 'missed', 'correct'])
    expect(r.missedCount).toBe(2)
    expect(r.passed).toBe(false)
  })

  it('D2 口径：错后改对 final = correct，missCount 保留（记录不丢），不影响通过', () => {
    const r = judgeAttempt(slots, [entry('a', 2), entry('b'), entry('c')])
    expect(r.wordAttempts[0]).toMatchObject({ final: 'correct', missCount: 2 })
    expect(r.passed).toBe(true)
    expect(r.wrongCount).toBe(0)
  })

  it('hintUsed 透传进 wordAttempts', () => {
    const r = judgeAttempt(slots.slice(0, 1), [entry('a', 0, true)])
    expect(r.wordAttempts[0].hintUsed).toBe(true)
  })

  it('严格度预留接口：passRatio < 1 时按占比通过（默认仍需全对）', () => {
    const entries = [entry('a'), entry('x'), entry('c'), entry('d')]
    expect(judgeAttempt(buildSlots('a b c d'), entries).passed).toBe(false)
    expect(judgeAttempt(buildSlots('a b c d'), entries, { passRatio: 0.5 }).passed).toBe(true)
  })

  it('空槽位（纯标点句）：聚合为空、按约定通过', () => {
    const r = judgeAttempt([], [])
    expect(r.wordAttempts).toEqual([])
    expect(r.passed).toBe(true)
  })

  it('纯函数：frozen 入参不修改，结果对象每次新建（改结果不影响下次）', () => {
    const frozenSlots = Object.freeze(buildSlots('a b'))
    const frozenEntries = Object.freeze([entry('a', 1), entry(null, 0, true)])
    const r1 = judgeAttempt(frozenSlots, frozenEntries)
    expect(() => judgeAttempt(frozenSlots, frozenEntries)).not.toThrow()
    r1.wordAttempts[0].missCount = 99
    const r2 = judgeAttempt(frozenSlots, frozenEntries)
    expect(r2.wordAttempts[0].missCount).toBe(1)
    expect(r2.wordAttempts[1].hintUsed).toBe(true)
  })
})

describe('countUnresolved（D4「回头改错（n）」计数）', () => {
  it('wrong + missed 计数，改对不计数', () => {
    const slots = buildSlots('a b c')
    const entries = [
      { input: 'a', missCount: 0, hintUsed: false },
      { input: null, missCount: 0, hintUsed: false },
      { input: '', missCount: 0, hintUsed: false },
    ]
    expect(countUnresolved(slots, entries)).toBe(2)
    expect(countUnresolved(slots, [{ input: 'a', missCount: 0, hintUsed: false }])).toBe(2)
    expect(countUnresolved(slots, [null as unknown as SlotEntry])).toBe(3)
  })
})

describe('judgeFreeText 整句自由模式（D9，走 DP）', () => {
  it('输入与答案同一管道（N3 开启）：弯撇号/缩写/大小写/标点/多空白归一后全 match', () => {
    const ops = judgeFreeText("i  don't  know!", 'I do not know.', { n3: true })
    expect(ops).toHaveLength(4)
    expect(ops.every((o) => o.kind === 'match')).toBe(true)
  })

  it('默认 N3 关 + 碎片合并双端生效：输入 let \'s 与答案 let\'s 全 match', () => {
    const ops = judgeFreeText("don't stop, let 's go!", "Don't stop. Let's go!")
    expect(ops).toHaveLength(4)
    expect(ops.every((o) => o.kind === 'match')).toBe(true)
  })

  it('漏词 + 替换的精确 op 序列', () => {
    expect(judgeFreeText('i dont know.', 'I do not know.')).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'miss', answerIdx: 1 },
      { kind: 'wrong', answerIdx: 2, inputIdx: 1 },
      { kind: 'match', answerIdx: 3, inputIdx: 2 },
    ])
  })

  it('大写缩写经同一管道展开（N3 开启）：DON\'T! 与 do not 全 match', () => {
    const ops = judgeFreeText("DON'T!", 'do not', { n3: true })
    expect(ops).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
    ])
  })
})

describe('computeFirstTryPass（D2 一次过口径）', () => {
  const outcome = (passed: boolean, hintLevel: number, missCount = 0): AttemptOutcome => ({
    passed,
    hintLevel,
    missCount,
  })

  it('无 passed attempt → false', () => {
    expect(computeFirstTryPass([outcome(false, 0, 3), outcome(false, 2, 1)])).toBe(false)
  })

  it('首个 passed 且 hintLevel = 0 → true', () => {
    expect(computeFirstTryPass([outcome(true, 0)])).toBe(true)
  })

  it('首个 passed 用过 H2/H3（hintLevel > 0）→ false（提示后过）', () => {
    expect(computeFirstTryPass([outcome(true, 2)])).toBe(false)
  })

  it('先失败后一次过 → true（失败 attempt 不影响）', () => {
    expect(computeFirstTryPass([outcome(false, 0, 3), outcome(true, 0)])).toBe(true)
  })

  it('首个 passed 带提示、之后干净通过 → 仍 false（首个 passed 已用提示）', () => {
    expect(computeFirstTryPass([outcome(true, 1), outcome(true, 0)])).toBe(false)
  })

  it('当场改对（missCount > 0）不丢一次过：missCount 不参与判定', () => {
    expect(computeFirstTryPass([outcome(true, 0, 2)])).toBe(true)
  })
})
