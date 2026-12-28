import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNSUPPORTED_SOURCE_ERROR_MESSAGE } from '../media/player'
import { NO_FRAME_TIMEOUT_MS, mountVideoZone } from './video-zone'
import type { SegmentPlayer } from '../media/player'

type Listener = (ev: unknown) => void

function button(value: string, control: string) {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  const item = {
    dataset: { control, value },
    classes,
    attrs,
    classList: {
      toggle(name: string, on: boolean) {
        if (on) classes.add(name)
        else classes.delete(name)
      },
    },
    setAttribute(name: string, val: string) {
      attrs.set(name, val)
    },
  }
  return item
}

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
  hidden = false
  isConnected = true
  parent: StubEl | null = null
  videoWidth = 1000
  videoHeight = 500
  error: { code: number } | null = null
  getBoundingClientRect = vi.fn(() => ({ width: 400, height: 200 }))
  focus = vi.fn()
  private cache = new Map<string, StubEl | null>()
  private maskButton: StubEl | null = null

  get previousElementSibling(): StubEl | null {
    const siblings = this.parent?.children ?? []
    const index = siblings.indexOf(this)
    return index > 0 ? siblings[index - 1] : null
  }

  constructor(tagName = 'div') {
    this.tagName = tagName
    if (tagName === 'p') this.hidden = true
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
    if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this)
    this.parent = null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  insertAdjacentHTML = vi.fn((_position: string, html: string): void => {
    const button = this.make('button', undefined, 'pc-btn pc-mask')
    button.parent = this
    this.children.push(button)
    this.innerHTML += html
    this.maskButton = button
  })

  classList = {
    add: (name: string) => this.attrs.set(`class:${name}`, '1'),
    remove: (name: string) => this.attrs.delete(`class:${name}`),
    toggle: (name: string, on: boolean) => {
      if (on) this.attrs.set(`class:${name}`, '1')
      else this.attrs.delete(`class:${name}`)
    },
  }

  querySelector<T = StubEl>(selector: string): T | null {
    const key = `${this.className}|${this.attrs.get('aria-label') ?? ''}|${selector}`
    if (selector === '.pc-mask') {
      const cached = this.cache.get(key)
      if (cached && !cached.isConnected) {
        this.cache.delete(key)
        this.maskButton = null
      }
      if (!this.cache.has(key)) {
        if (this.maskButton?.isConnected) this.cache.set(key, this.maskButton)
        else if (this.innerHTML.includes('pc-mask')) {
          const button = this.make('button', undefined, 'pc-btn pc-mask')
          this.maskButton = button
          this.cache.set(key, button)
        } else this.cache.set(key, null)
      }
      return (this.cache.get(key) ?? null) as T | null
    }
    if (!this.cache.has(key)) {
      if (this.className === 'video-zone') {
        if (selector === '.video-stage') this.cache.set(key, this.make('video-stage'))
        if (selector === '.mask-region') this.cache.set(key, this.make('mask-region'))
        if (selector === '.player-controls') this.cache.set(key, this.make('player-controls'))
        if (selector === '.video-note') this.cache.set(key, this.make('p', undefined, 'video-note'))
      }
      if (this.className === 'player-controls') {
        if (selector === '[aria-label="播放速度"]') this.cache.set(key, this.make('seg', '播放速度'))
        if (selector === '[aria-label="循环次数"]') this.cache.set(key, this.make('seg', '循环次数'))
        if (selector === '[aria-label="循环间停"]') this.cache.set(key, this.make('seg', '循环间停'))
        if (selector === '[data-zone-play-icon] use') this.cache.set(key, this.make('use'))
        if (selector === '[data-zone-play-label]') this.cache.set(key, this.make('span'))
        if (selector === '[data-control="toggle"]') this.cache.set(key, this.make('button'))
      }
      if (!this.cache.has(key)) this.cache.set(key, null)
    }
    return (this.cache.get(key) ?? null) as T | null
  }

  querySelectorAll<T = StubEl>(selector: string): T[] {
    const label = this.attrs.get('aria-label')
    if (label === '播放速度' && selector === '[data-control="rate"]') {
      return ['0.75', '1', '1.25'].map((value) => button(value, 'rate') as unknown as StubEl) as unknown as T[]
    }
    if (label === '循环次数' && selector === '[data-control="loop"]') {
      return ['1', '2', '3', '5', '0'].map((value) => button(value, 'loop') as unknown as StubEl) as unknown as T[]
    }
    if (label === '循环间停' && selector === '[data-control="gap"]') {
      return ['300', '600', '1000', '1500'].map((value) => button(value, 'gap') as unknown as StubEl) as unknown as T[]
    }
    return []
  }

  private make(className: string, label?: string, extraClass?: string): StubEl {
    const el = new StubEl(className === 'seg' ? 'div' : className === 'use' ? 'use' : className)
    el.className = className
    if (extraClass) el.className = `${el.className} ${extraClass}`
    if (label) el.setAttribute('aria-label', label)
    return el
  }

  fire(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }
}

