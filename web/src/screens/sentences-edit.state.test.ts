/**
 * U10 回归用例：面板开合（保存/取消必须收起）+ 草稿安全统一语义（对抗审计 P1–P8）。
 * 面板开合与「写不写、写什么」是纯状态决策，抽在 ./sentences-edit.state；DOM 呈现本体靠无头浏览器种子走查。
 * 关键口径：时间步进/输入即时落库（editing.ts 写 boundaryAdjusted=true），所以「保存」要按改动报角标提示，
 * 「取消」要把边界与被顺带落库的文本都写回展开前锚点（值回滚）；任何即时动作（切行/时间调整/拆/并/
 * 导出/确认/路由离开）动手前先把未落库文本经 pendingTextWrite 给出的那笔写落库 —— 未保存内容不静默丢。
 */
import { describe, expect, it } from 'vitest'
import { AUDITION_LOOP_GAP_MS, auditionRangeOf, boundaryMoved, cancelRevert, cancelTextRevert, collapsedPanel, contextRangeOf, loopPlanOf, pendingTextWrite, saveNotice } from './sentences-edit.state'
import type { SegmentRow, TimeDraft } from './sentences-edit.view'

// ---------- 夹具 ----------

const origin: TimeDraft = { startMs: 1000, endMs: 4000 }

const seg = (over: Partial<SegmentRow> = {}): SegmentRow => ({
  id: 'set-1:0',
  setId: 'set-1',
  mediaId: 'm1',
  index: 0,
  startMs: origin.startMs,
  endMs: origin.endMs,
  text: 'She has a dog.',
  textSource: 'asr',
  boundaryAdjusted: false,
  status: 'unstarted',
  attemptsCount: 0,
  hintsUsed: 0,
  lastActiveAt: 0,
  ...over,
})

// ---------- 用例 ----------

describe('collapsedPanel（回归：保存/取消必须清 selectedId，面板才收得回去）', () => {
  it('收起快照把选中、两类草稿、两类取消锚点与拆分面板全部复位为行态', () => {
    expect(collapsedPanel()).toEqual({
      selectedId: null,
      textDraft: '',
      timeDraft: null,
      originDraft: null,
      originText: null,
      splitId: null,
    })
  })
})

describe('boundaryMoved / cancelRevert（回归：改时间后取消要把边界写回展开前值）', () => {
  it('步进/输入动过边界 → 判定动过，回滚目标 = 展开前落库值', () => {
    const moved: TimeDraft = { startMs: 1000, endMs: 4100 }
    expect(boundaryMoved(origin, moved)).toBe(true)
    expect(cancelRevert(origin, seg({ startMs: 1000, endMs: 4100 }))).toEqual(origin)
  })

  it('没动过边界（含未展开 origin=null）→ 不回滚，取消只收起面板不写库', () => {
    expect(boundaryMoved(origin, origin)).toBe(false)
    expect(boundaryMoved(null, { startMs: 1000, endMs: 4100 })).toBe(false)
    expect(cancelRevert(origin, seg())).toBeNull()
    expect(cancelRevert(null, seg({ startMs: 1000, endMs: 4100 }))).toBeNull()
  })
})

describe('pendingTextWrite（回归 P1/P2/P4：任何即时动作前，未落库文本先落库，草稿不静默丢）', () => {
  it('草稿 ≠ 落库值 → 给出要对选中句执行的写（id + 草稿文本）', () => {
    expect(pendingTextWrite(seg(), 'She has a cat.')).toEqual({ id: 'set-1:0', text: 'She has a cat.' })
  })

  it('草稿与落库值相同（含两者皆空串的未选中态）→ 无事可做', () => {
    expect(pendingTextWrite(seg(), 'She has a dog.')).toBeNull()
    expect(pendingTextWrite(seg({ text: '' }), '')).toBeNull()
  })
})

describe('cancelTextRevert（回归 P1 连带：文本被时间调整顺带落库后，取消仍能回到展开前文本）', () => {
  it('落库文本已偏离展开前锚点 → 写回锚点文本', () => {
    expect(cancelTextRevert('She has a dog.', 'She has a cat.')).toBe('She has a dog.')
  })

  it('没偏离（或未展开锚点 null）→ null：只丢弃草稿不写库（显式放弃语义）', () => {
    expect(cancelTextRevert('She has a dog.', 'She has a dog.')).toBeNull()
    expect(cancelTextRevert(null, 'She has a cat.')).toBeNull()
  })
})

