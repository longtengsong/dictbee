import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { initSettingsPanel } from './settings-panel'
import { SETTINGS_EVENT } from '../core/settings'
import { openLayer } from '../components/dialog'
import { getSettings, setSetting } from '../storage/repo'
import { DEFAULT_SETTINGS } from '../storage/settings'

vi.mock('../components/dialog', () => {
  const calls: Array<{ root: unknown; options: Record<string, unknown> }> = []
  return {
    openLayer: vi.fn((root: unknown, options: Record<string, unknown> = {}) => {
      calls.push({ root, options })
      return {
        close: (reason?: string) => (options.onClose as (reason: string) => void)?.(reason ?? 'ok'),
        destroy: (reason?: string) => (options.onClose as (reason: string) => void)?.(reason ?? 'destroy'),
      }
    }),
  }
})
vi.mock('../storage/repo', () => ({
  getSettings: vi.fn(),
  setSetting: vi.fn(),
}))

type Listener = (ev: unknown) => void

interface StubEl {
  tagName: string
  className: string
  children: StubEl[]
  dataset: Record<string, string>
  attrs: Map<string, string>
  listeners: Map<string, Listener[]>
  innerHTML: string
  textContent: string
  hidden: boolean
  disabled: boolean
  isConnected: boolean
  parent: StubEl | null
  appendChild(child: StubEl): StubEl
  remove(): void
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  toggleAttribute(name: string, force?: boolean): void
  classList: {
    add(name: string): void
    remove(name: string): void
    contains(name: string): boolean
    toggle(name: string, force?: boolean): void
  }
  addEventListener(type: string, handler: Listener): void
  removeEventListener(type: string, handler: Listener): void
  querySelector(selector: string): StubEl | null
  querySelectorAll(selector: string): StubEl[]
  fire(type: string, event?: unknown): void
  savedEl: StubEl
  controlEls: StubEl[]
}

function element(tag = 'div'): StubEl {
  const el = {
    tagName: tag,
    className: '',
    children: [] as ReturnType<typeof element>[],
    dataset: {} as Record<string, string>,
    attrs: new Map<string, string>(),
    listeners: new Map<string, Listener[]>(),
    innerHTML: '',
    textContent: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    parent: null as unknown as ReturnType<typeof element> | null,
    appendChild(child: ReturnType<typeof element>) {
      child.parent = el
      el.children.push(child)
      return child
    },
    remove() {
      el.isConnected = false
    },
    setAttribute(name: string, value: string) { el.attrs.set(name, value) },
    getAttribute(name: string) { return el.attrs.get(name) ?? null },
    toggleAttribute(name: string, force?: boolean) {
      if (force === undefined) el.attrs.has(name) ? el.attrs.delete(name) : el.attrs.set(name, '')
      else if (force) el.attrs.set(name, '')
      else el.attrs.delete(name)
    },
    classList: {
      add(name: string) { el.attrs.set(`class:${name}`, '') },
      remove(name: string) { el.attrs.delete(`class:${name}`) },
      contains(name: string) { return el.attrs.has(`class:${name}`) },
      toggle(name: string, force?: boolean) {
        const active = force ?? !el.attrs.has(`class:${name}`)
        if (active) el.attrs.set(`class:${name}`, '')
        else el.attrs.delete(`class:${name}`)
      },
    },
    addEventListener(type: string, handler: Listener) {
      const list = el.listeners.get(type) ?? []
      list.push(handler)
      el.listeners.set(type, list)
    },
    removeEventListener(type: string, handler: Listener) {
      el.listeners.set(type, (el.listeners.get(type) ?? []).filter((item) => item !== handler))
    },
    querySelector(selector: string) {
      if (selector === '.settings-panel') return el.children[1] ?? null
      if (selector === '[data-ref="set-saved"]') return el.savedEl
      return null
    },
    querySelectorAll(selector: string) {
      return selector === '[data-set-key]' ? el.controlEls : []
    },
    fire(type: string, event: unknown = {}) {
      for (const handler of el.listeners.get(type) ?? []) handler(event)
    },
    savedEl: null as unknown as StubEl,
    controlEls: [] as StubEl[],
  }
  return el
}

