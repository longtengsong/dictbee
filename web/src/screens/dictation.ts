/**
 * U8 · 听写页（#/dictation/:setId · S5 MVP 核心）。
 * 样式源 design/dictation/dictation.html（类名照抄 → styles/screens/dictation.css，
 * 上下纵向布局：视频区在上、逐词填空输入卡 + 拇指区在下）；模板纯函数在 ./dictation-view。
 * 编排层：状态对象 + 显式 render（§1.1）；槽位输入组件在 ./slots（纯模型可单测）。
 * 数据只经 storage/repo 公开 API；播放只经 media/player SegmentPlayer；不 import 其他 screen。
 *
 * 判定流：全部槽 resolved → D6 自动交卷（设置可关，仅全对时自动）或手动「交卷判定」；
 * 有未改错词 → 红色确认条（照设计稿）→ saveAttempt（词级粒度 + hintLevel + outcome）
 * → 跳 #/verdict/:setId/:attemptId。进入定位「首个非终态句」（FR-5.3）。
 *
 * B3 · 双模式分派（D9，口径按用户澄清修订）：settings.defaultMode（'cloze' | 'free-text'，
 * 默认整句）决定输入宿主（slots-host）里实例化 ClozeInput（既有逐词即时判分，零改动）还是
 * FreeTextSlotsInput（本文件内实现）：**槽位输入 + 整句一次性评分** ——
 *  ① 填空复用逐词槽位交互（空格显式交词前进/空词跳过、回车直接判分、退格回改；输入只镜像缓冲，
 *     绝不自动跳词），但不判对错、不锁槽、不变红绿（无 hintLevel 参与，H2/H3/看一眼入口隐藏 →
 *     hintsUsed 恒 0）；
 *  ② 全部槽填完自动检查，或随时点「检查」（data-act="check"）：各槽已填文本 join 后复用
 *     core/free-text.judgeFreeTextAttempt（DP 对齐答案）整句评分一次 + free-text-view 的
 *     alignOpsHtml 标色（错词显示正确拼写）；
 *  ③ 检查后「下一句」（data-act="next-seg"，或检查态下空格/回车）→ 既有 saveAttempt 落库（mode='free-text'、
 *     wordAttempts=检查结果契约、hintLevel=0 → statusAfterAttempt/firstTryPass 口径不变），
 *     前进下一句；末句（其后无非终态句）走既有 verdict 跳转（整课复盘口径不变）；
 *  ④「重写」（data-act="rewrite"，或检查态下退格）= 回到可编辑状态重填本句（定位首个未过槽，可只改错词）。
 *     当前键位随会话态显示在 .shortcut-bar（shortcutHintsHtml 四态文案；cloze 模式隐藏）。
 * 模式只经设置面板切换（SETTINGS_EVENT 即时重建，当前句 index 不丢）。B2 的 FreeTextInput
 * 单文本框组件本批不接入（文件保留；其口径 = 单输入框整句文本，与本批槽位口径不同）。
 */
import '../styles/screens/dictation.css'
import type { View } from '../router'
import { judgeFreeTextAttempt, type FreeTextJudge } from '../core/free-text'
import { buildSlots, judgeAttempt } from '../core/judge'
import { normalize, resolveRules, tokenize } from '../core/normalize'
import type { NormRules, Slot, SlotFinal } from '../core/types'
import { maskRectToPx, normalizeMaskRect, regionMaskActive } from '../core/mask-rect'
import { SegmentPlayer } from '../media/player'
import { mountMaskEditor, type MaskEditorHandle } from '../media/mask-editor'
import { getCourse, getSettings, nextSegment, saveAttempt, setMediaMaskRect, setSetting } from '../storage/repo'
import type { Course, SettingsRecord } from '../storage/repo'
import type { AttemptMode, SegmentRow } from '../storage/db'
import { ClozeInput, firstUnresolved, unresolvedCount, visitedUnresolved } from './slots'
import { alignOpsHtml, legendChipsHtml, statusChipHtml } from './free-text-view'
import { LOOP_GAPS, SETTINGS_EVENT } from './settings-view'
import { barQuery, setBarActHandler, setBarContent, setBarLead } from './app-bar'
import { barHtml, emptyHtml, esc, freeSlotsHtml, leadHtml, partTag, template } from './dictation-view'

const RATES = [1, 1.25, 1.5, 2, 0.5, 0.75] as const
const LOOPS = [1, 2, 3, 5, 0] as const // 0 = ∞

interface DictState {
  course: Course | null
  seg: SegmentRow | null
  settings: SettingsRecord | null
  loopDone: number
  rateIdx: number
  slowPrev: number | null
  playing: boolean
  err: string | null
  askConfirm: boolean
  startedAt: number
  submitted: boolean
  /** 交卷保存失败的人话错误（非 null = 显示错误条 + 「重试交卷」；成功/重试即清） */
  submitErr: string | null
}

const s: DictState = {
  course: null, seg: null, settings: null, loopDone: 0, rateIdx: 0,
  slowPrev: null, playing: false, err: null, askConfirm: false, startedAt: 0, submitted: false,
  submitErr: null,
}
let host: HTMLElement | null = null
let cloze: ClozeInput | null = null
/** B3 · 整句评分模式输入组件（槽位输入+整句检查；与 cloze 互斥占用同一 slots-host） */
let ftx: FreeTextSlotsInput | null = null
const player = new SegmentPlayer()
/** 挂载后的 <video>（player.attach 返回值；mock/测试环境可能为空） */
let videoEl: HTMLVideoElement | null = null
/** 区域遮挡编辑器句柄（同一时刻最多一个；save/clear/cancel 后置空） */
let maskEditor: MaskEditorHandle | null = null
/** 打开遮挡区编辑器前正在播放 → 关闭后恢复播放 */
let resumeAfterMaskEdit = false
/** 视频卡片尺寸观察器：横竖屏/键盘/折叠后重排区域矩形 */
let maskRO: ResizeObserver | null = null
/** 设置面板广播（SETTINGS_EVENT）的解绑器：卸载/重入时摘掉，不跨屏触发 */
let offSettings: (() => void) | null = null
/**
 * 本屏会话判死标记（U8 卸载竞态修复）：router 复用同一个 #view（replaceChildren 不摘根节点），
 * host.isConnected 在路由切换后仍为真 → 只靠 isConnected 守卫不够。once-hashchange 卸载链
 * destroy→halt→emit('state')→patchChrome 会打在被换掉的 DOM 上（$ref('prog') 为 null → TypeError）。
 * 卸载监听先置 dead 再 destroy，所有异步回写路径（patchChrome/doSubmit/挂载续延）对 dead 短路。
 */
let dead = false
/** 本挂载注册的 player 事件解绑器：卸载先解绑再 destroy，避免卸载竞态回调打在别的屏上 */
let offPlayer: Array<() => void> = []
/** 挂载代数：dictation→dictation 直跳时旧 once 监听不杀伤新挂载（新挂载自带卸载监听） */
let mountId = 0

const rate = (): number => RATES[s.rateIdx]
const total = (): number => s.course?.segments.length ?? 0
const done = (): number => s.course?.segments.filter((x) => x.status !== 'unstarted' && x.status !== 'attempting').length ?? 0
const firstTry = (): number => s.course?.segments.filter((x) => x.firstTryPass === true).length ?? 0
/**
 * B3 · 本屏生效模式（settings store 唯一事实源；未载入设置前按 cloze 兜底，不出 free-text 假分支）。
 * F11（记注释）：settings store 无 schema 迁移——老记录缺 defaultMode 键时 getSettings 以
 * DEFAULT_SETTINGS 合并补默认（storage/settings.ts 读侧口径），听写页不做迁移。
 */
