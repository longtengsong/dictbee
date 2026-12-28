import { describe, expect, it } from 'vitest'
import {
  AUDITION_LOOP_GAP_MS,
  auditionRangeOf,
  checkedProgressOf,
  clampBoundaryStep,
  clampSplitIndex,
  clampSplitMs,
  contextRangeOf,
  draftPatch,
  initialSplitMs,
  loopPlanOf,
  neighborRows,
  parseTimeInput,
  splitPreviewOf,
  validateDraft,
} from './sentences-edit.state'
import type { SegmentRow, TimeDraft } from './sentences-edit.view'

const origin: TimeDraft = { startMs: 1000, endMs: 4000 }

const seg = (over: Partial<SegmentRow> = {}): SegmentRow => ({
  id: 'set-1:0',
  setId: 'set-1',
  mediaId: 'set-1',
  index: 0,
  startMs: origin.startMs,
  endMs: origin.endMs,
  text: 'She has a dog.',
  textSource: 'asr',
  boundaryAdjusted: false,
  outcome: null,
  lastActiveAt: 0,
  ...over,
})

describe('显式保存状态决策（IMP-008）', () => {
  it('draftPatch：文本 / 起止时间只给出有差异的补丁', () => {
    expect(draftPatch(seg(), 'She has a cat.', null)).toEqual({ text: 'She has a cat.' })
    expect(draftPatch(seg(), 'She has a dog.', { startMs: 900, endMs: 4000 })).toEqual({ startMs: 900, endMs: 4000 })
    expect(draftPatch(seg(), 'She has a cat.', { startMs: 900, endMs: 4200 })).toEqual({
      text: 'She has a cat.',
      startMs: 900,
      endMs: 4200,
    })
    expect(draftPatch(seg(), 'She has a dog.', { startMs: 1000, endMs: 4000 })).toBeNull()
  })

  it('validateDraft：空文本 / 倒序 / 负起点 / 超时长 / 非整数毫秒都拒绝', () => {
    expect(validateDraft({ text: '   ' }, 10_000)).toBe('句文本不能为空')
    expect(validateDraft({ startMs: 4000, endMs: 1000 }, 10_000)).toBe('起点必须早于终点')
    expect(validateDraft({ startMs: -1, endMs: 1000 }, 10_000)).toBe('起点不能小于 0')
    expect(validateDraft({ startMs: 9000, endMs: 10_100 }, 10_000)).toBe('终点不能超出课程时长 10000ms')
    expect(validateDraft({ startMs: 1000.1, endMs: 4000 }, 10_000)).toBe('时间必须是整数毫秒')
    expect(validateDraft({ startMs: 1000 }, 10_000)).toBe('时间必须是整数毫秒')
    expect(validateDraft({ startMs: 1000, endMs: 4000 }, 10_000)).toBeNull()
  })

  it('validateDraft：总时长未知时不钳尾；纯文本补丁不做时间校验', () => {
    expect(validateDraft({ startMs: 1000, endMs: 20_000 }, 0)).toBeNull()
    expect(validateDraft({ text: 'Next text.' }, 0)).toBeNull()
  })
})

describe('时间输入文法（KEY-006）', () => {
  it('接受 m:ss 和 m:ss.s，十位秒补零', () => {
    expect(parseTimeInput('1:02.5')).toBe(62_500)
    expect(parseTimeInput('10:00.0')).toBe(600_000)
    expect(parseTimeInput('60:00.0')).toBe(3_600_000)
    expect(parseTimeInput('75:30.0')).toBe(4_530_000)
    expect(parseTimeInput('0:08')).toBe(8_000)
    expect(parseTimeInput(' 0:08 ')).toBe(8_000)
  })

  it('拒绝纯毫秒、缺十位秒、非法分钟 / 秒', () => {
    for (const raw of ['62500', '1:2.5', 'abc', '1000:00', '1:60', '', '1:', ':08', '1:02.55']) {
      expect(parseTimeInput(raw)).toBeNull()
    }
  })
})

describe('边界步进只改草稿（IMP-009）', () => {
  it('±100ms 返回新草稿；负起点与区间为空分别返回原因', () => {
    expect(clampBoundaryStep(1000, 4000, 'start', -100)).toEqual({ ok: true, startMs: 900, endMs: 4000 })
    expect(clampBoundaryStep(1000, 4000, 'end', 100)).toEqual({ ok: true, startMs: 1000, endMs: 4100 })
    expect(clampBoundaryStep(0, 4000, 'start', -100)).toEqual({ ok: false, reason: 'negative-start' })
    expect(clampBoundaryStep(1000, 4000, 'end', -3100)).toEqual({ ok: false, reason: 'empty-range' })
    expect(clampBoundaryStep(1000, 4000, 'start', 3100)).toEqual({ ok: false, reason: 'empty-range' })
    expect(clampBoundaryStep(1000, 4000, 'start', Number.NaN)).toEqual({ ok: false, reason: 'empty-range' })
  })
})