function clickTarget(dataset: Record<string, string>) {
  return {
    closest: (selector: string) => (selector.includes('[data-set-') ? { dataset, hasAttribute: () => false } : null),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  ;(getSettings as Mock).mockResolvedValue({ ...DEFAULT_SETTINGS })
  ;(setSetting as Mock).mockResolvedValue(undefined)
  const body = element('body')
  const gear = element('button')
  const saved = element('span')
  const panel = element('section')
  const root = element('div')
  root.savedEl = saved
  root.controlEls = []
  root.querySelector = (selector: string) => {
    if (selector === '.settings-panel') return panel
    if (selector === '[data-ref="set-saved"]') return saved
    return null
  }
  vi.stubGlobal('document', {
    body,
    createElement(tag: string) {
      if (tag === 'div') return root
      return element(tag)
    },
    getElementById: (id: string) => (id === 'settings-btn' ? gear : null),
  } as unknown as Document)
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    callback()
    return 0
  })
  ;(globalThis as unknown as { __settingsTest?: { body: ReturnType<typeof element>; gear: ReturnType<typeof element>; root: ReturnType<typeof element>; saved: ReturnType<typeof element>; panel: ReturnType<typeof element> } }).__settingsTest = { body, gear, root, saved, panel }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function fixture() {
  return (globalThis as unknown as { __settingsTest: { body: ReturnType<typeof element>; gear: ReturnType<typeof element>; root: ReturnType<typeof element>; saved: ReturnType<typeof element>; panel: ReturnType<typeof element> } }).__settingsTest
}

describe('settings panel', () => {
  it('齿轮打开面板用 openLayer，改动即存广播；Esc 关闭回安全态', async () => {
    const events: unknown[] = []
    let settingsListener: ((event: CustomEvent) => void) | null = null
    ;(window as unknown as { addEventListener: Mock }).addEventListener.mockImplementation((type: string, handler: (event: CustomEvent) => void) => {
      if (type === SETTINGS_EVENT) settingsListener = handler
    })
    ;(window as unknown as { dispatchEvent: (event: CustomEvent) => void }).dispatchEvent = (event: CustomEvent) => {
      if (event.type === SETTINGS_EVENT && settingsListener) settingsListener(event)
      return true
    }
    ;(window as unknown as { addEventListener: (type: string, handler: (event: CustomEvent) => void) => void })
      .addEventListener(SETTINGS_EVENT, (event) => events.push(event))
    const { body, gear, root, panel } = fixture()
    initSettingsPanel()
    gear.fire('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(root.hidden).toBe(true)
    expect(root.classList.contains('open')).toBe(true)
    expect(panel.innerHTML).toContain('设置')
    expect(openLayer).toHaveBeenCalledWith(root, expect.objectContaining({ initialFocus: panel }))
    expect(gear.getAttribute('aria-expanded')).toBe('true')
    root.fire('click', { target: clickTarget({ setKey: 'autoJudge' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(setSetting).toHaveBeenCalledWith('autoJudge', false)
    expect(events).toHaveLength(1)
    expect((events[0] as CustomEvent).detail).toMatchObject({ autoJudge: false })
    expect(root.savedEl.textContent).toBe('已保存 ✓')
    const layer = (openLayer as Mock).mock.results.at(-1)!.value as { close: (reason?: string) => void }
    layer.close('cancel')
    expect(root.classList.contains('open')).toBe(false)
    expect(gear.getAttribute('aria-expanded')).toBe('false')
    expect(body.children).toContain(root)
  })

  it('打开面板后选中态数量与 aria-checked 完全一致', async () => {
    await vi.resetModules()
    const { initSettingsPanel } = await import('./settings-panel')
    const { gear, panel } = fixture()
    initSettingsPanel()
    gear.fire('click')
    await vi.advanceTimersByTimeAsync(0)
    const onCount = (panel.innerHTML.match(/ class="[^"]*\bon\b"/g) ?? []).length
    const checkedCount = (panel.innerHTML.match(/aria-checked="true"/g) ?? []).length
    expect(onCount).toBeGreaterThan(0)
    expect(onCount).toBe(checkedCount)
  })

  it('setSetting 拒绝时回滚控件并显示失败文案', async () => {
    await vi.resetModules()
    const { initSettingsPanel } = await import('./settings-panel')
    ;(setSetting as Mock).mockRejectedValueOnce(new Error('IndexedDB closed'))
    const { gear, root } = fixture()
    const control = element('button')
    control.dataset.setKey = 'autoJudge'
    root.controlEls = [control]
    initSettingsPanel()
    gear.fire('click')
    await vi.advanceTimersByTimeAsync(0)
    root.fire('click', { target: clickTarget({ setKey: 'autoJudge' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(setSetting).toHaveBeenCalledWith('autoJudge', false)
    expect(root.savedEl.textContent).toContain('保存失败：IndexedDB closed')
    expect(root.controlEls[0].classList.contains('on')).toBe(true)
    expect(root.controlEls[0].getAttribute('aria-checked')).toBe('true')
  })

  it('persist 返回 false 时不显示已保存', async () => {
    await vi.resetModules()
    const { initSettingsPanel } = await import('./settings-panel')
    vi.stubGlobal('navigator', { storage: { persist: vi.fn(async () => false) } })
    const { gear, root } = fixture()
    initSettingsPanel()
    gear.fire('click')
    await vi.advanceTimersByTimeAsync(0)
    root.fire('click', { target: clickTarget({ setAct: 'request-persist' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.savedEl.textContent).toBe('浏览器暂未授予持久化（多次使用后通常会放行）')
  })

})