const mode = (): AttemptMode => (s.settings?.defaultMode === 'free-text' ? 'free-text' : 'cloze')
const unresolved = (): number => (cloze && s.settings ? unresolvedCount(cloze.state, s.settings.normRules) : 0)
const visitedUn = (): number => (cloze ? visitedUnresolved(cloze.state) : 0)
const allFilled = (): boolean => cloze !== null && cloze.state.cur < 0

/** data-ref 双落点：屏内件在 host，顶栏件（prog/chip-stat/badge/unfold-btn）在壳 app-bar 槽位 */
const $ref = <T extends HTMLElement>(name: string): T => barQuery(name, host) as T

// ---------- B3 · 整句评分模式（free-text = 槽位输入 + 整句一次性评分） ----------
// 口径（用户澄清）：保留逐词填空的槽位交互（空格显式交词前进/空词跳过、回车直接判分、退格回改；
// 输入过程只镜像缓冲、绝不自动跳词），但填空过程不判对错、不锁槽、不变红绿；空格 = 交当前词
// 前进（末词/剩余槽全跳过 → 自动整句检查），回车 = 直接「检查」（judgeFreeTextAttempt DP 对齐
// + alignOpsHtml 标色）；检查后空格/回车 = 下一句、退格 = 重写。
// cloze 逐词即时判分流程不受影响。

/** 整句评分模式的槽位会话态（load 重置；检查锁定；重写解锁回改，texts 保留可只改错词） */
export interface FreeSlotsState {
  answerText: string
  slots: Slot[]
  /** 各槽已提交词（原文去首尾空白；'' = 未填） */
  texts: string[]
  /** 该槽已被光标越过且留空（D4 跳过语义；检查时随 DP 记 missed） */
  skipped: boolean[]
  /** 当前槽；全部填完 = -1 */
  cur: number
  /** 当前槽输入缓冲（镜像 inputEl.value） */
  typing: string
  checked: boolean
  result: FreeTextJudge | null
}

const emptyFreeSlots = (): FreeSlotsState => ({
  answerText: '', slots: [], texts: [], skipped: [], cur: -1, typing: '', checked: false, result: null,
})

/** 建整句槽位会话（槽位 = 归一化答案 token，RK7，复用 core/judge.buildSlots） */
export function newFreeSlotsSession(answerText: string, rules?: Partial<NormRules>): FreeSlotsState {
  const slots = buildSlots(answerText, rules)
  return {
    answerText,
    slots,
    texts: slots.map(() => ''),
    skipped: slots.map(() => false),
    cur: slots.length > 0 ? 0 : -1,
    typing: '',
    checked: false,
    result: null,
  }
}

/**
 * 交当前槽（free-text 口径）：raw 空 = 直接跳过（槽留空前进）；有词 → 只记原文前进，不判分不锁槽。
 * 组件 submit 用它处理空缓冲；check 用它提交半截缓冲（显式交词的跨槽写入在组件内完成）。
 */
export function commitFreeSlot(s: FreeSlotsState, raw: string): 'ok' {
  if (s.checked || s.cur < 0) return 'ok'
  const i = s.cur
  const token = raw.trim()
  if (token === '') {
    s.skipped[i] = true
  } else {
    s.texts[i] = token
    s.skipped[i] = false
  }
  s.cur = s.texts.findIndex((t, j) => t === '' && !s.skipped[j]) // 首个未填且未跳过（cloze advance 同款）
  s.typing = ''
  return 'ok'
}

/**
 * F4 · 显式交词跨槽判据（空格/回车/compositionend 提交时调用；input 不再自动前进）。
 * 与判定同管道，全规则归一化；cloze 的 reachedSlotWidth 强制 N3/N4/N5 关是为逐词槽模式定的
 * RK7 口径，整句模式判定走全规则管道，判据分裂会把缩写提前切槽判错漏：
 *  A. buffer 归一化 tokens 与 slots[cur..] 答案前缀逐槽吻合 → 返回吻合槽数（缩写可一次跨槽，
 *     如 N3 开启输入 don't → [do, not] 吻合两槽）；
 *  B. 无前缀吻合但同管道归一化长度 ≥ 当前槽宽 → 返回 1（错词也前进，不阻断，cloze 槽宽口径
 *     的同管道近似）。
 * 返回 0（短词/错词）时由 submit 强制按 1 槽提交，判分交给检查阶段。
 */
export function freeAutoAdvanceCount(s: FreeSlotsState, rules?: Partial<NormRules>): number {
  if (s.checked || s.cur < 0 || s.typing.trim() === '') return 0
  const r = resolveRules(rules)
  const tokens = tokenize(normalize(s.typing, r))
  if (tokens.length === 0) return 0
  let n = 0
  while (n < tokens.length && s.cur + n < s.slots.length && tokens[n] === s.slots[s.cur + n].answer) n++
  if (n > 0) return n
  return normalize(s.typing, r).trim().length >= s.slots[s.cur].width ? 1 : 0
}

/** 退格空缓冲回上一槽（D3 free-text 口径）：该槽已填词退回输入缓冲可改；第 0 槽不可退 */
export function retreatFreeSlot(s: FreeSlotsState): boolean {
  if (s.checked || s.cur === 0 || s.slots.length === 0) return false
  const i = s.cur === -1 ? s.slots.length - 1 : s.cur - 1
  if (i < 0) return false
  s.cur = i
  s.skipped[i] = false
  s.typing = s.texts[i]
  s.texts[i] = ''
  return true
}

/** 点槽回改（检查前）：定位该槽并把已填词退回输入缓冲（含当前槽本身 → 相当于重打） */
export function gotoFreeSlot(s: FreeSlotsState, index: number): boolean {
  if (s.checked || index < 0 || index >= s.slots.length) return false
  s.cur = index
  s.skipped[index] = false
  s.typing = s.texts[index]
  s.texts[index] = ''
  return true
}

/** 「检查」可用判据（纯函数）：至少有一个已提交词或当前缓冲非空白 */
export const freeSlotsHasContent = (s: FreeSlotsState): boolean =>
  s.texts.some((t) => t !== '') || s.typing.trim() !== ''

/**
 * 整句一次性评分（检查）：各槽已填文本 join（空槽/跳过槽不进输入 → DP 记 missed）
 * → core judgeFreeTextAttempt（输入与答案同一归一化管道后对齐，wordAttempts 契约直接落库）。
 */
export function judgeFreeSlots(s: FreeSlotsState, rules?: Partial<NormRules>): FreeTextJudge {
  return judgeFreeTextAttempt(s.texts.filter((t) => t !== '').join(' '), s.answerText, rules)
}

/** 检查结果的逐槽终态（wordAttempts.slotIndex = 答案 token 序 = 槽序；越界/缺失 = null 不标色） */
export function freeSlotFinals(result: FreeTextJudge, slotCount: number): Array<SlotFinal | null> {
  const out: Array<SlotFinal | null> = Array.from({ length: slotCount }, () => null)
  for (const w of result.wordAttempts) {
    if (w.slotIndex >= 0 && w.slotIndex < slotCount) out[w.slotIndex] = w.final
  }
  return out
}

/** 重写回改定位：首个未过槽（wrong/missed）；全对或无结果 → 第 0 槽（可整体重填） */
export function firstFreeUnresolved(s: FreeSlotsState): number {
  if (s.slots.length === 0) return -1
  const bad = s.result?.wordAttempts.find((w) => w.final !== 'correct')
  return bad ? bad.slotIndex : 0
}

export interface FreeSlotsCallbacks {
  /** 交词/回改/检查等任何会话变化 → 屏层重绘 chrome（进度/按钮显隐） */
  onChange(): void
  /** 检查完成 → 屏层亮「下一句」（落库载荷 = result，B3 doNext 直接取用） */
  onChecked(result: FreeTextJudge): void
  /**
   * 检查完成后空格/回车 → 屏层前进下一句（mountInput 接 doNext：其 submitted 守卫防连按重复落库）。
   * 可选只为类型兼容既有直接构造组件的宿主/测试（不接 = 检查态空格/回车 no-op）；屏层必接。
   */
  onNext?(): void
}

