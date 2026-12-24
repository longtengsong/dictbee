/**
 * 听写遮挡区坐标换算（纯函数，零 DOM / 零 storage import / 零副作用）。
 *
 * 坐标系：MaskRect 归一化到视频原始画面（videoWidth × videoHeight），x/y 为左上角，
 * w/h 为宽高占比（0..1）。`<video>` 以 object-fit:contain 铺在元素盒 W×H 内：
 *   s = min(W/vw, H/vh)；内容区 cw = vw*s, ch = vh*s；居中留黑边 ox=(W-cw)/2, oy=(H-ch)/2。
 *   归一化 (nx,ny) → px (ox + nx*cw, oy + ny*ch)；
 *   px (px,py) → ((px-ox)/cw, (py-oy)/ch)。
 * 视频尺寸未知（vw/vh 非正）时按「内容区铺满元素盒」处理，避免除零。
 */
import type { MaskRect } from './types'

/** 最小遮挡区边长（占画面比例）；低于此值视为误触/非法 */
export const MASK_RECT_MIN = 0.02

/** 元素盒尺寸（px），即 `<video>` 的 border-box（无 padding/border 时等同 client 尺寸） */
export interface Box {
  width: number
  height: number
}

/** 视频原始画面尺寸（px），即 videoWidth / videoHeight */
export interface VideoSize {
  width: number
  height: number
}

/** contain 内容区（相对元素盒的 px 坐标） */
export interface ContentBox {
  left: number
  top: number
  width: number
  height: number
}

/** 越界判定容差：只放过浮点毛刺，真实越界仍判非法 */
const BOUNDS_EPS = 1e-9

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

/**
 * object-fit:contain 的内容区：视频按比例缩放后居中，四周留黑边。
 * 视频尺寸未知/非法 → 按元素盒铺满（调用方据此决定是否等待元数据）。
 */
export function containContentBox(box: Box, video: VideoSize): ContentBox {
  const W = box.width
  const H = box.height
  if (!(W > 0) || !(H > 0) || !Number.isFinite(W) || !Number.isFinite(H)) {
    return { left: 0, top: 0, width: 0, height: 0 }
  }
  const vw = video.width
  const vh = video.height
  if (!(vw > 0) || !(vh > 0) || !Number.isFinite(vw) || !Number.isFinite(vh)) {
    return { left: 0, top: 0, width: W, height: H }
  }
  const s = Math.min(W / vw, H / vh)
  const cw = vw * s
  const ch = vh * s
  return { left: (W - cw) / 2, top: (H - ch) / 2, width: cw, height: ch }
}

/** 归一化 rect → 元素盒内 px 矩形（左上角 + 宽高） */
export function maskRectToPx(rect: MaskRect, box: Box, video: VideoSize): ContentBox {
  const c = containContentBox(box, video)
  return {
    left: c.left + rect.x * c.width,
    top: c.top + rect.y * c.height,
    width: rect.w * c.width,
    height: rect.h * c.height,
  }
}

/**
 * 元素盒内 px 矩形 → 归一化 rect；与 maskRectToPx 互逆（不额外钳制，
 * 越界输入由调用方先 clampMaskRect；内容区退化时返回零矩形）。
 */
export function pxToMaskRect(px: ContentBox, box: Box, video: VideoSize): MaskRect {
  const c = containContentBox(box, video)
  if (!(c.width > 0) || !(c.height > 0)) return { x: 0, y: 0, w: 0, h: 0 }
  return {
    x: (px.left - c.left) / c.width,
    y: (px.top - c.top) / c.height,
    w: px.width / c.width,
    h: px.height / c.height,
  }
}

/**
 * 校验并归一化外部输入（IDB 读出 / 草稿保存）：非对象、NaN、非正、越界、
 * 任一边 < MASK_RECT_MIN → null；否则钳回 0..1 且 x+w<=1、y+h<=1。
 */
export function normalizeMaskRect(v: unknown): MaskRect | null {
  if (typeof v !== 'object' || v === null) return null
  const r = v as Record<string, unknown>
  if (!isFiniteNumber(r.x) || !isFiniteNumber(r.y) || !isFiniteNumber(r.w) || !isFiniteNumber(r.h)) {
    return null
  }
  if (r.w <= 0 || r.h <= 0) return null
  if (r.x < -BOUNDS_EPS || r.y < -BOUNDS_EPS) return null
  if (r.x + r.w > 1 + BOUNDS_EPS || r.y + r.h > 1 + BOUNDS_EPS) return null
  const out = clampMaskRect({ x: r.x, y: r.y, w: r.w, h: r.h })
  if (out.w < MASK_RECT_MIN || out.h < MASK_RECT_MIN) return null
  return out
}

/** 拖拽实时钳制：位置不出 0..1，宽高保持（可小于 MASK_RECT_MIN，松手再判） */
export function clampMaskRect(r: MaskRect): MaskRect {
  const w = isFiniteNumber(r.w) ? clamp01(r.w) : 0
  const h = isFiniteNumber(r.h) ? clamp01(r.h) : 0
  const x = isFiniteNumber(r.x) ? clamp01(r.x) : 0
  const y = isFiniteNumber(r.y) ? clamp01(r.y) : 0
  const out: MaskRect = { x: Math.min(x, 1 - w), y: Math.min(y, 1 - h), w, h }
  // 浮点兜底：确保 x+w / y+h 严格不越界
  if (out.x + out.w > 1) out.w = 1 - out.x
  if (out.y + out.h > 1) out.h = 1 - out.y
  return out
}

/**
 * 区域遮挡是否生效：有归一化 rect 且视频画面尺寸已知（videoWidth>0）。
 * 未设置 / 音频 / 元数据未就绪 → false，听写页不渲染区域矩形（无 maskRect = 画面不遮挡；
 * 全屏遮罩面板已删，不再有回退层）。行为不变，仅注释同步。
 */
export function regionMaskActive(rect: MaskRect | null, videoWidth: number): boolean {
  return rect !== null && Number.isFinite(videoWidth) && videoWidth > 0
}
