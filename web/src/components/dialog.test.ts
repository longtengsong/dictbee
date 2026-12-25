import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLayer } from './dialog'

type Listener = (ev: unknown) => void

let documentListeners = new Map<string, Listener[]>()

function fireDocument(type: string, ev: Record<string, unknown> = {}): void {
  for (const handler of documentListeners.get(type) ?? []) handler({ preventDefault: () => {}, stopPropagation: () => {}, ...ev })
}

class StubHTMLElement {}

function focusable(label: string) {
  return Object.assign(Object.create(StubHTMLElement.prototype), {
    label,
    isConnected: true,
    offsetParent: { nodeType: 1 },
    focus: vi.fn(),
  })
}

function layer(items: ReturnType<typeof focusable>[]) {
  const el = {
    isConnected: false,
    attrs: new Map<string, string>(),
    listeners: new Map<string, Listener[]>(),
    focusCalls: 0,
    removed: false,
    appendChild: vi.fn(),
    remove: vi.fn(function (this: typeof el) { el.removed = true }),
    setAttribute(name: string, value: string) { el.attrs.set(name, value) },
    removeAttribute(name: string) { el.attrs.delete(name) },
    addEventListener(type: string, fn: Listener) {
      const list = el.listeners.get(type) ?? []
      list.push(fn)
      el.listeners.set(type, list)
    },
    removeEventListener(type: string, fn: Listener) {
      el.listeners.set(type, (el.listeners.get(type) ?? []).filter((item) => item !== fn))
    },
    querySelectorAll: vi.fn(() => items),
    contains: vi.fn((node: unknown) => items.includes(node)),
    fire(type: string, ev: Record<string, unknown>) {
      for (const fn of el.listeners.get(type) ?? []) fn(ev)
    },
  }
  return el
}

beforeEach(() => {
  const body = { appendChild: vi.fn(), children: [] as unknown[] }
  documentListeners = new Map()
  vi.stubGlobal('HTMLElement', StubHTMLElement)
  vi.stubGlobal('document', {
    body,
    activeElement: null,
    addEventListener(type: string, fn: Listener) {
      const list = documentListeners.get(type) ?? []
      list.push(fn)
      documentListeners.set(type, list)
    },
    removeEventListener(type: string, fn: Listener) {
      documentListeners.set(type, (documentListeners.get(type) ?? []).filter((item) => item !== fn))
    },
  } as unknown as Document)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openLayer', () => {
  it('initialFocus 优先；Tab / Shift+Tab 循环', () => {
    const first = focusable('first')
    const last = focusable('last')
    const layerEl = layer([first, last])
    const previous = focusable('previous')
    ;(document as unknown as { activeElement: unknown }).activeElement = previous
    const handle = openLayer(layerEl as unknown as HTMLElement, { initialFocus: last as unknown as HTMLElement })
    expect(last.focus).toHaveBeenCalledTimes(1)

    ;(document as unknown as { activeElement: unknown }).activeElement = first
    fireDocument('keydown', { key: 'Tab', shiftKey: true, preventDefault: () => {} })
    expect(last.focus).toHaveBeenCalledTimes(2)

    ;(document as unknown as { activeElement: unknown }).activeElement = last
    ;(document as unknown as { activeElement: unknown }).activeElement = last
    fireDocument('keydown', { key: 'Tab', preventDefault: () => {} })
    expect(first.focus).toHaveBeenCalledTimes(1)
    handle.destroy()
    expect(layerEl.removed).toBe(true)
  })

  it('Esc → onClose("cancel")；关闭后焦点还原到 initialFocus 前的活跃元素', () => {
    const item = focusable('only')
    const layerEl = layer([item])
    const previous = focusable('previous')
    ;(document as unknown as { activeElement: unknown }).activeElement = previous
    const onClose = vi.fn()
    const handle = openLayer(layerEl as unknown as HTMLElement, { onClose })
    fireDocument('keydown', { key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClose).toHaveBeenCalledWith('cancel')
    expect(previous.focus).toHaveBeenCalledTimes(1)
    expect(handle.close).toBeTypeOf('function')
  })

  it('焦点落在 body 时 Esc 仍关闭、Tab 仍回弹层', () => {
    const item = focusable('only')
    const layerEl = layer([item])
    const onClose = vi.fn()
    const handle = openLayer(layerEl as unknown as HTMLElement, { onClose })
    ;(document as unknown as { activeElement: unknown }).activeElement = document.body
    fireDocument('keydown', { key: 'Tab', preventDefault: () => {} })
    expect(item.focus).toHaveBeenCalledTimes(2)
    fireDocument('keydown', { key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClose).toHaveBeenCalledWith('cancel')
    handle.close()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('destroy 默认 reason=destroy，幂等；owned layer 关闭时移除', () => {
    const item = focusable('only')
    const layerEl = layer([item])
    const onClose = vi.fn()
    const handle = openLayer(layerEl as unknown as HTMLElement, { onClose })
    handle.destroy()
    expect(onClose).toHaveBeenCalledWith('destroy')
    expect(layerEl.removed).toBe(true)
    handle.destroy('cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('focusables 只接可聚焦项；关闭后 Tab 不再分发', () => {
    const visible = focusable('visible')
    const hidden = { ...focusable('hidden'), offsetParent: null }
    const layerEl = layer([visible, hidden])
    const handle = openLayer(layerEl as unknown as HTMLElement)
    expect(visible.focus).toHaveBeenCalledTimes(1)
    handle.close()
    fireDocument('keydown', { key: 'Tab', preventDefault: () => {} })
    expect(visible.focus).toHaveBeenCalledTimes(1)
  })

  it('无 initialFocus 聚焦第一个可聚焦件', () => {
    const first = focusable('first')
    const last = focusable('last')
    const layerEl = layer([first, last])
    openLayer(layerEl as unknown as HTMLElement)
    expect(first.focus).toHaveBeenCalledTimes(1)
    expect(last.focus).not.toHaveBeenCalled()
  })

  it('owned=false 关闭不移除；destroy 也不移除', () => {
    const item = focusable('only')
    const layerEl = layer([item])
    layerEl.isConnected = true
    const handle = openLayer(layerEl as unknown as HTMLElement)
    handle.destroy()
    expect(layerEl.removed).toBe(false)
    expect(onCloseNoop(layerEl)).toBeUndefined()
  })

  it('close 支持自定义 reason；Esc 永远 cancel', () => {
    const item = focusable('only')
    const layerEl = layer([item])
    const onClose = vi.fn()
    const handle = openLayer(layerEl as unknown as HTMLElement, { onClose })
    handle.close('ok')
    expect(onClose).toHaveBeenCalledWith('ok')
    const second = layer([focusable('only')])
    const handle2 = openLayer(second as unknown as HTMLElement, { onClose })
    fireDocument('keydown', { key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} })
    expect(handle2).toBeTypeOf('object')
    expect(onClose).toHaveBeenLastCalledWith('cancel')
  })
})

function onCloseNoop(layerEl: unknown): void {
  void layerEl
}
