/**
 * 整句判分槽位输入组件（DIC-001–013 / KEY-001–004）。
 *
 * 组件只负责槽位键盘会话：`core/session` 是唯一状态事实源，DOM 只把 state 投影成槽行；
 * storage / screens 依赖被禁止。所有把文本放进缓冲的路径都走 `setBuffer()`，
 * 同时同步 `session.setTyping()` 与隐藏 input.value（L6）。
 */
import type { NormRules, SentenceJudge, SlotFinal } from '../core/types'
import { createSession, type SessionState, type SlotInputSession, type UndoJudgeMode } from '../core/session'
import { resolveRules } from '../core/normalize'
import '../styles/components/slot-input.css'
import { iconHref } from './icons'

export interface SlotInputCallbacks {
  /** 会话发生变化（交词、回改、撤销）；屏用它刷新页眉与提示条。 */
  onChange?: () => void
  /** 整句判分完成；屏用它显示内联横幅，不落库。 */
  onJudge?: (judge: SentenceJudge) => void
  /** 检查态回车；屏负责「下一句」与落库。 */
  onNext?: () => void
}

export interface SlotInputOptions {
  /** DIC-006：true（默认）时填满自动判分；false 时末词不判分，等待回车。 */
  autoJudge?: boolean
}

export class SlotInput {
  private readonly root: HTMLElement
  private readonly inputEl: HTMLInputElement
  private readonly slotsEl: HTMLElement
  private readonly sessionApi: SlotInputSession
  private readonly cb: SlotInputCallbacks
  private composing = false
  private autoJudge: boolean
  private activeRules: NormRules
  private destroyed = false

  constructor(
    host: HTMLElement,
    rules: Partial<NormRules>,
    callbacks: SlotInputCallbacks = {},
    options: SlotInputOptions = {},
  ) {
    this.cb = callbacks
    this.autoJudge = options.autoJudge ?? true
    this.activeRules = resolveRules(rules, false)
    this.sessionApi = createSession([], rules)
    this.root = document.createElement('div')
    this.root.className = 'slot-input'
    this.root.dataset.phase = 'typing'
    this.root.dataset.autoJudge = this.autoJudge ? 'on' : 'off'
    this.root.innerHTML = `
      <input
        class="slot-input-field"
        type="text"
        inputmode="text"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        aria-label="听写输入"
      />
      <div class="slots" data-slot-row aria-label="听写槽位"></div>`
    this.inputEl = this.root.querySelector<HTMLInputElement>('.slot-input-field') as HTMLInputElement
    this.slotsEl = this.root.querySelector<HTMLElement>('[data-slot-row]') as HTMLElement
    host.appendChild(this.root)

    this.inputEl.addEventListener('input', this.onInput)
    this.inputEl.addEventListener('keydown', this.onKey)
    this.inputEl.addEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.addEventListener('compositionend', this.onCompositionEnd)
    this.slotsEl.addEventListener('click', this.onSlotClick)
    this.slotsEl.addEventListener('keydown', this.onSlotKeydown)
    this.render()
  }

  /** 会话态（活引用；屏不要缓存 state）。 */
  get session(): SlotInputSession {
    return this.sessionApi
  }

  /** 隐藏 input（单测断 value；也供屏检查焦点）。 */
  get input(): HTMLInputElement {
    return this.inputEl
  }

  /** 载入新句：会话重置，输入框与槽区同步。 */
  load(text: string): void {
    this.sessionApi.load(text)
    this.composing = false
    this.setBuffer(this.sessionApi.state.typing)
    this.focus()
  }

  /** 规则变化在下一句 `load()` 之前调用。 */
  setRules(rules: Partial<NormRules>, strict = false): void {
    this.activeRules = resolveRules({ ...this.activeRules, ...rules }, strict)
    this.sessionApi.setRules(rules, strict)
  }

  /** DIC-006：控制「槽位填满」是否自动判分。 */
  setAutoJudge(enabled: boolean): void {
    this.autoJudge = enabled
    this.root.dataset.autoJudge = enabled ? 'on' : 'off'
  }

