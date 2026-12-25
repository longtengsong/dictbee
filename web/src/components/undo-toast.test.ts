import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UndoToastHandle, UndoToastOptions } from './undo-toast'

let showUndoToast: (options: UndoToastOptions) => UndoToastHandle

type Listener = (ev: unknown) => void

class StubEl {
  tagName: string
  className = ''
  children: StubEl[] = []
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  style: Record<string, string> = {}
  textContent = ''
  innerHTML = ''
  isConnected = true
  parent: StubEl | null = null
  hidden = false
  disabled = false
  private cache = new Map<string, StubEl | null>()

  constructor(tagName = 'div') {
    this.tagName = tagName
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  appendChild<T extends StubEl>(child: T): T {
    child.parent = this
    this.children.push(child)
    return child
  }

  remove(): void {
    this.isConnected = false
    if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this)
    this.parent = null
  }

  hasChildNodes(): boolean {
    return this.children.length > 0
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  querySelector<T = StubEl>(selector: string): T | null {
    const key = selector
    if (!this.cache.has(key)) {
      const cls = selector.replace(/^\./, '')
      if (selector.startsWith('.')) this.cache.set(key, new StubEl(cls === 'undo-toast-btn' ? 'button' : 'div'))
      else this.cache.set(key, null)
    }
    return (this.cache.get(key) ?? null) as T | null
  }

  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault: () => {} })
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-01-01T00:00:00Z')
  const body = new StubEl('body')
  const documentStub = {
    body,
    createElement(tag: string): StubEl {
      return new StubEl(tag)
    },
  } as unknown as Document
  const windowStub = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  vi.stubGlobal('document', documentStub)
  vi.stubGlobal('window', windowStub)
  return (async () => {
    vi.resetModules()
    ;({ showUndoToast } = await import('./undo-toast') as { showUndoToast: (options: Parameters<typeof showUndoToast>[0]) => UndoToastHandle })
  })()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function currentToast(): StubEl {
  const body = (document as unknown as { body: StubEl }).body
  const stack = body.children.at(-1)
  if (!stack) throw new Error('toast stack missing')
  return stack.children.at(-1) as StubEl
}

describe('showUndoToast', () => {
  it('出现、撤销回调后移除、自动消失、dismiss 手动移除', async () => {
    const onUndo = vi.fn()
    const handle = showUndoToast({ message: '已删除', undoLabel: '撤销删除', onUndo, durationMs: 1000 })
    const toast = currentToast()
    expect(toast.querySelector('.undo-toast-message')?.textContent).toBe('已删除')
    const btn = toast.querySelector('.undo-toast-btn') as StubEl
    expect(btn.textContent).toBe('撤销删除')
    handle.undo()
    await Promise.resolve()
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(toast.isConnected).toBe(false)

    showUndoToast({ message: 'second', onUndo, durationMs: 1000 })
    const second = currentToast()
    vi.advanceTimersByTime(1000)
    expect(second.isConnected).toBe(false)

    const thirdHandle = showUndoToast({ message: 'third', onUndo, durationMs: 1000 })
    const third = currentToast()
    thirdHandle.dismiss()
    expect(third.isConnected).toBe(false)
  })

  it('无 onUndo 时按钮隐藏；多条 toast 并存且互不覆盖', () => {
    const body = (document as unknown as { body: StubEl }).body
    const a = showUndoToast({ message: 'A', durationMs: 5000 })
    const b = showUndoToast({ message: 'B', onUndo: () => {}, durationMs: 5000 })
    const stack = body.children.at(-1) as StubEl
    expect(stack.children).toHaveLength(2)
    const toastB = currentToast()
    expect(toastB.querySelector('.undo-toast-message')?.textContent).toBe('B')
    expect(toastB.querySelector('.undo-toast-btn')?.hidden).toBe(false)
    a.dismiss()
    expect(stack.children).toHaveLength(1)
    b.dismiss()
    expect(stack.isConnected).toBe(false)

    showUndoToast({ message: 'status only', durationMs: 5000 })
    const toast = currentToast()
    expect(toast.querySelector('.undo-toast-btn')?.hidden).toBe(true)
  })

  it('durationMs=0 立即移除；undo busy 期间重复点击不重复回调', async () => {
    const onUndo = vi.fn().mockResolvedValue(undefined)
    const handle = showUndoToast({ message: 'zero', onUndo, durationMs: 0 })
    handle.undo()
    handle.undo()
    await Promise.resolve()
    await Promise.resolve()
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect((document as unknown as { body: StubEl }).body.children).toHaveLength(0)
  })

  it('自动倒计时文案不超过 duration；progress 逐步缩短', () => {
    showUndoToast({ message: 'count', onUndo: () => {}, durationMs: 3000 })
    const toast = currentToast()
    expect(toast.querySelector('.undo-toast-count')?.textContent).toBe('3s')
    expect(toast.querySelector('.undo-toast-progress')?.style.width).toBe('100%')
    vi.advanceTimersByTime(1000)
    expect(toast.querySelector('.undo-toast-count')?.textContent).toBe('2s')
    expect(toast.querySelector('.undo-toast-progress')?.style.width).toBe('66.66666666666666%')
  })
})
