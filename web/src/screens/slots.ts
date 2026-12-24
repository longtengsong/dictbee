/**
 * U8 · 逐词填空槽位输入（§5.3 / D1–D7 / RK7 / RK17）。
 * 两层：纯会话模型（本文件上半，零 DOM 可单测）+ ClozeInput DOM 壳。
 *
 * 交词通道（RK17 键盘探针结论落地，多通道冗余）：
 *  ① keydown 空格/回车交词（桌面/iOS 主通道，preventDefault 阻止空格落框）；
 *  ② keydown 缺失兜底：空格落进输入框 → input 事件截获空白 → 交词/跳过
 *    （交词后短窗口内到达的纯空白 input 是 iOS preventDefault 失效的落框回声，吞掉）；
 *  ③ 槽满自动交词：buffer 达槽宽（= 归一化词长，D1/H1 免费）即交；
 *  ④ compositionend 门禁：复合中只镜像显示不判定，结束后才交词（写死，§6 U8）。
 * 输入框 spellcheck/autocapitalize/autocorrect/autocomplete 全关（诚实判定）。
 */
import { buildSlots, countUnresolved, judgeSlot } from '../core/judge'
import { normalize, resolveRules } from '../core/normalize'
import type { NormRules, Slot, SlotEntry } from '../core/types'

/** 单槽会话内记录：SlotEntry + bad（已交且未改对的输入，红槽展示；回退/重写时清空，旧词退回输入缓冲）+ skipped（D4 跳过）+ revealed（H3 揭示标记） */
export interface Entry extends SlotEntry {
  bad: string
  skipped: boolean
  revealed: boolean
}

export interface SessionState {
  slots: Slot[]
  entries: Entry[]
  /** 当前槽 = 首个未填槽；全部已填 = -1 */
  cur: number
  /**
   * 刚按槽宽交过词（词长=槽宽，通道③自动交词恒成立）：紧随其后的一个空提交
   * （尾随空格/回车）不再当作下一槽的跳过（U8 回归修复），再按一次才跳过。
   */
  justFull: boolean
  /** 本句最高提示档 0–3（H4 看一眼不在此记，屏层直接记 4 并交卷） */
  hintLevel: number
  /** H2/H3 使用次数（展示用；hintLevel 才进计分） */
  hintUses: number
}

const entry = (): Entry => ({ input: null, missCount: 0, hintUsed: false, bad: '', skipped: false, revealed: false })

const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

/**
 * 槽内输入清洗：走与答案同一归一化管道，但关 N3/N4/N5 展开（RK7 口径：槽位按
 * 归一化后答案 token 生成；N3 默认关时缩写一体一槽（don't 1 槽），用户开启 N3 后
 * 答案按展开词建槽（do not = 2 槽），槽内输入仍按单词清洗、不跨槽展开——
 * 把 "don't" 整个输进一个槽判错，不走 DP）。
 */
export function cleanToken(raw: string, rules?: Partial<NormRules>): string {
  const r = resolveRules({ ...rules, n3: false, n4: false, n5: false })
  return normalize(raw, r).trim().replace(/\s+/g, ' ')
}

/**
 * 通道③槽满自动交词判据：buffer 过与答案同一条 cleanToken 管道后的长度对槽宽。
 * 不能拿原始输入长度比槽宽：连字符/变音符/全角等会让原始长度 ≠ 归一化长度
 * （如 co-operate 10 个原始字符 → 归一化 cooperate 只剩 9），按原始长度会在
 * 第 9 个原始字符（co-operat → 归一化才 8 个字符，还差一截）提前交词判错。
 * 归一化长度就是交词后 submitWord 的判定长度，判据与判定天然一致。
 */
export function reachedSlotWidth(buffer: string, width: number, rules?: Partial<NormRules>): boolean {
  const clean = cleanToken(buffer, rules)
  return clean.length > 0 && clean.length >= width
}

