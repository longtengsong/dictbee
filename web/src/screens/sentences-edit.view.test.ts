import { describe, expect, it } from 'vitest'
import { barHtml, screenHtml } from './sentences-edit.view'
import type { Course, EditState, MediaRow, SegmentRow, SetRow } from './sentences-edit.view'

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
  editError: null,
  saving: false,
  leave: null,
  confirmDelete: null,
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

const selected = (over: Partial<EditState> = {}): EditState =>
  state({
    selectedId: 'set-1:0',
    panelOpen: true,
    textDraft: 'Sentence 1 words.',
    timeDraft: { startMs: 0, endMs: 4_000 },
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

  it('进入页默认当前第一句时，pill 显示 1 / N', () => {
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

  it('0 词句按归一化规则渲染「无文字 · 不进入听写」标签', () => {
    const rows = [seg(0, 'Sentence 1 words.'), seg(1, ' , . !')]
    const html = screenHtml(state({ course: course(rows) }))
    expect(html).toContain('<span class="fixed-mark no-text">无文字 · 不进入听写</span>')

    const punctuation = screenHtml(state({
      course: course([seg(0, ' , . !')]),
      normRules: { n7: false },
      strictNorm: false,
    }))
    expect(punctuation).not.toContain('无文字 · 不进入听写')
  })

  it('核对面板「下一句」在末句禁用，与列表层回车不动作一致', () => {
    expect(screenHtml(selected())).toContain('data-act="nav-next">下一句')
    const only = screenHtml(state({ course: course(segments(1)), selectedId: 'set-1:0', panelOpen: true }))
    expect(only).toContain('data-act="nav-next" disabled')
  })
})

describe('句单核对页 · 显式保存面板（IMP-008）', () => {
  it('文本草稿、起止时间 m:ss.s 与保存/取消动作齐全', () => {
    const html = screenHtml(selected({ timeDraft: { startMs: 1_000, endMs: 62_500 } }))
    expect(html).toContain('data-ref="text-in"')
    expect(html).toContain('value="0:01.0"')
    expect(html).toContain('value="1:02.5"')
    expect(html).toContain('data-act="save"')
    expect(html).toContain('data-act="cancel"')
    expect(html).toContain('回车 保存并下一句 · Esc 取消')
  })

  it('当前展开行行内时间跟随 timeDraft；面板关闭后显示落库时间（IMP-009）', () => {
    const expanded = screenHtml(selected({ timeDraft: { startMs: 1_000, endMs: 62_500 } }))
    expect(expanded).toContain('<span class="time tab-num">0:01.0 – 1:02.5</span>')

    const collapsed = screenHtml(state({
      selectedId: 'set-1:0',
      panelOpen: false,
      timeDraft: { startMs: 1_000, endMs: 62_500 },
    }))
    expect(collapsed).toContain('<span class="time tab-num">0:00.0 – 0:04.0</span>')
    expect(collapsed).not.toContain('<span class="time tab-num">0:01.0 – 1:02.5</span>')
  })

  it('不渲染自动保存注记和旧撤销面板', () => {
    const html = screenHtml(selected())
    expect(html).not.toContain('改动即时保存')
    expect(html).not.toContain('panel-undo')
    expect(html).not.toContain('本次编辑可撤销')
  })

  it('保存失败留在面板内并显示 alert', () => {
    const html = screenHtml(selected({ editError: '起点必须早于终点' }))
    expect(html).toContain('class="edit-error" role="alert"')
    expect(html).toContain('起点必须早于终点')
    expect(html).toContain('data-act="save"')
    expect(html).toContain('data-act="cancel"')
  })

  it('非法时间原文优先显示在时间框，错误行可见且保存动作节点保留', () => {
    const html = screenHtml(selected({
      timeRaw: { start: '1:2.5', end: 'abc' },
      editError: '时间格式应为 m:ss.s（收到「1:2.5」）',
    }))
    expect(html).toContain('value="1:2.5"')
    expect(html).toContain('value="abc"')
    expect(html).toContain('data-ref="edit-error"')
    expect(html).not.toContain('data-ref="edit-error" hidden')
    expect(html).toContain('时间格式应为 m:ss.s')
    expect(html).toContain('data-act="save"')
  })

  it('拆分面板有点词、±100ms、试听与确认/收起（IMP-011）', () => {
    const html = screenHtml(selected({ splitId: 'set-1:0', splitWordIndex: 2, splitMs: 2_000 }))
    expect(html).toContain('data-ref="split-panel"')
    expect(html).toContain('data-act="split-word"')
    expect(html).toContain('data-act="split-step"')
    expect(html).toContain('data-ref="split-time"')
    expect(html).toContain('value="0:02.0"')
    expect(html).toContain('data-ref="split-first-range"')
    expect(html).toContain('data-ref="split-second-range"')
    expect(html).toContain('data-act="split-audition"')
    expect(html).toContain('data-act="split-confirm"')
    expect(html).toContain('data-act="split-close"')
  })

  it('每句渲染删除入口；只剩一句时禁用并说明至少保留一句（IMP-017）', () => {
    const html = screenHtml(selected())
    expect(html).toContain('data-act="delete"')
    expect(html).toContain('aria-label="删除此句"')
    expect(html).toContain('title="删除此句"')
    expect(html).toContain('/icons.svg#i-trash')

    const only = screenHtml(state({ course: course(segments(1)) }))
    expect(only).toContain('title="至少保留一句"')
    expect(only).not.toContain('data-act="delete"')
  })

  it('删除确认条渲染说明与 danger 删除 / 取消动作', () => {
    const html = screenHtml(selected({ confirmDelete: { id: 'set-1:0', index: 0 } }))
    expect(html).toContain('class="dirty-bar delete-bar" role="alert"')
    expect(html).toContain('删除第 1 句？该句的听写记录会一并删除。')
    expect(html).toContain('class="btn btn-ghost btn-40 delete-danger" data-act="delete-confirm"')
    expect(html).toContain('data-act="delete-cancel"')
  })
})

describe('句单核对页 · 未保存修改确认条（IMP-012）', () => {
  it('dirty 离开意图渲染 role=alert 的确认条和三个动作', () => {
    const html = screenHtml(selected({ leave: { kind: 'route' } }))
    expect(html).toContain('class="dirty-bar" role="alert"')
    expect(html).toContain('有未保存的修改')
    expect(html).toContain('data-act="leave-save"')
    expect(html).toContain('保存并继续')
    expect(html).toContain('data-act="leave-discard"')
    expect(html).toContain('放弃修改')
    expect(html).toContain('data-act="leave-stay"')
    expect(html).toContain('继续编辑')
  })

  it('saving 时保存并继续 / 放弃修改禁用', () => {
    const html = screenHtml(selected({ saving: true, leave: { kind: 'route' } }))
    expect(html).toContain('data-act="leave-save" disabled')
    expect(html).toContain('data-act="leave-discard" disabled')
    expect(html).not.toContain('data-act="leave-stay" disabled')
  })

  it('无离开意图时不渲染确认条', () => {
    expect(screenHtml(selected())).not.toContain('class="dirty-bar"')
  })
})

describe('句单核对页 · 进度与顶栏', () => {
  it('列表头常驻循环与衔接试听开关，随状态勾选', () => {
    const off = screenHtml(state())
    expect(off).toContain('data-ref="loop-toggle"')
    expect(off).toContain('data-ref="ctx-toggle"')
    expect(off).not.toContain('data-ref="loop-toggle" checked')
    const on = screenHtml(state({ loopOn: true, ctxOn: true }))
    expect(on).toContain('data-ref="loop-toggle" checked')
    expect(on).toContain('data-ref="ctx-toggle" checked')
  })

  it('「已核 n/N」按当前句序号推导：选中第 3 句时显示 3 / 3', () => {
    const selectedState = state({
      selectedId: 'set-1:2',
      panelOpen: true,
      textDraft: 'Sentence 3 words.',
      timeDraft: { startMs: 10_000, endMs: 14_000 },
    })
    expect(screenHtml(selectedState)).toContain('已核 3 / 3')
    expect(barHtml(selectedState)).toContain('aria-valuenow="3"')
  })

  it('顶栏显示句子时间轴 / 课程名、待核对状态与导出句单动作', () => {
    const html = barHtml(state())
    expect(html).toContain('句单核对 · unit4-modal')
    expect(html).toContain('待核对')
    expect(html).toContain('data-act="export"')
    expect(screenHtml(state())).toContain('aria-label="句子时间轴"')
    expect(screenHtml(state())).toContain('句子分布 · 点击句子定位')
  })
})
