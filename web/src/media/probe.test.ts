import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { MEDIA_PROBE_TIMEOUT_MS, probeMedia } from './probe'

type Listener = (event?: unknown) => void

class VideoStub {
  preload = ''
  muted = false
  src = ''
  duration = Number.NaN
  videoWidth = 0
  videoHeight = 0
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = ''
  })
  load = vi.fn()
  private listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
  }

  fire(type: string, event?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mountProbe(url = 'blob:media', timeoutMs?: number): Promise<{
  promise: Promise<Parameters<typeof expect>[0]>
  video: VideoStub
  setTimeout: Mock
}> {
  const videos: VideoStub[] = []
  const setTimeout = vi.fn(globalThis.setTimeout)
  const documentStub = {
    createElement: vi.fn((tag: string) => {
      const video = new VideoStub()
      if (tag === 'video') videos.push(video)
      return video
    }),
  }
  vi.stubGlobal('document', documentStub as unknown as Document)
  vi.stubGlobal('window', { setTimeout, clearTimeout: globalThis.clearTimeout })
  const promise = timeoutMs === undefined ? probeMedia(url) : probeMedia(url, timeoutMs)
  const video = videos[0]
  if (!video) throw new Error('probe did not create a video')
  expect(video.preload).toBe('auto')
  expect(video.muted).toBe(true)
  expect(video.src).toBe(url)
  expect(video.load).toHaveBeenCalledTimes(1)
  expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), timeoutMs ?? MEDIA_PROBE_TIMEOUT_MS)
  return { promise, video, setTimeout }
}

describe('IMP-016：probeMedia', () => {
  it('loadeddata → 可播放，并记录元数据与画面轨；结束后释放 video', async () => {
    const { promise, video } = await mountProbe()
    video.duration = 2.5
    video.videoWidth = 1280
    video.videoHeight = 720
    video.fire('loadedmetadata')
    video.fire('loadeddata')
    await expect(promise).resolves.toEqual({
      playable: true,
      hasVideo: true,
      durationMs: 2500,
      reason: null,
    })
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
    expect(video.src).toBe('')
    expect(video.load).toHaveBeenCalledTimes(2)
    expect(video.listenerCount('loadedmetadata')).toBe(0)
    expect(video.listenerCount('loadeddata')).toBe(0)
    expect(video.listenerCount('error')).toBe(0)
  })

  it('loadeddata 早于 metadata 也可播放，hasVideo=false', async () => {
    const { promise, video } = await mountProbe()
    video.fire('loadeddata')
    await expect(promise).resolves.toEqual({ playable: true, hasVideo: false, durationMs: 0, reason: null })
  })

  it('error → 不可播放 reason=error，不沿用已得元数据', async () => {
    const { promise, video } = await mountProbe()
    video.duration = 3
    video.videoWidth = 1920
    video.fire('loadedmetadata')
    video.fire('error')
    await expect(promise).resolves.toEqual({ playable: false, hasVideo: false, durationMs: 0, reason: 'error' })
  })

  it('超时 → reason=timeout，并携带已得元数据', async () => {
    const { promise, video } = await mountProbe()
    video.duration = 4.25
    video.videoWidth = 0
    video.fire('loadedmetadata')
    vi.advanceTimersByTime(MEDIA_PROBE_TIMEOUT_MS)
    await expect(promise).resolves.toEqual({ playable: false, hasVideo: false, durationMs: 4250, reason: 'timeout' })
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
    expect(video.load).toHaveBeenCalledTimes(2)
  })

  it('loadeddata/error 先到后，超时不再触发二次结果', async () => {
    const { promise, video } = await mountProbe()
    video.fire('loadeddata')
    await expect(promise).resolves.toMatchObject({ playable: true })
    video.fire('error')
    vi.advanceTimersByTime(MEDIA_PROBE_TIMEOUT_MS)
    expect(video.load).toHaveBeenCalledTimes(2)
  })
})