/** 建会话：槽位数 = 归一化后答案 token 数（RK7，U2 buildSlots），槽宽 = 词长（D1，H1 免费） */
export function newSession(answerText: string, rules?: Partial<NormRules>): SessionState {
  return { slots: buildSlots(answerText, rules), entries: [], cur: 0, justFull: false, hintLevel: 0, hintUses: 0 }
}

/** 交词/跳过后推进：cur 指向下一个未填且未跳过的槽（跳过 = 已路过，missed 由交卷聚合计） */
function advance(s: SessionState): void {
  s.cur = s.entries.findIndex((e) => e.input === null && !e.skipped)
}

export type SlotVerdict = 'correct' | 'wrong' | 'skipped' | 'suppressed'

/**
 * 交当前槽：raw 空 = D4 跳过（missed、不阻断）；有词则 1:1 按槽判
 * （对=绿锁定；错=标红不阻断，missCount++ 只进错词统计，D2 当场改对不降档）。
 * 返回 'suppressed' = 槽满自动交词（justFull）后的空提交被吞掉：不跳过、不推进（U8 回归修复）。
 */
export function submitWord(s: SessionState, raw: string | null, rules?: Partial<NormRules>): SlotVerdict {
  const i = s.cur
  if (i < 0) return 'skipped'
  const e = s.entries[i]
  const token = raw === null ? '' : cleanToken(raw, rules)
  if (token === '') {
    if (s.justFull) {
      // 回归修复：整词输入（词长=槽宽）末字符已自动交词，紧随的尾随空格/回车
      // 若再当跳过会把下一空槽误标「跳过」。吞掉这一次，再按一次空格才是真跳过。
      s.justFull = false
      return 'suppressed'
    }
    e.skipped = true
    e.bad = ''
    e.input = null
    s.justFull = false
    advance(s)
    return 'skipped'
  }
  e.input = token
  const ok = judgeSlot(token, s.slots[i], rules) === 'correct'
  if (ok) e.bad = ''
  else {
    e.missCount += 1
    e.bad = token
  }
  s.justFull = token.length >= s.slots[i].width // 按槽宽交了词 → 下一个空提交吞一次（见 justFull 注）
  advance(s)
  return ok ? 'correct' : 'wrong'
}

/**
 * 退格空槽回上一词（D3）：上一词整个退回输入缓冲可改（missCount/hintUsed 保留；bad 清空，
 * 不再删除线展示）；全填时退到最后一个。返回装进缓冲的旧词（跳过槽 = ''）供调用方同步
 * inputEl.value（光标落在词尾：退格删一个字母、追加、空格重新交词）；第 0 槽/无槽 = null。
 */
export function retreat(s: SessionState): string | null {
  if (s.cur === 0) return null
  const i = s.cur === -1 ? s.slots.length - 1 : s.cur - 1
  if (i < 0) return null
  s.cur = i
  s.justFull = false // 回改后空格恢复「跳过」语义（用户此时是明确跳过）
  const e = s.entries[i]
  const prev = e.input ?? ''
  e.bad = ''
  e.input = null
  e.skipped = false
  return prev
}

/** 点击红槽/跳过槽重写（D3）：该槽旧词退回输入缓冲可改（同 retreat 口径）；返回装进缓冲的旧词，非法 index = null */
export function rewrite(s: SessionState, index: number): string | null {
  if (index < 0 || index >= s.slots.length) return null
  const e = s.entries[index]
  const prev = e.input ?? ''
  e.bad = ''
  e.input = null
  e.skipped = false
  s.cur = index
  s.justFull = false
  return prev
}

/** H2 预填当前槽首字母（计 hintLevel=2）；无当前槽或已揭示 → false 不计次 */
export function useH2(s: SessionState): string | null {
  if (s.cur < 0) return null
  const letter = s.slots[s.cur].answer.charAt(0)
  if (!letter) return null
  s.entries[s.cur].hintUsed = true
  s.hintLevel = Math.max(s.hintLevel, 2)
  s.hintUses += 1
  return letter
}

