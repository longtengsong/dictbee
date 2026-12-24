/**
 * 听写遮挡区坐标换算纯函数单测（零 DOM / 零 storage）。
 * 覆盖：归一化校验、拖拽实时钳制、object-fit:contain 内容区、
 * 归一化 ↔ px 互逆、区域遮挡生效条件。
 */
import { describe, expect, it } from 'vitest'
import {
  MASK_RECT_MIN,
  clampMaskRect,
  containContentBox,
  maskRectToPx,
  normalizeMaskRect,
  pxToMaskRect,
  regionMaskActive,
} from './mask-rect'

describe('MASK_RECT_MIN（最小遮挡区边长）', () => {
  it('最小边长 = 画面 2%', () => {
    expect(MASK_RECT_MIN).toBe(0.02)
  })
})

describe('normalizeMaskRect（外部输入校验 + 归一化）', () => {
  it('合法矩形原样返回', () => {
    expect(normalizeMaskRect({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    expect(normalizeMaskRect({ x: 0, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })

  it('非对象 / 字段非有限数值 → null', () => {
    for (const bad of [
      null,
      undefined,
      'rect',
      42,
      [],
      { x: '0.1', y: 0, w: 0.2, h: 0.2 }, // 字符串不是数（IDB 旧值/外部 JSON 防御）
      { x: Number.NaN, y: 0, w: 0.2, h: 0.2 },
      { x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 0.2 },
      { x: 0, y: 0, w: 0.2 }, // 缺字段
    ]) {
      expect(normalizeMaskRect(bad)).toBeNull()
    }
  })

  it('非正 / 过小边 → null；w=0.02（最小值）合法', () => {
    expect(normalizeMaskRect({ x: 0, y: 0, w: 0, h: 0.2 })).toBeNull()
    expect(normalizeMaskRect({ x: 0, y: 0, w: 0.2, h: -0.1 })).toBeNull()
    expect(normalizeMaskRect({ x: 0, y: 0, w: 0.01, h: 0.2 })).toBeNull()
    expect(normalizeMaskRect({ x: 0, y: 0, w: 0.02, h: 0.02 })).toEqual({ x: 0, y: 0, w: 0.02, h: 0.02 })
  })

  it('负原点 / 真实越界（x+w>1、y+h>1）→ null（不落半写）', () => {
    expect(normalizeMaskRect({ x: -0.1, y: 0, w: 0.2, h: 0.2 })).toBeNull()
    expect(normalizeMaskRect({ x: 1.2, y: 0, w: 0.5, h: 0.5 })).toBeNull()
    expect(normalizeMaskRect({ x: 0.5, y: 0, w: 0.6, h: 0.2 })).toBeNull()
    expect(normalizeMaskRect({ x: 0, y: 0.5, w: 0.2, h: 0.6 })).toBeNull()
  })

  it('浮点毛刺级越界（1+1e-10）钳回合法域，边长仍达标', () => {
    const out = normalizeMaskRect({ x: 0.6, y: 0, w: 0.4000000001, h: 0.2 })
    expect(out).not.toBeNull()
    expect(out!.x).toBeGreaterThanOrEqual(0)
    expect(out!.x + out!.w).toBeLessThanOrEqual(1 + 1e-12)
    expect(out!.w).toBeGreaterThanOrEqual(MASK_RECT_MIN)
  })
})

describe('clampMaskRect（拖拽实时钳制，允许很小）', () => {
  it('越界原点/尺寸钳回 0..1，且保持 x+w<=1、y+h<=1', () => {
    expect(clampMaskRect({ x: -0.2, y: 1.5, w: 0.5, h: 0.4 })).toEqual({ x: 0, y: 0.6, w: 0.5, h: 0.4 })
    expect(clampMaskRect({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 })).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
    expect(clampMaskRect({ x: 0, y: 0, w: 1.5, h: -1 })).toEqual({ x: 0, y: 0, w: 1, h: 0 })
  })

  it('允许小于 MASK_RECT_MIN 的边（松手再判，不在拖拽中强拦）', () => {
    expect(clampMaskRect({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 })).toEqual({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 })
  })
})

describe('containContentBox（object-fit:contain 内容区）', () => {
  it('16:9 视频放 4:3 盒 → 上下 letterbox（top>0，宽铺满）', () => {
    expect(containContentBox({ width: 400, height: 300 }, { width: 1600, height: 900 })).toEqual({
      left: 0,
      top: 37.5,
      width: 400,
      height: 225,
    })
  })

  it('4:3 视频放 16:9 盒 → 左右 pillarbox（left>0，高铺满）', () => {
    expect(containContentBox({ width: 640, height: 360 }, { width: 800, height: 600 })).toEqual({
      left: 80,
      top: 0,
      width: 480,
      height: 360,
    })
  })

  it('视频尺寸未知（0/非法）→ 按元素盒铺满（避免除零）', () => {
    expect(containContentBox({ width: 100, height: 50 }, { width: 0, height: 0 })).toEqual({
      left: 0,
      top: 0,
      width: 100,
      height: 50,
    })
    expect(containContentBox({ width: 100, height: 50 }, { width: Number.NaN, height: 50 })).toEqual({
      left: 0,
      top: 0,
      width: 100,
      height: 50,
    })
  })

  it('元素盒非法（宽/高非正）→ 零内容区', () => {
    expect(containContentBox({ width: 0, height: 100 }, { width: 100, height: 100 })).toEqual({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    })
  })
})

describe('maskRectToPx / pxToMaskRect（归一化 ↔ 内容区 px 互逆）', () => {
  const box = { width: 400, height: 300 }
  const video = { width: 1600, height: 900 }

  it('{0,0,1,1} → 整个内容区', () => {
    expect(maskRectToPx({ x: 0, y: 0, w: 1, h: 1 }, box, video)).toEqual({ left: 0, top: 37.5, width: 400, height: 225 })
  })

  it('居中字幕带 {0.1,0.8,0.8,0.15} → 内容区内 px 矩形', () => {
    expect(maskRectToPx({ x: 0.1, y: 0.8, w: 0.8, h: 0.15 }, box, video)).toEqual({
      left: 40,
      top: 217.5,
      width: 320,
      height: 33.75,
    })
  })

  it('多组尺寸/矩形往返互逆（误差 <1e-9）', () => {
    const boxes = [
      { width: 400, height: 300 },
      { width: 640, height: 360 },
      { width: 100, height: 50 },
    ]
    const videos = [
      { width: 1600, height: 900 },
      { width: 800, height: 600 },
      { width: 0, height: 0 }, // 未知尺寸：内容区铺满元素盒
    ]
    const rects = [
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 0.1, y: 0.8, w: 0.8, h: 0.15 },
      { x: 0.333, y: 0.25, w: 0.5, h: 0.5 },
      { x: 0.02, y: 0.02, w: 0.02, h: 0.02 },
    ]
    for (const b of boxes) {
      for (const v of videos) {
        for (const r of rects) {
          const back = pxToMaskRect(maskRectToPx(r, b, v), b, v)
          expect(Math.abs(back.x - r.x)).toBeLessThan(1e-9)
          expect(Math.abs(back.y - r.y)).toBeLessThan(1e-9)
          expect(Math.abs(back.w - r.w)).toBeLessThan(1e-9)
          expect(Math.abs(back.h - r.h)).toBeLessThan(1e-9)
        }
      }
    }
  })

  it('内容区退化（盒宽 0）→ 零矩形，不产生 NaN/Infinity', () => {
    expect(pxToMaskRect({ left: 10, top: 10, width: 100, height: 100 }, { width: 0, height: 0 }, { width: 100, height: 100 })).toEqual({
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    })
  })
})

describe('regionMaskActive（区域遮挡生效条件）', () => {
  it('rect 为 null → false（未设置遮挡区 → 听写时不遮挡）', () => {
    expect(regionMaskActive(null, 1600)).toBe(false)
  })

  it('videoWidth<=0（音频/元数据未就绪）→ false', () => {
    expect(regionMaskActive({ x: 0, y: 0, w: 1, h: 1 }, 0)).toBe(false)
    expect(regionMaskActive({ x: 0, y: 0, w: 1, h: 1 }, -1)).toBe(false)
    expect(regionMaskActive({ x: 0, y: 0, w: 1, h: 1 }, Number.NaN)).toBe(false)
  })

  it('合法 rect + videoWidth>0 → true', () => {
    expect(regionMaskActive({ x: 0.1, y: 0.8, w: 0.8, h: 0.15 }, 1600)).toBe(true)
  })
})