/** 输入框 aria-label 文案（随键位同步：初始/重写后 vs 检查后） */
const FTX_ARIA_EDITING = '逐词填空（整句评分）：空格下一词，回车判分，退格回上一词'
const FTX_ARIA_CHECKED = '已检查 · 空格/回车下一句，退格重写'

/**
 * 快捷键提示条 HTML（纯函数，按会话态四态换文案；patchChrome 仅在 innerHTML 变化时写入）：
 * - 已检查：空格/回车 → 下一句，⌫ → 重写；
 * - 填空中且当前槽之后没有其它未填未跳过的槽（这次空格会触发整句判分）：空格/回车 → 判分，⌫ → 回上一词；
 * - 填空中且后面还有槽：空格 → 下一词，回车 → 判分，⌫ → 回上一词；
 * - 全跳过锁输入（cur<0 未检查）：仅 ⌫ → 回上一词。
 * 每组 `<span class="sc-item">` 包裹（键帽 + 动作名排版见 dictation.css .shortcut-bar）。
 */
export function shortcutHintsHtml(s: FreeSlotsState): string {
  const item = (...inner: string[]): string => `<span class="sc-item">${inner.join('')}</span>`
  const kbd = (k: string): string => `<kbd>${k}</kbd>`
  const act = (label: string): string => `<b>${label}</b>`
  if (s.checked) return item(kbd('空格'), kbd('回车'), act('下一句')) + item(kbd('⌫'), act('重写'))
  if (s.cur < 0) return item(kbd('⌫'), act('回上一词'))
  const lastOpen = !s.slots.some((_, j) => j > s.cur && s.texts[j] === '' && !s.skipped[j])
  return lastOpen
    ? item(kbd('空格'), kbd('回车'), act('判分')) + item(kbd('⌫'), act('回上一词'))
    : item(kbd('空格'), act('下一词')) + item(kbd('回车'), act('判分')) + item(kbd('⌫'), act('回上一词'))
}

/**
 * 整句评分模式的槽位输入壳：DOM 结构与键位照 ClozeInput（隐藏输入框 + 槽区自绘，监听全挂
 * 自持节点，宿主覆盖即消亡），判分时机不同 —— 交词只前进（freeAutoAdvanceCount 仅用于显式
 * 交词的跨槽判据），检查才整句评分；检查后键位切换为 空格/回车=下一句、退格=重写。
 * composition 门禁照 ClozeInput :231-235 / RK17。
 */
export class FreeTextSlotsInput {
  private s: FreeSlotsState = emptyFreeSlots()
  private rules: NormRules
  private cb: FreeSlotsCallbacks
  private composing = false
  /**
   * 刚交词短窗口起点（performance.now()）：iOS Safari keydown preventDefault 偶发失效时，
   * 同一个空格会双发——keydown 已交词/跳过，随后空格字符落框产生一个 input 事件。
   * 交词后极短时间内到达的纯空白 input 视作同一次按键的「落框回声」吞掉
   * （F1 移植 cloze SPACE_ECHO 同口径；完整「截空白交词/跳过」兜底通道② = F7，范围外未移植，
   * 落框空白只清除不产生语义，用户重按空格走 keydown 主通道）。
   */
  private lastSubmitAt = Number.NEGATIVE_INFINITY
  /** 回声窗口宽度：同一次按键的 keydown→input 间隔是毫秒级，远小于人手连续两次按键 */
  private static readonly SPACE_ECHO_MS = 300
  private host: HTMLElement
  private inputEl: HTMLInputElement
  private slotsEl: HTMLElement
  private diffEl: HTMLElement

  private readonly onKey = (ev: KeyboardEvent): void => {
    if (this.composing || ev.isComposing) return
    const space = ev.key === ' ' || ev.code === 'Space' || ev.keyCode === 32 || ev.key === 'Spacebar'
    const enter = ev.key === 'Enter'
    if (this.s.checked) {
      // 判分完成：输入已 readOnly，键位只做导航 —— 空格/回车 = 下一句（屏层 doNext），退格 = 重写；其它键忽略
      if (space || enter) {
        ev.preventDefault()
        this.cb.onNext?.()
      } else if (ev.key === 'Backspace') {
        ev.preventDefault()
        this.rewrite()
      }
      return
    }
    if (space) {
      ev.preventDefault() // 交当前词 / 空词跳过并前进（只前进不判分）；末词或剩余槽全跳过 → cur<0 自动整句检查
      this.submit()
    } else if (enter) {
      ev.preventDefault() // 直接判分：半截缓冲一并提交；无任何内容时 check 早退（no-op）
      this.check()
    } else if (ev.key === 'Backspace' && this.inputEl.value === '') {
      ev.preventDefault()
      if (retreatFreeSlot(this.s)) {
        this.inputEl.readOnly = false // F5：退回可填态即解锁（readOnly 只在全填/全跳过态维持）
        this.afterChange()
      }
    }
  }
  private readonly onInput = (): void => {
    if (this.composing) {
      this.s.typing = this.inputEl.value
      this.render()
      return
    }
    const v = this.inputEl.value
    if (/\s/.test(v)) {
      const w = v.trim() // 只截首尾空白，保留词间空格（显式交词残段需要）
      if (w === '' && performance.now() - this.lastSubmitAt < FreeTextSlotsInput.SPACE_ECHO_MS) {
        // F1：刚交词（keydown 主通道已处理）的落框空格回声 → 整体吞掉（cloze SPACE_ECHO 同口径）
        this.inputEl.value = ''
        this.s.typing = ''
        this.render()
        return
      }
      // F7（范围外，记注释）：cloze 的「截空白交词/跳过」完整兜底通道②未移植——落框空白只截除
      // 不产生语义，词段/词间空格留在缓冲，用户重按空格走 keydown 主通道交词/跳过
      this.inputEl.value = w
      this.s.typing = w
      this.render()
      return
    }
    if (this.s.cur < 0) {
      // 无活动槽（已填满/全跳过未检查）：兜底忽略一切输入（cloze onInput 同口径，防静默堆积）
      this.inputEl.value = ''
      this.s.typing = ''
      return
    }
    this.s.typing = v
    this.render() // 输入只镜像缓冲，不自动交词/跳词（交词只走显式空格/回车/compositionend）
  }
  private readonly onCompositionStart = (): void => {
    this.composing = true
  }
  private readonly onCompositionEnd = (): void => {
    this.composing = false
    this.s.typing = this.inputEl.value
    this.submit() // 门禁：复合结束才交词（RK17）
  }
  private readonly onClick = (ev: MouseEvent): void => {
    const el = (ev.target as HTMLElement | null)?.closest?.('[data-rew]') as HTMLElement | null
    if (!el) return
    if (gotoFreeSlot(this.s, Number(el.getAttribute('data-rew')))) {
      this.inputEl.readOnly = false // F5：回改即解锁（同退格口径）
      this.afterChange()
    }
  }
  private readonly onPointerDown = (ev: PointerEvent): void => {
    const t = ev.target as HTMLElement | null
    if (t?.closest?.('[data-nofocus]')) ev.preventDefault() // 点检查/重写/下一句不抢输入焦点（软键盘不掉）
  }

  constructor(host: HTMLElement, rules: NormRules, cb: FreeSlotsCallbacks) {
    this.host = host
    this.rules = rules
    this.cb = cb
    host.innerHTML = `
      <input class="slot-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="${FTX_ARIA_EDITING}">
      <div data-ref="slots"></div>
      <div class="ftx-diff" data-ref="ftx-diff" aria-live="polite"></div>`
    this.inputEl = host.querySelector('.slot-input') as HTMLInputElement
    this.slotsEl = host.querySelector('[data-ref="slots"]') as HTMLElement
    this.diffEl = host.querySelector('[data-ref="ftx-diff"]') as HTMLElement
    this.inputEl.addEventListener('keydown', this.onKey)
    this.inputEl.addEventListener('input', this.onInput)
    this.inputEl.addEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.addEventListener('compositionend', this.onCompositionEnd)
    host.addEventListener('click', this.onClick)
    host.addEventListener('pointerdown', this.onPointerDown)
    this.render()
  }

