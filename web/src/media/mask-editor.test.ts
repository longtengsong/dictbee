import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountMaskEditor } from './mask-editor'

type Listener = (event?: unknown) => void

class EditorEl {
  tagName: string
  className = ''
  hidden = false
  disabled = false
  textContent = ''
  attrs = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  children: EditorEl[] = []
  parent: EditorEl | null = null
  isConnected = true
  clientLeft = 0
  clientTop = 0
  style = {} as unknown as CSSStyleDeclaration
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 } as DOMRect)

  constructor(tagName = 'div') {
    this.tagName = tagName
  }

  appendChild<T extends EditorEl>(child: T): T {
    child.parent = this
    this.children.push(child)
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mount() {
  const root = new EditorEl('div')
  const rect = new EditorEl('div')
  const hint = new EditorEl('div')
  const bar = new EditorEl('div')
  const cancel = new EditorEl('button')
  const clear = new EditorEl('button')
  const save = new EditorEl('button')
  bar.appendChild(cancel)
  bar.appendChild(clear)
  bar.appendChild(save)
  root.children.push(rect, hint, bar)
  Object.assign(root, {
    querySelector(selector: string): EditorEl | null {
      if (selector === '.mask-editor-rect') return rect
      if (selector === '.mask-editor-hint') return hint
      if (selector === '.mask-editor-bar') return bar
      if (selector === '[data-mask="cancel"]') return cancel
      if (selector === '[data-mask="clear"]') return clear
      if (selector === '[data-mask="save"]') return save
      return null
    },
  })

  const host = new EditorEl('div')
  host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 } as DOMRect)
  const video = {
    videoWidth: 320,
    videoHeight: 180,
    getBoundingClientRect: () => ({ left: 10, top: 5, width: 180, height: 90 } as DOMRect),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => {
      if (tag === 'div') return root
      return new EditorEl(tag)
    }),
  } as unknown as Document)

  const handle = mountMaskEditor({
    video: video as unknown as HTMLVideoElement,
    host: host as unknown as HTMLElement,
    initial: null,
    onSave: vi.fn(),
    onClear: vi.fn(),
    onCancel: vi.fn(),
    layerMode: 'embedded',
  })
  return { handle, root, rect, hint, cancel, clear, save }
}

describe('MaskEditor setWritable', () => {
  it('setWritable(false) 隐藏编辑层并禁用保存/清除，取消仍可用', () => {
    const { handle, root, rect, hint, cancel, clear, save } = mount()
    expect(root.hidden).toBe(false)
    expect(cancel.disabled).toBe(false)
    expect(clear.disabled).toBe(false)
    expect(save.disabled).toBe(false)

    handle.setWritable(false)
    expect(root.hidden).toBe(false)
    expect(rect.hidden).toBe(true)
    expect(hint.hidden).toBe(true)
    expect(cancel.disabled).toBe(false)
    expect(clear.disabled).toBe(true)
    expect(save.disabled).toBe(true)
  })

  it('setWritable(true) 恢复编辑与按钮', () => {
    const { handle, rect, hint, cancel, clear, save } = mount()
    handle.setWritable(false)
    handle.setWritable(true)
    expect(rect.hidden).toBe(false)
    expect(hint.hidden).toBe(false)
    expect(cancel.disabled).toBe(false)
    expect(clear.disabled).toBe(false)
    expect(save.disabled).toBe(false)
  })
})