/** H3 揭开当前槽（计 hintLevel=3，可重复）：填入答案即绿锁定并推进 */
export function useH3(s: SessionState): boolean {
  if (s.cur < 0) return false
  const e = s.entries[s.cur]
  e.input = s.slots[s.cur].answer
  e.bad = ''
  e.hintUsed = true
  e.revealed = true
  s.hintLevel = Math.max(s.hintLevel, 3)
  s.hintUses += 1
  s.justFull = false
  advance(s)
  return true
}

/** 未改对词数（wrong + missed，含未到达的空槽）——交卷确认条 / D6 门禁口径 */
export const unresolvedCount = (s: SessionState, rules?: Partial<NormRules>): number =>
  countUnresolved(s.slots, s.entries, rules)

/** 已尝试且未改对数（wrong 记 bad / skipped）——「回头改错（n）」实时计数，未到达的空槽不计 */
export const visitedUnresolved = (s: SessionState): number =>
  s.entries.filter((e) => e.bad !== '' || e.skipped).length

/** 首个已尝试且未改对的槽 index（回头改错跳转目标），无 = -1 */
export const firstUnresolved = (s: SessionState): number =>
  s.entries.findIndex((e) => e.bad !== '' || e.skipped)

/**
 * 槽区 HTML（设计稿 .slots/.slot 类名照抄）：所有槽态（当前打字/空/跳过/错/对）统一带
 * style="--n:<槽宽>"——宽度公式只在 css（.dict-host .slot / .slot--w / .slot-cur）按 --n 算一份，
 * 同一个词从空槽 → 打字 → 交词（对/错/跳过）宽度全程不变，整句布局静止（用户决策：
 * 「每个词的宽度留宽、居中展示，整句长度不来回变」）。
 * 当前打字槽：class → data-cur → style 顺序固定；槽内 .tw 为 overflow:hidden 的 nowrap 块，
 * 超宽输入由 scrollSlotTail 把视图滚到尾部（隐藏左侧、光标贴右缘），不出滚动条。
 * 回退/重写后的旧词在输入缓冲里（.typing），不再渲染删除线 <s> / slot-bad。
 */
export function slotsHtml(s: SessionState, typing: string): string {
  return `<div class="slots">${s.slots
    .map((slot, i) => {
      const e = s.entries[i]
      const w = ` style="--n:${slot.width}"`
      if (i === s.cur) {
        return `<span class="slot slot-cur" data-cur="${i}"${w}><span class="tw"><span class="typing">${esc(typing)}</span><span class="caret"></span></span><i class="mark">进行中</i></span>`
      }
      if (e.input === null) {
        if (e.skipped) return `<span class="slot slot-miss" data-rew="${i}" role="button"${w}><i class="mark">跳过</i></span>`
        return `<span class="slot slot--w"${w}></span>`
      }
      if (e.bad) return `<span class="slot slot-bad" data-rew="${i}" role="button"${w}>${esc(e.input)}<i class="mark">✗ 未改对</i></span>`
      return `<span class="slot slot-ok"${w}>${esc(e.input)}${e.revealed ? '<i class="mark">H3</i>' : e.hintUsed ? '<i class="mark">H2</i>' : ''}</span>`
    })
    .join('')}</div>`
}

/**
 * 当前打字槽滚到尾部：取 root 内 `.slot-cur .tw`，同步置 scrollLeft = scrollWidth。
 * 槽宽固定（.slot-cur 按词长占宽）后，输入超出槽宽时 .tw 左侧被裁，这一步保证
 * 光标始终贴右缘可见。同步执行（不用 rAF）：render 刚写完 innerHTML 立刻落位，
 * 与光标渲染同一帧，不闪。无当前槽（cur=-1）/ 桩环境查不到节点 → 什么都不做。
 */
export function scrollSlotTail(root: HTMLElement): void {
  const tw = root.querySelector<HTMLElement>('.slot-cur .tw')
  if (tw) tw.scrollLeft = tw.scrollWidth
}

export interface ClozeCallbacks {
  /** 交词/提示/回退等任何会话变化 → 屏层重绘 chrome（进度/确认条/按钮） */
  onChange(): void
  /** 全部槽已填（cur = -1）→ 屏层按 D6/autoSubmit 决定自动交卷或等手动 */
  onComplete(): void
}

