/**
 * U2 单测：词级 DP 对齐（docs/design/mvp.md §5.2）。
 * 覆盖：四类 op（match/wrong/miss/extra）、同分「替换优先于漏+多」（回溯优先对角）、
 * N9 key 等价参与 cost、空输入、纯函数无副作用（frozen 入参）、确定性。
 */
import { describe, expect, it } from 'vitest'
import { alignWords } from './align'

describe('四类 op', () => {
  it('完全一致 → 全 match 且顺序对齐', () => {
    expect(alignWords(['a', 'b'], ['a', 'b'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
    ])
  })

  it('单词替换 → wrong（answerIdx/inputIdx 一一对应）', () => {
    expect(alignWords(['a', 'x'], ['a', 'b'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'wrong', answerIdx: 1, inputIdx: 1 },
    ])
  })

  it('输入为空 → 全 miss，answerIdx 递增', () => {
    expect(alignWords([], ['a', 'b'])).toEqual([
      { kind: 'miss', answerIdx: 0 },
      { kind: 'miss', answerIdx: 1 },
    ])
  })

  it('答案为空 → 全 extra，inputIdx 递增', () => {
    expect(alignWords(['x', 'y'], [])).toEqual([
      { kind: 'extra', inputIdx: 0 },
      { kind: 'extra', inputIdx: 1 },
    ])
  })

  it('中间漏词：[a] vs [a,b,c] → match + miss×2', () => {
    expect(alignWords(['a'], ['a', 'b', 'c'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'miss', answerIdx: 1 },
      { kind: 'miss', answerIdx: 2 },
    ])
  })

  it('尾部多词：[a,x,y] vs [a] → match + extra×2', () => {
    expect(alignWords(['a', 'x', 'y'], ['a'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'extra', inputIdx: 1 },
      { kind: 'extra', inputIdx: 2 },
    ])
  })
})

describe('回溯同分优先对角（§5.2 伪代码口径）', () => {
  it('漏+多成本 2 > 替换成本 1 → 判 wrong 而非 miss+extra', () => {
    expect(alignWords(['a', 'c'], ['a', 'b'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'wrong', answerIdx: 1, inputIdx: 1 },
    ])
  })

  it('词数不一致混合场景：漏 1 词 + 1 替换，op 精确到下标', () => {
    expect(alignWords(['i', 'love', 'cats'], ['i', 'love', 'the', 'cat'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
      { kind: 'miss', answerIdx: 2 },
      { kind: 'wrong', answerIdx: 3, inputIdx: 2 },
    ])
  })

  it('乱序同词集：仅中间词 match，两端判替换（同分下对角优先）', () => {
    expect(alignWords(['c', 'b', 'a'], ['a', 'b', 'c'])).toEqual([
      { kind: 'wrong', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
      { kind: 'wrong', answerIdx: 2, inputIdx: 2 },
    ])
  })
})

describe('N9 数字等价参与 cost', () => {
  it('N9 开（默认）：「2」与「two」key 相等 → 全 match；N9 关则判 wrong', () => {
    expect(alignWords(['2', 'apples'], ['two', 'apples'])).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
    ])
  })

  it('N9 关：2 与 two 判 wrong，同句其余词仍正常对齐', () => {
    expect(alignWords(['2', 'apples'], ['two', 'apples'], { n9: false })).toEqual([
      { kind: 'wrong', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
    ])
  })
})

describe('空输入与纯度', () => {
  it('双方皆空 → 无 op', () => {
    expect(alignWords([], [])).toEqual([])
  })

  it('frozen 入参不被修改（零副作用）', () => {
    const input = Object.freeze(['hello', 'werld'])
    const answer = Object.freeze(['hello', 'world'])
    expect(() => alignWords(input, answer)).not.toThrow()
    expect(alignWords(input, answer)).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'wrong', answerIdx: 1, inputIdx: 1 },
    ])
  })

  it('确定性：同入参两次调用结果深相等', () => {
    const a = alignWords(['the', 'cat', 'sat'], ['the', 'cat', 'sat', 'down'])
    const b = alignWords(['the', 'cat', 'sat'], ['the', 'cat', 'sat', 'down'])
    expect(a).toEqual(b)
    expect(b).toEqual([
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'match', answerIdx: 1, inputIdx: 1 },
      { kind: 'match', answerIdx: 2, inputIdx: 2 },
      { kind: 'miss', answerIdx: 3 },
    ])
  })
})
