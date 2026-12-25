/**
 * 重设计后的判定核心类型（architecture-plan §C.2/§D.1）。
 * 本层零 DOM、零 storage import、零副作用。
 */

/** 归一化管道的 token（N10 分词产物，§5.1） */
export type Token = string

/**
 * 归一化等价开关（Q4 收敛为 4 条）。N1（Unicode NFKC + 格式字符剥离）与
 * N10（折叠空白并分词）常开，不设开关位。
 */
export interface NormRules {
  /** N2 弯引号/反引号 → 直引号（默认开；UI 里的「撇号等价」） */
  n2: boolean
  /** N6 大小写 The = the（默认开） */
  n6: boolean
  /** N7 标点剥离，保留 ' 与 -（默认开） */
  n7: boolean
  /** N8 词内连字符删除 co-operate = cooperate（默认开） */
  n8: boolean
}

/** 逐词填空槽位（§5.3：槽位数 = 归一化后答案 token 数，槽宽 = 词长 D1，H1 免费） */
export interface Slot {
  /** 从 0 递增，与答案 token 顺序一致（槽位即索引，逐词模式不走 DP） */
  index: number
  /** 归一化后的答案 token（UI 展示口径，RK7：长度即 H1 免费） */
  answer: string
  /** 槽宽 = 归一化词长（.slot--w 的 --n 槽宽变量机制） */
  width: number
}

/** 槽位终态（§5.3 交卷聚合：correct | wrong（红且未改） | missed（未填）） */
export type SlotFinal = 'correct' | 'wrong' | 'missed'

/** 单槽交卷记录（IDB attempts.wordAttempts 契约，§3.2；Attempt 不可变历史） */
export interface WordAttempt {
  slotIndex: number
  /** 最终提交的输入（未填 = ''） */
  input: string
  final: SlotFinal
}

/** 三档成绩（segments/attempts.outcome；C.3） */
export type Outcome = 'first-pass' | 'rewritten-pass' | 'failed'

/** 新整句判定结果（D.1；每槽 1:1，extraCount 不占槽） */
export interface SentenceJudge {
  wordAttempts: WordAttempt[]
  correctCount: number
  wrongCount: number
  missedCount: number
  extraCount: number
  passed: boolean
}

/** 听写遮挡区：相对视频原始画面（videoWidth×videoHeight）的归一化坐标 0..1 */
export interface MaskRect {
  x: number
  y: number
  w: number
  h: number
}
