/**
 * 句单核对页渲染层（IMP-007/008/010）：目录行 + 编辑面板 + 拆分面板 + 列表头开关。
 * view 是纯模板；这里锁 DOM 契约与“已核 n/N”由当前行序号推导，不测 controller 副作用。
 */
import { describe, expect, it } from 'vitest'
import { barHtml, screenHtml } from './sentences-edit.view'
import type { Course, EditState, SegmentRow, SetRow, MediaRow } from './sentences-edit.view'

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
  fileName: 'unit4-modal.mp4',
  kind: 'video',
  mime: 'video/mp4',
  durationMs: 30_000,
  sizeBytes: 10,
  blob: new Blob([]),
  createdAt: 0,
}

const seg = (index: number, text: string): SegmentRow => ({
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
})

const segments = (count = 3): SegmentRow[] => Array.from({ length: count }, (_, i) => seg(i, `Sentence ${i + 1} words.`))

const course = (rows: SegmentRow[] = segments()): Course => ({ media, set, segments: rows })

const state = (over: Partial<EditState> = {}): EditState => ({
  course: course(),
  selectedId: null,
  panelOpen: false,
  textDraft: '',
  timeDraft: null,
  originDraft: null,
  originText: null,
  splitId: null,
  splitWordIndex: 1,
  splitMs: null,
  playingId: null,
  loopOn: false,
  ctxOn: false,
  error: null,
  notice: null,
  ...over,
})

const selected = (over: Partial<EditState> = {}): EditState => state({
  selectedId: 'set-1:0',
  panelOpen: true,
  textDraft: 'Sentence 1 words.',
  timeDraft: { startMs: 0, endMs: 4_000 },
  originDraft: { startMs: 0, endMs: 4_000 },
  originText: 'Sentence 1 words.',
  ...over,
})

describe('句单核对页 · 目录行结构', () => {
  it('每行带 data-seg-id 与行内动作；当前行带 data-current', () => {
    const html = screenHtml(selected())
    expect(html).toContain('data-seg-id="set-1:0"')
    expect(html).toContain('data-seg-id="set-1:1"')
    expect(html).toContain('data-current="true"')
    expect(html).toContain('data-act="play"')
    expect(html).toContain('data-act="edit"')
    expect(html).toContain('data-act="split"')
    expect(html).toContain('data-act="merge"')
  })

  it('进入页默认当前第一句时，pill 显示 1 / N（IMP-007）', () => {
    const html = screenHtml(state({ selectedId: 'set-1:0' }))
    expect(html).toContain('已核 1 / 3')
    expect(html).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(html).not.toContain('data-ref="text-in"')
  })

  it('第一句不提供并到上一句动作；普通句提供', () => {
    const html = screenHtml(selected())
    expect(html).toContain('aria-label="第一句不能并句"')
    expect(html).toContain('aria-label="并到上一句"')
  })
})

describe('句单核对页 · 编辑面板', () => {
  it('文本输入、上下句导航和自动保存注记齐全；没有独立保存/取消面板（IMP-008）', () => {
    const html = screenHtml(selected())
    expect(html).toContain('data-ref="text-in"')
    expect(html).toContain('data-act="nav-prev"')
    expect(html).toContain('data-act="nav-next"')
    expect(html).toContain('改动即时保存 · 本次编辑可撤销')
    expect(html).toContain('data-act="panel-undo"')
    expect(html).not.toContain('data-act="save"')
    expect(html).not.toContain('data-act="cancel"')
  })

  it('拆分面板有点词、±100ms、试听与确认/收起（IMP-009/011）', () => {
    const html = screenHtml(selected({ splitId: 'set-1:0', splitWordIndex: 2, splitMs: 2_000 }))
    expect(html).toContain('data-ref="split-panel"')
    expect(html).toContain('data-act="split-word"')
    expect(html).toContain('data-act="split-step"')
    expect(html).toContain('data-ref="split-time"')
    expect(html).toContain('data-act="split-audition"')
    expect(html).toContain('data-act="split-confirm"')
    expect(html).toContain('data-act="split-close"')
    expect(html).toContain('Sentence 1')
    expect(html).toContain('words.')
  })
})

describe('句单核对页 · 进度与列表头', () => {
  it('列表头常驻循环与衔接试听开关，随状态勾选（IMP-010）', () => {
    const off = screenHtml(state())
    expect(off).toContain('data-ref="loop-toggle"')
    expect(off).toContain('data-ref="ctx-toggle"')
    expect(off).not.toContain('data-ref="loop-toggle" checked')
    const on = screenHtml(state({ loopOn: true, ctxOn: true }))
    expect(on).toContain('data-ref="loop-toggle" checked')
    expect(on).toContain('data-ref="ctx-toggle" checked')
  })

  it('「已核 n/N」按当前句序号推导：选中第 3 句时显示 3 / 3（IMP-007）', () => {
    const html = screenHtml(selected({
      selectedId: 'set-1:2',
      textDraft: 'Sentence 3 words.',
      originText: 'Sentence 3 words.',
      timeDraft: { startMs: 10_000, endMs: 14_000 },
      originDraft: { startMs: 10_000, endMs: 14_000 },
    }))
    expect(html).toContain('已核 3 / 3')
    expect(barHtml(state({
      course: course(),
      selectedId: 'set-1:2',
      textDraft: 'Sentence 3 words.',
      originText: 'Sentence 3 words.',
      timeDraft: { startMs: 10_000, endMs: 14_000 },
      originDraft: { startMs: 10_000, endMs: 14_000 },
    }))).toContain('aria-valuenow="3"')
  })

  it('顶栏显示课程名、待核对状态与导出句单动作', () => {
    const html = barHtml(state())
    expect(html).toContain('句单核对 · unit4-modal')
    expect(html).toContain('待核对')
    expect(html).toContain('data-act="export"')
  })
})
