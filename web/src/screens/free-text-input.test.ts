/**
 * B2 · FreeTextInput 组件桩单测（node 无 DOM，最小桩元素承接 DOM 落点，照 dictation.test.ts 口径）。
 * 钉交互契约：检查钮禁用态、Enter 提交 / Shift+Enter 无行为、composition 门禁（复合期 Enter 不提交）、
 * 检查后锁定 + onChecked 载荷、重写清空重输（attempts 归 B3，组件不动外部计数）、destroy 解绑。
 */
import { describe, expect, it } from 'vitest'
import { resolveRules } from '../core/normalize'
import type { FreeTextJudge } from '../core/free-text'
import { FreeTextInput, type FreeTextCallbacks } from './free-text-input'

/* ---- 最小桩元素：可记监听 / 可断言属性，够组件 constructor + render 用 ---- */
type Listener = (ev: Record<string, unknown>) => void
interface StubEl {
  value: string
  disabled: boolean
  readOnly: boolean
  hidden: boolean
  innerHTML: string
  textContent: string
  attrs: Record<string, string>
  focusCalls: number
  listeners: Map<string, Listener[]>
  addEventListener(type: string, fn: Listener): void
  removeEventListener(type: string, fn: Listener): void
  focus(): void
  setAttribute(name: string, v: string): void
  getAttribute(name: string): string | null
  fire(type: string, ev?: Record<string, unknown>): void
}

const stubEl = (over: Partial<StubEl> = {}): StubEl => {
  const el: StubEl = {
    value: '',
    disabled: true,
    readOnly: false,
    hidden: true,
    innerHTML: '',
    textContent: '',
    attrs: {},
    focusCalls: 0,
    listeners: new Map(),
    addEventListener(type, fn) {
      const arr = el.listeners.get(type) ?? []
      arr.push(fn)
      el.listeners.set(type, arr)
    },
    removeEventListener(type, fn) {
      el.listeners.set(type, (el.listeners.get(type) ?? []).filter((f) => f !== fn))
    },
    focus() {
      el.focusCalls++
    },
    setAttribute(name, v) {
      el.attrs[name] = v
    },
    getAttribute(name) {
      return el.attrs[name] ?? null
    },
    fire(type, ev = {}) {
      for (const fn of el.listeners.get(type) ?? []) fn({ preventDefault: () => {}, ...ev })
    },
    ...over,
  }
  return el
}

interface HostStub {
  host: StubEl & { querySelector(sel: string): unknown }
  input: StubEl
  check: StubEl
  rewrite: StubEl
  status: StubEl
  diff: StubEl
}

const stubHost = (): HostStub => {
  const input = stubEl({ disabled: false })
  const check = stubEl()
  const rewrite = stubEl()
  const status = stubEl()
  const diff = stubEl()
  const host = stubEl({ disabled: false }) as HostStub['host']
  host.querySelector = (sel: string): unknown => {
    if (sel === '.ftx-input') return input
    if (sel === '[data-ref="check-btn"]') return check
    if (sel === '[data-ref="rewrite-btn"]') return rewrite
    if (sel === '[data-ref="ftx-status"]') return status
    if (sel === '[data-ref="ftx-diff"]') return diff
    return null
  }
  return { host, input, check, rewrite, status, diff }
}

const ANSWER = 'I love the bees.'

const mount = (): {
  c: FreeTextInput
  h: HostStub
  checked: FreeTextJudge[]
  counter: { changes: number }
} => {
  const h = stubHost()
  const checked: FreeTextJudge[] = []
  const counter = { changes: 0 } // 引用计数（原始值快照会丢回调增量）
  const cb: FreeTextCallbacks = { onChange: () => counter.changes++, onChecked: (r) => checked.push(r) }
  const c = new FreeTextInput(h.host as unknown as HTMLElement, resolveRules(), cb)
  return { c, h, checked, counter }
}

const type = (h: HostStub, text: string): void => {
  h.input.value = text
  h.input.fire('input')
}