describe('核对进度与顺序核对（IMP-007）', () => {
  it('「已核 n/N」由当前句序号推导，不新增持久化字段', () => {
    const rows = [seg({ index: 0 }), seg({ id: 'set-1:1', index: 1 }), seg({ id: 'set-1:2', index: 2 })]
    expect(checkedProgressOf(rows, null)).toEqual({ checked: 0, total: 3, percent: 0 })
    expect(checkedProgressOf(rows, 'set-1:0')).toEqual({ checked: 1, total: 3, percent: 33 })
    expect(checkedProgressOf(rows, 'set-1:2')).toEqual({ checked: 3, total: 3, percent: 100 })
    expect(checkedProgressOf([], 'missing')).toEqual({ checked: 0, total: 0, percent: 0 })
  })

  it('neighborRows 按落库 index 找相邻句；未选中或找不到为 null', () => {
    const first = seg({ index: 0 })
    const second = seg({ id: 'set-1:1', index: 1, startMs: 5000, endMs: 9000 })
    const third = seg({ id: 'set-1:2', index: 2, startMs: 10000, endMs: 14000 })
    expect(neighborRows([first, second, third], second.id)).toEqual({ prev: first, next: third })
    expect(neighborRows([first, second, third], first.id).prev).toBeNull()
    expect(neighborRows([first, second, third], third.id).next).toBeNull()
    expect(neighborRows([seg()], 'missing')).toEqual({ prev: null, next: null })
  })
})

describe('试听草稿同源', () => {
  it('loopPlanOf：关为 null；开为无限循环加 600ms 气口', () => {
    expect(loopPlanOf(false)).toBeNull()
    expect(loopPlanOf(true)).toEqual({ times: Number.POSITIVE_INFINITY, gapMs: AUDITION_LOOP_GAP_MS })
  })

  it('auditionRangeOf：选中行有草稿用草稿；其他行用落库边界，草稿不外泄', () => {
    const draft: TimeDraft = { startMs: 900, endMs: 4200 }
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), draft, 'set-1:0')).toEqual(draft)
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), draft, 'set-1:0')).not.toBe(draft)
    expect(auditionRangeOf(seg({ id: 'set-1:1', startMs: 5000, endMs: 9000 }), draft, 'set-1:0')).toEqual({
      startMs: 5000,
      endMs: 9000,
    })
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), null, 'set-1:0')).toEqual(origin)
  })

  it('contextRangeOf：前后各展 1s 并钳 0 / 媒体总长；关原样返回', () => {
    expect(contextRangeOf({ startMs: 1200, endMs: 4000 }, 30_000, true)).toEqual({ startMs: 200, endMs: 5000 })
    expect(contextRangeOf({ startMs: 28_000, endMs: 29_500 }, 30_000, true)).toEqual({ startMs: 27_000, endMs: 30_000 })
    expect(contextRangeOf({ startMs: 1000, endMs: 4000 }, 0, true)).toEqual({ startMs: 0, endMs: 5000 })
    const range: TimeDraft = { startMs: 500, endMs: 29_800 }
    expect(contextRangeOf(range, 30_000, false)).toEqual(range)
    expect(contextRangeOf(range, 30_000, false)).not.toBe(range)
  })
})

describe('拆分面板预览', () => {
  it('initialSplitMs 默认区间中点；clampSplitMs 钳到 start+100 / end-100', () => {
    expect(initialSplitMs(seg())).toBe(2500)
    expect(clampSplitMs(seg(), 100)).toBe(1100)
    expect(clampSplitMs(seg(), 5000)).toBe(3900)
    expect(clampSplitMs(seg(), Number.NaN)).toBe(2500)
    expect(clampSplitMs(seg(), 2450.6)).toBe(2451)
  })

  it('clampSplitIndex：词界至少 1 且不超过最后一个词前', () => {
    expect(clampSplitIndex('one two three', 0)).toBe(1)
    expect(clampSplitIndex('one two three', 2)).toBe(2)
    expect(clampSplitIndex('one two three', 99)).toBe(2)
    expect(clampSplitIndex('one two three', 1.9)).toBe(1)
  })

  it('splitPreviewOf：文本、两半时间与试听范围由同一状态推导', () => {
    const preview = splitPreviewOf(seg(), 2, null)
    expect(preview).toMatchObject({
      wordIndex: 2,
      splitMs: 2500,
      firstText: 'She has',
      secondText: 'a dog.',
      firstRange: { startMs: 1000, endMs: 2500 },
      secondRange: { startMs: 2500, endMs: 4000 },
      canSplit: true,
    })
    expect(splitPreviewOf(seg(), 2, 100).firstRange).toEqual({ startMs: 1000, endMs: 1100 })
    expect(splitPreviewOf(seg({ text: 'one' }), 5, null).canSplit).toBe(false)
  })
})
