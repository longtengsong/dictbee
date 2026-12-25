/**
 * 设置口径的唯一常量源（零 DOM、零 import）。
 */

/** 设置变更广播事件名（settings-panel 发，听写屏在下一句消费）。 */
export const SETTINGS_EVENT = 'dictbee:settings'

/** 循环档位（0 = ∞）。 */
export const LOOP_TIMES = [1, 2, 3, 5, 0] as const
/** 循环间停档位（ms，600 = 默认）。 */
export const LOOP_GAP_MS = [300, 600, 1000, 1500] as const
/** 播放速度档位（1 = 默认）。 */
export const RATES = [0.75, 1, 1.25] as const

export type LoopTimes = (typeof LOOP_TIMES)[number]
export type LoopGapMs = (typeof LOOP_GAP_MS)[number]
export type PlaybackRate = (typeof RATES)[number]
