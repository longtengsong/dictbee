/**
 * B2 · 整句自由输入会话组件（D9 free-text）。API 面对齐 ClozeInput（slots.ts:207）：
 * constructor(host, rules, cb) / load(answerText) / focus / get state / render / destroy。
 * 本批不接 dictation.ts（B3 接线：doSubmit / attempts 计数 / 持久化都在屏层，
 * 组件不管 attempts，重写也不重置外部计数）。
 *
 * 交互契约（验收 4）：
 *  - 单个文本输入区（照仓库既有模式选简者：input[type=text]，同 ClozeInput 壳）整句输入；
 *  - Enter 或「检查」按钮（data-act="check"）触发检查；未输入按钮禁用；
 *  - 单行语义：Enter = 提交、Shift+Enter 无行为（只吞默认，不提交也不换行）；
 *  - 检查后锁定输入（readOnly 非 disabled：保焦点保复制）、回显逐词标色
 *    （复用 .w-ok/.w-bad/.w-miss/.w-extra）并提供「重写」（data-act="rewrite"）清空重输；
 *  - composition 门禁照 ClozeInput :231-235：复合期间 Enter 不触发检查，
 *    compositionend 只刷按钮态、不自动检查（整句长文，交由用户确认提交）；
 *  - 检查/重写按钮 data-nofocus + 宿主 pointerdown preventDefault（照 dictation.ts
 *    :327-330 保焦点惯例）：点按钮软键盘不掉、输入焦点不丢。
 * TODO(B3+)：H2/H3 提示、逐词跳过、Backspace 回改整句（free-text 语义后续批次定，本批不做）。
 */
import { judgeFreeTextAttempt, type FreeTextJudge } from '../core/free-text'
import type { NormRules } from '../core/types'
import { alignOpsHtml, checkDisabled, footHtml, legendChipsHtml, statusChipHtml } from './free-text-view'

export interface FreeTextCallbacks {
  /** 会话态跃迁（载入/检查/重写）→ 屏层重绘 chrome（进度/按钮） */
  onChange(): void
  /** 检查完成 → 屏层记账交卷（载荷即 B3 落库口径，wordAttempts 契约见 core/free-text） */
  onChecked(result: FreeTextJudge): void
}

/** 组件会话态（load 重置；检查锁定；重写清输入与结果、不动外部 attempts） */
export interface FreeTextState {
  /** 当前句答案原文（未 load = ''） */
  answerText: string
  /** 输入区当前值（镜像 inputEl.value） */
  value: string
  /** 已检查锁定（readOnly）；重写解锁 */
  checked: boolean
  /** 最近一次检查结果（未检查/重写后 = null） */
  result: FreeTextJudge | null
}

const INPUT_TIP = '整句输入，回车或点「检查」判定'
const LOCKED_TIP = '已检查 · 点「重写」清空重输'

export class FreeTextInput {
  private s: FreeTextState = { answerText: '', value: '', checked: false, result: null }
  private rules: NormRules
  private cb: FreeTextCallbacks
  private composing = false
  private host: HTMLElement
  private inputEl: HTMLInputElement
  private checkBtn: HTMLButtonElement
  private rewriteBtn: HTMLButtonElement
  private statusEl: HTMLElement
  private diffEl: HTMLElement

