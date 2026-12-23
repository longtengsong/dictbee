/**
 * SegmentPlayer 纯函数单测（§6 U7）。
 * DOM 播放逻辑不引 jsdom（§1.1 纪律：DOM 行为靠 #/dev/player 真机走查），
 * 这里只测从 player.ts 导出的纯判定：变速合法域、时钟文案、区间规整。
 */
import { describe, expect, it } from 'vitest'
import { MIN_RANGE_MS, clampRate, fmtClock, normalizeRange } from './player'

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
