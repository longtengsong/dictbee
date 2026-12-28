/**
 * 槽位输入会话纯状态机（零 DOM、零 storage）。
 *
 * 吸收旧 dictation.ts FreeSlotsState 的全部纯逻辑；`setTyping()` 是唯一写缓冲入口。
 * DOM 只需在收到返回状态后渲染：因此不会再出现“state 改了但 inputEl.value 没同步”的旧坑。
 */
import { buildSlots, judgeSentence } from './judge'
import { normalize, resolveRules, tokenize } from './normalize'
import type { NormRules, Outcome, SentenceJudge, Slot, SlotFinal } from './types'

export type SessionPhase = 'typing' | 'checking'

export interface SessionState {
  readonly slots: readonly Slot[]
  readonly texts: readonly string[]
  readonly skipped: readonly boolean[]
  readonly cur: number
  readonly typing: string
  readonly phase: SessionPhase
  /** 检查态退格 / 点错槽后正在重写的槽；打字态常规回改不标记。 */
  readonly rewriteIndex: number | null
  readonly judges: number
  readonly lastJudge: SentenceJudge | null
}

export interface SessionSnapshot {
  texts: string[]
  skipped: boolean[]
  cur: number
  typing: string
}

export class SessionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionError'
  }
}

export type CommitResult = 'committed' | 'judged' | 'rejected'
export type UndoJudgeMode = 'restore' | 'first-unresolved'

export interface SlotInputSession {
  readonly state: SessionState
  load(answerText: string): void
  setRules(rules: Partial<NormRules>, strict?: boolean): void
  /** 唯一写缓冲入口：所有把文本放进缓冲的路径都必须走这里。 */
  setTyping(text: string): boolean
  /** 末词提交；autoJudge=false 时只交词，等回车判分。 */
  commitWord(autoJudge?: boolean): CommitResult
  backspace(): boolean
  goTo(index: number): boolean
  judge(): SentenceJudge
  undoJudge(mode: UndoJudgeMode): boolean
  nextOutcome(): Outcome
  hasContent(): boolean
}

function cloneSnapshot(s: SessionSnapshot): SessionSnapshot {
  return {
    texts: [...s.texts],
    skipped: [...s.skipped],
    cur: s.cur,
    typing: s.typing,
  }
}

function firstUnresolved(judge: SentenceJudge): number {
  const unresolved = judge.wordAttempts.find((w: { final: SlotFinal }) => w.final !== 'correct')
  return unresolved?.slotIndex ?? 0
}

/**
 * 建会话。`slots` 可由外部 buildSlots 传入；`load(text)` 则按本会话 rules 重建。
 */
