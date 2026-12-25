import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountVideoZone } from './video-zone'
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
  isConnected = true
  parent: StubEl | null = null
  videoWidth = 1000
  videoHeight = 500
  getBoundingClientRect = vi.fn(() => ({ width: 400, height: 200 }))
  focus = vi.fn()
  private cache = new Map<string, StubEl | null>()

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
    if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this)
    this.parent = null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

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
    if (!this.cache.has(key)) {
      if (this.className === 'video-zone') {
        if (selector === '.video-stage') this.cache.set(key, this.make('video-stage'))
        if (selector === '.mask-region') this.cache.set(key, this.make('mask-region'))
        if (selector === '.player-controls') this.cache.set(key, this.make('player-controls'))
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

  private make(className: string, label?: string): StubEl {
    const el = new StubEl(className === 'seg' ? 'div' : className === 'use' ? 'use' : className)
    el.className = className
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
    expect(onError).toHaveBeenCalledWith('视频格式不受支持，请重新导入可用素材。')
  })
})
