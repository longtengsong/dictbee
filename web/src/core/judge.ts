/**
 * 判定语义：槽位生成与 1:1 整句判分。
 * 纯函数零副作用；答案与输入共用 normalize/tokenize 管道。
 */
import { normalize, resolveRules, tokenize } from './normalize'
import type { NormRules, SentenceJudge, Slot, SlotFinal, WordAttempt } from './types'

/** 槽位生成：按「归一化后答案 token 数」生成；槽宽 = 归一化词长。 */
export function buildSlots(answerText: string, rules?: Partial<NormRules>): Slot[] {
  const r = resolveRules(rules)
  return tokenize(normalize(answerText, r)).map((answer, index) => ({
    index,
    answer,
    width: answer.length,
  }))
}

/** 归一化后至少有 1 个可听写 token 才进入听写计划。 */
export function isDictatable(answerText: string, rules?: Partial<NormRules>): boolean {
  return buildSlots(answerText, rules).length > 0
}

/**
 * 新整句判定（D.1）：每槽 tokenize(normalize(texts[i]))。
 * 0 token → missed；多 token → 首 token 判该槽、其余累入 extraCount；
 * passed = wrong === 0 && missed === 0 && extra === 0。
 */
export function judgeSentence(
  slots: readonly Slot[],
  texts: readonly string[],
  rules?: Partial<NormRules>,
): SentenceJudge {
  const r = resolveRules(rules)
  let extraCount = 0
  const wordAttempts = slots.map((slot, i): WordAttempt => {
    const toks = tokenize(normalize(texts[i] ?? '', r))
    if (toks.length === 0) return { slotIndex: i, input: '', final: 'missed' }
    if (toks.length > 1) extraCount += toks.length - 1
    const input = toks[0]
    return {
      slotIndex: i,
      input,
      final: input === slot.answer ? 'correct' : 'wrong',
    }
  })
  const count = (final: SlotFinal): number => wordAttempts.filter((w) => w.final === final).length
  const wrongCount = count('wrong')
  const missedCount = count('missed')
  return {
    wordAttempts,
    correctCount: count('correct'),
    wrongCount,
    missedCount,
    extraCount,
    passed: wrongCount === 0 && missedCount === 0 && extraCount === 0,
  }
}
