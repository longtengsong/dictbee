import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MaskRect } from '../core/types'
import { mountMaskEditor } from './mask-editor'

type Listener = (event?: unknown) => void

class EditorEl {
  tagName: string
  className = ''
  hidden = false
  disabled = false
  textContent = ''
  dataset = {} as DOMStringMap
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
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child)
    }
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

  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((item) => item !== this)
      this.parent = null
    }
  }

  closest(): EditorEl | null {
    return null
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

function mount(options: { initial?: MaskRect | null; barHost?: EditorEl } = {}) {
  const root = new EditorEl('div')
  root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 180 } as DOMRect)
  const rect = new EditorEl('div')
  const hint = new EditorEl('div')
  const bar = new EditorEl('div')
  bar.className = 'mask-editor-bar'
  const cancel = new EditorEl('button')
  const clear = new EditorEl('button')
  const save = new EditorEl('button')
  bar.appendChild(cancel)
  bar.appendChild(clear)
  bar.appendChild(save)
  for (const child of [rect, hint, bar]) {
    child.parent = root
    root.children.push(child)
  }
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
  const body = new EditorEl('body')
  const documentEvents = new Map<string, Listener[]>()
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => {
      if (tag === 'div') return root
      return new EditorEl(tag)
    }),
    body,
    addEventListener: vi.fn((type: string, listener: Listener) => {
      documentEvents.set(type, [...(documentEvents.get(type) ?? []), listener])
    }),
    removeEventListener: vi.fn((type: string, listener: Listener) => {
      documentEvents.set(type, (documentEvents.get(type) ?? []).filter((item) => item !== listener))
    }),
  } as unknown as Document)

  const handle = mountMaskEditor({
    video: video as unknown as HTMLVideoElement,
    host: host as unknown as HTMLElement,
    initial: options.initial ?? null,
    onSave: vi.fn(),
    onClear: vi.fn(),
    onCancel: vi.fn(),
    layerMode: 'embedded',
    ...(options.barHost ? { barHost: options.barHost as unknown as HTMLElement } : {}),
  })
  return { handle, root, rect, hint, cancel, clear, save, body, documentEvents }
}

function pointerEvent(
  props: { clientX: number; clientY: number; target?: unknown },
): PointerEvent {
  return {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: props.clientX,
    clientY: props.clientY,
    target: props.target,
    preventDefault: vi.fn(),
  } as unknown as PointerEvent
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

describe('MaskEditor blank-point gestures', () => {
  const initialRect: MaskRect = { x: 0.2, y: 0.3, w: 0.2, h: 0.2 }

  it('已有遮挡区时空白按下先中心对齐，拖动继续平移', () => {
    const { rect, hint, body, documentEvents, root } = mount({ initial: initialRect })
    expect(Number.parseFloat(rect.style.left)).toBeCloseTo(64, 6)
    expect(Number.parseFloat(rect.style.top)).toBeCloseTo(54, 6)
    expect(hint.textContent).toContain('轻点空白处把框移过去')

    const onDown = root.listeners.get('pointerdown')![0]
    onDown(pointerEvent({ clientX: 160, clientY: 90, target: root }))
    expect(rect.style.left).toBe('128px')
    expect(rect.style.top).toBe('72px')
    expect(rect.style.width).toBe('64px')
    expect(rect.style.height).toBe('36px')
    expect(body.dataset.maskGesture).toBe('move')

    const onMove = documentEvents.get('pointermove')![0]
    onMove(pointerEvent({ clientX: 96, clientY: 72 }))
    expect(Number.parseFloat(rect.style.left)).toBeCloseTo(64, 6)
    expect(Number.parseFloat(rect.style.top)).toBeCloseTo(54, 6)

    const onUp = documentEvents.get('pointerup')![0]
    onUp(pointerEvent({ clientX: 96, clientY: 72 }))
    expect(body.dataset.maskGesture).toBeUndefined()
  })

  it('已有遮挡区时空白拖动取消，恢复跳转前的原框', () => {
    const { rect, body, documentEvents, root } = mount({ initial: initialRect })
    const onDown = root.listeners.get('pointerdown')![0]
    onDown(pointerEvent({ clientX: 160, clientY: 90, target: root }))
    expect(rect.style.left).toBe('128px')
    expect(rect.style.top).toBe('72px')

    const onCancel = documentEvents.get('pointercancel')![0]
    onCancel(pointerEvent({ clientX: 160, clientY: 90 }))
    expect(rect.style.left).toBe('64px')
    expect(rect.style.top).toBe('54px')
    expect(rect.style.width).toBe('64px')
    expect(rect.style.height).toBe('36px')
    expect(body.dataset.maskGesture).toBeUndefined()
  })

  it('无遮挡区时空白轻点仍生成默认字幕带', () => {
    const { rect, hint, documentEvents, root } = mount()
    const onDown = root.listeners.get('pointerdown')![0]
    onDown(pointerEvent({ clientX: 160, clientY: 90, target: root }))
    expect(hint.textContent).toContain('轻点放一条默认字幕带')

    const onUp = documentEvents.get('pointerup')![0]
    onUp(pointerEvent({ clientX: 160, clientY: 90 }))
    expect(rect.style.left).toBe('32px')
    expect(rect.style.top).toBe('75.6px')
    expect(rect.style.width).toBe('256px')
    expect(rect.style.height).toBe('28.8px')
    expect(hint.textContent).toContain('轻点空白处把框移过去')
  })

  it('手势开始标记光标状态，结束或销毁时清除', () => {
    const { body, documentEvents, root } = mount()
    const onDown = root.listeners.get('pointerdown')![0]
    onDown(pointerEvent({ clientX: 160, clientY: 90, target: root }))
    expect(body.dataset.maskGesture).toBe('draw')

    const onUp = documentEvents.get('pointerup')![0]
    onUp(pointerEvent({ clientX: 160, clientY: 90 }))
    expect(body.dataset.maskGesture).toBeUndefined()

    const second = mount()
    const secondRoot = second.root
    secondRoot.listeners.get('pointerdown')![0](
      pointerEvent({ clientX: 160, clientY: 90, target: secondRoot }),
    )
    expect(second.body.dataset.maskGesture).toBe('draw')
    second.handle.destroy()
    expect(second.body.dataset.maskGesture).toBeUndefined()
    expect(body.dataset.maskGesture).toBeUndefined()
    expect(body.dataset.maskGesture).toBeUndefined()
  })
})

describe('MaskEditor barHost', () => {
  it('传 barHost 时操作栏挂在外部宿主，destroy 后无残留', () => {
    const { handle, root } = mount()
    expect(root.children.some((child) => child.className === 'mask-editor-bar')).toBe(true)
    handle.destroy()

    const barHost = new EditorEl('div')
    const external = mount({ barHost })
    expect(root.children.some((child) => child.className === 'mask-editor-bar')).toBe(false)
    expect(external.root.children.some((child) => child.className === 'mask-editor-bar')).toBe(false)
    expect(barHost.children.some((child) => child.className === 'mask-editor-bar')).toBe(true)
    external.handle.destroy()
    expect(barHost.children.some((child) => child.className === 'mask-editor-bar')).toBe(false)
  })
})
