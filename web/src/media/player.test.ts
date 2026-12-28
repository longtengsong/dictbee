/**
 * SegmentPlayer 纯函数单测（§6 U7）。
 * DOM 播放逻辑不引 jsdom（§1.1 纪律：DOM 行为由 E2E 与听写页真机走查覆盖），
 * 这里只测从 player.ts 导出的纯判定：变速合法域、时钟文案、区间规整。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MIN_RANGE_MS,
  SegmentPlayer,
  UNSUPPORTED_SOURCE_ERROR_MESSAGE,
  clampRate,
  fmtClock,
  needsSeek,
  normalizeRange,
  shouldPauseSync,
} from './player'

describe('clampRate（变速合法域 0.5–2.0）', () => {
  it('界内原样返回', () => {
    expect(clampRate(0.5)).toBe(0.5)
    expect(clampRate(1)).toBe(1)
    expect(clampRate(1.25)).toBe(1.25)
    expect(clampRate(2)).toBe(2)
  })

  it('越界收敛到边界', () => {
    expect(clampRate(0.2)).toBe(0.5)
    expect(clampRate(3)).toBe(2)
    expect(clampRate(-1)).toBe(0.5)
  })

  it('非有限值回退 1.0（不把播放器卡死在非法速率）', () => {
    expect(clampRate(Number.NaN)).toBe(1)
    expect(clampRate(Number.POSITIVE_INFINITY)).toBe(1)
  })
})

describe('fmtClock（设计稿 chip 口径 m:ss）', () => {
  it('零与分钟进位', () => {
    expect(fmtClock(0)).toBe('0:00')
    expect(fmtClock(44_000)).toBe('0:44')
    expect(fmtClock(61_000)).toBe('1:01')
    expect(fmtClock(372_000)).toBe('6:12')
  })

  it('秒数四舍五入、负值钳 0', () => {
    expect(fmtClock(1500)).toBe('0:02')
    expect(fmtClock(-5_000)).toBe('0:00')
  })
})

describe('normalizeRange（区间规整）', () => {
  it('倒序区间取 start + 最短句长', () => {
    expect(normalizeRange(3000, 1000)).toEqual({ startMs: 3000, endMs: 3000 + MIN_RANGE_MS })
  })

  it('过短区间抬到最短句长', () => {
    expect(normalizeRange(1000, 1020)).toEqual({ startMs: 1000, endMs: 1000 + MIN_RANGE_MS })
  })

  it('负 start 钳 0', () => {
    expect(normalizeRange(-500, 4000)).toEqual({ startMs: 0, endMs: 4000 })
  })

  it('限媒体时长内（句单 endMs 超界被钳）', () => {
    expect(normalizeRange(0, 999_999, 60_000)).toEqual({ startMs: 0, endMs: 60_000 })
  })

  it('时长钳制后仍保最短句长', () => {
    const r = normalizeRange(59_980, 99_999, 60_000)
    expect(r.startMs).toBe(59_980)
    expect(r.endMs).toBeGreaterThanOrEqual(59_980 + MIN_RANGE_MS)
  })

  it('毫秒值取整', () => {
    expect(normalizeRange(1000.6, 2500.4)).toEqual({ startMs: 1001, endMs: 2500 })
  })
})

describe('shouldPauseSync（外部 pause 是否同步成「已暂停」态）', () => {
  const base = { wantPlay: true, advancing: false, phase: 'playing' as const, paused: true }

  it('用户/系统外部暂停（本想播、非推进、非气口、媒体确实停了）→ true', () => {
    expect(shouldPauseSync(base)).toBe(true)
  })

  it('内部 advance 主动 pause（advancing=true）→ false（不算用户暂停）', () => {
    expect(shouldPauseSync({ ...base, advancing: true })).toBe(false)
  })

  it('句尾气口期（phase=gap）pause 晚到 → false（否则气口被误判成手动暂停）', () => {
    expect(shouldPauseSync({ ...base, phase: 'gap' })).toBe(false)
  })

  it('本就不想播（wantPlay=false）→ false', () => {
    expect(shouldPauseSync({ ...base, wantPlay: false })).toBe(false)
  })

  it('过期 pause 事件（媒体其实没停 paused=false）→ false', () => {
    expect(shouldPauseSync({ ...base, paused: false })).toBe(false)
  })
})

describe('needsSeek（播放头是否落在区间外）', () => {
  const start = 1000
  const end = 4000

  it('pos=start → false（句头不用回）', () => {
    expect(needsSeek(start, start, end)).toBe(false)
  })

  it('pos=start-2 → true（越过 1ms 容差，需回句头）', () => {
    expect(needsSeek(start - 2, start, end)).toBe(true)
  })

  it('pos=end-1 → true（已到句尾，需回句头）', () => {
    expect(needsSeek(end - 1, start, end)).toBe(true)
  })

  it('pos=区间中段 → false', () => {
    expect(needsSeek(2500, start, end)).toBe(false)
  })

  it('endMs=Infinity：pos>=Infinity 恒 false（不因到尾回跳）；句头之前仍 true', () => {
    expect(needsSeek(10_000, start, Number.POSITIVE_INFINITY)).toBe(false)
    expect(needsSeek(start - 2, start, Number.POSITIVE_INFINITY)).toBe(true)
  })
})

describe('SegmentPlayer failPlay（MediaError 与自动播放拒绝的分流）', () => {
  type VideoStub = HTMLVideoElement & {
    error: { code: number } | null
    play: () => Promise<void>
  }

  function mountPlayer(playRejection: Error): { player: SegmentPlayer; video: VideoStub; errors: string[]; states: boolean[] } {
    const video = {
      error: null,
      src: 'blob:test',
      currentTime: 0,
      duration: Number.NaN,
      ended: false,
      paused: true,
      playbackRate: 1,
      preservesPitch: false,
      pause: vi.fn(),
      play: vi.fn(() => Promise.reject(playRejection)),
      setAttribute: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as VideoStub
    vi.stubGlobal('document', {
      createElement: () => video,
    } as unknown as Document)
    const errors: string[] = []
    const states: boolean[] = []
    const player = new SegmentPlayer()
    player.attach({ appendChild: vi.fn() } as unknown as HTMLElement)
    player.on('error', ({ message }) => errors.push(message))
    player.on('state', ({ playing }) => states.push(playing))
    return { player, video, errors, states }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('MediaError 已置位时，即使 play() 以 NotAllowedError 拒绝也发不可解码文案', async () => {
    const { player, video, errors } = mountPlayer(Object.assign(new Error('autoplay blocked'), { name: 'NotAllowedError' }))
    video.error = { code: 4 } as unknown as MediaError

    player.play()
    await vi.waitFor(() => expect(errors).toEqual([UNSUPPORTED_SOURCE_ERROR_MESSAGE]))
  })

  it('素材真能播但被自动播放策略拦住（无 MediaError）仍发自动播放文案', async () => {
    const { player, video, errors } = mountPlayer(Object.assign(new Error('autoplay blocked'), { name: 'NotAllowedError' }))
    expect(video.error).toBeNull()

    player.play()
    await vi.waitFor(() => expect(errors).toEqual(['浏览器拦住了自动播放，请点「播放」开始。']))
  })

  it('play() 被 pause / load 打断（AbortError）不判素材失败，直接回到空闲', async () => {
    const { player, video, errors, states } = mountPlayer(Object.assign(new Error('play interrupted'), { name: 'AbortError' }))

    player.play()
    player.pause()
    await vi.waitFor(() => expect(states).toEqual([false, false]))

    const internals = player as unknown as { wantPlay: boolean; phase: 'idle' | 'gap' | 'playing' }
    expect(errors).toEqual([])
    expect(internals.wantPlay).toBe(false)
    expect(internals.phase).toBe('idle')
    expect(player.playing).toBe(false)
    expect(video.play).toHaveBeenCalledTimes(1)
  })

  it('play() 未决时 pause 再 play，旧 AbortError 不打断新播放意图', async () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const { player, video, errors, states } = mountPlayer(new Error('unused'))
    const deferreds: Array<{ resolve: () => void; reject: (err: unknown) => void }> = []
    video.play = vi.fn(() => new Promise<void>((resolve, reject) => {
      deferreds.push({ resolve, reject })
    })) as unknown as VideoStub['play']

    player.play()
    player.pause()
    player.play()

    const internals = player as unknown as { wantPlay: boolean; phase: 'idle' | 'gap' | 'playing' }
    expect(deferreds).toHaveLength(2)
    expect(internals.wantPlay).toBe(true)

    deferreds[0]!.reject(Object.assign(new Error('old play interrupted'), { name: 'AbortError' }))
    await vi.waitFor(() => expect(errors).toEqual([]))
    expect(internals.wantPlay).toBe(true)

    deferreds[1]!.resolve()
    await vi.waitFor(() => expect(states).toEqual([false, true]))
    expect(errors).toEqual([])
    expect(internals.wantPlay).toBe(true)
    expect(internals.phase).toBe('playing')
    expect(player.playing).toBe(true)
    expect(video.play).toHaveBeenCalledTimes(2)
  })
})
