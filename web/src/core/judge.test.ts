import { describe, expect, it } from 'vitest'
import { buildSlots, isDictatable, judgeSentence } from './judge'
import type { Slot } from './types'

const slots = (answers: readonly string[]): Slot[] =>
  answers.map((answer, index) => ({ index, answer, width: answer.length }))

describe('buildSlots', () => {
  it('槽位数与宽度按归一化答案 token 生成', () => {
    const result = buildSlots('The Bee!!')
    expect(result.map((slot) => slot.answer)).toEqual(['the', 'bee'])
    expect(result.map((slot) => slot.width)).toEqual([3, 3])
    expect(result.map((slot) => slot.index)).toEqual([0, 1])
  })

  it('规则影响槽位与槽宽：关闭 N6 保留大小写，关闭 N8 保留词内连字符', () => {
    expect(buildSlots('Co-operate.', { n6: false, n8: false })).toEqual([
      { index: 0, answer: 'Co-operate', width: 10 },
    ])
    expect(buildSlots('Co-operate.')).toEqual([{ index: 0, answer: 'cooperate', width: 9 }])
  })

  it('空答案 / 纯空白不生成槽位；标点剥离和 N10 影响槽数', () => {
    expect(buildSlots('')).toEqual([])
    expect(buildSlots('   ')).toEqual([])
    expect(buildSlots("dog 's bone.")).toEqual([
      { index: 0, answer: "dog's", width: 5 },
      { index: 1, answer: 'bone', width: 4 },
    ])
  })

  it('默认规则对象不被调用方修改', () => {
    const partial = { n6: false }
    buildSlots('The Bee.', partial)
    expect(partial).toEqual({ n6: false })
  })
})

describe('isDictatable', () => {
  it('归一化后 0 token 为不可听写', () => {
    expect(isDictatable('one two')).toBe(true)
    expect(isDictatable('')).toBe(false)
    expect(isDictatable(' , . !')).toBe(false)
  })

  it('规则影响 0 token 判定', () => {
    expect(isDictatable(' , , ')).toBe(false)
    expect(isDictatable(' , , ', { n7: false })).toBe(true)
  })
})

describe('judgeSentence（§D.6 边界）', () => {
  it('首次全对 → passed', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one', 'two'])
    expect(judge).toMatchObject({
      correctCount: 2,
      wrongCount: 0,
      missedCount: 0,
      extraCount: 0,
      passed: true,
    })
    expect(judge.wordAttempts.map((w) => w.final)).toEqual(['correct', 'correct'])
  })

  it('错一个只计 wrong，不影响 extraCount', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one', 'three'])
    expect(judge).toMatchObject({ correctCount: 1, wrongCount: 1, missedCount: 0, extraCount: 0, passed: false })
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: 'three', final: 'wrong' })
  })

  it('空槽 → missed', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one', ''])
    expect(judge).toMatchObject({ correctCount: 1, wrongCount: 0, missedCount: 1, extraCount: 0, passed: false })
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: '', final: 'missed' })
  })

  it('末槽多词 → 首 token 判槽，其余累入 extraCount', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one', 'two three four'])
    expect(judge).toMatchObject({ correctCount: 2, extraCount: 2, passed: false })
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: 'two', final: 'correct' })
  })

  it('N6 关闭时大小写不等；N8 开启时连字符等价', () => {
    expect(judgeSentence(slots(['The']), ['the'], { n6: false }).wordAttempts[0].final).toBe('wrong')
    expect(judgeSentence(slots(['cooperate']), ['co-operate']).wordAttempts[0].final).toBe('correct')
  })

  it('严格模式关闭全部等价开关', () => {
    const strict = { n2: false, n6: false, n7: false, n8: false }
    expect(judgeSentence(slots(['The']), ['the'], strict).wordAttempts[0].final).toBe('wrong')
    expect(judgeSentence(slots(['cooperate']), ['co-operate'], strict).wordAttempts[0].final).toBe('wrong')
  })

  it('passed = 对满且错/漏/多均为 0', () => {
    const multi = judgeSentence(slots(['one']), ['one extra'])
    expect(multi.correctCount).toBe(1)
    expect(multi.passed).toBe(false)
  })

  it('每个槽只取首个 token；标点/大小写按规则归一', () => {
    const judge = judgeSentence(slots(['the', 'bee']), ['the!', 'bee? extra'])
    expect(judge).toMatchObject({ correctCount: 2, wrongCount: 0, missedCount: 0, extraCount: 1, passed: false })
  })

  it('空输入数组防御为 missed；texts 越界不抛', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one'])
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: '', final: 'missed' })
  })

  it('N6/N7/N8 组合影响同一槽的等价与 extraCount', () => {
    const judgeSlots = slots(['cooperate', 'the'])
    const judge = judgeSentence(judgeSlots, ['co—operate', 'THE'])
    expect(judge.wordAttempts.map((attempt) => attempt.final)).toEqual(['correct', 'correct'])
    expect(judge.passed).toBe(true)
  })

  it('N6 关闭时大小写不等；N7 关闭时标点不等', () => {
    expect(judgeSentence(slots(['The']), ['the'], { n6: false }).wordAttempts[0].final).toBe('wrong')
    expect(judgeSentence(slots(['bee']), ['bee.'], { n7: false }).wordAttempts[0].final).toBe('wrong')
  })

  it('多 token 只在单槽计 extraCount；跨槽不补位', () => {
    const judge = judgeSentence(slots(['one', 'two']), ['one two junk'])
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: '', final: 'missed' })
    expect(judge.extraCount).toBe(2)
  })

  it('全部 slots 空时 wordAttempts 为空，passed true', () => {
    expect(judgeSentence([], [])).toEqual({
      wordAttempts: [],
      correctCount: 0,
      wrongCount: 0,
      missedCount: 0,
      extraCount: 0,
      passed: true,
    })
  })

  it('texts 数量多于 slots 的多余输入被忽略', () => {
    const judge = judgeSentence(slots(['one']), ['one', 'two'])
    expect(judge).toMatchObject({ correctCount: 1, wrongCount: 0, missedCount: 0, extraCount: 0, passed: true })
  })
})