  /** 会话态（活引用，同 ClozeInput 口径：读后立即生效，勿缓存） */
  get state(): FreeSlotsState {
    return this.s
  }

  /** 载入新句：清会话（旧句检查结果作废，不回传 onChecked）、聚焦 */
  load(answerText: string): void {
    this.s = newFreeSlotsSession(answerText, this.rules)
    this.composing = false
    this.inputEl.value = ''
    this.inputEl.readOnly = false
    this.render()
    this.focus()
  }

  focus(): void {
    this.inputEl.focus({ preventScroll: true })
  }

  /** 显式交词（缓冲前 n 槽入槽，余段留缓冲；只前进不判分）；全部槽填完 → 整句自动检查（验收②） */
  private submit(): void {
    if (this.s.checked) return
    this.lastSubmitAt = performance.now() // 交词/跳过都算回声窗口起点（cloze submit 同口径）
    if (this.s.typing.trim() === '') {
      commitFreeSlot(this.s, '') // D4：空缓冲 = 明确跳过当前槽
    } else {
      let n = freeAutoAdvanceCount(this.s, this.rules)
      if (n === 0) n = 1 // 短词/错词也交 1 槽前进，交给检查阶段判分
      const tokens = tokenize(normalize(this.s.typing, resolveRules(this.rules)))
      if (tokens.length === 0) tokens.push(this.s.typing.trim()) // 归一化后无 token（如纯标点）按原文记 1 槽，保证前进
      for (let k = 0; k < n; k++) {
        this.s.texts[this.s.cur + k] = tokens[k]
        this.s.skipped[this.s.cur + k] = false
      }
      this.s.typing = tokens.length > n ? tokens.slice(n).join(' ') : ''
      this.s.cur = this.s.texts.findIndex((t, j) => t === '' && !this.s.skipped[j])
    }
    this.inputEl.value = this.s.typing
    if (this.s.cur < 0) {
      this.check() // 全部槽填完 → 整句自动检查
      if (!this.s.checked) {
        // F5：全跳过（无可填内容，check 无内容早退）→ 锁输入防静默堆积；
        // readOnly 保焦点保退格回改（cloze syncInput 同款）
        this.inputEl.readOnly = true
        this.render()
        this.cb.onChange()
      }
      return
    }
    this.afterChange()
  }

  /** 检查（全部槽填完自动检查 /「检查」按钮共用）：半截缓冲一并计分 → 整句评分一次 → 锁定 + 标色回显 */
  check(): void {
    if (this.composing) return // F8：复合期间点「检查」不触发（composition 门禁，RK17 同 cloze）
    if (this.s.checked || !freeSlotsHasContent(this.s)) return
    if (this.s.typing.trim() !== '') commitFreeSlot(this.s, this.s.typing)
    const result = judgeFreeSlots(this.s, this.rules)
    this.s.result = result
    this.s.checked = true
    this.s.cur = -1
    this.s.typing = ''
    this.inputEl.value = ''
    this.inputEl.readOnly = true // 锁定：readOnly 保焦点保复制（同 ClozeInput syncInput 口径）
    this.inputEl.setAttribute('aria-label', FTX_ARIA_CHECKED)
    this.render()
    this.cb.onChange()
    this.cb.onChecked(result)
  }

  /**
   * 重写 = 回到可编辑状态重填本句（texts 保留，定位首个未过槽，可只改错词后再检查）。
   * F12（已声明口径，记注释）：重写不清外部 attempts、不回滚已落库记录；多次「检查 → 重写 →
   * 再检查」只读 state.result 最新值，「下一句」落最后一次检查结果（Attempt 不可变 = 新 seq）。
   */
  rewrite(): void {
    if (!this.s.checked) return
    const target = firstFreeUnresolved(this.s)
    this.s.checked = false
    this.s.result = null
    if (target >= 0) gotoFreeSlot(this.s, target)
    this.inputEl.value = this.s.typing
    this.inputEl.readOnly = false
    this.inputEl.setAttribute('aria-label', FTX_ARIA_EDITING)
    this.render()
    this.focus()
    this.cb.onChange()
  }

  /** 重绘脚手架（槽区 + 检查后 diff 标色回显）；不打断输入框自身 */
  render(): void {
    this.slotsEl.innerHTML = freeSlotsHtml({
      slots: this.s.slots,
      texts: this.s.texts,
      skipped: this.s.skipped,
      cur: this.s.cur,
      typing: this.s.typing,
      finals: this.s.checked && this.s.result ? freeSlotFinals(this.s.result, this.s.slots.length) : null,
    })
    this.diffEl.innerHTML =
      this.s.checked && this.s.result
        ? `<div class="diff-line" role="list" aria-label="逐词标色回顾">${alignOpsHtml(this.s.result.ops, {
            answer: this.s.result.answerTokens,
            input: this.s.result.inputTokens,
          })}</div><div class="slots-legend">${legendChipsHtml(this.s.result)}</div>`
        : ''
  }

  /** 卸载：解绑本组件挂的全部监听并清空宿主（模式重建/路由卸载用） */
  destroy(): void {
    this.inputEl.removeEventListener('keydown', this.onKey)
    this.inputEl.removeEventListener('input', this.onInput)
    this.inputEl.removeEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.removeEventListener('compositionend', this.onCompositionEnd)
    this.host.removeEventListener('click', this.onClick)
    this.host.removeEventListener('pointerdown', this.onPointerDown)
    this.host.innerHTML = ''
  }

  private afterChange(): void {
    this.render()
    this.cb.onChange()
    this.focus()
  }
}

// ---------- 渲染（chrome 局部补丁；槽区由 ClozeInput/FreeTextInput 自绘） ----------

/**
 * B3 · 按当前模式实例化输入组件到 slots-host（互斥占用，旧的先拆）：
 * - free-text → FreeTextSlotsInput（有 destroy：先拆，摘掉它挂在宿主上的 click/pointerdown 委托）；
 * - cloze → ClozeInput（照 onSettings 既有重建先例 :379-383 直接覆盖宿主；其监听全在
 *   自持 inputEl 上，宿主 innerHTML 覆盖即随节点消亡，无残留）。
 * 挂载与模式切换（SETTINGS_EVENT）共用；切换后由调用方 load 当前句文本（句 index 不变）。
 */
function mountInput(rules: NormRules): void {
  if (ftx) {
    ftx.destroy()
    ftx = null
  }
  if (mode() === 'free-text') {
    cloze = null
    ftx = new FreeTextSlotsInput($ref<HTMLElement>('slots-host'), rules, {
      onChange: onFreeChange,
      onChecked: onFreeChecked,
      onNext: () => void doNext(), // 检查态空格/回车 = 下一句（doNext 自带 submitted 守卫，连按不重复落库）
    })
  } else {
    ftx = null
    cloze = new ClozeInput($ref<HTMLElement>('slots-host'), rules, {
      onChange: onClozeChange,
      onComplete,
    })
  }
}

function renderLoopSeg(): void {
  const times = s.settings!.loopTimes
  $ref<HTMLDivElement>('loop-seg').innerHTML = LOOPS.map((n) =>
    `<button type="button" data-loop="${n}" class="${times === n ? 'on' : ''}" data-nofocus>${n === 0 ? '∞' : n}</button>`).join('')
}

/**
 * 间停档位（遮罩面板第二排）：档位复用 settings-view 的 LOOP_GAPS（勿复制字面量），
 * DOM 模式照 renderLoopSeg（data-gap + class on），on 态读 s.settings.loopGapMs ——
 * 设置面板（SETTINGS_EVENT）与本排按钮双向同步，选中态以 settings store 为唯一事实源。
 */
