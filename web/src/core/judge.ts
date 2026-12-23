/**
 * 判定语义（docs/design/mvp.md §5.3）：槽位生成 / 逐词 1:1 比对 /
 * 整句 DP 对齐 / attempt 聚合口径（D2/D4/D5/D6）。
 *
 * 纯函数零副作用；答案与输入共用 normalize/tokenize/tokenKey 管道（FR-4.2 不变量）。
 * 逐词填空模式 1:1 按槽比对（槽位即索引，不走 DP）；整句自由模式（D9）走 alignWords。
 */
import { normalize, resolveRules, tokenKey, tokenize } from './normalize'
import { alignWords } from './align'
import type {
  AlignOp,
  AttemptJudge,
  AttemptOptions,
  AttemptOutcome,
  NormRules,
  Slot,
  SlotEntry,
  WordAttempt,
} from './types'

/**
 * 槽位生成：按「归一化后答案 token 数」生成（RK7 一体一槽口径：N3 默认关，
 * 缩写不展开、don't/let's 各 1 槽；开启后 do not = 2 槽，答案与输入同管道）。
 * 槽宽 = 归一化词长（D1，H1 免费）。
 */
export function buildSlots(answerText: string, rules?: Partial<NormRules>): Slot[] {
  const r = resolveRules(rules)
  return tokenize(normalize(answerText, r)).map((answer, index) => ({
    index,
    answer,
    key: tokenKey(answer, r),
    width: answer.length,
  }))
}

export type SlotVerdict = 'correct' | 'wrong'

/**
 * 逐词填空 1:1 按槽比对（§5.3）：key 相等 → correct（绿锁定，N9 数字等价含在内）；
 * 否则 wrong（红、不阻断、D4，missCount++ 由屏幕层累积）。
 */
export function judgeSlot(
  inputToken: string,
  answer: Slot | string,
  rules?: Partial<NormRules>,
): SlotVerdict {
  const r = resolveRules(rules)
  const expected = typeof answer === 'string' ? tokenKey(answer, r) : answer.key
  return tokenKey(inputToken, r) === expected ? 'correct' : 'wrong'
}

/** 未填 = null 或纯空白（含 D4 跳过）→ missed，跳过词按错计 */
const isFilled = (input: string | null): boolean => input !== null && input.trim().length > 0

/**
 * 交卷聚合（D5 手动 / D6 自动共用）：每槽 final = correct | wrong（红且未改） |
 * missed（未填）。通过 = 全 correct（严格度 95% 仅预留 passRatio 接口，不实现 UI）。
 * 当场改对（missCount > 0 但 final = correct）不影响通过与 D2 一次过标记。
 */
export function judgeAttempt(
  slots: readonly Slot[],
  entries: readonly SlotEntry[],
  options?: AttemptOptions,
  rules?: Partial<NormRules>,
): AttemptJudge {
  const passRatio = options?.passRatio ?? 1
  const wordAttempts = slots.map((slot, i): WordAttempt => {
    const entry = entries[i]
    const filled = entry != null && isFilled(entry.input)
    const input = entry?.input ?? ''
    const final =
      filled && judgeSlot(input, slot, rules) === 'correct'
        ? 'correct'
        : filled
          ? 'wrong'
          : 'missed'
    return {
      slotIndex: slot.index,
      input,
      missCount: entry?.missCount ?? 0,
      hintUsed: entry?.hintUsed ?? false,
      final,
    }
  })
  const correctCount = wordAttempts.filter((w) => w.final === 'correct').length
  const wrongCount = wordAttempts.filter((w) => w.final === 'wrong').length
  const missedCount = wordAttempts.filter((w) => w.final === 'missed').length
  const total = slots.length
  const passed = total === 0 ? true : correctCount / total >= passRatio
  return { wordAttempts, passed, correctCount, wrongCount, missedCount }
}

/**
 * D4 交互计数：尚未改对的槽（wrong + missed），供「回头改错（n）」/
 * 「带 n 错交卷」确认条与 D6 自动交卷门禁复用。
 */
export function countUnresolved(
  slots: readonly Slot[],
  entries: readonly SlotEntry[],
  rules?: Partial<NormRules>,
): number {
  return judgeAttempt(slots, entries, undefined, rules).wordAttempts.filter(
    (w) => w.final !== 'correct',
  ).length
}

/** 整句自由模式（D9）：输入与答案走同一管道后做词级 DP 对齐，四类 op 渲染 diff 行 */
export function judgeFreeText(
  inputText: string,
  answerText: string,
  rules?: Partial<NormRules>,
): AlignOp[] {
  const r = resolveRules(rules)
  return alignWords(tokenize(normalize(inputText, r)), tokenize(normalize(answerText, r)), r)
}

/**
 * D2 一次过口径：firstTryPass = 首个 passed 的 attempt 且 hintLevel == 0（H1 不计）。
 * 当场改对不降档：missCount > 0 不影响该标记（missCount 只进错词统计）。
 */
export function computeFirstTryPass(outcomes: readonly AttemptOutcome[]): boolean {
  const firstPassed = outcomes.find((o) => o.passed)
  return firstPassed !== undefined && firstPassed.hintLevel === 0
}