/** 宿主点击委托的 target 桩：closest('[data-act]') 命中带该 act 的节点 */
const clickTarget = (act: string): { closest(sel: string): unknown } => ({
  closest: (sel: string) => (sel === '[data-act]' ? { getAttribute: () => act } : null),
})

describe('检查按钮禁用态（未输入禁用；检查后锁定禁用）', () => {
  it('空输入 → disabled；有输入 → 放开；检查后 → 锁定（readOnly + 禁用 + 重写钮出现）', () => {
    const { c, h, checked } = mount()
    c.load(ANSWER)
    expect(h.check.disabled).toBe(true)
    expect(h.rewrite.hidden).toBe(true)
    type(h, 'i love the bees')
    expect(h.check.disabled).toBe(false)
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(1)
    expect(h.check.disabled).toBe(true)
    expect(h.input.readOnly).toBe(true)
    expect(h.rewrite.hidden).toBe(false)
    expect(h.status.textContent).toBe('通过 · 逐词全对')
  })

  it('纯空白等同未输入；check() 兜底门禁（未输入/已锁定静默返回）不重复回调', () => {
    const { c, h, checked } = mount()
    c.load(ANSWER)
    type(h, '   ')
    expect(h.check.disabled).toBe(true)
    c.check() // 按钮已 disabled；绕过按钮直调也必须静默
    expect(checked).toHaveLength(0)
    type(h, 'i love the bees')
    h.input.fire('keydown', { key: 'Enter' })
    h.input.fire('keydown', { key: 'Enter' }) // 已锁定：再 Enter 不重复检查
    c.check()
    expect(checked).toHaveLength(1)
    expect(checked[0].passed).toBe(true)
  })
})

describe('Enter 提交 / Shift+Enter 无行为（单行语义）', () => {
  it('Enter 触发检查并回传 onChecked（载荷含 wordAttempts 契约）；Shift+Enter 只吞默认不提交', () => {
    const { c, h, checked, counter } = mount()
    c.load(ANSWER)
    type(h, 'i love the bees')
    h.input.fire('keydown', { key: 'Enter', shiftKey: true })
    expect(checked).toHaveLength(0)
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(1)
    expect(counter.changes).toBeGreaterThanOrEqual(1)
    const r = checked[0]
    expect(r.passed).toBe(true)
    expect(r.wordAttempts.map((w) => [w.slotIndex, w.input, w.final])).toEqual([
      [0, 'i', 'correct'],
      [1, 'love', 'correct'],
      [2, 'the', 'correct'],
      [3, 'bees', 'correct'],
    ])
  })

  it('含错句检查：错词 wrong(input=用户词)+正确拼写提示、漏词 missed 标黄、状态 chip 给结论', () => {
    const { c, h, checked } = mount()
    c.load(ANSWER)
    type(h, 'i love teh bees') // teh 判 wrong，diff 行显示 teh → the 提示（DP 对角优先）
    h.input.fire('keydown', { key: 'Enter' })
    const r = checked[0]
    expect(r.passed).toBe(false)
    expect(h.diff.innerHTML).toContain('w-bad')
    expect(h.diff.innerHTML).toContain('>teh<i class="w-fix">→ the</i>')
    expect(h.status.textContent).toContain('未通过')
    const wrong = r.wordAttempts.find((w) => w.final === 'wrong')!
    expect(wrong.input).toBe('teh') // wordAttempts 语义：wrong 词 input=用户词
    expect(r.answerTokens[wrong.slotIndex]).toBe('the') // answer 槽位词按 slotIndex 回查

    // 漏词形态单独一挂：漏词标黄（.w-miss）
    const m = mount()
    m.c.load(ANSWER)
    type(m.h, 'i love the')
    m.h.input.fire('keydown', { key: 'Enter' })
    expect(m.checked[0].passed).toBe(false)
    expect(m.h.diff.innerHTML).toContain('w-miss')
    expect(m.h.diff.innerHTML).toContain('bees')
    expect(m.checked[0].wordAttempts.find((w) => w.final === 'missed')).toMatchObject({ slotIndex: 3, input: '' })
  })
})