function renderGapSeg(): void {
  const gap = s.settings!.loopGapMs
  $ref<HTMLDivElement>('gap-seg').innerHTML = LOOP_GAPS.map((n) =>
    `<button type="button" data-gap="${n}" class="${gap === n ? 'on' : ''}" data-nofocus>${n}</button>`).join('')
}

/**
 * 区域遮挡落位：有归一化 maskRect 且视频画面尺寸已知时，按 object-fit:contain 映射成
 * 卡片内 px 矩形；否则回退全屏遮罩（老课程 / 音频 / 元数据未就绪 → 零行为变化）。
 * `.session` 的 has-region 只用 add/remove（测试桩 classList 无 toggle）。
 */
function applyRegionMask(): void {
  if (dead || !host?.isConnected || !s.course) return
  const region = $ref<HTMLElement>('mask-region')
  const session = host.querySelector<HTMLElement>('.session')
  if (!region || !session) return
  const rect = normalizeMaskRect(s.course.media.maskRect)
  const active = regionMaskActive(rect, videoEl?.videoWidth ?? 0)
  if (active) session.classList.add('has-region')
  else session.classList.remove('has-region') // 测试桩 classList 无 toggle，只用 add/remove
  if (!active || !rect || !videoEl) { region.style.display = 'none'; return }
  const vr = videoEl.getBoundingClientRect()
  if (vr.width <= 0 || vr.height <= 0) { region.style.display = 'none'; return }
  const px = maskRectToPx(rect, { width: vr.width, height: vr.height }, { width: videoEl.videoWidth, height: videoEl.videoHeight })
  region.style.display = 'block'
  region.style.left = `${px.left}px`
  region.style.top = `${px.top}px`
  region.style.width = `${px.width}px`
  region.style.height = `${px.height}px`
}

function destroyMaskEditor(): void { maskEditor?.destroy(); maskEditor = null }

function refocusInput(): void { if (mode() === 'free-text') ftx?.focus(); else cloze?.focus() }

/** 「遮挡区」入口：暂停 → 挂编辑器；保存/清除在手势内先恢复播放再落库重排，取消只恢复播放 */
function openMaskEditor(): void {
  if (maskEditor || !videoEl || !s.course) return
  resumeAfterMaskEdit = player.playing
  if (resumeAfterMaskEdit) player.pause()
  ;(document.activeElement as HTMLElement | null)?.blur?.() // 收起 iPad 软键盘
  maskEditor = mountMaskEditor({
    video: videoEl,
    host: $ref<HTMLElement>('card')!,
    initial: normalizeMaskRect(s.course.media.maskRect),
    onSave: async (rect) => {
      if (!s.course) return
      const resume = resumeAfterMaskEdit
      resumeAfterMaskEdit = false
      if (resume) player.play() // 手势内同步恢复；落库失败也不影响用户已表达的播放意图
      await setMediaMaskRect(s.course.media.id, rect)
      if (dead || !s.course) return
      s.course.media.maskRect = rect
      destroyMaskEditor()
      applyRegionMask()
      patchChrome()
      refocusInput()
    },
    onClear: async () => {
      if (!s.course) return
      const resume = resumeAfterMaskEdit
      resumeAfterMaskEdit = false
      if (resume) player.play()
      await setMediaMaskRect(s.course.media.id, null)
      if (dead || !s.course) return
      s.course.media.maskRect = undefined
      destroyMaskEditor()
      applyRegionMask()
      patchChrome()
      refocusInput()
    },
    onCancel: () => {
      destroyMaskEditor()
      refocusInput()
      if (resumeAfterMaskEdit) { resumeAfterMaskEdit = false; player.play() }
    },
  })
}

/** 卸载/重入清理：摘编辑器、观察器与 video 级监听（幂等） */
function cleanupMask(): void {
  destroyMaskEditor()
  maskRO?.disconnect(); maskRO = null
  if (videoEl) {
    videoEl.removeEventListener('loadedmetadata', onVideoMeta)
    videoEl.removeEventListener('resize', applyRegionMask)
  }
  videoEl = null
}

const onVideoMeta = (): void => { applyRegionMask(); patchChrome() }

function patchChrome(): void {
  if (dead || !host?.isConnected || !s.course || !s.seg || !s.settings) return
  const ft = mode() === 'free-text'
  if (ft ? !ftx : !cloze) return // 当前模式的输入组件未挂载（挂载前夜）：无 chrome 可补
  const prog = $ref<HTMLElement>('prog') // 顶栏件在壳 app-bar 槽位（barQuery 双落点），不在 host 里
  if (!prog) return // 兜底守卫：#view 常驻导致 isConnected 恒真，本屏模板可能已被路由替换
  const times = s.settings.loopTimes
  const dur = (s.seg.endMs - s.seg.startMs) / 1000
  prog.style.width = `${Math.round((done() / Math.max(1, total())) * 100)}%`
  $ref<HTMLElement>('chip-stat').textContent = `句 ${done()}/${total()} · 一次过 ${firstTry()}`
  $ref<HTMLElement>('chip-loop').innerHTML = `<svg><use href="/icons.svg#i-loop"/></svg>循环 ${s.loopDone + 1}/${times === 0 ? '∞' : Math.max(1, Math.min(s.loopDone + 1, times))} · ${dur.toFixed(1)}s`
  // 间停文案纳入局部补丁（原为模板静态文案）：设置面板改 loopGapMs 经 onSettings → renderAll 到这里即时刷新
  $ref<HTMLElement>('gap-label').textContent = `循环间停 ${s.settings.loopGapMs}ms`
  $ref<HTMLElement>('badge').hidden = s.course.set?.confirmed !== false
  const hint = $ref<HTMLElement>('hint-chip')
  const fix = $ref<HTMLButtonElement>('fix-btn')
  const legend = $ref<HTMLElement>('cloze-legend')
  const bar = $ref<HTMLElement>('confirm-bar')
  const nextBtn = $ref<HTMLButtonElement>('next-btn')
  const shortcutBar = $ref<HTMLElement>('shortcut-bar')
  const tbtn = (act: string): HTMLButtonElement | null =>
    host!.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)
  if (ft) {
    // B3 · 整句模式（槽位输入+整句评分）：cloze 专属控件全隐藏（交卷/确认条/回头改错/
    // 提示链 H2-H3-看一眼 + 逐词图例）——hintsUsed 恒 0，不破坏成绩字段口径；
    // 「检查」填空中可用，「重写」「下一句」仅检查后出现
    hint.hidden = true
    fix.hidden = true
    legend.style.display = 'none'
    bar.style.display = 'none'
    for (const b of [tbtn('submit'), tbtn('h2'), tbtn('h3'), tbtn('peek')]) if (b) b.hidden = true
    const st = ftx!.state
    // 快捷键提示条：按会话态换文案；仅 innerHTML 变化才写 DOM（播放器 state 事件高频重绘，
    // 原样重写会触发 aria-live 重复播报）
    const hintsHtml = shortcutHintsHtml(st)
    if (shortcutBar.innerHTML !== hintsHtml) shortcutBar.innerHTML = hintsHtml
    shortcutBar.hidden = false
    const checkBtn = $ref<HTMLButtonElement>('check-btn')
    checkBtn.hidden = false
    checkBtn.disabled = st.checked || !freeSlotsHasContent(st)
    $ref<HTMLButtonElement>('rewrite-btn').hidden = !st.checked
    nextBtn.hidden = !st.checked
    const filledCount = st.texts.filter((t) => t !== '').length
    $ref<HTMLElement>('status-chip').textContent = st.checked
      ? statusChipHtml(true, st.result)
      : `已填 ${filledCount}/${st.slots.length} 词 · 空格跳词 · 填完自动检查`
  } else {
    nextBtn.hidden = true
    shortcutBar.hidden = true // cloze 逐词模式键位不变，提示条不展示
    $ref<HTMLButtonElement>('check-btn').hidden = true
    $ref<HTMLButtonElement>('rewrite-btn').hidden = true
    for (const b of [tbtn('submit'), tbtn('h2'), tbtn('h3'), tbtn('peek')]) if (b) b.hidden = false
    legend.style.display = ''
    const p = cloze!.progress()
    const un = unresolved()
    const visited = visitedUn()
    const filled = allFilled()
    hint.hidden = cloze!.hintLevel === 0
    if (cloze!.hintLevel > 0) hint.textContent = `H${cloze!.hintLevel} 已用 ${cloze!.state.hintUses} 次 · 提示后过`
    fix.hidden = visited === 0
    fix.innerHTML = `<svg style="width:15px;height:15px"><use href="/icons.svg#i-x"/></svg>回头改错（${visited}）`
    $ref<HTMLElement>('status-chip').textContent =
      filled ? `已提交 ${p.submitted}/${cloze!.state.slots.length} · 跳过 ${p.skipped} · 未改对 ${un}` : `已提交 ${p.submitted}/${cloze!.state.slots.length} · 跳过 ${p.skipped} · 当前第 ${p.wordNo} 词`
    const small = $ref<HTMLElement>('submit-small')
    small.textContent = !filled
      ? `填满 ${cloze!.state.slots.length} 词 · 空格/回车交词`
      : un > 0
        ? `仍有 ${un} 词未改对 · 交卷需确认`
        : s.settings.autoSubmit
          ? '全对 · 自动交卷'
          : '全对 · 交卷判定'
    const es = cloze!.state.entries
    const wrongWords = es.filter((e) => e.bad !== '').map((e) => e.bad)
    const missed = es.filter((e) => e.input === null).length
    const showBar = un > 0 && (filled || s.askConfirm)
    bar.style.display = showBar ? 'flex' : 'none'
    if (showBar) {
      const parts = [...wrongWords.slice(0, 3), missed > 0 ? `${missed} 个未填词` : ''].filter((w) => w !== '')
      $ref<HTMLElement>('confirm-text').textContent = `交卷确认：${parts.join('、')}${wrongWords.length > 3 ? ' 等' : ''} 未改对，将按错计入判定`
    }
  }
  $ref<HTMLElement>('rate-label').textContent = `变速 ${rate().toFixed(1)}x`
  $ref<HTMLElement>('mask-title').textContent = s.err ? '播放被拦 · 点按画面开始' : s.playing ? '画面已遮罩 · 只出声' : '已暂停 · 点按继续听'
  const statusEl = $ref<HTMLElement>('player-status')
  const statusText = s.err ? '播放被拦 · 点按画面开始' : s.playing ? '播放中' : '已暂停'
  if (statusEl && statusEl.textContent !== statusText) statusEl.textContent = statusText
  const maskBtn = $ref<HTMLButtonElement>('mask-edit-btn')
  if (maskBtn) maskBtn.hidden = s.course.media.kind !== 'video' || !videoEl || videoEl.videoWidth <= 0
  const ppUse = $ref<HTMLElement>('pp-use') as unknown as SVGUseElement | null
  if (ppUse) ppUse.setAttribute('href', s.playing ? '/icons.svg#i-pause' : '/icons.svg#i-play')
  $ref<HTMLElement>('chip-seg').textContent = `第 ${s.seg.index + 1} 句${partTag(s.seg)} · 听写中`
  $ref<HTMLElement>('unfold-btn').hidden = !host!.querySelector('.session')!.classList.contains('folded')
}

