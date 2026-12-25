/**
 * U10 句单编辑屏渲染层用例：同语法句段徽标（CLI v2.1 组标记）+ 视频开关（顶栏入口 / 浮窗）。
 * 拆分段行带「第 n/m 段」角标（.fixed-mark.part，复用既有角标件与 good token）；
 * 整句未拆 / partCount=1 的行不出徽标。screenHtml/barHtml 为纯字符串模板，无 DOM。
 */
import { describe, expect, it } from 'vitest'
import type { MediaRow, SegmentRow, SetRow } from '../storage/db'
import type { Course } from '../storage/repo'
import { barHtml, screenHtml } from './sentences-edit.view'
import type { EditState } from './sentences-edit.view'

const setId = 'set-1'

const set: SetRow = {
  id: setId,
  mediaId: setId,
  format: 'dictbee.sentences',
  version: 2,
  generator: {
    tool: 'dictbee-cli',
    toolVersion: '0.1.0',
    engine: 'faster-whisper',
    model: 'small',
    language: 'en',
    device: 'cpu',
    computeType: 'int8',
  },
  options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
  sentenceCount: 4,
  confirmed: false,
  createdAt: 0,
  lastActiveAt: 0,
}

const media: MediaRow = {
  id: setId,
  fileName: '1.mp4',
  kind: 'video',
  mime: 'video/mp4',
  durationMs: 30_000,
  sizeBytes: 10,
  blob: new Blob([]),
  createdAt: 0,
}

type Part = { groupId: string; partIndex: number; partCount: number }

const seg = (index: number, text: string, part?: Part): SegmentRow => ({
  id: `${setId}:${index}`,
  setId,
  mediaId: setId,
  index,
  startMs: index * 5_000,
  endMs: index * 5_000 + 4_000,
  text,
  textSource: 'asr',
  boundaryAdjusted: false,
  outcome: null,
  lastActiveAt: 0,
  ...(part ?? {}),
})

const state = (segments: SegmentRow[], over: Partial<EditState> = {}): EditState => ({
  course: { media, set, segments } satisfies Course,
  selectedId: null,
  textDraft: '',
  timeDraft: null,
  originDraft: null,
  originText: null,
  splitId: null,
  splitWordIndex: 0,
  playingId: null,
  videoOpen: false,
  loopOn: false,
  ctxOn: false,
  error: null,
  notice: null,
  ...over,
})

describe('句单编辑页 · 同语法句段徽标', () => {
  it('拆分段行带「第 n/m 段」徽标（fixed-mark part）；同组段相邻各自可见', () => {
    const html = screenHtml(
      state([
        seg(0, 'Alpha one.', { groupId: 'g1', partIndex: 1, partCount: 2 }),
        seg(1, 'Alpha two.', { groupId: 'g1', partIndex: 2, partCount: 2 }),
        seg(2, 'Beta whole.'),
      ]),
    )
    expect(html).toContain('<span class="fixed-mark part">第 1/2 段</span>')
    expect(html).toContain('<span class="fixed-mark part">第 2/2 段</span>')
  })

  it('整句未拆与 partCount=1 的行不出段徽标', () => {
    const html = screenHtml(
      state([
        seg(0, 'Alpha one.', { groupId: 'g1', partIndex: 1, partCount: 2 }),
        seg(1, 'Beta whole.'),
        seg(2, 'Whole again.', { groupId: 'g2', partIndex: 1, partCount: 1 }),
      ]),
    )
    expect(html.match(/fixed-mark part/g)).toHaveLength(1)
    expect(html).not.toContain('第 1/1 段')
  })
})

describe('句单编辑页 · 视频开关（barHtml）', () => {
  it('收起态出「显示视频」+ aria-pressed=false；展开态出「收起视频」+ aria-pressed=true', () => {
    const closed = barHtml(state([seg(0, 'Alpha one.')], { videoOpen: false }))
    expect(closed).toContain('显示视频')
    expect(closed).not.toContain('收起视频')
    expect(closed).toContain('aria-pressed="false"')
    const open = barHtml(state([seg(0, 'Alpha one.')], { videoOpen: true }))
    expect(open).toContain('收起视频')
    expect(open).toContain('aria-pressed="true"')
  })

  it('选中的展开区带「循环本段」开关（checkbox，随 loopOn 预勾选）', () => {
    const off = screenHtml(state([seg(0, 'Alpha one.')], { selectedId: 'set-1:0', loopOn: false }))
    expect(off).toContain('data-ref="loop-toggle"')
    expect(off).not.toContain('data-ref="loop-toggle" checked')
    const on = screenHtml(state([seg(0, 'Alpha one.')], { selectedId: 'set-1:0', loopOn: true }))
    expect(on).toContain('data-ref="loop-toggle" checked')
  })

  it('选中的展开区带「带前后衔接试听」开关（checkbox，默认不勾选，随 ctxOn 预勾选）', () => {
    const off = screenHtml(state([seg(0, 'Alpha one.')], { selectedId: 'set-1:0', ctxOn: false }))
    expect(off).toContain('data-ref="ctx-toggle"')
    expect(off).not.toContain('data-ref="ctx-toggle" checked')
    const on = screenHtml(state([seg(0, 'Alpha one.')], { selectedId: 'set-1:0', ctxOn: true }))
    expect(on).toContain('data-ref="ctx-toggle" checked')
  })
})
