import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armDanger } from './confirm'

type Listener = (ev: unknown) => void

function stubCtrl(): HTMLElement & {
  listeners: Map<string, Listener[]>
  attrs: Map<string, string>
  classes: Set<string>
  innerHTML: string
  fire: (type: string, ev?: Record<string, unknown>) => void
  focusCalls: number
} {
  const el = {
    listeners: new Map<string, Listener[]>(),
    attrs: new Map<string, string>(),
    classes: new Set<string>(['btn']),
    innerHTML: '<span>Delete</span>',
    focusCalls: 0,
    classList: {
      add(name: string) { el.classes.add(name) },
      remove(name: string) { el.classes.delete(name) },
      contains(name: string) { return el.classes.has(name) },
    },
    setAttribute(name: string, value: string) { el.attrs.set(name, value) },
    removeAttribute(name: string) { el.attrs.delete(name) },
    getAttribute(name: string) { return el.attrs.get(name) ?? null },
    addEventListener(type: string, fn: Listener) {
      const list = el.listeners.get(type) ?? []
      list.push(fn)
      el.listeners.set(type, list)
    },
    removeEventListener(type: string, fn: Listener) {
      el.listeners.set(type, (el.listeners.get(type) ?? []).filter((item) => item !== fn))
    },
    contains() { return true },
    focus() { el.focusCalls++ },
    fire(type: string, ev: Record<string, unknown> = {}) {
      for (const fn of el.listeners.get(type) ?? []) fn(ev)
    },
  } as unknown as HTMLElement & {
    listeners: Map<string, Listener[]>
    attrs: Map<string, string>
    classes: Set<string>
    innerHTML: string
    fire: (type: string, ev?: Record<string, unknown>) => void
    focusCalls: number
  }
  return el
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('armDanger', () => {
  it('第一次点击只武装，第二次执行；revert 立即回安全态', async () => {
    const ctrl = stubCtrl()
    const onConfirm = vi.fn()
    const handle = armDanger(ctrl, { confirmLabel: '确认删除', onConfirm, revertMs: 5000 })
    ctrl.fire('click')
    expect(onConfirm).not.toHaveBeenCalled()
    expect(ctrl.classes.has('armed')).toBe(true)
    expect(ctrl.getAttribute('aria-pressed')).toBe('true')
    expect(ctrl.innerHTML).toBe('<span>Delete</span>')
    expect((ctrl as unknown as { textContent?: string }).textContent).toBe('确认删除')
    ctrl.fire('click')
    await Promise.resolve()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(ctrl.classes.has('armed')).toBe(false)
    expect(ctrl.innerHTML).toBe('<span>Delete</span>')

    handle.revert()
    ctrl.fire('click')
    expect(ctrl.classes.has('armed')).toBe(false)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('失焦回安全态；超时回安全态后不执行', async () => {
    const ctrl = stubCtrl()
    const onConfirm = vi.fn()
    armDanger(ctrl, { confirmLabel: '确认', onConfirm, revertMs: 100 })
    ctrl.fire('click')
    expect(ctrl.classes.has('armed')).toBe(true)
    ctrl.fire('focusout')
    expect(ctrl.classes.has('armed')).toBe(false)
    ctrl.fire('click')
    expect(ctrl.classes.has('armed')).toBe(true)
    vi.advanceTimersByTime(100)
    expect(ctrl.classes.has('armed')).toBe(false)
    ctrl.fire('click')
    expect(ctrl.classes.has('armed')).toBe(true)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('async confirm busy 期间重复点击只执行一次；revert 解绑监听', async () => {
    const ctrl = stubCtrl()
    const resolvers: Array<() => void> = []
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { resolvers.push(resolve) }))
    const handle = armDanger(ctrl, { confirmLabel: '确认', onConfirm, revertMs: 5000 })
    ctrl.fire('click')
    ctrl.fire('click')
    resolvers[0]?.()
    await Promise.resolve()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    handle.revert()
    ctrl.fire('click')
    expect(ctrl.classes.has('armed')).toBe(false)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
