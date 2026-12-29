import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { SlotInput } from './slot-input'

type Listener = (ev: unknown) => void

class StubEl {
  tagName: string
  className = ''
  children: StubEl[] = []
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  style: Record<string, string> = {}
  value = ''
  textContent = ''
  innerHTML = ''
  isConnected = true
  offsetParent = { nodeType: 1 }
  focusCalls = 0
  parent: StubEl | null = null
  focusableSlot: StubEl | null = null
  private cache = new Map<string, StubEl>()

  constructor(tagName = 'div') {
    this.tagName = tagName
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== fn))
  }

  appendChild<T extends StubEl>(child: T): T {
    child.parent = this
    this.children.push(child)
    return child
  }

  remove(): void {
    this.isConnected = false
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  toggleAttribute(name: string, force?: boolean): void {
    if (force === undefined) this.attrs.has(name) ? this.attrs.delete(name) : this.attrs.set(name, '')
    else if (force) this.attrs.set(name, '')
    else this.attrs.delete(name)
  }

  focus(): void {
    this.focusCalls++
  }

  querySelector<T = StubEl>(selector: string): T | null {
    if (selector === '[data-slot][tabindex="0"]') return this.focusableSlot as T | null
    const key = `${this.className}:${selector}`
    if (!this.cache.has(key)) {
      if (selector === '.slot-input-field') this.cache.set(key, new StubEl('input'))
      else if (selector === '[data-slot-row]') this.cache.set(key, new StubEl('div'))
      else if (selector === '[data-cur]') this.cache.set(key, null as unknown as StubEl)
      else return null
    }
    return (this.cache.get(key) ?? null) as T | null
  }

  querySelectorAll<T = StubEl>(_selector: string): T[] {
    return [] as T[]
  }

  contains(node: unknown): boolean {
    return node === this || this.children.includes(node as StubEl)
  }

  fire(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault: () => {}, stopPropagation: () => {}, ...ev })
  }
}

let active: StubEl | null = null