function renderAll(): void {
  renderLoopSeg()
  renderGapSeg()
  patchChrome()
}

// ---------- 交卷（D5/D6）→ #/verdict/:setId/:attemptId ----------

/**
 * 交卷失败提示条（实现补充：模板不动，动态注入 .input-card，复用 .confirm-bar 样式）。
 * saveAttempt 失败（IDB 被杀/配额满/隐私模式）不能静默：本句记录没落库，必须回滚
 * submitted 让「交卷判定」可重按，并给人话错误 + 「重试交卷」。
 */
function hideSubmitError(): void {
  s.submitErr = null
  const bar = host?.querySelector<HTMLElement>('[data-ref="submit-err-bar"]')
  if (bar) bar.style.display = 'none'
}

function showSubmitError(msg: string): void {
  if (dead || !host?.isConnected) return
  let bar = host.querySelector<HTMLElement>('[data-ref="submit-err-bar"]')
  if (!bar) {
    const anchor = host.querySelector('[data-ref="confirm-bar"]')
    if (!anchor) return // 模板已被路由换掉：不写别人的屏
    bar = document.createElement('div')
    bar.className = 'confirm-bar'
    bar.setAttribute('data-ref', 'submit-err-bar')
    bar.setAttribute('role', 'alert')
    bar.innerHTML =
      '<svg style="width:16px;height:16px;flex:none"><use href="/icons.svg#i-x"/></svg>' +
      '<span data-ref="submit-err-text"></span>' +
      '<button class="btn btn-sm btn-danger-soft" type="button" data-act="retry-submit" data-nofocus>重试交卷</button>' +
      '<button class="btn btn-sm btn-ghost" type="button" data-act="dismiss-submit-err" data-nofocus>先不交</button>'
    anchor.after(bar)
  }
  const text = bar.querySelector<HTMLElement>('[data-ref="submit-err-text"]')
  if (text) text.textContent = msg
  bar.style.display = 'flex'
}

async function doSubmit(hintLevelOverride?: number): Promise<void> {
  if (dead || !host?.isConnected || !cloze || !s.course?.set || !s.seg || !s.settings || s.submitted) return
  s.submitted = true
  hideSubmitError()
  const st = cloze.state
  const j = judgeAttempt(st.slots, st.entries, undefined, s.settings.normRules)
  const hintLevel = hintLevelOverride ?? cloze.hintLevel
  player.pause()
  try {
    const row = await saveAttempt({
      segmentId: s.seg.id,
      mode: 'cloze',
      wordAttempts: j.wordAttempts,
      passed: j.passed,
      hintLevel,
      hintKind: hintLevel >= 4 ? 'video-peek' : hintLevel > 0 ? 'text' : undefined,
      elapsedMs: Date.now() - s.startedAt,
    })
    if (dead || !host?.isConnected) return // 挂载已卸载：不再跳转别人的屏
    location.hash = `#/verdict/${s.course.set.id}/${encodeURIComponent(row.id)}`
  } catch (e) {
    s.submitted = false // 回滚：交卷没落库，允许重试（否则本句永久卡死且无提示）
    if (dead || !host?.isConnected) return
    const detail = e instanceof Error ? e.message : String(e)
    showSubmitError(`交卷保存失败：${detail}。本句记录还没存上，可点「重试交卷」再试；反复失败请刷新页面后重进本句。`)
    patchChrome()
  }
}

function onComplete(): void {
  if (!cloze) return
  if (unresolved() === 0) {
    if (s.settings?.autoSubmit) return void doSubmit() // D6 填满自动交卷（设置可关）
  } else {
    s.askConfirm = true // 有未改错词 → 红色确认条（照设计稿）
  }
  patchChrome()
}

// ---------- B3 · 整句模式：填空（不判分）→ 检查（整句评分+标色）→「下一句」落库前进 ----------

function onFreeChange(): void {
  patchChrome() // 交词/回改刷新「检查/重写/下一句」显隐与状态 chip
}

function onFreeChecked(): void {
  s.askConfirm = false
  patchChrome() // onChecked → 「下一句」（data-act="next-seg"）出现
}

/**
 * 「下一句」（data-act="next-seg"，检查后才出现）：把最近一次检查结果经既有 saveAttempt
 * 链路落库 —— mode='free-text'、wordAttempts=组件契约（extra 不在内）、hintLevel 恒 0
 * （无提示参与 → hintsUsed 不增）、passed=result.passed；status/firstTryPass 由 saveAttempt
 * 的 statusAfterAttempt/computeFirstTryPass 口径统一处理（首过且无提示 → firstTryPass）。
 * 之后前进下一句（其后首个非终态句）；末句（其后无非终态句）走既有 verdict 跳转
 * （整课复盘口径不变）。保存失败回滚 submitted + 人话错误条（同 doSubmit 口径，可重试）。
 */
