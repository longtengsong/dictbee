/**
 * U10 · 视频预览浮窗（floating window）的纯几何逻辑（回归测试：./sentences-edit.fwin.test）。
 * 用户拍板改造：句单编辑页的视频预览从固定「视频坞」改为可拖动 / 可缩放的浮窗 ——
 * 按住标题栏拖位置、右下角手柄调大小、标题栏「小 / 中 / 大」三档快捷尺寸。
 * 这里只做纯计算（零 DOM、零副作用）：尺寸/位置 clamp、档位基准、默认落点
 * （兜底中档 / 按视频固有尺寸等比适配，见 videoRect）；
 * DOM 执行（pointer 事件、样式落盘）在 ./sentences-edit.ts，渲染模板在 ./sentences-edit.view。
 */

/** 浮窗矩形（x/y = 视口坐标 px，w/h = 窗体 px） */
export interface WinRect {
  x: number
  y: number
  w: number
  h: number
}

/** 三档快捷尺寸（用户拍板：320×180 / 480×270 / 720×405） */
export type WinPreset = 'sm' | 'md' | 'lg'

/** 尺寸下限（需求给定：最小 240×135） */
export const WIN_MIN_W = 240
export const WIN_MIN_H = 135

/** 尺寸上限余量（需求给定：最大不超过视口 -40px，即 max = 视口边长 - 40） */
export const WIN_MARGIN = 40

export const WIN_PRESETS: Record<WinPreset, { w: number; h: number }> = {
  sm: { w: 320, h: 180 },
  md: { w: 480, h: 270 },
  lg: { w: 720, h: 405 },
}

/** 默认落点与视口右缘的间距 */
const WIN_DEFAULT_GAP = 16
/** 默认落点距视口顶部的偏移：全局 app-bar 56px + 12px 呼吸位（默认出现在视口右上区域） */
const WIN_DEFAULT_TOP = 68

/** 标题栏高度估算（需求口径「约 40px」；css .fwin-cap min-height 44px + 1px 分隔线为实际上限），
 *  计入浮窗总高：视频区高 = 窗高 - 标题栏 */
export const FWIN_CAP_H = 40

/**
 * 统一 clamp：尺寸先夹到 [最小, 视口-40]（视口过小时下限优先），位置再夹回视口内
 * （左上角 0 ≤ x ≤ 视口宽 - w）。拖动 / 缩放 / 换档 / 路由重入恢复，全部经这里收口。
 */
export function clampRect(rect: WinRect, vw: number, vh: number): WinRect {
  const maxW = Math.max(WIN_MIN_W, vw - WIN_MARGIN)
  const maxH = Math.max(WIN_MIN_H, vh - WIN_MARGIN)
  const w = Math.min(Math.max(rect.w, WIN_MIN_W), maxW)
  const h = Math.min(Math.max(rect.h, WIN_MIN_H), maxH)
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, vw - w))
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, vh - h))
  return { x, y, w, h }
}

/** 换档：尺寸取档位基准，位置尽量保留（keep 的左上角），再整体夹回视口 */
export function presetRect(preset: WinPreset, vw: number, vh: number, keep: { x: number; y: number }): WinRect {
  const p = WIN_PRESETS[preset]
  return clampRect({ x: keep.x, y: keep.y, w: p.w, h: p.h }, vw, vh)
}

/** 默认落点：视口右上区域（顶栏下方），尺寸取「中」档（媒体元数据未知时的兜底）；小视口由 clamp 兜底 */
export function defaultRect(vw: number, vh: number): WinRect {
  return clampRect(
    { x: vw - WIN_PRESETS.md.w - WIN_DEFAULT_GAP, y: WIN_DEFAULT_TOP, w: WIN_PRESETS.md.w, h: WIN_PRESETS.md.h },
    vw,
    vh,
  )
}

/**
 * 视频固有尺寸 → 浮窗默认矩形（需求：默认尺寸 = 视频本身大小，首次加载 / 换视频时由
 * loadedmetadata 的 videoWidth×videoHeight 设定一次，用户手动改过不再覆盖）。
 * 口径：原生尺寸优先；超过视口-40 边界等比缩小；小于最小 240×135 等比放大到最小
 * （最小按浮窗口径，总高含标题栏 FWIN_CAP_H，视频区高 = 总高 - 标题栏）；
 * 落点同默认右上区域。元数据无效（纯音频 videoWidth=0 等）回落 defaultRect。
 */
export function videoRect(vw: number, vh: number, videoW: number, videoH: number): WinRect {
  if (!Number.isFinite(videoW) || !Number.isFinite(videoH) || videoW <= 0 || videoH <= 0) return defaultRect(vw, vh)
  // 可用口径：窗宽 ≤ 视口-40；窗高 = 视频区高 + 标题栏 ≤ 视口-40 → 视频区高上限 = 视口-40-标题栏
  const maxW = Math.max(WIN_MIN_W, vw - WIN_MARGIN)
  const maxVideoH = Math.max(WIN_MIN_H - FWIN_CAP_H, vh - WIN_MARGIN - FWIN_CAP_H)
  let scale = Math.min(1, maxW / videoW, maxVideoH / videoH) // 原生尺寸优先，超界才等比缩小
  const minScale = Math.max(WIN_MIN_W / videoW, (WIN_MIN_H - FWIN_CAP_H) / videoH) // 到浮窗最小的等比放大率
  if (minScale > scale) scale = minScale // 小视频：等比放大到最小 240×135（含标题栏口径）
  const w = Math.round(videoW * scale)
  const h = Math.round(videoH * scale) + FWIN_CAP_H
  return clampRect({ x: vw - w - WIN_DEFAULT_GAP, y: WIN_DEFAULT_TOP, w, h }, vw, vh)
}

/** 当前尺寸精确命中哪一档（±1px 容差）；自由缩放后不命中任何档 → null（三档按钮都不亮） */
export function activePresetOf(rect: WinRect): WinPreset | null {
  return (
    (Object.keys(WIN_PRESETS) as WinPreset[]).find((k) => {
      const p = WIN_PRESETS[k]
      return Math.abs(p.w - rect.w) <= 1 && Math.abs(p.h - rect.h) <= 1
    }) ?? null
  )
}
