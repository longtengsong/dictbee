import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { mountMaskPlayback } from './mask-playback'
import type { MaskPlaybackAdapter } from './mask-playback'

type Listener = (event?: unknown) => void

class ElStub {
  tagName: string
  className = ''
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  textContent = ''
  value = ''
  type = ''
  min = ''
  max = ''
  step = ''
  disabled = false
  children: ElStub[] = []
  parent: ElStub | null = null
  isConnected = true
  listeners = new Map<string, Listener[]>()

  constructor(tagName = 'div') {
    this.tagName = tagName
  }

  appendChild<T extends ElStub>(child: T): T {
    child.parent = this
    this.children.push(child)
    return child
  }

  append(...children: ElStub[]): void {
    children.forEach((child) => this.appendChild(child))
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

  fire(type: string, event?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  remove(): void {
    this.isConnected = false
    if (this.parent) this.parent.children = []
  }
}

class VideoStub {
  currentTime = 0
  duration = Number.NaN
  listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
  }

  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length
  }
}

beforeEach(() => {
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => new ElStub(tag)),
  } as unknown as Document)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function adapterStub(): MaskPlaybackAdapter & {
  play: Mock
  pause: Mock
  resume: Mock
  setPlaying(playing: boolean): void
} {
  let playing = false
  const play = vi.fn(async () => {
    playing = true
  })
  const pause = vi.fn(() => {
    playing = false
  })
  return {
    play,
    pause,
    resume: pause,
    isPlaying: () => playing,
    setPlaying(value: boolean) {
      playing = value
    },
  }
}

function mount(duration = Number.NaN, currentTime = 0): {
  video: VideoStub
  adapter: ReturnType<typeof adapterStub>
  root: ElStub
  toggle: ElStub
  seek: ElStub
  time: ElStub
  handle: ReturnType<typeof mountMaskPlayback>
} {
  const host = new ElStub('div')
  const video = new VideoStub()
  video.duration = duration
  video.currentTime = currentTime
  const adapter = adapterStub()
  const handle = mountMaskPlayback(host as unknown as HTMLElement, video as unknown as HTMLVideoElement, adapter)
  const root = host.children[0]
  const toggle = root?.children.find((el) => el.dataset.mp === 'toggle') as ElStub
  const seek = root?.children.find((el) => el.dataset.mp === 'seek') as ElStub
  const time = root?.children.find((el) => el.className.includes('mp-time')) as ElStub
  if (!root || !toggle || !seek || !time) throw new Error('mask playback controls were not mounted')
  return { video, adapter, root, toggle, seek, time, handle }
}

describe('MSK-011：遮挡弹窗播放控件', () => {
  it('duration 非有限 → range disabled，timeupdate 仍刷新时间文案', () => {
    const { video, seek, time } = mount(Number.NaN, 0)
    expect(seek.disabled).toBe(true)
    expect(seek.max).toBe('0')
    expect(time.textContent).toBe('0:00')
    video.currentTime = 0.75
    video.fire('timeupdate')
    expect(seek.disabled).toBe(true)
    expect(time.textContent).toBe('0:01')
  })

  it('duration 有限 → range 可用并同步 max / 时间', () => {
    const { seek, time } = mount(2.5, 0)
    expect(seek.disabled).toBe(false)
    expect(seek.max).toBe('2500')
    expect(time.textContent).toBe('0:00 / 0:03')
  })

  it('range input → currentTime 同步为毫秒秒值', () => {
    const { video, seek } = mount(5)
    seek.value = '1500'
    seek.fire('input')
    expect(video.currentTime).toBe(1.5)
  })

  it('toggle 依据 isPlaying 调 play/pause 并刷新文案', async () => {
    const { video, adapter, toggle } = mount(5)
    expect(toggle.textContent).toBe('▶ 播放')
    toggle.fire('click')
    await Promise.resolve()
    await Promise.resolve()
    expect(adapter.play).toHaveBeenCalledTimes(1)
    video.fire('play')
    expect(toggle.textContent).toBe('⏸ 暂停')
    toggle.fire('click')
    await Promise.resolve()
    await Promise.resolve()
    expect(adapter.pause).toHaveBeenCalledTimes(1)
    video.fire('pause')
    expect(toggle.textContent).toBe('▶ 播放')
  })

  it('destroy 解绑事件并移除控件', () => {
    const { video, root, handle } = mount(5)
    handle.destroy()
    expect(root.isConnected).toBe(false)
    expect(video.listenerCount('timeupdate')).toBe(0)
    expect(video.listenerCount('loadedmetadata')).toBe(0)
  })
})