beforeEach(() => {
  active = new StubEl('input')
  const documentStub = {
    activeElement: active,
    body: new StubEl('body'),
    createElement(tag: string): StubEl {
      const el = new StubEl(tag)
      if (tag === 'input') return active as StubEl
      return el
    },
  } as unknown as Document
  vi.stubGlobal('window', { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
  vi.stubGlobal('document', documentStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

type AnySlotInput = { setBuffer: Mock }

function mount(autoJudge = true): { c: SlotInput; host: StubEl; root: StubEl; input: StubEl } {
  const host = new StubEl('div')
  const c = new SlotInput(host as unknown as HTMLElement, {}, {}, { autoJudge })
  const root = host.children[0]
  const input = (root.querySelector('.slot-input-field') ?? active) as StubEl
  return { c, host, root, input }
}

function key(c: SlotInput, keyName: string): void {
  const input = c.input as unknown as StubEl
  input.fire('keydown', { key: keyName })
}

function clickSlot(c: SlotInput, index: number): void {
  const row = ((c as unknown as { root?: StubEl }).root?.querySelector('[data-slot-row]') ?? null) as StubEl
  row.fire('click', {
    target: {
      closest: (selector: string) => (selector === '[data-slot]'
        ? { dataset: { slot: String(index) }, getAttribute: () => null }
        : null),
      getAttribute: () => null,
    },
  })
}

function slotsRow(c: SlotInput): StubEl {
  return ((c as unknown as { root?: StubEl }).root?.querySelector('[data-slot-row]') ?? null) as StubEl
}

function slotTarget(index: number): { prevented: boolean; target: unknown } {
  return {
    prevented: false,
    target: {
      closest: (selector: string) => (selector === '[data-slot]'
        ? { dataset: { slot: String(index) }, getAttribute: () => null, hasAttribute: (name: string) => name === 'tabindex' }
        : null),
      getAttribute: () => null,
    },
  }
}

describe('SlotInput（L6：input.value 是 state.typing 的镜像）', () => {
  it('load / 打字 / 提交 / 退格 / 点槽 / 撤销后 input.value 都同步', () => {
    const { c, input } = mount()
    c.load('one two')
    expect(c.input.value).toBe('')
    input.value = 'one'
    input.fire('input')
    expect(c.session.state.typing).toBe('one')
    expect(c.input.value).toBe('one')
    key(c, ' ')
    expect(c.session.state.cur).toBe(1)
    expect(c.input.value).toBe('')
    key(c, 'Backspace')
    expect(c.session.state.cur).toBe(0)
    expect(c.session.state.typing).toBe('one')
    expect(c.input.value).toBe('one')
    input.value = 'temp'
    input.fire('input')
    clickSlot(c, 1)
    expect(c.session.state.cur).toBe(1)
    expect(c.session.state.typing).toBe('')
    expect(c.input.value).toBe('')
    key(c, 'Enter')
    key(c, 'Backspace')
    expect(c.session.state.phase).toBe('typing')
    expect(c.input.value).toBe('')
  })

  it('setBuffer 是唯一入口：所有改缓冲路径都会调用它', () => {
    const spy = vi.spyOn(SlotInput.prototype as unknown as AnySlotInput, 'setBuffer')
    const { c, input } = mount()
    c.load('one two')
    const before = spy.mock.calls.length
    input.value = 'one'
    input.fire('input')
    key(c, ' ')
    key(c, 'Backspace')
    clickSlot(c, 1)
    key(c, 'Enter')
    key(c, 'Backspace')
    c.undo('restore')
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(before + 4)
    spy.mockRestore()
  })

  it('autoJudge 开启：末词空格判分；关闭：末词空格停留在 typing', () => {
    const on = mount(true)
    on.c.load('one two')
    on.input.value = 'one two'
    on.input.fire('input')
    key(on.c, ' ')
    expect(on.c.session.state.phase).toBe('checking')
    const off = mount(false)
    off.c.load('one two')
    off.input.value = 'one two'
    off.input.fire('input')
    key(off.c, ' ')
    expect(off.c.session.state.phase).toBe('typing')
    expect(off.c.session.state.cur).toBe(-1)
  })

  it('检查态退格把首个错词旧输入放回缓冲并同步 input.value', () => {
    const { c, input } = mount()
    c.load('one two')
    input.value = 'one wrong'
    input.fire('input')
    key(c, ' ')
    expect(c.session.state.phase).toBe('checking')
    key(c, 'Backspace')
    expect(c.session.state.phase).toBe('typing')
    expect(c.session.state.cur).toBe(1)
    expect(c.session.state.typing).toBe('wrong')
    expect(c.session.state.texts[1]).toBe('')
    expect(c.input.value).toBe('wrong')
  })

  it('IME composition 中不派发，compositionend 才应用输入', () => {
    const { c, input } = mount()
    c.load('bee')
    input.value = 'b'
    input.fire('compositionstart')
    input.fire('input')
    expect(c.session.state.typing).toBe('')
    input.fire('compositionend')
    expect(c.session.state.typing).toBe('b')
    expect(c.input.value).toBe('b')
  })

  it('onChange / onJudge / onNext 回调，destroy 后事件失效', () => {
    const changes = vi.fn()
    const judged = vi.fn()
    const next = vi.fn()
    const { c, input, root } = mount(true)
    c.load('one')
    const anyC = c as unknown as { cb: { onChange?: () => void; onJudge?: (v: unknown) => void; onNext?: () => void } }
    anyC.cb.onChange = changes
    anyC.cb.onJudge = judged
    anyC.cb.onNext = next
    input.value = 'one'
    input.fire('input')
    key(c, ' ')
    expect(changes).toHaveBeenCalled()
    expect(judged).toHaveBeenCalledTimes(1)
    key(c, 'Enter')
    expect(next).toHaveBeenCalledTimes(1)
    c.destroy()
    expect(root.isConnected).toBe(false)
    input.value = 'x'
    input.fire('input')
    expect(c.session.state.typing).toBe('')
  })

  it('load 重建会话并聚焦；setAutoJudge 更新 dataset', () => {
    const { c, input, root } = mount(true)
    const focusBefore = input.focusCalls
    c.load('bee')
    expect(c.session.state.slots.map((slot) => slot.answer)).toEqual(['bee'])
    expect(input.focusCalls).toBeGreaterThan(focusBefore)
    c.setAutoJudge(false)
    expect(root.dataset.autoJudge).toBe('off')
    c.setAutoJudge(true)
    expect(root.dataset.autoJudge).toBe('on')
  })

  it('空格 / Backspace / Enter 都 preventDefault，避免页面滚动或提交', () => {
    const { c, input } = mount()
    c.load('one two')
    let prevented = 0
    const fireKey = (keyName: string) => input.fire('keydown', { key: keyName, preventDefault: () => { prevented++ } })
    fireKey(' ')
    fireKey('Backspace')
    fireKey('Enter')
    expect(prevented).toBe(3)
  })

  it('setRules 在 load 前调用，下一句生效；当前答案不重建', () => {
    const { c } = mount()
    c.load('The')
    const before = c.session.state.slots
    c.setRules({ n6: false })
    expect(c.session.state.slots).toEqual(before)
    c.load('The')
    expect(c.session.state.slots[0].answer).toBe('The')
  })

  it('checking 态 Enter 派发 onNext；typing 态无可判内容不派发 onJudge', () => {
    const judged = vi.fn()
    const next = vi.fn()
    const { c } = mount()
    const anyC = c as unknown as { cb: { onJudge?: (judge: unknown) => void; onNext?: () => void } }
    anyC.cb.onJudge = judged
    anyC.cb.onNext = next
    c.load('one')
    key(c, 'Enter')
    expect(judged).not.toHaveBeenCalled()
    inputJudge(c)
    key(c, 'Enter')
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('undo(first-unresolved) 会把首个错词旧输入放回 input.value', () => {
    const { c, input } = mount()
    c.load('one two')
    input.value = 'one wrong'
    input.fire('input')
    key(c, ' ')
    c.undo('first-unresolved')
    expect(c.session.state.cur).toBe(1)
    expect(c.session.state.typing).toBe('wrong')
    expect(c.input.value).toBe('wrong')
  })

  it('undo(first-unresolved) 归还当前槽完整缓冲（探针 A）', () => {
    const { c, input } = mount()
    c.load('one two three')
    for (const word of ['one', 'two']) {
      input.value = word
      input.fire('input')
      key(c, ' ')
    }
    input.value = 'teh'
    input.fire('input')
    key(c, 'Enter')
    c.undo('first-unresolved')
    expect(c.session.state.typing).toBe('teh')
    expect(c.input.value).toBe('teh')
  })

  it('undo(first-unresolved) 归还多 token 缓冲整段（探针 B）', () => {
    const { c, input } = mount()
    c.load('one two three')
    input.value = 'one'
    input.fire('input')
    key(c, ' ')
    input.value = 'bad three'
    input.fire('input')
    key(c, 'Enter')
    c.undo('first-unresolved')
    expect(c.session.state.typing).toBe('bad three')
    expect(c.input.value).toBe('bad three')
  })

  it('undo(first-unresolved) 不丢弃其它槽未提交缓冲（探针 C）', () => {
    const { c, input } = mount()
    c.load('one two three')
    input.value = 'bad'
    input.fire('input')
    key(c, ' ')
    input.value = 'two'
    input.fire('input')
    key(c, ' ')
    input.value = 'thr'
    input.fire('input')
    key(c, 'Enter')
    c.undo('first-unresolved')
    expect(c.session.state.typing).toBe('bad')
    expect(c.input.value).toBe('bad')
    expect(c.session.state.texts[2]).toBe('thr')
  })

  it('autoJudge=false 填满后退格把末词放回 input.value', () => {
    const { c, input } = mount(false)
    c.load('one two three')
    for (const word of ['one', 'two', 'three']) {
      input.value = word
      input.fire('input')
      key(c, ' ')
    }
    key(c, 'Backspace')
    expect(c.session.state).toMatchObject({ cur: 2, typing: 'three', phase: 'typing' })
    expect(c.input.value).toBe('three')
  })

  it('checking 态 Space 触发 onNext', () => {
    const next = vi.fn()
    const { c } = mount()
    const anyC = c as unknown as { cb: { onNext?: () => void } }
    anyC.cb.onNext = next
    c.load('one')
    inputJudge(c)
    key(c, ' ')
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('检查态错槽带 tabindex，correct 槽不带', () => {
    const { c } = mount()
    c.load('one two three')
    const input = c.input as unknown as StubEl
    input.value = 'one bad'
    input.fire('input')
    key(c, ' ')
    key(c, 'Enter')
    expect(c.session.state.phase).toBe('checking')
    const html = slotsRow(c).innerHTML
    expect(/<span class="slot slot--filled slot-bad"[^>]*\btabindex="0"/.test(html)).toBe(true)
    expect(/<span class="slot slot-miss"[^>]*\btabindex="0"/.test(html)).toBe(true)
    expect(/<span class="slot slot--filled slot-ok"[^>]*\btabindex=/.test(html)).toBe(false)
  })

  it('检查态焦点在错槽上按 Enter 回改旧词并同步 input.value', () => {
    const { c } = mount()
    c.load('one two')
    const input = c.input as unknown as StubEl
    input.value = 'one bad'
    input.fire('input')
    key(c, ' ')
    const event = slotTarget(1)
    slotsRow(c).fire('keydown', {
      key: 'Enter',
      target: event.target,
      preventDefault: () => { event.prevented = true },
    })
    expect(c.session.state.phase).toBe('typing')
    expect(c.session.state.cur).toBe(1)
    expect(c.session.state.typing).toBe('bad')
    expect(c.input.value).toBe('bad')
    expect(event.prevented).toBe(true)
  })

  it('检查态焦点在错槽上按 Space 同 Enter 且不触发 onNext', () => {
    const next = vi.fn()
    const { c } = mount()
    const anyC = c as unknown as { cb: { onNext?: () => void } }
    anyC.cb.onNext = next
    c.load('one two')
    const input = c.input as unknown as StubEl
    input.value = 'one bad'
    input.fire('input')
    key(c, ' ')
    const event = slotTarget(1)
    slotsRow(c).fire('keydown', { key: ' ', target: event.target })
    expect(c.session.state.phase).toBe('typing')
    expect(c.session.state.cur).toBe(1)
    expect(c.input.value).toBe('bad')
    expect(next).not.toHaveBeenCalled()
  })

  it('Safari IME keyCode=229 不派发；compositionend 才应用输入', () => {
    const { c, input } = mount()
    c.load('bee')
    input.value = 'b'
    input.fire('keydown', { key: 'b', keyCode: 229 })
    expect(c.session.state.typing).toBe('')
    input.fire('compositionend')
    expect(c.session.state.typing).toBe('b')
  })

  it('KEY-008：wrong / miss / filled / skip 四类槽都带 role、tabindex 与非空 aria-label', () => {
    const checking = mount()
    checking.c.load('one two three')
    checking.input.value = 'one bad'
    checking.input.fire('input')
    key(checking.c, ' ')
    key(checking.c, 'Enter')
    const checkingHtml = slotsRow(checking.c).innerHTML
    expect(/<span class="slot slot--filled slot-bad"[^>]*role="button"[^>]*\btabindex="0"[^>]*aria-label="回改第 2 词：写成 two"/.test(checkingHtml)).toBe(true)
    expect(/<span class="slot slot-miss"[^>]*role="button"[^>]*\btabindex="0"[^>]*aria-label="回改第 3 词：漏词，答案是 three"/.test(checkingHtml)).toBe(true)

    const typing = mount()
    typing.c.load('one two three')
    key(typing.c, ' ')
    const typingHtml = slotsRow(typing.c).innerHTML
    expect(/<span class="slot slot--skip"[^>]*role="button"[^>]*\btabindex="0"[^>]*aria-label="回改第 1 词"/.test(typingHtml)).toBe(true)

    const filled = mount()
    filled.c.load('one two three')
    filled.input.value = 'one'
    filled.input.fire('input')
    key(filled.c, ' ')
    const filledHtml = slotsRow(filled.c).innerHTML
    expect(/<span class="slot slot--filled"[^>]*role="button"[^>]*\btabindex="0"[^>]*aria-label="回改第 1 词"/.test(filledHtml)).toBe(true)

    const skipped = mount()
    skipped.c.load('one two three')
    key(skipped.c, ' ')
    const skippedHtml = slotsRow(skipped.c).innerHTML
    expect(/<span class="slot slot--skip"[^>]*role="button"[^>]*\btabindex="0"[^>]*aria-label="回改第 1 词"/.test(skippedHtml)).toBe(true)

  })

  it('检查态漏槽显示正确拼写；打字态跳过槽仍不显示答案', () => {
    const { c } = mount()
    c.load('one two three')
    const input = c.input as unknown as StubEl
    input.value = 'one bad'
    input.fire('input')
    key(c, ' ')
    key(c, 'Enter')
    const checkingHtml = slotsRow(c).innerHTML
    expect(/<span class="slot slot-miss" data-act="slot-rewrite" role="button" tabindex="0" aria-label="回改第 3 词：漏词，答案是 three"/.test(checkingHtml)).toBe(true)
    expect(checkingHtml).toContain('<span class="ans">three</span>')
    expect(checkingHtml).toContain('<i class="mark">漏</i>')

    const typing = mount()
    typing.c.load('one two three')
    key(typing.c, ' ')
    const typingHtml = slotsRow(typing.c).innerHTML
    expect(/<span class="slot slot--skip"/.test(typingHtml)).toBe(true)
    expect(typingHtml).not.toContain('three')
  })

  it('KEY-008：打字态已填槽 Enter / Space 触发回改并同步 input.value', () => {
    for (const keyName of ['Enter', ' '] as const) {
      const { c, input } = mount()
      c.load('one two three')
      input.value = 'one'
      input.fire('input')
      key(c, ' ')
      const event = slotTarget(0)
      slotsRow(c).fire('keydown', {
        key: keyName,
        target: event.target,
        preventDefault: () => { event.prevented = true },
      })
      expect(c.session.state.phase).toBe('typing')
      expect(c.session.state.cur).toBe(0)
      expect(c.session.state.typing).toBe('one')
      expect(c.input.value).toBe('one')
      expect(event.prevented).toBe(true)
    }
  })

  it('KEY-008：input 上非 IME Tab 聚焦第一个可回改槽；无槽不拦截', () => {
    const { c, input } = mount()
    c.load('one two')
    input.value = 'one'
    input.fire('input')
    key(c, ' ')
    const row = slotsRow(c)
    const slot = new StubEl('span')
    row.focusableSlot = slot
    const preventDefault = vi.fn()
    input.fire('keydown', { key: 'Tab', preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(slot.focusCalls).toBe(1)

    row.focusableSlot = null
    const noSlotPreventDefault = vi.fn()
    input.fire('keydown', { key: 'Tab', preventDefault: noSlotPreventDefault })
    expect(noSlotPreventDefault).not.toHaveBeenCalled()
  })
})

function inputJudge(c: SlotInput): void {
  const input = c.input as unknown as StubEl
  input.value = 'one'
  input.fire('input')
  key(c, ' ')
}