  /** 撤销判定：restore = 回判分前；first-unresolved = 定位首个非 correct 槽（旧词进缓冲）。 */
  undo(mode: UndoJudgeMode): void {
    if (!this.sessionApi.undoJudge(mode)) return
    // 空缓冲 restore（例如自动判分后 cur=-1）仍要给用户一个可编辑落点。
    if (mode === 'restore' && this.sessionApi.state.cur < 0 && this.sessionApi.state.slots.length > 0) {
      this.sessionApi.goTo(0)
    }
    this.setBuffer(this.sessionApi.state.typing)
    this.focus()
    this.cb.onChange?.()
  }

  focus(): void {
    if (this.destroyed) return
    this.inputEl.focus({ preventScroll: true })
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.inputEl.removeEventListener('input', this.onInput)
    this.inputEl.removeEventListener('keydown', this.onKey)
    this.inputEl.removeEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.removeEventListener('compositionend', this.onCompositionEnd)
    this.slotsEl.removeEventListener('click', this.onSlotClick)
    this.slotsEl.removeEventListener('keydown', this.onSlotKeydown)
    this.root.remove()
  }

  private onInput = (): void => {
    if (this.composing) return
    this.setBuffer(this.inputEl.value)
  }

  private onCompositionStart = (): void => {
    this.composing = true
  }

  private onCompositionEnd = (): void => {
    this.composing = false
    this.setBuffer(this.inputEl.value)
  }

  private onKey = (ev: KeyboardEvent): void => {
    if (this.composing || ev.isComposing || ev.keyCode === 229) return
    if (ev.key === 'Tab' && !ev.shiftKey) {
      const slot = this.slotsEl.querySelector<HTMLElement>('[data-slot][tabindex="0"]')
      if (slot) {
        ev.preventDefault()
        slot.focus({ preventScroll: true })
      }
      return
    }
    if (ev.key === ' ') {
      ev.preventDefault()
      if (this.sessionApi.state.phase === 'checking') {
        this.cb.onNext?.()
        return
      }
      this.commit()
      return
    }
    if (ev.key === 'Backspace') {
      ev.preventDefault()
      if (this.sessionApi.backspace()) this.setBuffer(this.sessionApi.state.typing)
      this.cb.onChange?.()
      return
    }
    if (ev.key === 'Enter') {
      ev.preventDefault()
      if (this.sessionApi.state.phase === 'checking') {
        this.cb.onNext?.()
        return
      }
      this.judge()
    }
  }