export function createSession(
  slots: readonly Slot[],
  rules?: Partial<NormRules>,
  strict = false,
): SlotInputSession {
  const activeRules: NormRules = resolveRules(rules, strict)
  let answerSlots: Slot[] = slots.map((slot) => ({ ...slot }))
  let texts: string[] = answerSlots.map(() => '')
  let skipped: boolean[] = answerSlots.map(() => false)
  let cur = answerSlots.length > 0 ? 0 : -1
  let typing = ''
  let phase: SessionPhase = 'typing'
  let rewriteIndex: number | null = null
  let judges = 0
  let lastJudge: SentenceJudge | null = null
  let pendingJudgeSnapshot: SessionSnapshot | null = null
  let snapshot: SessionSnapshot = cloneSnapshot({ texts, skipped, cur, typing })

  const hasContent = (): boolean => texts.some((t) => t !== '') || typing.trim() !== ''

  const state = (): SessionState => ({
    slots: [...answerSlots],
    texts: [...texts],
    skipped: [...skipped],
    cur,
    typing,
    phase,
    rewriteIndex,
    judges,
    lastJudge,
  })

  /**
   * 多 token 缓冲：先按答案前缀匹配，前缀之后仍逐 token 分到后续槽；
   * 槽不够时溢出 token 拼到最后一个已填槽，交给 judgeSentence 计 extraCount。
   */
  const commitBuffer = (): void => {
    if (phase !== 'typing' || cur < 0) return
    const raw = typing.trim()
    if (raw === '') {
      skipped[cur] = true
      typing = ''
      cur = texts.findIndex((t, i) => t === '' && !skipped[i])
      return
    }
    const tokens = tokenize(normalize(raw, activeRules))
    const parts = tokens.length > 0 ? tokens : [raw]
    let matched = 0
    while (
      matched < parts.length &&
      cur + matched < answerSlots.length &&
      parts[matched] === answerSlots[cur + matched].answer
    ) {
      matched++
    }
    // 前缀吻合的 token 逐槽分布；首个不吻合后的剩余部分留在当前槽，
    // 交给 judgeSentence 计 extraCount（与旧 freeAutoAdvanceCount 的“前缀跨槽”一致）。
    let matchedEnd = cur + matched
    if (matched > 0) {
      for (let i = cur; i < matchedEnd; i++) {
        texts[i] = parts[i - cur]
        skipped[i] = false
      }
    }
    const overflow = parts.slice(matched).join(' ')
    if (overflow !== '') {
      if (matchedEnd < answerSlots.length) {
        texts[matchedEnd] = overflow
        skipped[matchedEnd] = false
      } else if (matchedEnd > cur) {
        texts[matchedEnd - 1] = `${texts[matchedEnd - 1]} ${overflow}`
      } else {
        texts[cur] = overflow
        skipped[cur] = false
      }
    }
    typing = ''
    cur = texts.findIndex((t, i) => t === '' && !skipped[i])
  }

  const doJudge = (): SentenceJudge => {
    const result = judgeSentence(answerSlots, texts, activeRules)
    lastJudge = result
    judges += 1
    phase = 'checking'
    cur = -1
    typing = ''
    return result
  }

  const restore = (): void => {
    texts = [...snapshot.texts]
    skipped = [...snapshot.skipped]
    cur = snapshot.cur
    typing = snapshot.typing
    phase = 'typing'
    lastJudge = null
    rewriteIndex = null
  }

  const enterRewrite = (index: number): boolean => {
    if (index < 0 || index >= answerSlots.length) return false
    cur = index
    skipped[index] = false
    typing = texts[index]
    texts[index] = ''
    return true
  }

  /** 检查态定位回改：整缓冲原样归还；定位别的槽时先归还未提交缓冲再取目标槽旧词。 */
  const resumeRewriteAt = (index: number): boolean => {
    restore()
    if (index === snapshot.cur) {
      if (!enterRewrite(index)) return false
      typing = snapshot.typing.trim()
    } else {
      if (snapshot.cur >= 0) commitBuffer()
      else {
        const pending = snapshot.typing.trim()
        const pendingIndex = answerSlots.length - 1
        if (pending !== '' && pendingIndex >= 0) {
          texts[pendingIndex] = pending
          skipped[pendingIndex] = false
        }
      }
      if (!enterRewrite(index)) return false
    }
    rewriteIndex = index
    return true
  }

  return {
    get state(): SessionState {
      return state()
    },
    load(answerText: string): void {
      answerSlots = buildSlots(answerText, activeRules)
      texts = answerSlots.map(() => '')
      skipped = answerSlots.map(() => false)
      cur = answerSlots.length > 0 ? 0 : -1
      typing = ''
      phase = 'typing'
      judges = 0
      rewriteIndex = null
      lastJudge = null
      pendingJudgeSnapshot = null
      snapshot = cloneSnapshot({ texts, skipped, cur, typing })
    },
    setRules(rules: Partial<NormRules>, strict = false): void {
      Object.assign(activeRules, resolveRules({ ...activeRules, ...rules }, strict))
    },
    setTyping(text: string): boolean {
      if (phase !== 'typing' || cur < 0) return false
      if (text !== typing) pendingJudgeSnapshot = null
      typing = text
      return true
    },
    commitWord(autoJudge = true): CommitResult {
      if (phase !== 'typing' || cur < 0) return 'rejected'
      rewriteIndex = null
      const preCommitSnapshot = cloneSnapshot({ texts, skipped, cur, typing })
      commitBuffer()
      if (cur >= 0) return 'committed'
      if (!hasContent()) return 'rejected'
      snapshot = preCommitSnapshot
      if (!autoJudge) {
        pendingJudgeSnapshot = preCommitSnapshot
        return 'committed'
      }
      doJudge()
      return 'judged'
    },
    backspace(): boolean {
      if (phase === 'checking') return this.undoJudge('first-unresolved')
      if (cur < 0 && answerSlots.length > 0) {
        const started = enterRewrite(answerSlots.length - 1)
        if (started) pendingJudgeSnapshot = null
        return started
      }
      if (cur < 0) return false
      if (typing.length > 0) {
        typing = Array.from(typing).slice(0, -1).join('')
        pendingJudgeSnapshot = null
        return true
      }
      if (cur === 0) return false
      const prev = cur === -1 ? answerSlots.length - 1 : cur - 1
      return enterRewrite(prev)
    },
    goTo(index: number): boolean {
      if (index < 0 || index >= answerSlots.length) return false
      if (phase === 'typing') pendingJudgeSnapshot = null
      if (phase === 'checking') {
        if (!lastJudge) return false
        return resumeRewriteAt(index)
      }
      return enterRewrite(index)
    },
    judge(): SentenceJudge {
      if (phase === 'checking' || !hasContent()) {
        throw new SessionError('至少输入一个词')
      }
      snapshot = pendingJudgeSnapshot ?? cloneSnapshot({ texts, skipped, cur, typing })
      pendingJudgeSnapshot = null
      commitBuffer()
      return doJudge()
    },
    undoJudge(mode: UndoJudgeMode): boolean {
      if (phase !== 'checking' || !lastJudge) return false
      pendingJudgeSnapshot = null
      const target = mode === 'first-unresolved' ? firstUnresolved(lastJudge) : snapshot.cur
      if (mode !== 'first-unresolved') {
        restore()
        return true
      }
      return target >= 0 && resumeRewriteAt(target)
    },
    nextOutcome(): Outcome {
      if (!lastJudge) throw new SessionError('还没有检查结果')
      return !lastJudge.passed ? 'failed' : judges === 1 ? 'first-pass' : 'rewritten-pass'
    },
    hasContent,
  }
}
