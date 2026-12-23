/**
 * D9 整句自由模式 · core 层纯决策补充（B2 批次，不接 dictation.ts——B3 接线）。
 *
 * 判定复用 judge.ts:judgeFreeText（内部 alignWords DP）；本文件只做两件事：
 *  1. opsToWordAttempts：AlignOp[] → WordAttempt[]（types.ts:56-64 契约），让整句模式
 *     的检查结果能直接进 verdict/review 现有渲染（wordAttempts 语义：wrong 词
 *     input=用户词、answer 槽位归一化词；extra（多余词）无答案槽 → 不入
 *     wordAttempts，只留在 ops 里由 diff 行展示）；
 *  2. judgeFreeTextAttempt：一次出齐检查结果（ops + tokens + wordAttempts + 计数 +
 *     passed），B3 doSubmit 层直接取用（attempts 持久化仍归 B3，组件只管会话）。
 *
 * passed 口径（D9 整句 = 一字不差才过）：wrong/missed/extra 全 0 即过
 * （空句 vs 空句亦过，与 judgeAttempt total=0 → passed 同口径）。
 * 纯函数零 DOM、零 storage import、零副作用、不改写入参（§2.2 core 不变量）。
 */
import { judgeFreeText } from './judge'
import { normalize, resolveRules, tokenize } from './normalize'
import type { AlignOp, NormRules, WordAttempt } from './types'

/**
 * AlignOp[] → WordAttempt[]（verdict/review 契约映射）：
 * - match  → correct，input = 用户归一化 token；
 * - wrong  → wrong，input = 用户词（错拼原样保留，answer 槽位词由屏层按 slotIndex 回查）；
 * - miss   → missed，input = ''（未写该词，与逐词模式未填同语义）；
 * - extra  → 丢弃（无 answerIdx = 无槽位；verdict 逐槽回顾按槽渲染，多余词不占槽）。
 * missCount/hintUsed 恒 0/false：整句检查无逐词重试与提示参与（H2/H3 free-text 语义留待后续批次）。
 * 输出按 ops 句序 = slotIndex 升序（alignWords 回溯保证 answerIdx 单调不减）。
 */
export function opsToWordAttempts(
  ops: readonly AlignOp[],
  answerTokens: readonly string[],
  inputTokens: readonly string[],
): WordAttempt[] {
  const out: WordAttempt[] = []
  for (const op of ops) {
    if (op.kind === 'extra') continue
    const input = op.kind === 'miss' ? '' : inputTokens[op.inputIdx] ?? ''
    // 防御：answerIdx 越界（调用方 token 表与 ops 不配套）时按 missed 兜底，不抛错
    if (op.answerIdx < 0 || op.answerIdx >= answerTokens.length) {
      out.push({ slotIndex: op.answerIdx, input: '', missCount: 0, hintUsed: false, final: 'missed' })
      continue
    }
    out.push({
      slotIndex: op.answerIdx,
      input,
      missCount: 0,
      hintUsed: false,
      final: op.kind === 'match' ? 'correct' : op.kind === 'wrong' ? 'wrong' : 'missed',
    })
  }
  return out
}

/** 一次整句检查的完整结果（组件 onChecked 回调载荷，B3 持久化口径直接可用） */
export interface FreeTextJudge {
  /** 四类对齐 op（diff 行渲染源，与 .w-ok/.w-bad/.w-miss/.w-extra 一一对应） */
  ops: AlignOp[]
  /** 归一化 token 表（渲染「输入 → 正确词」提示与 wordAttempts 映射共用） */
  inputTokens: string[]
  answerTokens: string[]
  /** verdict/review 契约（见 opsToWordAttempts；extra 不在内） */
  wordAttempts: WordAttempt[]
  correctCount: number
  wrongCount: number
  missedCount: number
  /** 多余词数（不进 wordAttempts，只进计数与 diff 行） */
  extraCount: number
  passed: boolean
}

/**
 * 整句检查一次出齐：judgeFreeText（答案与输入同一归一化管道后 DP 对齐）
 * + wordAttempts 契约映射 + 聚合计数。B3 doSubmit 与组件 check 共用同一入口，
 * 保证「组件回显」与「落库 verdict」永远同源。
 */
export function judgeFreeTextAttempt(
  inputText: string,
  answerText: string,
  rules?: Partial<NormRules>,
): FreeTextJudge {
  const r = resolveRules(rules)
  const ops = judgeFreeText(inputText, answerText, r)
  const inputTokens = tokenize(normalize(inputText, r))
  const answerTokens = tokenize(normalize(answerText, r))
  const wordAttempts = opsToWordAttempts(ops, answerTokens, inputTokens)
  const count = (kind: AlignOp['kind']): number => ops.filter((op) => op.kind === kind).length
  const wrongCount = count('wrong')
  const missedCount = count('miss')
  const extraCount = count('extra')
  return {
    ops,
    inputTokens,
    answerTokens,
    wordAttempts,
    correctCount: count('match'),
    wrongCount,
    missedCount,
    extraCount,
    passed: wrongCount === 0 && missedCount === 0 && extraCount === 0,
  }
}