/** DOM 壳：宿主内持有一个隐藏输入框（节点稳定，重绘不打断聚焦）+ .slots 槽区 */
export class ClozeInput {
  private s: SessionState = { slots: [], entries: [], cur: -1, justFull: false, hintLevel: 0, hintUses: 0 }
  private rules: NormRules
  private cb: ClozeCallbacks
  private composing = false
  /** true = 下一次 input 事件达到槽宽就自动交词；retreat/goto 装入 ≥ 槽宽的旧词时置 false，缓冲缩到 < 槽宽时重新置 true */
  private autoSubmitArmed = true
  /**
   * 刚交词短窗口起点（performance.now()）：iOS Safari keydown preventDefault 偶发失效时，
   * 同一个空格会双发——keydown 已交词/跳过，随后空格字符落框产生一个 input 事件，
   * 兜底通道若照常处理会把下一空槽误标「跳过」。交词后极短时间内到达的纯空白
   * input 事件视作同一次按键的「落框回声」，直接吞掉（与 justFull 机制协同：
   * justFull 只压自动交词后的首个空提交，本窗口覆盖手动交词/跳过后的回声）。
   */
  private lastSubmitAt = Number.NEGATIVE_INFINITY
  /** 回声窗口宽度：同一次按键的 keydown→input 间隔是毫秒级，远小于人手连续两次按键 */
  private static readonly SPACE_ECHO_MS = 300
  private inputEl: HTMLInputElement
  private host: HTMLElement

  constructor(host: HTMLElement, rules: NormRules, cb: ClozeCallbacks) {
    this.host = host
    this.rules = rules
    this.cb = cb
    host.innerHTML = `<input class="slot-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="逐词填空输入，空格或回车交词"><div data-ref="slots"></div>`
    this.inputEl = host.querySelector('.slot-input') as HTMLInputElement
    this.inputEl.addEventListener('keydown', (ev) => this.onKey(ev))
    this.inputEl.addEventListener('input', () => this.onInput())
    this.inputEl.addEventListener('compositionstart', () => { this.composing = true })
    this.inputEl.addEventListener('compositionend', () => {
      this.composing = false
      this.submit(this.inputEl.value) // 门禁：复合结束才交词（RK17）
    })
    this.syncInput() // 初始无会话（cur=-1）→ 只读，直到 load 建槽
  }

  get state(): SessionState { return this.s }
  get hintLevel(): number { return this.s.hintLevel }

  /** 载入新句：按答案建槽、清 buffer、聚焦输入框 */
  load(answerText: string): void {
    this.s = newSession(answerText, this.rules)
    this.s.entries = this.s.slots.map(entry)
    this.composing = false
    this.autoSubmitArmed = true
    this.inputEl.value = ''
    this.syncInput()
    this.render()
    this.focus()
  }

  focus(): void { this.inputEl.focus({ preventScroll: true }) }

  /** H2（buffer 为空才生效，避免重复计次） */
  h2(): void {
    if (this.inputEl.value !== '') return
    const letter = useH2(this.s)
    if (letter !== null) {
      this.inputEl.value = letter
      this.render()
      this.cb.onChange()
    }
  }

  h3(): void {
    if (useH3(this.s)) {
      this.inputEl.value = ''
      this.afterChange()
    }
  }

  /** 回头改错（D3/D4）：跳到指定槽重写（点红槽/跳过槽、「回头改错（n）」共用）；旧词装进输入缓冲（光标在词尾） */
  goto(index: number): void {
    const prev = rewrite(this.s, index)
    if (prev === null) return
    this.inputEl.value = prev
    this.autoSubmitArmed = !reachedSlotWidth(prev, this.s.slots[this.s.cur].width, this.rules)
    this.syncInput()
    this.render()
    this.cb.onChange()
    this.focus()
  }