describe('saveNotice（回归：保存按改动报角标提示，且不再出现「报了未改动却收不回」）', () => {
  it('只改时间报「边界已调」；只改文本报「已修正」；两者都改则并列；都没改照旧「文本未改动」', () => {
    expect(saveNotice(seg(), 'She has a dog.', 'She has a dog.', origin, { startMs: 1000, endMs: 4200 })).toBe(
      '已保存 · 边界已调',
    )
    expect(saveNotice(seg(), 'She has a cat.', 'She has a dog.', origin, origin)).toBe('已保存 · 第 1 句标「已修正」')
    expect(saveNotice(seg({ index: 4 }), 'She has a cat.', 'She has a dog.', origin, { startMs: 900, endMs: 4200 })).toBe(
      '已保存 · 第 5 句标「已修正」 · 边界已调',
    )
    expect(saveNotice(seg(), 'She has a dog.', 'She has a dog.', origin, origin)).toBe('文本未改动')
  })

  it('回归（顺带落库漏报）：文本已被时间调整顺带落库（草稿=落库值≠展开前锚点）→ 保存仍如实报「已修正」', () => {
    expect(saveNotice(seg(), 'She has a cat.', 'She has a dog.', origin, origin)).toBe('已保存 · 第 1 句标「已修正」')
  })
})

describe('loopPlanOf（回归：「循环本段」开关 → SegmentPlayer 循环计划）', () => {
  it('关 = null（保持 playRange 单次区间语义）；开 = ∞ 次 + 句尾气口，stop 可随时打断', () => {
    expect(loopPlanOf(false)).toBeNull()
    expect(loopPlanOf(true)).toEqual({ times: Number.POSITIVE_INFINITY, gapMs: AUDITION_LOOP_GAP_MS })
    expect(loopPlanOf(true)?.times).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('auditionRangeOf（回归：行内 ▶ 与面板试听共用目标区间决策）', () => {
  it('该句正被选中且有草稿 → 按当前时间草稿放（±100ms 调完立刻听新边界，含视频画面同步）', () => {
    const draft: TimeDraft = { startMs: 900, endMs: 4200 }
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), draft, 'set-1:0')).toEqual(draft)
    // 返回草稿副本：决策结果被调用方持有，不共享可变引用
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), draft, 'set-1:0')).not.toBe(draft)
  })

  it('非选中行（或草稿尚未建立）→ 落库边界原样；草稿引用不被外泄', () => {
    const draft: TimeDraft = { startMs: 900, endMs: 4200 }
    expect(auditionRangeOf(seg({ id: 'set-1:1', startMs: 5000, endMs: 9000 }), draft, 'set-1:0')).toEqual({
      startMs: 5000,
      endMs: 9000,
    })
    expect(auditionRangeOf(seg({ id: 'set-1:0' }), null, 'set-1:0')).toEqual(origin)
  })
})

describe('contextRangeOf（回归：「带前后衔接试听」开关 → 实际播放区间）', () => {
  it('开：前后各展 1s；句首贴 0 钳到 0（不多放出去）', () => {
    expect(contextRangeOf({ startMs: 1200, endMs: 4000 }, 30_000, true)).toEqual({ startMs: 200, endMs: 5000 })
    expect(contextRangeOf({ startMs: 500, endMs: 4000 }, 30_000, true)).toEqual({ startMs: 0, endMs: 5000 })
    expect(contextRangeOf({ startMs: 0, endMs: 4000 }, 30_000, true)).toEqual({ startMs: 0, endMs: 5000 })
  })

  it('开：句尾贴媒体总长钳到 durationMs（<video> 越界 seek 会被浏览器截到实际时长）', () => {
    expect(contextRangeOf({ startMs: 28_000, endMs: 29_500 }, 30_000, true)).toEqual({ startMs: 27_000, endMs: 30_000 })
    expect(contextRangeOf({ startMs: 10_000, endMs: 30_000 }, 30_000, true)).toEqual({ startMs: 9000, endMs: 30_000 })
  })

  it('关：原样返回（副本，决策结果被调用方持有，不共享可变引用）', () => {
    const r: TimeDraft = { startMs: 500, endMs: 29_800 }
    expect(contextRangeOf(r, 30_000, false)).toEqual(r)
    expect(contextRangeOf(r, 30_000, false)).not.toBe(r)
  })

  it('durationMs ≤ 0（总长未知）→ 只展延不钳尾（不能把区间钳成 0）', () => {
    expect(contextRangeOf({ startMs: 1000, endMs: 4000 }, 0, true)).toEqual({ startMs: 0, endMs: 5000 })
    expect(contextRangeOf({ startMs: 1000, endMs: 4000 }, -1, true)).toEqual({ startMs: 0, endMs: 5000 })
  })
})