  // 事件处理持引用（destroy 可解绑；箭头字段保 this）
  private readonly onKeydown = (ev: KeyboardEvent): void => {
    if (this.composing || ev.isComposing) return // composition 门禁：复合期间 Enter 不触发检查（RK17 惯例）
    if (ev.key !== 'Enter') return
    ev.preventDefault() // 单行语义：Enter=提交；Shift+Enter 无行为（吞默认不换行不提交）
    if (!ev.shiftKey) this.check()
  }
  private readonly onInput = (): void => {
    this.s.value = this.inputEl.value
    this.render() // 只刷按钮态/chip，不动 diff 区（未检查无 diff），不打断 IME
  }
  private readonly onCompositionStart = (): void => {
    this.composing = true
  }
  private readonly onCompositionEnd = (): void => {
    this.composing = false
    this.s.value = this.inputEl.value
    this.render() // 门禁出口只刷按钮态，不自动检查
  }
  private readonly onClick = (ev: MouseEvent): void => {
    const el = (ev.target as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null
    const act = el?.getAttribute?.('data-act')
    if (act === 'check') this.check()
    else if (act === 'rewrite') this.rewrite()
  }
  private readonly onPointerDown = (ev: PointerEvent): void => {
    const t = ev.target as HTMLElement | null
    if (t?.closest?.('[data-nofocus]')) ev.preventDefault() // 点检查/重写不抢输入焦点（软键盘不掉）
  }

  constructor(host: HTMLElement, rules: NormRules, cb: FreeTextCallbacks) {
    this.host = host
    this.rules = rules
    this.cb = cb
    host.innerHTML = `
      <input class="ftx-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="${INPUT_TIP}">
      <div class="ftx-foot">${footHtml('', false)}<span class="chip ftx-status" data-ref="ftx-status"></span></div>
      <div class="ftx-diff" data-ref="ftx-diff" aria-live="polite"></div>`
    this.inputEl = host.querySelector('.ftx-input') as HTMLInputElement
    this.checkBtn = host.querySelector('[data-ref="check-btn"]') as HTMLButtonElement
    this.rewriteBtn = host.querySelector('[data-ref="rewrite-btn"]') as HTMLButtonElement
    this.statusEl = host.querySelector('[data-ref="ftx-status"]') as HTMLElement
    this.diffEl = host.querySelector('[data-ref="ftx-diff"]') as HTMLElement
    this.inputEl.addEventListener('keydown', this.onKeydown)
    this.inputEl.addEventListener('input', this.onInput)
    this.inputEl.addEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.addEventListener('compositionend', this.onCompositionEnd)
    host.addEventListener('click', this.onClick)
    host.addEventListener('pointerdown', this.onPointerDown)
    this.render()
  }

  /** 会话态（活引用，同 ClozeInput 口径：读后立即生效，勿缓存） */
  get state(): FreeTextState {
    return this.s
  }

  /** 载入新句：清输入、解锁、聚焦（旧句结果一并作废，不回传 onChecked） */
  load(answerText: string): void {
    this.s = { answerText, value: '', checked: false, result: null }
    this.composing = false
    this.inputEl.value = ''
    this.inputEl.readOnly = false
    this.inputEl.setAttribute('aria-label', INPUT_TIP)
    this.render()
    this.focus()
  }

  focus(): void {
    this.inputEl.focus({ preventScroll: true })
  }

  /** 检查（Enter / 检查按钮共用）：未输入或已锁定静默返回（按钮 disabled 是主门禁） */
  check(): void {
    if (this.s.checked || checkDisabled(this.s.value, false)) return
    const result = judgeFreeTextAttempt(this.s.value, this.s.answerText, this.rules)
    this.s.result = result
    this.s.checked = true
    this.inputEl.readOnly = true // 锁定输入：readOnly 保住焦点与复制（同 ClozeInput syncInput 口径）
    this.inputEl.setAttribute('aria-label', LOCKED_TIP)
    this.render()
    this.cb.onChange()
    this.cb.onChecked(result)
  }

  /** 重写（清空重输）：只清本组件会话，attempts 计数归 B3 doSubmit 层管，不在此重置 */
  rewrite(): void {
    if (!this.s.checked) return
    this.s = { answerText: this.s.answerText, value: '', checked: false, result: null }
    this.composing = false
    this.inputEl.value = ''
    this.inputEl.readOnly = false
    this.inputEl.setAttribute('aria-label', INPUT_TIP)
    this.render()
    this.focus()
    this.cb.onChange()
  }

  /** 重绘脚手架（检查钮态/重写钮显隐/状态 chip/diff 回显）；不打断输入框自身 */
  render(): void {
    this.checkBtn.disabled = checkDisabled(this.s.value, this.s.checked)
    this.rewriteBtn.hidden = !this.s.checked
    this.statusEl.textContent = statusChipHtml(this.s.checked, this.s.result)
    this.diffEl.innerHTML = this.s.result
      ? `<div class="diff-line" role="list" aria-label="逐词标色回顾">${alignOpsHtml(this.s.result.ops, {
          answer: this.s.result.answerTokens,
          input: this.s.result.inputTokens,
        })}</div><div class="slots-legend">${legendChipsHtml(this.s.result)}</div>`
      : ''
  }

  /** 卸载：解绑本组件挂的全部监听并清空宿主（ClozeInput 无此 API，free-text 组件按验收面补齐） */
  destroy(): void {
    this.inputEl.removeEventListener('keydown', this.onKeydown)
    this.inputEl.removeEventListener('input', this.onInput)
    this.inputEl.removeEventListener('compositionstart', this.onCompositionStart)
    this.inputEl.removeEventListener('compositionend', this.onCompositionEnd)
    this.host.removeEventListener('click', this.onClick)
    this.host.removeEventListener('pointerdown', this.onPointerDown)
    this.host.innerHTML = ''
  }
}
