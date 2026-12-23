/**
 * 视频预览浮窗纯几何逻辑用例（需求单测项：位置/尺寸 clamp、档位、视频尺寸默认矩形）。
 * DOM 执行在 ./sentences-edit.ts，这里只锁纯函数行为。
 */
import { describe, expect, it } from 'vitest'
import { activePresetOf, clampRect, defaultRect, FWIN_CAP_H, presetRect, videoRect, WIN_MIN_H, WIN_MIN_W, WIN_PRESETS } from './sentences-edit.fwin'

describe('视频浮窗 · 位置/尺寸 clamp', () => {
  it('尺寸夹取：低于最小提到 240×135，超视口封顶到视口-40', () => {
    expect(clampRect({ x: 0, y: 0, w: 100, h: 80 }, 1280, 800)).toEqual({ x: 0, y: 0, w: WIN_MIN_W, h: WIN_MIN_H })
    expect(clampRect({ x: 0, y: 0, w: 4000, h: 3000 }, 1280, 800)).toEqual({ x: 0, y: 0, w: 1240, h: 760 })
  })

  it('位置夹回视口：拖出左/上归 0，拖出右/下贴边（视口-窗宽/高）', () => {
    expect(clampRect({ x: -50, y: 2000, w: 480, h: 270 }, 1280, 800)).toEqual({ x: 0, y: 530, w: 480, h: 270 })
    expect(clampRect({ x: 2000, y: -10, w: 480, h: 270 }, 1280, 800)).toEqual({ x: 800, y: 0, w: 480, h: 270 })
  })
})

describe('视频浮窗 · 三档尺寸', () => {
  it('档位基准 320×180 / 480×270 / 720×405；换档保留位置并整体夹回视口', () => {
    expect(WIN_PRESETS.sm).toEqual({ w: 320, h: 180 })
    expect(WIN_PRESETS.md).toEqual({ w: 480, h: 270 })
    expect(WIN_PRESETS.lg).toEqual({ w: 720, h: 405 })
    expect(presetRect('lg', 1280, 800, { x: 100, y: 100 })).toEqual({ x: 100, y: 100, w: 720, h: 405 })
    // 小视口（720×460）下大档封顶：720 > 视口宽-40=680 → 680 封顶，位置夹回右下角不越界
    const capped = presetRect('lg', 720, 460, { x: 700, y: 400 })
    expect(capped.w).toBe(680)
    expect(capped.x).toBe(720 - capped.w)
    expect(capped.y).toBe(460 - capped.h)
  })

  it('defaultRect 默认落在视口右上区域且天然合法；activePresetOf 按尺寸识别档位', () => {
    const d = defaultRect(1280, 800)
    expect(d).toEqual({ x: 1280 - 480 - 16, y: 68, w: 480, h: 270 })
    expect(clampRect(d, 1280, 800)).toEqual(d)
    expect(activePresetOf({ x: 0, y: 0, w: 480, h: 270 })).toBe('md')
    expect(activePresetOf({ x: 0, y: 0, w: 500, h: 280 })).toBeNull() // 自由缩放后不命中任何档
  })
})

describe('视频浮窗 · videoRect（默认尺寸 = 视频本身大小，元数据到齐时设定一次）', () => {
  /** 视频区（总高 - 标题栏）宽高比 = 固有比（高/宽），偏差 ≤ 1px/宽（整数取整容差） */
  const expectAspect = (r: { w: number; h: number }, videoW: number, videoH: number): void => {
    expect(Math.abs((r.h - FWIN_CAP_H) / r.w - videoH / videoW)).toBeLessThanOrEqual(1 / r.w)
  }

  it('16:9 中等视频取原生尺寸（640×360 → 640×400 含标题栏），落在视口右上且天然合法', () => {
    const r = videoRect(1280, 800, 640, 360)
    expect(r).toEqual({ x: 1280 - 640 - 16, y: 68, w: 640, h: 360 + FWIN_CAP_H })
    expect(clampRect(r, 1280, 800)).toEqual(r) // 未触任何边界
    expectAspect(r, 640, 360)
    expect(activePresetOf(r)).toBeNull() // 自由尺寸：三档按钮全不亮（档位识别清空）
  })

  it('超视口等比缩小：1920×1080 全屏视频在 1280×800 下封顶到宽边界', () => {
    const r = videoRect(1280, 800, 1920, 1080)
    expect(r.w).toBe(1240) // 视口-40
    expect(r.h).toBe(Math.round(1080 * (1240 / 1920)) + FWIN_CAP_H)
    expect(r.h).toBeLessThanOrEqual(800 - 40) // 总高（含标题栏）不越视口-40
    expectAspect(r, 1920, 1080)
  })

  it('竖屏视频按高度封顶等比缩小：720×1280 → 405×760（高=视口-40）', () => {
    const r = videoRect(1280, 800, 720, 1280)
    expect(r.w).toBe(405)
    expect(r.h).toBe(720 + FWIN_CAP_H)
    expectAspect(r, 720, 1280)
  })

  it('小视频等比放大到浮窗最小 240×135（含标题栏口径）：160×90 → 240×175', () => {
    const r = videoRect(1280, 800, 160, 90)
    expect(r.w).toBe(WIN_MIN_W)
    expect(r.h - FWIN_CAP_H).toBe(135) // 视频区恰好最小高度，宽高比仍是 16:9
    expect(r.h).toBe(WIN_MIN_H + FWIN_CAP_H)
    expectAspect(r, 160, 90)
  })

  it('小视口： clamp 收口后仍不出界（宽高都在 [最小, 视口-40] 内、位置在视口内）', () => {
    const r = videoRect(320, 300, 1920, 1080)
    expect(r.w).toBeGreaterThanOrEqual(WIN_MIN_W)
    expect(r.h).toBeGreaterThanOrEqual(WIN_MIN_H)
    expect(r.w).toBeLessThanOrEqual(320 - 40)
    expect(r.h).toBeLessThanOrEqual(300 - 40)
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.x + r.w).toBeLessThanOrEqual(320)
    expect(r.y).toBeGreaterThanOrEqual(0)
    expect(r.y + r.h).toBeLessThanOrEqual(300)
    expect(clampRect(r, 320, 300)).toEqual(r)
  })

  it('元数据无效（纯音频 videoWidth=0 / NaN）回落中档默认落点', () => {
    expect(videoRect(1280, 800, 0, 0)).toEqual(defaultRect(1280, 800))
    expect(videoRect(1280, 800, Number.NaN, 360)).toEqual(defaultRect(1280, 800))
  })
})
