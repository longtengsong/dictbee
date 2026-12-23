/**
 * 词级 DP 对齐（docs/design/mvp.md §5.2）：单位成本词级 Levenshtein + 回溯。
 *
 * 句长 ≤ maxWords(30)，O(n·m) ≤ 900 步、纯函数；回溯自 (n,m)，同分时优先对角
 * → 同成本下「替换」优先于「漏+多」，打错词判为红词（wrong）而非 miss+extra，
 * 与 D4 交互直觉一致。四类 op 与设计稿 diff 类一一对应
 * （match/wrong/miss/extra ↔ .w-ok/.w-bad/.w-miss/.w-extra）。
 * 纯函数：不改写入参数组（输入可为 frozen 数组）。
 */
import type { AlignOp, NormRules, Token } from './types'
import { resolveRules, tokenKey } from './normalize'

export function alignWords(
  input: readonly Token[],
  answer: readonly Token[],
  rules?: Partial<NormRules>,
): AlignOp[] {
  const r = resolveRules(rules)
  const n = input.length
  const m = answer.length
  const inputKeys = input.map((t) => tokenKey(t, r))
  const answerKeys = answer.map((t) => tokenKey(t, r))
  const cost = (i: number, j: number): number => (inputKeys[i] === answerKeys[j] ? 0 : 1)

  // D[i][j] = input 前 i 词与 answer 前 j 词的最小编辑距离（单位成本）
  const D: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = 0; i <= n; i++) D[i][0] = i
  for (let j = 0; j <= m; j++) D[0][j] = j
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      D[i][j] = Math.min(
        D[i - 1][j - 1] + cost(i - 1, j - 1), // 对角：match（0）或替换 wrong（1）
        D[i][j - 1] + 1, // 答案词 j 漏掉 → miss
        D[i - 1][j] + 1, // 输入词 i 多余 → extra
      )
    }
  }

  // 回溯同分优先对角（§5.2 伪代码逐行对应）
  const ops: AlignOp[] = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + cost(i - 1, j - 1)) {
      ops.push(
        cost(i - 1, j - 1) === 0
          ? { kind: 'match', answerIdx: j - 1, inputIdx: i - 1 }
          : { kind: 'wrong', answerIdx: j - 1, inputIdx: i - 1 },
      )
      i--
      j--
    } else if (j > 0 && D[i][j] === D[i][j - 1] + 1) {
      ops.push({ kind: 'miss', answerIdx: j - 1 })
      j--
    } else {
      ops.push({ kind: 'extra', inputIdx: i - 1 })
      i--
    }
  }
  return ops.reverse()
}