async function doNext(): Promise<void> {
  const course = s.course
  const seg = s.seg
  if (dead || !host?.isConnected || !ftx || !course?.set || !seg || !s.settings || s.submitted) return
  const result = ftx.state.result
  if (!ftx.state.checked || !result) return // 未检查不落库（按钮未出现，双保险）
  s.submitted = true
  hideSubmitError()
  player.pause()
  try {
    const row = await saveAttempt({
      segmentId: seg.id,
      mode: 'free-text',
      wordAttempts: result.wordAttempts,
      passed: result.passed,
      hintLevel: 0,
      elapsedMs: Date.now() - s.startedAt,
    })
    if (dead || !host?.isConnected) return // 挂载已卸载：不再跳转别人的屏
    // F3 · 本地回写本句记账（s.course 是入口时快照，repo 不回传整课快照）：与
    // statusAfterAttempt / computeFirstTryPass 同口径（hintLevel 恒 0、无 video-peek）——
    // 顶栏「句 n/m · 一次过 N」随整句连句流程即时刷新。Attempt/segments 真值仍以 IDB 为准。
    const segRow = course.segments.find((x) => x.id === seg.id)
    if (segRow) {
      segRow.status = result.passed ? 'passed' : segRow.status === 'unstarted' ? 'attempting' : segRow.status
      segRow.attemptsCount += 1
      if (result.passed) segRow.firstTryPass = true // 首个 passed 且 hintLevel 恒 0 → D2 一次过
      segRow.lastActiveAt = Date.now()
    }
    // F6（在途竞态，记注释不做）：落库载荷 result 在点击时快照，await saveAttempt 在途期间
    // 用户「重写」只影响下一轮检查，不回滚本次已落库 attempt（F12 同口径）。
    // 前进口径：当前句之后（index 升序）首个非终态句；没有 = 末句完成 → verdict
    const ordered = [...course.segments].sort((a, b) => a.index - b.index)
    const rest = ordered.slice(ordered.findIndex((x) => x.id === seg.id) + 1)
    const next = rest.find((x) => x.status === 'unstarted' || x.status === 'attempting') ?? null
    if (next) {
      s.submitted = false
      loadSeg(next)
    } else {
      location.hash = `#/verdict/${course.set.id}/${encodeURIComponent(row.id)}`
    }
  } catch (e) {
    s.submitted = false // 回滚：成绩没落库，「下一句」流程可重试（本句仍停在原地）
    if (dead || !host?.isConnected) return
    const detail = e instanceof Error ? e.message : String(e)
    showSubmitError(`本句成绩保存失败：${detail}。可点「重试交卷」再试；反复失败请刷新页面后重进本句。`)
    patchChrome()
  }
}

function onClozeChange(): void {
  if (unresolved() === 0) s.askConfirm = false // 改对即撤确认条
  patchChrome()
}

// ---------- 换句 ----------

function loadSeg(seg: SegmentRow): void {
  if (!s.course) return
  s.seg = seg
  s.loopDone = 0
  s.err = null
  s.askConfirm = false
  s.submitted = false
  hideSubmitError() // 换句即清上一句可能残留的交卷失败条（s.submitErr = null）
  s.startedAt = Date.now()
  s.slowPrev = null
  s.rateIdx = 0
  player.load(s.course.media.blob, seg.startMs, seg.endMs)
  player.setLoop({ times: s.settings!.loopTimes === 0 ? Number.POSITIVE_INFINITY : s.settings!.loopTimes, gapMs: s.settings!.loopGapMs })
  player.setRate(rate())
  if (mode() === 'free-text') ftx!.load(seg.text) // B3：整句模式载入答案句（组件自动聚焦）
  else cloze!.load(seg.text)
  host!.querySelector('.session')!.classList.remove('folded')
  host!.dataset.state = 'default'
  renderAll()
  player.play()
  applyRegionMask()
}

// ---------- 事件（onclick 属性赋值：路由重入不叠加监听器） ----------

function onClick(ev: MouseEvent): void {
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act],[data-loop],[data-gap],[data-rew]')
  // B3：当前模式的输入组件在位才受理（free-text 下 cloze 为 null，不能拿它当守卫，
  // 否则整句模式的「检查/重写/下一句」全成死口）
  const active = mode() === 'free-text' ? ftx : cloze
  if (!t || !active || !s.settings) return
  if (t.dataset.loop !== undefined) {
    s.settings.loopTimes = Number(t.dataset.loop)
    void setSetting('loopTimes', s.settings.loopTimes)
    player.setLoop({ times: s.settings.loopTimes === 0 ? Number.POSITIVE_INFINITY : s.settings.loopTimes, gapMs: s.settings.loopGapMs })
    s.loopDone = 0
    renderAll()
    return
  }
  if (t.dataset.gap !== undefined) {
    // 间停档位（遮罩面板）：写设置（SETTINGS_EVENT 回广播，设置面板选中态跟着切）+ 即时重设循环计划
    // + 局部重渲染（不整屏重建，听写页有焦点/输入态）。语义边界（player.setLoop 固有行为，不做
    // 行为改动）：正在计时的气口按旧 gapMs 走完（advance 已快照旧计划），下一轮循环才用新值。
    s.settings.loopGapMs = Number(t.dataset.gap)
    void setSetting('loopGapMs', s.settings.loopGapMs)
    player.setLoop({ times: s.settings.loopTimes === 0 ? Number.POSITIVE_INFINITY : s.settings.loopTimes, gapMs: s.settings.loopGapMs })
    renderAll()
    return
  }
  const idx = t.dataset.rew !== undefined ? Number(t.dataset.rew) : -1
  if (idx >= 0) return cloze?.goto(idx) // 槽位点击仅 cloze 模式存在（free-text 无 data-rew 元素）
  switch (t.dataset.act) {
    case 'mask-edit': return openMaskEditor()
    case 'fold': {
      host!.querySelector('.session')!.classList.toggle('folded')
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyRegionMask)
      else applyRegionMask()
      patchChrome()
      return
    }
    case 'toggle':
      s.err = null
      if (player.playing) player.pause()
      else player.play()
      return patchChrome()
    case 'replay': return player.replay()
    case 'slow':
      if (s.slowPrev === null) s.slowPrev = s.rateIdx
      s.rateIdx = RATES.indexOf(0.75)
      player.setRate(0.75)
      player.replay()
      return patchChrome()
    case 'speed':
      s.slowPrev = null
      s.rateIdx = (s.rateIdx + 1) % RATES.length
      player.setRate(rate())
      return patchChrome()
    case 'h2': return cloze?.h2() // 提示链仅 cloze 模式（free-text 按钮已隐藏，防御性短路）
    case 'h3': return cloze?.h3()
    case 'peek': return void (host!.dataset.state = 'peek')
    case 'peek-cancel': return void (host!.dataset.state = 'default')
    case 'peek-confirm': return void doSubmit(4)
    case 'fix': {
      if (!cloze) return // 整句模式无「回头改错」（fix-btn 已隐藏）
      s.askConfirm = false
      const i = firstUnresolved(cloze.state)
      if (i >= 0) cloze.goto(i)
      return
    }
    case 'submit':
      if (mode() === 'free-text') return // 整句模式无「交卷判定」（cloze 专属控件已隐藏）
      if (unresolved() > 0) {
        s.askConfirm = true
        return patchChrome()
      }
      return void doSubmit()
    case 'submit-force': return void doSubmit()
    case 'retry-submit':
      // 交卷/保存失败后的重试（s.submitted 已回滚，可重入）；按当前模式回到各自链路
      return mode() === 'free-text' ? void doNext() : void doSubmit()
    case 'dismiss-submit-err': return hideSubmitError()
    case 'check': // B3 · 整句模式「检查」：交当前缓冲 + 整句一次性评分（全部槽填完自动检查的同款入口）
      if (ftx && mode() === 'free-text') ftx.check()
      return
    case 'rewrite': // 整句模式「重写」：回到可编辑状态重填本句（定位首个未过槽，可只改错词）
      if (ftx && mode() === 'free-text') ftx.rewrite()
      return
    case 'next-seg': return void doNext() // B3 · 整句模式：检查后前进（落库+下一句/末句 verdict）
  }
}