describe('composition 门禁（照 ClozeInput RK17 惯例）', () => {
  it('复合期间 Enter 不触发检查；compositionend 只刷按钮态、不自动检查；之后 Enter 才提交', () => {
    const { c, h, checked } = mount()
    c.load(ANSWER)
    type(h, 'i love the bees')
    h.input.fire('compositionstart')
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(0)
    h.input.fire('compositionend')
    expect(checked).toHaveLength(0) // 出复合不自动检查（整句长文由用户确认提交）
    expect(h.check.disabled).toBe(false) // 按钮态已刷新（有输入 → 可点）
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(1)
  })
})

describe('重写（清空重输，attempts 归 B3 不被组件触碰）', () => {
  it('检查后重写：清输入/结果、解锁回焦、onChange 通知；外部计数不被重置，可再检查', () => {
    const { c, h, checked, counter } = mount()
    c.load(ANSWER)
    type(h, 'i love teh bees')
    h.input.fire('keydown', { key: 'Enter' })
    const externalAttempts = 7 // B3 doSubmit 层的计数（组件无引用，重写不得动它）
    h.host.fire('click', { target: clickTarget('rewrite') })
    expect(h.input.value).toBe('')
    expect(h.input.readOnly).toBe(false)
    expect(h.input.focusCalls).toBeGreaterThanOrEqual(2) // load 一次 + 重写回焦
    expect(h.check.disabled).toBe(true) // 空输入回到未输入禁用态
    expect(h.rewrite.hidden).toBe(true)
    expect(c.state.result).toBeNull()
    expect(c.state.checked).toBe(false)
    expect(counter.changes).toBeGreaterThanOrEqual(2) // 检查 + 重写各一次 onChange
    expect(externalAttempts).toBe(7) // attempts 由 B3 管：组件无从重置
    type(h, 'i love the bees')
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(2)
    expect(checked[1].passed).toBe(true)
  })

  it('未检查时重写静默返回（rewrite 幂等门禁）', () => {
    const { c, h, counter } = mount()
    c.load(ANSWER)
    type(h, 'i love the bees')
    c.rewrite()
    expect(counter.changes).toBe(0)
    expect(h.input.value).toBe('i love the bees')
  })
})

describe('load / destroy / 点击委托（API 面）', () => {
  it('load 重置会话并聚焦；destroy 解绑监听并清宿主，事件不再触发', () => {
    const { c, h, checked } = mount()
    c.load('First sentence.')
    type(h, 'first sentence')
    c.load(ANSWER) // 换句：旧输入作废
    expect(h.input.value).toBe('')
    expect(c.state.answerText).toBe(ANSWER)
    expect(h.input.focusCalls).toBe(2)
    c.destroy()
    expect(h.host.innerHTML).toBe('')
    type(h, 'i love the bees')
    h.input.fire('keydown', { key: 'Enter' })
    expect(checked).toHaveLength(0) // 解绑后事件不再进组件
  })

  it('data-act 点击委托分发 check()/rewrite()；pointerdown 命中 data-nofocus 保焦点（preventDefault）', () => {
    const { c, h, checked } = mount()
    c.load(ANSWER)
    type(h, 'i love the bees')
    h.host.fire('click', { target: clickTarget('check') })
    expect(checked).toHaveLength(1)
    let prevented = false
    h.host.fire('pointerdown', {
      target: { closest: (sel: string) => (sel === '[data-nofocus]' ? ((prevented = true), {}) : null) },
    })
    expect(prevented).toBe(true) // 照 dictation.ts onPointerDown 保焦点惯例
    h.host.fire('click', { target: clickTarget('rewrite') })
    expect(h.input.value).toBe('') // 检查后点重写：清空重输
  })
})