  /**
   * 无活动槽（cur=-1，本句已填满）→ 输入框只读：字符不再静默堆积（U8 回归修复）。
   * 用 readOnly 而非 disabled：保住焦点与退格回改（D3 全填退到最后一个词）；轻提示挂 title/aria-label。
   */
  private syncInput(): void {
    const full = this.s.cur < 0
    this.inputEl.readOnly = full
    const tip = full
      ? '本句已填满：Backspace 回改上一词，或点「交卷判定」'
      : '逐词填空输入，空格或回车交词'
    this.inputEl.title = tip
    this.inputEl.setAttribute('aria-label', tip)
  }

  /** chrome 进度条目（input-foot chip） */
  progress(): { submitted: number; skipped: number; wordNo: number } {
    const es = this.s.entries
    return {
      submitted: es.filter((e) => e.input !== null).length,
      skipped: es.filter((e) => e.skipped).length,
      wordNo: this.s.cur < 0 ? es.length : this.s.cur + 1,
    }
  }

  render(): void {
    this.host.querySelector('[data-ref="slots"]')!.innerHTML = slotsHtml(this.s, this.inputEl.value)
    scrollSlotTail(this.host)
  }

  // ---------- 键盘（RK17 探针通道） ----------

  private onKey(ev: KeyboardEvent): void {
    if (this.composing || ev.isComposing) return
    if (ev.key === ' ' || ev.code === 'Space' || ev.keyCode === 32 || ev.key === 'Spacebar') {
      ev.preventDefault()
      this.submit(this.inputEl.value)
    } else if (ev.key === 'Enter') {
      ev.preventDefault()
      this.submit(this.inputEl.value)
    } else if (ev.key === 'Backspace' && this.inputEl.value === '') {
      ev.preventDefault()
      const prev = retreat(this.s)
      if (prev !== null) {
        this.inputEl.value = prev // 上一词真正进缓冲：再退格删一个字母、敲字追加、空格重新交词
        this.autoSubmitArmed = !reachedSlotWidth(prev, this.s.slots[this.s.cur].width, this.rules)
        this.afterChange()
      }
    }
  }

  private onInput(): void {
    if (this.composing) { this.render(); return }
    const v = this.inputEl.value
    if (this.s.cur < 0) {
      // 无活动槽（已填满）：兜底忽略一切输入（readOnly 挡键盘，这里挡程序赋值/极端 IME），轻提示在 title/aria-label
      this.inputEl.value = ''
      return
    }
    if (/\s/.test(v)) {
      // 兜底：keydown 没拦住的空格已落框 → 截空白交词/跳过（iOS Safari 通道②）
      const w = v.replace(/\s[\s\S]*$/, '')
      this.inputEl.value = w
      if (w === '' && performance.now() - this.lastSubmitAt < ClozeInput.SPACE_ECHO_MS) {
        return // 刚交词（keydown 主通道已处理），preventDefault 失效落框的空格回声：吞掉不算跳过
      }
      this.submit(w)
      return
    }
    const i = this.s.cur
    if (i >= 0) {
      if (!this.autoSubmitArmed) {
        if (!reachedSlotWidth(v, this.s.slots[i].width, this.rules)) this.autoSubmitArmed = true
        this.render()
        return
      }
      if (reachedSlotWidth(v, this.s.slots[i].width, this.rules)) { this.submit(v); return } // 通道③：槽满自动交词（判据与答案同管道，justFull 在 submitWord 内记账）
    }
    this.render() // 只重绘槽区，保住输入框焦点
  }

  private submit(raw: string): void {
    if (this.s.cur < 0) return
    this.lastSubmitAt = performance.now() // 交词窗口起点：交词/跳过/suppressed 都算（同一按键的落框回声要吞）
    this.autoSubmitArmed = true // submit 清空缓冲；下一次缓冲重新增长到槽宽应正常自动交词
    if (submitWord(this.s, raw, this.rules) === 'suppressed') {
      // 槽满自动交词后的空提交（尾随空格/回车）：吞掉，不跳过下一槽（U8 回归修复）
      this.inputEl.value = ''
      return
    }
    this.inputEl.value = ''
    this.afterChange()
  }

  private afterChange(): void {
    this.syncInput()
    this.render()
    this.cb.onChange()
    if (this.s.cur < 0) this.cb.onComplete()
  }
}