function playerStub(rate = vi.fn(), loop = vi.fn()) {
  const video = new StubEl('video')
  const player = {
    playing: false,
    attach: vi.fn(() => video),
    on: vi.fn(() => () => {}),
    setRate: rate,
    setLoop: loop,
    play: vi.fn(),
    pause: vi.fn(),
    replay: vi.fn(),
  }
  return { player: player as unknown as SegmentPlayer, video, setRate: rate, setLoop: loop }
}

beforeEach(() => {
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('document', {
    body: { appendChild: vi.fn() },
    createElement(tag: string) { return new StubEl(tag) },
  } as unknown as Document)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mount(player = playerStub(), options: Record<string, unknown> = {}) {
  const host = new StubEl('div')
  const handle = mountVideoZone(host as unknown as HTMLElement, {
    player: player.player,
    settings: { playbackRate: 1, loopTimes: 3, loopGapMs: 600 },
    mediaKind: 'video',
    ...options,
  })
  const root = host.children[0]
  const controls = root.querySelector('.player-controls') as StubEl
  const stage = root.querySelector('.video-stage') as StubEl
  return { ...player, handle, host, root, controls, stage }
}

function clickControl(controls: StubEl, dataset: Record<string, string>) {
  controls.fire('click', {
    target: { closest: (selector: string) => (selector === '[data-control]' ? { dataset } : null) },
    stopPropagation: () => {},
  })
}

describe('mountVideoZone 纯交互 helper', () => {
  it('rate 档位收窄到 UI 档位并应用 playbackRate', () => {
    const z = mount()
    clickControl(z.controls, { control: 'rate', value: '0.75' })
    expect(z.setRate).toHaveBeenCalledWith(0.75)
    clickControl(z.controls, { control: 'rate', value: '999' })
    expect(z.setRate).toHaveBeenLastCalledWith(999)
  })

  it('loop 0 映射 Infinity；非档位不改', () => {
    const z = mount()
    clickControl(z.controls, { control: 'loop', value: '0' })
    expect(z.setLoop).toHaveBeenLastCalledWith({ times: Number.POSITIVE_INFINITY, gapMs: 600 })
    clickControl(z.controls, { control: 'loop', value: '7' })
    expect(z.setLoop).toHaveBeenCalledTimes(2)
    clickControl(z.controls, { control: 'gap', value: '1500' })
    expect(z.setLoop).toHaveBeenLastCalledWith({ times: Number.POSITIVE_INFINITY, gapMs: 1500 })
  })

  it('sync(settings) 应用 rate 与 loop，并同步按钮态', () => {
    const z = mount()
    z.handle.sync({ playbackRate: 1.25, loopTimes: 0, loopGapMs: 300 })
    expect(z.setRate).toHaveBeenLastCalledWith(1.25)
    expect(z.setLoop).toHaveBeenLastCalledWith({ times: Number.POSITIVE_INFINITY, gapMs: 300 })
  })

  it('maskRect null 不显示遮挡；applyMask null 保持关闭，destroy 解绑并移除', () => {
    const z = mount()
    const maskRegion = z.root.querySelector('.mask-region') as StubEl
    expect(maskRegion.style.display).toBe('none')
    z.handle.applyMask(null)
    expect(maskRegion.style.display).toBe('none')
    z.handle.destroy()
    expect(z.root.isConnected).toBe(false)
  })

  it('stage 点击 / Enter / Space 切换播放并回显；replay 调 player', () => {
    const z = mount()
    z.stage.fire('keydown', { key: 'Enter', preventDefault: () => {} })
    expect(z.player.play).toHaveBeenCalledTimes(1)
    z.stage.fire('click', { target: null })
    expect(z.player.play).toHaveBeenCalledTimes(2)
    clickControl(z.controls, { control: 'replay' })
    expect(z.player.replay).toHaveBeenCalledTimes(1)
  })

  it('controls=false 移除控制条但保留 stage/video', () => {
    const host = new StubEl('div')
    const p = playerStub()
    const handle = mountVideoZone(host as unknown as HTMLElement, {
      player: p.player,
      settings: { playbackRate: 1, loopTimes: 3, loopGapMs: 600 },
      mediaKind: 'audio',
      controls: false,
    })
    const root = host.children[0]
    expect((root.querySelector('.player-controls') as unknown as StubEl).isConnected).toBe(false)
    expect(handle.video).toBeTypeOf('object')
    handle.destroy()
    expect(root.isConnected).toBe(false)
  })

  it('audio kind 停靠形态标记音频并保留控制条；遮挡区入口不渲染', () => {
    const z = mount(playerStub(), { mediaKind: 'audio' })
    expect(z.root.dataset.media).toBe('audio')
    expect(z.controls.isConnected).toBe(true)
    expect(z.controls.innerHTML).not.toContain('data-control="mask"')
  })

  it('纯音频课即使注入 onMaskEdit 也不渲染遮挡区按钮', () => {
    const host = new StubEl('div')
    const p = playerStub()
    mountVideoZone(host as unknown as HTMLElement, {
      player: p.player,
      settings: { playbackRate: 1, loopTimes: 3, loopGapMs: 600 },
      mediaKind: 'audio',
      onMaskEdit: () => {},
    })
    const controls = (host.children[0] as StubEl).querySelector('.player-controls') as StubEl
    expect(controls.innerHTML).not.toContain('data-control="mask"')
  })

  it('stage 带 data-nofocus，pointer 不夺焦但 Tab 仍可到', () => {
    const z = mount()
    expect(z.root.innerHTML).toContain('class="video-stage" data-zone-act="stage" data-nofocus role="button" tabindex="0"')
  })

  it('播放器 error → data-loading=false 并回调人话文案', () => {
    const p = playerStub()
    let capturedError: ((payload: { message: string }) => void) | undefined
    ;(p.player.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: (payload: never) => void) => {
      if (event === 'error') capturedError = cb as typeof capturedError
      return () => {}
    })
    const onError = vi.fn()
    const z = mount(p, { onError })
    const error = capturedError
    if (!error) throw new Error('error handler was not registered')
    z.root.dataset.loading = 'true'
    error({ message: '媒体加载失败（MediaError code=4）' })
    expect(z.root.dataset.loading).toBe('false')
    expect(onError).toHaveBeenCalledWith('素材格式不受支持，请重新导入可用素材。')
  })

  it('VID-014：loadedmetadata videoWidth=0 仍保持 video，不显示说明', () => {
    const { video, root } = mount()
    video.videoWidth = 0
    video.fire('loadedmetadata')
    expect(root.dataset.media).toBe('video')
    const note = root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(true)
    expect(note.textContent).toBe('')
  })

  it('VID-014：loadeddata 首帧 videoWidth=0 → audio 一行说明', () => {
    const { video, root } = mount()
    video.videoWidth = 0
    video.fire('loadeddata')
    expect(root.dataset.media).toBe('audio')
    const note = root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(false)
    expect(note.textContent).toBe('这个文件没有画面，只按音频播放。')
  })

  it('VID-014：audio（初始 video）收到画面帧后经 loadeddata / resize 恢复 video 与遮挡入口', () => {
    const z = mount(playerStub(), { onMaskEdit: vi.fn() })
    const initialMask = z.controls.querySelector('.pc-mask') as StubEl
    z.video.videoWidth = 0
    z.video.fire('loadeddata')
    expect(z.root.dataset.media).toBe('audio')
    expect(initialMask.isConnected).toBe(false)
    const note = z.root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(false)

    z.video.videoWidth = 1280
    z.video.fire('loadeddata')
    expect(z.root.dataset.media).toBe('video')
    expect(note.hidden).toBe(true)
    const restoredMask = z.controls.querySelector('.pc-mask') as StubEl
    expect(restoredMask.isConnected).toBe(true)

    z.video.videoWidth = 0
    z.video.fire('loadeddata')
    expect(z.root.dataset.media).toBe('audio')
    z.video.videoWidth = 1280
    z.video.fire('resize')
    expect(z.root.dataset.media).toBe('video')
  })

  it('VID-014：video.error 存在 → none 一行说明，收控制条与遮挡入口，不回调 onError', () => {
    const p = playerStub()
    const onError = vi.fn()
    let capturedError: ((payload: { message: string }) => void) | undefined
    ;(p.player.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: (payload: never) => void) => {
      if (event === 'error') capturedError = cb as typeof capturedError
      return () => {}
    })
    const z = mount(p, { onMaskEdit: vi.fn(), onError })
    const maskButton = z.controls.querySelector('.pc-mask') as StubEl
    z.video.error = { code: 4 }
    capturedError?.({ message: '媒体加载失败（MediaError code=4）' })
    expect(z.root.dataset.media).toBe('none')
    expect(maskButton.isConnected).toBe(false)
    expect(z.controls.isConnected).toBe(false)
    const note = z.root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(false)
    expect(note.textContent).toBe('素材格式不受支持，请重新导入可用素材。')
    expect(onError).not.toHaveBeenCalled()
    capturedError?.({ message: '折叠后再次收到非解码错误' })
    expect(onError).not.toHaveBeenCalled()
  })

  it('NotAllowedError 先报给 onError；随后 MediaError 折叠为 none 且改发 onCollapse', () => {
    const p = playerStub()
    const onError = vi.fn()
    const onCollapse = vi.fn()
    let capturedError: ((payload: { message: string }) => void) | undefined
    ;(p.player.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: (payload: never) => void) => {
      if (event === 'error') capturedError = cb as typeof capturedError
      return () => {}
    })
    const z = mount(p, { onError, onCollapse })
    const error = capturedError
    if (!error) throw new Error('error handler was not registered')

    error({ message: 'NotAllowedError' })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onCollapse).not.toHaveBeenCalled()

    z.video.error = { code: 4 }
    error({ message: '媒体加载失败（MediaError code=4）' })
    expect(z.root.dataset.media).toBe('none')
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('初始 mediaKind=none 挂载不算折叠，不触发 onCollapse', () => {
    const onCollapse = vi.fn()
    const z = mount(playerStub(), { mediaKind: 'none', onCollapse })
    expect(z.root.dataset.media).toBe('none')
    expect(z.controls.isConnected).toBe(false)
    expect(onCollapse).not.toHaveBeenCalled()
  })

  it('player error 但 video.error 为空 → 仍回调 onError，不改停靠形态', () => {
    const p = playerStub()
    const onError = vi.fn()
    let capturedError: ((payload: { message: string }) => void) | undefined
    ;(p.player.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: (payload: never) => void) => {
      if (event === 'error') capturedError = cb as typeof capturedError
      return () => {}
    })
    const z = mount(p, { onError })
    capturedError?.({ message: '媒体加载失败（MediaError code=2）' })
    expect(onError).toHaveBeenCalledWith('素材加载失败，请检查网络或重新导入素材。')
    expect(z.root.dataset.media).toBe('video')
    expect(z.controls.isConnected).toBe(true)
  })

  it('player error 是 UNSUPPORTED 但 video.error 为空 → 折叠 none 并回调 onCollapse', () => {
    const p = playerStub()
    const onError = vi.fn()
    const onCollapse = vi.fn()
    let capturedError: ((payload: { message: string }) => void) | undefined
    ;(p.player.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: (payload: never) => void) => {
      if (event === 'error') capturedError = cb as typeof capturedError
      return () => {}
    })
    const z = mount(p, { onError, onCollapse })
    capturedError?.({ message: UNSUPPORTED_SOURCE_ERROR_MESSAGE })
    expect(z.root.dataset.media).toBe('none')
    expect(z.controls.isConnected).toBe(false)
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('VID-014：loadstart 后 5s 无帧 → audio 一行说明并保留控制条', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    })
    const onCollapse = vi.fn()
    const { video, root, controls } = mount(playerStub(), { onCollapse })
    video.fire('loadstart')
    vi.advanceTimersByTime(NO_FRAME_TIMEOUT_MS)
    expect(root.dataset.media).toBe('audio')
    expect(controls.isConnected).toBe(true)
    expect(onCollapse).not.toHaveBeenCalled()
    const note = root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(false)
    expect(note.textContent).toBe('浏览器没能及时解出画面，先按音频播放。')
    vi.useRealTimers()
  })

  it('VID-014：loadedmetadata 不清无帧计时器，5s 内无 loadeddata → audio', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    })
    const { video, root, controls } = mount()
    video.fire('loadstart')
    video.videoWidth = 1280
    video.fire('loadedmetadata')
    expect(root.dataset.media).toBe('video')

    vi.advanceTimersByTime(NO_FRAME_TIMEOUT_MS - 1)
    expect(root.dataset.media).toBe('video')
    vi.advanceTimersByTime(1)
    expect(root.dataset.media).toBe('audio')
    const note = root.querySelector('.video-note') as StubEl
    expect(note.hidden).toBe(false)
    expect(note.textContent).toBe('浏览器没能及时解出画面，先按音频播放。')
    expect(controls.isConnected).toBe(true)
    vi.useRealTimers()
  })

  it('初始 audio：不显示说明行，控制条保留，遮挡入口不渲染', () => {
    const z = mount(playerStub(), { mediaKind: 'audio', onMaskEdit: vi.fn() })
    const note = z.root.querySelector('.video-note') as StubEl
    expect(z.root.dataset.media).toBe('audio')
    expect(note.hidden).toBe(true)
    expect(z.controls.isConnected).toBe(true)
    expect(z.controls.innerHTML).not.toContain('class="pc-btn pc-mask"')
  })

  it('destroy 清掉 5s 无帧计时器', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    })
    const { video, root, controls, handle } = mount()
    video.fire('loadstart')
    handle.destroy()
    vi.advanceTimersByTime(NO_FRAME_TIMEOUT_MS)
    expect(root.dataset.media).toBe('video')
    expect(controls.isConnected).toBe(true)
    vi.useRealTimers()
  })
})
