/**
 * U2 判定核心的类型：归一化规则开关 / 词级对齐 Op / 槽位与判定类型
 * （docs/design/mvp.md §5.1–§5.3）。句单 JSON 契约见 ./sentences.ts（U1 交付，勿动）。
 * 本层零 DOM、零 storage import、零副作用（§2.2 core 不变量）。
 */

/** 归一化管道的 token（N10 分词产物，§5.1） */
export type Token = string

/**
 * 归一化规则开关（§5.1，每条可开关，存 settings.normRules）。
 * N1（Unicode NFKC）与 N10（折叠空白并分词）常开，不设开关位。
 */
export interface NormRules {
  /** N2 弯引号/反引号 → 直引号（默认开） */
  n2: boolean
  /** N3 缩写展开·基本 don't = do not（默认关；分词前的字符串级替换，do not = 2 token；与 DEFAULT_NORM_RULES 对齐） */
  n3: boolean
  /** N4 缩写展开·口语 gonna = going to（默认关） */
  n4: boolean
  /** N5 填充词剔除 um/uh/er/ah/hmm（默认关） */
  n5: boolean
  /** N6 大小写 The = the（默认开） */
  n6: boolean
  /** N7 标点剥离，保留 ' 与 -（默认开） */
  n7: boolean
  /** N8 词内连字符删除 co-operate = cooperate（默认开） */
  n8: boolean
  /** N9 数字等价 2 = two（默认开；落在 tokenKey 层） */
  n9: boolean
}

/** 词级对齐四类 op（§5.2，与设计稿 diff 类 .w-ok/.w-bad/.w-miss/.w-extra 一一对应） */
export type AlignOp =
  | { kind: 'match'; answerIdx: number; inputIdx: number }
  | { kind: 'wrong'; answerIdx: number; inputIdx: number }
  | { kind: 'miss'; answerIdx: number }
  | { kind: 'extra'; inputIdx: number }

/** 逐词填空槽位（§5.3：槽位数 = 归一化后答案 token 数，槽宽 = 词长 D1，H1 免费） */
export interface Slot {
  /** 从 0 递增，与答案 token 顺序一致（槽位即索引，逐词模式不走 DP） */
  index: number
  /** 归一化后的答案 token（UI 展示口径，RK7：长度即 H1 免费） */
  answer: string
  /** tokenKey(answer)（含 N9 数字等价）；比对只用 key */
  key: string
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
  /** 该槽累计打错次数（当场改对也保留，只进错词统计，不影响 firstTryPass D2） */
  missCount: number
  hintUsed: boolean
  final: SlotFinal
}

/** 屏幕层交卷时每个槽位的当前状态（missCount/hintUsed 由屏幕层在会话内累积） */
export interface SlotEntry {
  /** null 或纯空白 = 未填（含 D4 跳过 → missed，跳过词按错计） */
  input: string | null
  missCount: number
  hintUsed: boolean
}

/** 交卷聚合选项（§5.3：严格度 95% 仅预留接口，MVP 不实现 UI） */
export interface AttemptOptions {
  /** 通过所需 correct 槽位占比，(0,1]；默认 1 = 全 correct 才通过 */
  passRatio?: number
}

/** 交卷聚合结果（D5 手动 / D6 自动共用同一口径） */
export interface AttemptJudge {
  wordAttempts: WordAttempt[]
  passed: boolean
  correctCount: number
  wrongCount: number
  missedCount: number
}

/** 单次 attempt 的结果摘要（D2 一次过口径 computeFirstTryPass 的输入） */
export interface AttemptOutcome {
  passed: boolean
  /** 本句最高提示档：H1 不计（0）；H2/H3 每次 +1 记最高；H4（看一眼）= 4 */
  hintLevel: number
  /** 该次 attempt 的 missCount 合计（当场改对不影响 firstTryPass，D2） */
  missCount: number
}

/** 听写遮挡区：相对视频原始画面（videoWidth×videoHeight）的归一化坐标 0..1 */
export interface MaskRect {
  x: number
  y: number
  w: number
  h: number
}