/** 点控制钮不抢输入框焦点（iOS 软键盘不掉）；链接类 a[href] 不受影响。
 *  作答卡内（槽位/图例/状态 chip 等非 data-rew 区域）与遮罩面板（播放/暂停 toggle）的
 *  pointerdown 同样 preventDefault：否则隐藏输入框被 blur，字母/空格全部落空，要等到
 *  点中红槽（goto→focus）才能恢复（U8 可点选性回归修复）。只保焦点，不改任何行为。 */
function onPointerDown(ev: PointerEvent): void {
  const t = ev.target as HTMLElement | null
  if (t?.closest('[data-nofocus], .input-card, .mask, .mask-editor')) ev.preventDefault()
}

// ---------- 入口 ----------

export const dictationView: View = (root, params) => {
  const my = ++mountId
  addEventListener('hashchange', () => {
    if (mountId !== my) return // dictation→dictation 直跳：新挂载已接管，旧卸载链不杀伤新屏
    dead = true // 先判死再 destroy：destroy→halt→emit→patchChrome 不再打已卸载的 chrome（U8 回归修复）
    for (const off of offPlayer.splice(0)) off()
    if (offSettings) offSettings() // 设置面板广播解绑（同 offPlayer 口径）
    cleanupMask()
    player.destroy()
  }, { once: true })
  dead = false
  cleanupMask() // 重入兜底：dictation→dictation 直跳时旧 once 监听不杀伤新屏，残留监听在此摘掉
  for (const off of offPlayer.splice(0)) off() // 重入兜底：清掉上一挂载可能残留的事件监听
  if (offSettings) offSettings()
  s.course = null
  s.seg = null
  s.err = null
  s.playing = false
  s.submitErr = null
  host = root
  root.classList.add('dict-host') // 屏壳（css 实现补充：本屏自持满高纵向布局）
  root.dataset.state = 'default' // peek 态切换挂在此层（[data-state="peek"] …）
  // 顶栏在 #view 外（header.app-bar 是兄弟节点），data-act 点击冒泡不进 root.onclick：
  // 壳槽委托接通本屏 onClick（顶栏「展开视频区」fold，与屏内折叠按钮同分支）；路由离开经
  // resetBar 统一清理，重入覆盖注册不累积（照 sentences-edit 同型接线）
  setBarActHandler(onClick)
  offPlayer = [
    player.on('loopend', (p) => { s.loopDone = p.done; patchChrome() }),
    player.on('allloops', () => {
      s.loopDone = 0
      if (s.slowPrev !== null) { s.rateIdx = s.slowPrev; s.slowPrev = null; player.setRate(rate()) }
      patchChrome()
    }),
    player.on('state', (p) => { s.playing = p.playing; patchChrome() }),
    player.on('error', (p) => { s.err = p.message; patchChrome() }),
  ]
  // 设置面板（收尾批次 A）改动即生效：循环参数即时重设；模式/归一化规则换输入组件重建（见 onSettings）
  const onSettings = (ev: Event): void => {
    const next = (ev as CustomEvent<SettingsRecord>).detail
    if (!next || dead || !host?.isConnected || !s.settings) return
    const prev = s.settings
    s.settings = next
    if (next.loopTimes !== prev.loopTimes || next.loopGapMs !== prev.loopGapMs) {
      // 语义边界（player.setLoop 固有行为，不做行为改动）：正在计时的气口按旧 gapMs 走完，下一轮循环生效
      s.loopDone = 0
      player.setLoop({ times: next.loopTimes === 0 ? Number.POSITIVE_INFINITY : next.loopTimes, gapMs: next.loopGapMs })
    }
    const rulesChanged =
      JSON.stringify(resolveRules(next.normRules)) !== JSON.stringify(resolveRules(prev.normRules))
    if ((next.defaultMode !== prev.defaultMode || rulesChanged) && s.seg) {
      // B3 · defaultMode 变 → 输入组件按新模式重建（cloze↔free-text 双向，听写页无模式内切换
      // 按钮，只经设置面板）：当前句 index 不丢，句文本重载（输入/检查态随重建清零）；
      // 归一化规则变 → 旧槽无法增量迁移（RK7），free-text 组件同吃归一化管道，一并重建重判。
      // cloze 控件显隐（交卷/确认条/H2-H3-看一眼/下一句）由 renderAll→patchChrome 即时刷新。
      s.askConfirm = false
      s.submitted = false
      mountInput(next.normRules)
      if (mode() === 'free-text') ftx!.load(s.seg.text)
      else cloze!.load(s.seg.text)
    }
    renderAll()
  }
  window.addEventListener(SETTINGS_EVENT, onSettings)
  offSettings = () => window.removeEventListener(SETTINGS_EVENT, onSettings)

  void (async () => {
    s.settings = await getSettings()
    const course = await getCourse(params.setId ?? '')
    if (dead || !host?.isConnected) return
    if (!course || !course.set) {
      root.innerHTML = emptyHtml(`<h2>课程不存在或还没建好</h2><p>回<a href="#/home">素材库</a>重新进入。</p>`)
      return
    }
    s.course = course
    // U11 复盘「跳回原句/错句重练」：/dictation/:setId/:segId 命中该句（含终态句，重练=新 seq）；
    // segId 无效（句已删/拼错）回退 FR-5.3 首个非终态句，不白屏
    const target = params.segId ? course.segments.find((x) => x.id === params.segId) ?? null : null
    const seg = target ?? (await nextSegment(course.set.id))
    if (dead || !host?.isConnected) return // 挂载续延前路由已切走：不写别人的屏
    if (!seg) {
      root.innerHTML = emptyHtml(`<h2>本课 ${course.segments.length} 句已全部完成 🐝</h2><p><a href="#/review/${esc(course.set.id)}">去复盘</a> 或 <a href="#/home">回素材库</a>。</p>`)
      return
    }
    s.seg = seg // 先置状态再出模板（template 读 s.seg/s.settings）
    const barOpts = {
      title: course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName,
      segIndex: seg.index,
      segText: seg.text,
      partIndex: seg.partIndex,
      partCount: seg.partCount,
      loopGapMs: s.settings.loopGapMs,
      rateLabel: `变速 ${rate().toFixed(1)}x`,
      setId: course.set.id,
    }
    root.innerHTML = template(barOpts)
    // 顶栏件收编进壳 app-bar（收尾批次 A · 单顶栏统一）：返回键 + 面包屑/进度/徽章/复盘
    setBarLead(leadHtml())
    setBarContent(barHtml(barOpts))
    mountInput(s.settings.normRules) // B3：按 settings.defaultMode 分派 cloze/free-text 到同一宿主
    root.onclick = onClick
    root.onpointerdown = onPointerDown
    videoEl = player.attach($ref<HTMLElement>('card')) // <video> 挂进 .player-card（压在遮罩层下，css 实现补充）
    if (videoEl) {
      videoEl.addEventListener('loadedmetadata', onVideoMeta)
      videoEl.addEventListener('resize', applyRegionMask)
    }
    if (typeof ResizeObserver !== 'undefined' && $ref<HTMLElement>('card')) {
      maskRO = new ResizeObserver(() => applyRegionMask())
      maskRO.observe($ref<HTMLElement>('card')!)
    }
    loadSeg(seg)
  })()
}
