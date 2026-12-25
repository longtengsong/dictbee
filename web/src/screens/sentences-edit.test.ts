/**
 * 句单核对页 controller 回归（IMP-007/008/010/011）：自动保存 + 撤销、Enter 顺序前进、
 * 即时动作先 flush、边界单步与撤销、拆/并双向撤销、确认出口、路由离开 flush、视频区挂载清理。
 * node 环境：最小 DOM 桩 + 整模块 mock 仓储 / 出口 / Audition；不装 DOM 依赖。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Course, SegmentRow } from './sentences-edit.view'

const { auditionPlayer, auditionInstances, repoMocks, ioMocks, toastMocks, zoneMocks, barMocks } = vi.hoisted(() => {
  const player = { __segmentPlayer: true }
  return {
    auditionPlayer: player,
    auditionInstances: [] as Array<{ play: Mock; stop: Mock; setLoopOn: Mock; refreshSurface: Mock }>,
    repoMocks: {
      RepoError: class extends Error {
        constructor(public errors: string[]) {
          super(errors.join('；'))
        }
      },
      getCourse: vi.fn(),
      getSettings: vi.fn(),
      mergeSegments: vi.fn(),
      setSetting: vi.fn(),
      splitSegment: vi.fn(),
      updateSegmentBoundary: vi.fn(),
      updateSegmentText: vi.fn(),
    },
    ioMocks: { confirmAndGo: vi.fn(), exportAndDownload: vi.fn() },
    toastMocks: { showUndoToast: vi.fn() },
    zoneMocks: { mountVideoZone: vi.fn() },
    barMocks: { backHtml: vi.fn(() => 'back'), setBarActHandler: vi.fn(), setBarContent: vi.fn(), setBarLead: vi.fn() },
  }
})

vi.mock('./app-bar', () => barMocks)
vi.mock('../components/undo-toast', () => toastMocks)
vi.mock('../components/video-zone', () => zoneMocks)
vi.mock('./sentences-edit.io', () => ioMocks)
vi.mock('./sentences-edit.audition', () => ({
  Audition: class {
    constructor() {
      auditionInstances.push(this)
    }
    refreshSurface = vi.fn()
    play = vi.fn()
    stop = vi.fn()
    setLoopOn = vi.fn()
    get player() {
      return auditionPlayer
    }
  },
}))
vi.mock('../storage/repo', async () => {
  const { RepoError } = repoMocks
  return {
    RepoError,
    confirmSet: vi.fn(),
    getCourse: repoMocks.getCourse,
    getSettings: repoMocks.getSettings,
    mergeSegments: repoMocks.mergeSegments,
    setSetting: repoMocks.setSetting,
    splitSegment: repoMocks.splitSegment,
    updateSegmentBoundary: repoMocks.updateSegmentBoundary,
    updateSegmentText: repoMocks.updateSegmentText,
  }
})

const setId = 'set-1'

const set = {
  id: setId,
  mediaId: setId,
  format: 'dictbee.sentences' as const,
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
  sentenceCount: 3,
  confirmed: false,
  createdAt: 0,
  lastActiveAt: 0,
}

const media = {
  id: setId,
  fileName: 'unit4-modal.mp4',
  kind: 'video' as const,
  mime: 'video/mp4',
  durationMs: 30_000,
  sizeBytes: 10,
  blob: new Blob([]),
  createdAt: 0,
}

const seg = (index: number, text = `Sentence ${index + 1} words.`): SegmentRow => ({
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

function courseOf(): Course {
  return { media, set, segments: [seg(0, 'She has a dog.'), seg(1, 'Next sentence.'), seg(2, 'Last sentence.')] }
}

function stubRoot() {
  const edit = { dataset: {}, innerHTML: '' }
  const dock = { dataset: {}, innerHTML: '', classList: { toggle: vi.fn() } }
  const listBody = { dataset: {}, innerHTML: '', scrollTop: 0 }
  const root = {
    isConnected: true,
    innerHTML: '',
    scrollTop: 0,
    edit,
    dock,
    listBody,
    onclick: null as null | ((event: any) => void),
    onchange: null as null | ((event: any) => void),
    oninput: null as null | ((event: any) => void),
    onkeydown: null as null | ((event: any) => void),
    querySelector(selector: string): unknown {
      if (selector === '[data-ref="edit"]') return edit
      if (selector === '[data-ref="video-dock"]') return dock
      if (selector === '.list-body') return listBody
      const id = /\[data-seg-id="([^"]+)"\]/.exec(selector)?.[1]
      return id ? { scrollIntoView: vi.fn() } : null
    },
    querySelectorAll(): unknown[] {
      return []
    },
    fireClick(dataset: Record<string, string>) {
      ;(this as unknown as { onclick?: (event: unknown) => void }).onclick?.({
        target: {
          closest: (selector: string) => (selector === '[data-act]' ? { dataset, tagName: 'BUTTON' } : null),
        },
      })
    },
  } as unknown as HTMLElement & {
    edit: typeof edit
    dock: typeof dock
    listBody: typeof listBody
    onclick: ((event: any) => void) | null
    onchange: ((event: any) => void) | null
    oninput: ((event: any) => void) | null
    onkeydown: ((event: any) => void) | null
    fireClick: (dataset: Record<string, string>) => void
  }
  return root
}

function textTarget(value: string) {
  const target = new (globalThis.HTMLTextAreaElement as unknown as new() => {
    dataset: Record<string, string>
    value: string
    matches: (selector: string) => boolean
  })()
  target.dataset.ref = 'text-in'
  target.value = value
  target.matches = (selector: string) => selector.includes('textarea[data-ref="text-in"]')
  return target
}

function timeTarget(value: string, field: 'start' | 'end' = 'start') {
  return {
    dataset: { field },
    value,
    matches: (selector: string) => selector.includes('input.time-input'),
  }
}

function splitTimeTarget(value: string) {
  return {
    dataset: {},
    value,
    matches: (selector: string) => selector.includes('input[data-ref="split-time"]'),
  }
}

async function loadScreen() {
  const { sentencesEditScreen } = await import('./sentences-edit')
  return sentencesEditScreen
}

async function mount(root = stubRoot(), openPanel = true) {
  const screen = await loadScreen()
  const course = courseOf()
  ;(repoMocks.getSettings as Mock).mockResolvedValue({ rate: 1, loopTimes: 3, loopGapMs: 600 })
  ;(repoMocks.getCourse as Mock).mockResolvedValue(course)
  screen(root, { setId })
  await vi.advanceTimersByTimeAsync(0)
  if (openPanel) {
    root.fireClick({ act: 'edit', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
  }
  return { root, course, screen }
}

const htmlOf = (root: ReturnType<typeof stubRoot>) => (root as unknown as { edit: { innerHTML: string } }).edit.innerHTML

const lastToast = () => (toastMocks.showUndoToast as Mock).mock.calls.at(-1)?.[0] as { message: string; onUndo?: () => Promise<void> }

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.clearAllMocks()
  zoneMocks.mountVideoZone.mockImplementation(() => ({ destroy: vi.fn(), video: { className: '' } }))
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('document', { activeElement: null } as unknown as Document)
  vi.stubGlobal('HTMLElement', class StubElement { isConnected = true })
  vi.stubGlobal('HTMLInputElement', class StubInput { isConnected = true })
  vi.stubGlobal('HTMLTextAreaElement', class StubText {
    dataset = {}
    value = ''
    matches = () => false
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('句单核对 controller · 文本自动保存（IMP-008）', () => {
  it('进入页默认选中第一句，pill 按 1 / N 起步', async () => {
    const { root } = await mount(stubRoot(), false)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(htmlOf(root)).toContain('已核 1 / 3')
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
  })

  it('blur/change 先写库，再弹「已保存」；撤销写回旧文本', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('She has a cat.')
    root.oninput?.({ target: target as unknown as Event })
    root.onchange?.({ target: target as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', 'She has a cat.')
    expect(toastMocks.showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已保存', undoLabel: '撤销' }))
    await lastToast().onUndo?.()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenLastCalledWith('set-1:0', 'She has a dog.')
  })

  it('Enter 保存并前进到下一句；Shift+Enter 只换行不保存', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('She has a cat.')
    root.oninput?.({ target: target as unknown as Event })
    root.onkeydown?.({ target: target as unknown as Event, key: 'Enter', shiftKey: false, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', 'She has a cat.')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(htmlOf(root)).toContain('已核 2 / 3')

    const shift = textTarget('She has a cat.')
    root.oninput?.({ target: shift as unknown as Event })
    root.onkeydown?.({ target: shift as unknown as Event, key: 'Enter', shiftKey: true, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
  })

  it('Enter 且 isComposing=true 时不前进、不落库、不重渲染', async () => {
    const { root, course } = await mount()
    const target = textTarget('She has a cat.')
    root.oninput?.({ target: target as unknown as Event })
    root.onkeydown?.({
      target: target as unknown as Event,
      key: 'Enter',
      shiftKey: false,
      isComposing: true,
      keyCode: 229,
      preventDefault: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).not.toHaveBeenCalled()
    expect(course.segments[0]!.text).toBe('She has a dog.')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
  })

  it('在途文本写完成后再触发 flush，会补写期间的新草稿', async () => {
    const { root, course } = await mount()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let call = 0
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      call += 1
      if (call === 1) await firstGate
      const row = course.segments.find((item) => item.id === id)!
      row.text = text
      return { ...row, text, textSource: 'user' as const }
    })
    root.oninput?.({ target: textTarget('First pending text.') as unknown as Event })
    root.onchange?.({ target: textTarget('First pending text.') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledTimes(1)
    root.oninput?.({ target: textTarget('Second pending text.') as unknown as Event })
    root.onchange?.({ target: textTarget('Second pending text.') as unknown as Event })
    releaseFirst()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledTimes(2)
    expect(repoMocks.updateSegmentText).toHaveBeenLastCalledWith('set-1:0', 'Second pending text.')
    expect(course.segments[0]!.text).toBe('Second pending text.')
  })

  it('nav-prev / nav-next 先 flush 当前草稿，再切换目标行', async () => {
    const { root, course } = await mount()
    root.fireClick({ act: 'edit', segId: 'set-1:1' })
    await vi.advanceTimersByTimeAsync(0)
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('Next sentence rewritten.')
    root.oninput?.({ target: target as unknown as Event })
    root.fireClick({ act: 'nav-prev' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:1', 'Next sentence rewritten.')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(htmlOf(root)).toContain('已核 1 / 3')

    root.fireClick({ act: 'nav-next' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(htmlOf(root)).toContain('已核 2 / 3')
  })

  it('路由离开 flush 未落库草稿', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('She has a cat.')
    root.oninput?.({ target: target as unknown as Event })
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'hashchange')?.[1] as () => void
    listener()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', 'She has a cat.')
  })

  it('路由离开时，非空草稿写失败会提示未保存', async () => {
    const { root } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockRejectedValue(new repoMocks.RepoError(['句文本不能为空']))
    const target = textTarget('')
    root.oninput?.({ target: target as unknown as Event })
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'hashchange')?.[1] as () => void
    listener()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', '')
    expect(toastMocks.showUndoToast).toHaveBeenCalledWith({ message: '有一句未保存：' })
  })

  it('hashchange 离开句单页会停止试听并销毁视频区', async () => {
    await mount()
    const zone = (zoneMocks.mountVideoZone as Mock).mock.results.at(-1)!.value as { destroy: Mock }
    const audition = auditionInstances.at(-1)!
    const stopsBefore = audition.stop.mock.calls.length
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'hashchange')?.[1] as
      | ((event: Event) => void)
      | undefined
    listener?.({ type: 'hashchange', newURL: 'http://localhost/#/home' } as unknown as Event)
    await vi.advanceTimersByTimeAsync(0)
    expect(audition.stop.mock.calls.length).toBe(stopsBefore + 1)
    expect(zone.destroy).toHaveBeenCalledTimes(1)
  })
})

describe('句单核对 controller · 边界编辑', () => {
  it('±100ms 即时落库；越界写被真实仓储口径拒绝并提示', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentBoundary as Mock).mockImplementation(async (id: string, patch: { startMs: number; endMs: number }) => {
      if (patch.startMs < 0 || patch.startMs >= patch.endMs) {
        throw new repoMocks.RepoError([`startMs(${patch.startMs}) 不能为负数`])
      }
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, ...patch, boundaryAdjusted: true }
    })
    root.fireClick({ act: 'step', field: 'start', dir: '-1' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).toHaveBeenCalledWith('set-1:0', { startMs: -100, endMs: 4_000 })
    expect(htmlOf(root)).toContain('startMs(-100) 不能为负数')
    expect(toastMocks.showUndoToast).not.toHaveBeenCalled()
  })

  it('清空时间输入被拒绝，不把空串当作 0 落库', async () => {
    const { root } = await mount()
    root.onchange?.({ target: timeTarget('') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('请输入时间')
  })

  it('非整数 / 负数时间输入被拒绝，不落库', async () => {
    const { root } = await mount()
    root.onchange?.({ target: timeTarget('1.5') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('时间必须是 ≥0 的整数毫秒（收到「1.5」）')
    root.onchange?.({ target: timeTarget('-100') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('时间必须是 ≥0 的整数毫秒（收到「-100」）')
  })

  it('合法整毫秒时间输入按输入字段落库', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentBoundary as Mock).mockImplementation(async (id: string, patch: { startMs: number; endMs: number }) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, ...patch, boundaryAdjusted: true }
    })
    root.onchange?.({ target: timeTarget('500', 'start') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).toHaveBeenLastCalledWith('set-1:0', { startMs: 500, endMs: 4_000 })
    root.onchange?.({ target: timeTarget('4500', 'end') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).toHaveBeenLastCalledWith('set-1:0', { startMs: 500, endMs: 4_500 })
  })

  it('末句 Enter 先 flush，再提示已是最后一句', async () => {
    const { root, course } = await mount()
    root.fireClick({ act: 'edit', segId: 'set-1:2' })
    await vi.advanceTimersByTimeAsync(0)
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      row.text = text
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('Last sentence rewritten.')
    root.oninput?.({ target: target as unknown as Event })
    root.onkeydown?.({ target: target as unknown as Event, key: 'Enter', shiftKey: false, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:2', 'Last sentence rewritten.')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:2" data-current="true"')
    expect(htmlOf(root)).toContain('已是最后一句')
  })

  it('paper-row 不是可交互容器，Enter 不触发顺序前进', async () => {
    const { root } = await mount(stubRoot(), false)
    root.onkeydown?.({
      target: {
        matches: (selector: string) => selector.includes('.paper-row[data-seg-id]'),
        closest: () => null,
      },
      key: 'Enter',
      preventDefault: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
  })
})

describe('句单核对 controller · 拆分与并句（IMP-011）', () => {
  it('撤销拆分先 flush 当前文本草稿，再执行并句', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      row.text = text
      return { ...row, text, textSource: 'user' as const }
    })
    ;(repoMocks.splitSegment as Mock).mockResolvedValue([
      { ...seg(0, 'She has'), startMs: 0, endMs: 1900 },
      { ...seg(1, 'a dog.'), startMs: 1900, endMs: 4000 },
    ])
    root.fireClick({ act: 'split', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    root.fireClick({ act: 'split-confirm' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    const splitToast = lastToast()
    root.oninput?.({ target: textTarget('She has a cat.') as unknown as Event })
    ;(repoMocks.mergeSegments as Mock).mockResolvedValue({ ...seg(0, 'She has a cat.'), startMs: 0, endMs: 4_000 })
    await splitToast.onUndo?.()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', 'She has a cat.')
    expect(repoMocks.mergeSegments).toHaveBeenCalledWith('set-1:0', 'set-1:1')
    const mergeOrder = (repoMocks.mergeSegments as Mock).mock.invocationCallOrder.at(-1)!
    const writeOrder = (repoMocks.updateSegmentText as Mock).mock.invocationCallOrder.at(-1)!
    expect(writeOrder).toBeLessThan(mergeOrder)
  })

  it('拆分 ±100ms 只改预览不落库；confirm 才拆分，撤销并回原句', async () => {
    const { root } = await mount()
    root.fireClick({ act: 'split', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-ref="split-panel"')
    ;(repoMocks.updateSegmentBoundary as Mock).mockClear()
    root.fireClick({ act: 'split-step', dir: '-1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentBoundary).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('value="1900"')
    ;(repoMocks.splitSegment as Mock).mockResolvedValue([
      { ...seg(0, 'She has'), startMs: 0, endMs: 1900 },
      { ...seg(1, 'a dog.'), startMs: 1900, endMs: 4000 },
    ])
    root.fireClick({ act: 'split-confirm' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.splitSegment).toHaveBeenCalledWith('set-1:0', 2, 1900)
    expect(toastMocks.showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已拆分为两句' }))
    ;(repoMocks.mergeSegments as Mock).mockResolvedValue({ ...seg(0, 'She has a dog.'), startMs: 0, endMs: 4_000 })
    await lastToast().onUndo?.()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.mergeSegments).toHaveBeenCalledWith('set-1:0', 'set-1:1')
  })

  it('非法拆分点输入被拒绝，不触发拆分', async () => {
    const { root } = await mount()
    root.fireClick({ act: 'split', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    root.onchange?.({ target: splitTimeTarget('1.5') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.splitSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('拆分点必须是 ≥0 的整数毫秒（收到「1.5」）')
    expect(htmlOf(root)).toContain('value="2000"')
  })

  it('±100ms 调整后前 / 后半试听共用同一预览边界（含钳界）', async () => {
    const { root, course } = await mount()
    root.fireClick({ act: 'split', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    const audition = auditionInstances.at(-1)!

    root.fireClick({ act: 'split-audition', half: 'a' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 0, 2_000)
    root.fireClick({ act: 'split-audition', half: 'b' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 2_000, 4_000)

    root.fireClick({ act: 'split-step', dir: '-1' })
    await vi.advanceTimersByTimeAsync(0)
    root.fireClick({ act: 'split-audition', half: 'a' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 0, 1_900)
    root.fireClick({ act: 'split-audition', half: 'b' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 1_900, 4_000)

    root.onchange?.({ target: splitTimeTarget('50') as unknown as Event })
    await vi.advanceTimersByTimeAsync(0)
    root.fireClick({ act: 'split-audition', half: 'a' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 0, 100)
    root.fireClick({ act: 'split-audition', half: 'b' })
    expect(audition.play).toHaveBeenLastCalledWith(course.media.blob, 100, 4_000)
  })

  it('并句立即落库；撤销重新拆回两句', async () => {
    const { root, course } = await mount()
    ;(repoMocks.mergeSegments as Mock).mockResolvedValue({
      ...seg(0, 'She has a dog. Next sentence.'),
      startMs: 0,
      endMs: 9_000,
    })
    root.fireClick({ act: 'merge', segId: 'set-1:1' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.mergeSegments).toHaveBeenCalledWith('set-1:0', 'set-1:1')
    expect(toastMocks.showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已并入上一句' }))
    const beforeA = course.segments[0]
    const beforeB = course.segments[1]
    ;(repoMocks.splitSegment as Mock).mockResolvedValue([beforeA, beforeB])
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    await lastToast().onUndo?.()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.splitSegment).toHaveBeenCalledWith('set-1:0', 4, beforeB.startMs)
  })
})

describe('句单核对 controller · 出口与生命周期', () => {
  it('确认句单先 flush 文本，再走 confirmAndGo', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegmentText as Mock).mockImplementation(async (id: string, text: string) => {
      const row = course.segments.find((item) => item.id === id)!
      return { ...row, text, textSource: 'user' as const }
    })
    const target = textTarget('She has a cat.')
    root.oninput?.({ target: target as unknown as Event })
    root.fireClick({ act: 'confirm' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegmentText).toHaveBeenCalledWith('set-1:0', 'She has a cat.')
    expect(ioMocks.confirmAndGo).toHaveBeenCalledWith('set-1')
  })

  it('停靠视频区复用 Audition.player 和设置；重入销毁旧 zone', async () => {
    await mount()
    expect(zoneMocks.mountVideoZone).toHaveBeenCalledTimes(1)
    expect(zoneMocks.mountVideoZone).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      player: auditionPlayer,
      settings: { playbackRate: 1, loopTimes: 3, loopGapMs: 600 },
      mediaKind: 'video',
    }))
    const firstZone = (zoneMocks.mountVideoZone as Mock).mock.results.at(-1)!.value as { destroy: Mock }
    await mount(stubRoot(), false)
    expect(firstZone.destroy).toHaveBeenCalledTimes(1)
    expect(zoneMocks.mountVideoZone).toHaveBeenCalledTimes(2)
  })

  it('视频控制写设置失败会显示错误', async () => {
    const { root } = await mount()
    ;(repoMocks.setSetting as Mock).mockRejectedValue(new Error('保存设置失败'))
    const onControl = (zoneMocks.mountVideoZone as Mock).mock.calls.at(-1)?.[1]?.onControl as
      | ((control: string, value: number | 'play' | 'pause' | null) => void)
      | undefined
    onControl?.('rate', 1.5)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('保存设置失败')
  })

  it('路由/页面离开回调已注册，旧屏重入不再复用旧状态', async () => {
    const { root } = await mount()
    expect(window.addEventListener).toHaveBeenCalledWith('hashchange', expect.any(Function))
    expect(window.addEventListener).toHaveBeenCalledWith('pagehide', expect.any(Function))
    expect(htmlOf(root)).toContain('句单 · 3 句')
    await mount(stubRoot(), false)
    expect(htmlOf(root)).toContain('句单 · 3 句')
  })
})