  private onSlotClick = (ev: MouseEvent): void => {
    const slot = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-slot]') ?? null
    this.rewriteSlot(slot)
  }

  /** KEY-008/A11Y-008：焦点落在可回改槽上时，Enter/Space 与点击走同一条 setBuffer 回改路径。 */
  private onSlotKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Tab') {
      this.handleSlotTab(ev)
      return
    }
    if (ev.key !== 'Enter' && ev.key !== ' ') return
    const slot = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-slot]') ?? null
    if (!slot || !slot.hasAttribute('tabindex')) return
    ev.preventDefault()
    this.rewriteSlot(slot)
  }

  /** KEY-008/KEY-010：槽位焦点顺序跟随 DOM 视觉顺序；边界方向交还浏览器。 */
  private handleSlotTab(ev: KeyboardEvent): void {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return
    const slot = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-slot]') ?? null
    if (!slot || slot.getAttribute('tabindex') !== '0') return
    const focusableSlots = Array.from(this.slotsEl.querySelectorAll<HTMLElement>('[data-slot][tabindex="0"]'))
    const index = focusableSlots.indexOf(slot)
    if (index < 0) return
    const target = ev.shiftKey ? focusableSlots[index - 1] : focusableSlots[index + 1]
    if (!target) return
    ev.preventDefault()
    target.focus({ preventScroll: true })
  }

  private rewriteSlot(slot: HTMLElement | null): void {
    if (!slot || slot.getAttribute('aria-disabled') === 'true') return
    const index = Number(slot.dataset.slot)
    if (!Number.isInteger(index) || !this.sessionApi.goTo(index)) return
    this.setBuffer(this.sessionApi.state.typing)
    this.focus()
    this.cb.onChange?.()
  }

  /** L6 收口：所有缓冲写入都经这里同步会话、真实 input.value 与视图。 */
  private setBuffer(text: string): void {
    this.sessionApi.setTyping(text)
    this.inputEl.value = this.sessionApi.state.typing
    this.render()
  }

  private commit(): void {
    if (this.sessionApi.state.phase !== 'typing') return
    const result = this.sessionApi.commitWord(this.autoJudge)
    this.setBuffer(this.sessionApi.state.typing)
    this.cb.onChange?.()
    if (result === 'judged') this.cb.onJudge?.(this.sessionApi.state.lastJudge as SentenceJudge)
  }

  private judge(): void {
    let judge: SentenceJudge
    try {
      judge = this.sessionApi.judge()
    } catch {
      return // SessionError = 无可判内容；不静默判满分/漏分
    }
    this.setBuffer(this.sessionApi.state.typing)
    this.cb.onChange?.()
    this.cb.onJudge?.(judge)
  }

  private render(): void {
    const st = this.sessionApi.state
    this.root.dataset.phase = st.phase
    this.slotsEl.innerHTML = st.slots
      .map((slot) => this.slotHtml(st, slot.index, slot.answer, slot.width))
      .join('')
    this.scrollSlotTail()
  }

  private slotHtml(st: SessionState, index: number, answer: string, width: number): string {
    const attrs = ` data-slot="${index}" style="--n:${width}"`
    if (st.phase === 'checking') {
      const attempt = st.lastJudge?.wordAttempts.find((w) => w.slotIndex === index)
      const final: SlotFinal = attempt?.final ?? 'missed'
      const text = st.texts[index] ?? ''
      if (final === 'correct') {
        return `<span class="slot slot--filled slot-ok" aria-disabled="true"${attrs}>${this.esc(text)}<svg class="mark-icon" aria-hidden="true"><use href="${iconHref('i-check')}"/></svg></span>`
      }
      if (final === 'wrong') {
        return `<span class="slot slot--filled slot-bad" data-act="slot-rewrite" role="button" tabindex="0" aria-label="回改第 ${index + 1} 词：写成 ${this.esc(answer)}"${attrs}><span class="word">${this.esc(text)}</span><i class="mark">→ ${this.esc(answer)}</i><svg class="mark-icon" aria-hidden="true"><use href="${iconHref('i-x')}"/></svg></span>`
      }
      return `<span class="slot slot-miss" data-act="slot-rewrite" role="button" tabindex="0" aria-label="回改第 ${index + 1} 词：漏词，答案是 ${this.esc(answer)}"${attrs}><span class="ans">${this.esc(answer)}</span><i class="mark">漏</i></span>`
    }

    if (index === st.cur) {
      const rewriting = st.rewriteIndex === index
      return `<span class="slot${rewriting ? ' slot-bad' : ''} slot-cur" data-cur="${index}"${attrs}><span class="tw"><span class="typing">${this.esc(st.typing)}</span><span class="caret" aria-hidden="true"></span></span><i class="mark">${rewriting ? '✗ 未改对' : '进行中'}</i></span>`
    }
    const text = st.texts[index] ?? ''
    if (text !== '') {
      return `<span class="slot slot--filled" data-act="slot-rewrite" role="button" tabindex="0" aria-label="回改第 ${index + 1} 词"${attrs}>${this.esc(text)}</span>`
    }
    if (st.skipped[index]) {
      return `<span class="slot slot--skip" data-act="slot-rewrite" role="button" tabindex="0" aria-label="回改第 ${index + 1} 词"${attrs}><i class="mark">跳过</i></span>`
    }
    return `<span class="slot slot--empty slot--w" aria-disabled="true"${attrs}></span>`
  }

  private esc(value: string): string {
    return value.replace(/[&<>"]/g, (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch,
    )
  }

  private scrollSlotTail(): void {
    const cur = this.slotsEl.querySelector<HTMLElement>('[data-cur]')
    const typing = cur?.querySelector<HTMLElement>('.tw')
    if (!typing) return
    typing.scrollLeft = typing.scrollWidth
  }
}
