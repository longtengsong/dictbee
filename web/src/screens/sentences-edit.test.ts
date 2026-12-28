import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Course, SegmentRow } from './sentences-edit.view'

const { auditionInstances, repoMocks, ioMocks, routerMocks, zoneMocks, barMocks, playerMock } = vi.hoisted(() => {
  const player = { __segmentPlayer: true }
  return {
    playerMock: player,
    auditionInstances: [] as Array<{ play: Mock; stop: Mock; setLoopOn: Mock; refreshSurface: Mock }>,
    repoMocks: {
      RepoError: class extends Error {
        constructor(public errors: string[]) {
          super(errors.join('；'))
        }
      },
      getCourse: vi.fn(),
      getSettings: vi.fn(),
      deleteSegment: vi.fn(),
      mergeSegments: vi.fn(),
      setSetting: vi.fn(),
      splitSegment: vi.fn(),
      updateSegment: vi.fn(),
    },
    ioMocks: { confirmAndGo: vi.fn(), exportAndDownload: vi.fn() },
    routerMocks: {
      cancelPendingNavigation: vi.fn(),
      proceedPendingNavigation: vi.fn(),
      setLeaveGuard: vi.fn(),
    },
    zoneMocks: { mountVideoZone: vi.fn() },
    barMocks: { backHtml: vi.fn(() => 'back'), setBarActHandler: vi.fn(), setBarContent: vi.fn(), setBarLead: vi.fn() },
  }
})

vi.mock('./app-bar', () => barMocks)
vi.mock('../components/video-zone', () => zoneMocks)
vi.mock('./sentences-edit.io', () => ioMocks)
vi.mock('../router', () => routerMocks)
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
      return playerMock
    }
  },
}))
vi.mock('../storage/repo', async () => {
  const { RepoError } = repoMocks
  return {
    RepoError,
    confirmSet: vi.fn(),
    deleteSegment: repoMocks.deleteSegment,
    getCourse: repoMocks.getCourse,
    getSettings: repoMocks.getSettings,
    mergeSegments: repoMocks.mergeSegments,
    setSetting: repoMocks.setSetting,
    splitSegment: repoMocks.splitSegment,
    updateSegment: repoMocks.updateSegment,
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

function courseOf(rows: SegmentRow[] = [seg(0, 'She has a dog.'), seg(1, 'Next sentence.'), seg(2, 'Last sentence.')]): Course {
  return { media, set, segments: rows }
}

function stubRoot() {
  const editView = { html: '', sets: 0 }
  const edit = {
    dataset: {},
    get innerHTML() {
      return editView.html
    },
    set innerHTML(value: string) {
      editView.html = value
      editView.sets += 1
    },
  }
  const dock = { dataset: {}, innerHTML: '', classList: { toggle: vi.fn() } }
  const listBody = { dataset: {}, innerHTML: '', scrollTop: 0 }
  const rowEdit = { focus: vi.fn() }
  const currentRow = { focus: vi.fn(), dataset: { segId: 'set-1:0' } }
  const rowTime = { textContent: '0:00.0 – 0:04.0' }
  const editActions = {}
  const root = {
    isConnected: true,
    innerHTML: '',
    scrollTop: 0,
    edit,
    dock,
    listBody,
    rowEdit,
    currentRow,
    rowTime,
    editActions,
    get editSets() {
      return editView.sets
    },
    onclick: null as null | ((event: any) => void),
    onchange: null as null | ((event: any) => void),
    oninput: null as null | ((event: any) => void),
    onkeydown: null as null | ((event: any) => void),
    querySelector(selector: string): unknown {
      if (selector === '[data-ref="edit"]') return edit
      if (selector === '[data-ref="video-dock"]') return dock
      if (selector === '.list-body') return listBody
      if (selector === '.paper-row[data-current="true"] .time') return rowTime
      if (selector === '.paper-row[data-current]') return currentRow
      if (selector === '.edit-actions') return editActions
      if (selector.includes('[data-seg-id=') && selector.includes('[data-act="edit"]')) return rowEdit
      if (selector.includes('[data-seg-id=')) return { scrollIntoView: vi.fn() }
      return null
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
    rowEdit: typeof rowEdit
    currentRow: typeof currentRow
    rowTime: typeof rowTime
    editActions: typeof editActions
    editSets: number
    onclick: ((event: any) => void) | null
    onchange: ((event: any) => void) | null
    oninput: ((event: any) => void) | null
    onkeydown: ((event: any) => void) | null
    fireClick: (dataset: Record<string, string>) => void
  }
  return root
}

function textTarget(value: string) {
  const Ctor = globalThis.HTMLTextAreaElement as unknown as new () => any
  const target = new Ctor()
  target.dataset.ref = 'text-in'
  target.value = value
  target.matches = () => true
  return target
}

function timeTarget(field: 'start' | 'end', value: string) {
  const Ctor = globalThis.HTMLInputElement as unknown as new () => any
  const target = new Ctor()
  target.dataset.field = field
  target.value = value
  target.matches = (selector: string) => selector.includes('input.time-input:not(.split-time-input)')
  return target
}

function splitTimeTarget(value: string) {
  const Ctor = globalThis.HTMLInputElement as unknown as new () => any
  const target = new Ctor()
  target.dataset.ref = 'split-time'
  target.value = value
  target.matches = (selector: string) => selector.includes('input[data-ref="split-time"]')
  return target
}

function savedRow(id: string, patch: { text?: string; startMs?: number; endMs?: number }) {
  const row = courseOf().segments.find((item) => item.id === id)!
  return {
    ...row,
    ...patch,
    textSource: 'user' as const,
    boundaryAdjusted: patch.startMs !== undefined || patch.endMs !== undefined,
  }
}

async function loadScreen() {
  const { sentencesEditScreen } = await import('./sentences-edit')
  return sentencesEditScreen
}

async function mount(root = stubRoot(), openPanel = true, rows?: SegmentRow[], mediaKind: 'video' | 'audio' = 'video') {
  const screen = await loadScreen()
  const course = courseOf(rows)
  course.media.kind = mediaKind
  ;(repoMocks.getSettings as Mock).mockReset()
  ;(repoMocks.getCourse as Mock).mockReset()
  ;(repoMocks.updateSegment as Mock).mockReset()
  ;(repoMocks.getSettings as Mock).mockResolvedValue({ rate: 1, loopTimes: 3, loopGapMs: 600 })
  ;(repoMocks.getCourse as Mock).mockResolvedValue(course)
  ;(repoMocks.updateSegment as Mock).mockImplementation(async (id: string, patch: { text?: string }) =>
    savedRow(id, patch),
  )
  screen(root, { setId })
  await vi.advanceTimersByTimeAsync(0)
  if (openPanel) {
    root.fireClick({ act: 'edit', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
  }
  return { root, course, screen }
}

const htmlOf = (root: ReturnType<typeof stubRoot>) => (root as unknown as { edit: { innerHTML: string } }).edit.innerHTML

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.clearAllMocks()
  zoneMocks.mountVideoZone.mockImplementation(() => ({ destroy: vi.fn(), video: { className: '', dataset: { media: 'video' } } }))
  const storage = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn((key: string) => void storage.delete(key)),
  })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('document', { activeElement: null } as unknown as Document)
  vi.stubGlobal('HTMLElement', class StubElement { isConnected = true })
  vi.stubGlobal('HTMLInputElement', class StubInput { isConnected = true; dataset = {}; value = ''; matches = () => false })
  vi.stubGlobal('HTMLTextAreaElement', class StubText { isConnected = true; dataset = {}; value = '' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('句单核对 controller · 显式保存（IMP-008）', () => {
  it('进入页默认选中第一句，pill 按 1 / N 起步，不自动打开面板', async () => {
    const { root } = await mount(stubRoot(), false)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(htmlOf(root)).toContain('已核 1 / 3')
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
  })

  it('文本和时间输入只改草稿，点保存才 updateSegment 一次并收面板、焦点回该行', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegment as Mock).mockImplementation(async (id: string, patch: any) => {
      Object.assign(course.segments[0], savedRow(id, patch))
      return savedRow(id, patch)
    })
    const text = textTarget('She has a cat.')
    root.oninput?.({ target: text })
    const time = timeTarget('start', '0:00.9')
    const before = htmlOf(root)
    root.oninput?.({ target: time })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).toBe(before) // 时间 input 只定点派生，不重建 .edit / .edit-actions
    root.fireClick({ act: 'save' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).toHaveBeenCalledTimes(1)
    expect(repoMocks.updateSegment).toHaveBeenCalledWith('set-1:0', {
      text: 'She has a cat.',
      startMs: 900,
      endMs: 4000,
    })
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    const currentRow = (root as unknown as { currentRow: { focus: Mock } }).currentRow
    expect(currentRow.focus).toHaveBeenCalled()
  })

  it('时间 input 非法时保留原文草稿并显示格式错误，不写库', async () => {
    const { root } = await mount()
    root.oninput?.({ target: timeTarget('start', '1:2.5') })
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    root.fireClick({ act: 'save' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('data-act="save"')
  })

  it('时间 input 即时更新当前行内时间，且 .edit-actions 节点同一', async () => {
    const { root } = await mount()
    const beforeHtml = htmlOf(root)
    const beforeSets = root.editSets
    const beforeActions = root.editActions
    root.oninput?.({ target: timeTarget('start', '0:01.7') })
    expect(htmlOf(root)).toBe(beforeHtml)
    expect(root.editSets).toBe(beforeSets)
    expect(root.rowTime.textContent).toBe('0:01.7 – 0:04.0')
    expect(root.editActions).toBe(beforeActions)
  })

  it('取消 / Esc 回滚草稿，不写库', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('Unsaved text.') })
    root.fireClick({ act: 'cancel' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    root.fireClick({ act: 'edit', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    const text = textTarget('Esc text.')
    root.oninput?.({ target: text })
    root.onkeydown?.({ target: text, key: 'Escape', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
  })

  it('确认条可见时 Esc 留下：route pending 取消且草稿保留', async () => {
    const { root } = await mount()
    const guard = (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as () => boolean
    root.oninput?.({ target: textTarget('Esc keeps draft.') })
    expect(guard()).toBe(false)
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    root.onkeydown?.({ key: 'Escape', preventDefault: vi.fn() })
    expect(routerMocks.cancelPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).not.toContain('class="dirty-bar" role="alert"')
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('Esc keeps draft.')
  })

  it('确认条可见时 Esc 留下：被暂留动作取消且面板保留', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('Action Esc keeps draft.') })
    root.fireClick({ act: 'export' })
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    root.onkeydown?.({ key: 'Escape', preventDefault: vi.fn() })
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(htmlOf(root)).not.toContain('class="dirty-bar" role="alert"')
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('Action Esc keeps draft.')
  })

  it('保存失败显示面板内 alert，面板保留且不切行', async () => {
    const { root } = await mount()
    ;(repoMocks.updateSegment as Mock).mockRejectedValueOnce(new repoMocks.RepoError(['句文本不能为空']))
    root.oninput?.({ target: textTarget('Save will fail.') })
    root.fireClick({ act: 'save' })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('class="edit-error" role="alert"')
    expect(htmlOf(root)).toContain('句文本不能为空')
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
  })

  it('textarea Enter 保存并下一句；无改动不写库；Shift+Enter 只换行；isComposing 守卫', async () => {
    const { root } = await mount()
    const composing = textTarget('She has a cat.')
    root.oninput?.({ target: composing })
    root.onkeydown?.({ target: composing, key: 'Enter', shiftKey: false, isComposing: true, keyCode: 229, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    root.onkeydown?.({ target: textTarget('She has a cat.'), key: 'Enter', shiftKey: true, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    root.onkeydown?.({ target: textTarget('She has a cat.'), key: 'Enter', shiftKey: false, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(10)
    expect(repoMocks.updateSegment).toHaveBeenCalledWith('set-1:0', { text: 'She has a cat.' })
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(htmlOf(root)).toContain('已核 2 / 3')

    root.onkeydown?.({ target: textTarget('Next sentence.'), key: 'Enter', shiftKey: false, preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(10)
    expect(repoMocks.updateSegment).toHaveBeenCalledTimes(1)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:2" data-current="true"')
  })

  it('保存成功面板收起后焦点落在当前句行容器（IMP-007）', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('She has a cat.') })
    root.fireClick({ act: 'save' })
    await vi.advanceTimersByTimeAsync(10)
    expect(repoMocks.updateSegment).toHaveBeenCalledWith('set-1:0', { text: 'She has a cat.' })
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(root.currentRow.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(root.rowEdit.focus).not.toHaveBeenCalled()
  })

  it('列表层 Enter 等价下一句；末句不动作', async () => {
    const { root } = await mount()
    const preventDefault = vi.fn()
    root.onkeydown?.({ target: undefined, key: 'Enter', preventDefault })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(preventDefault).toHaveBeenCalled()

    root.onkeydown?.({ target: undefined, key: 'Enter', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:2" data-current="true"')

    root.onkeydown?.({ target: undefined, key: 'Enter', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:2" data-current="true"')
  })

  it('焦点在按钮或列表层回车不抢原生动作；有确认条时不跳句', async () => {
    const { root } = await mount()
    const preventDefault = vi.fn()
    root.onkeydown?.({
      target: { matches: () => false, closest: () => ({ dataset: { act: 'edit' }, tagName: 'BUTTON' }) },
      key: 'Enter',
      preventDefault,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')

    root.oninput?.({ target: textTarget('Dirty text.') })
    root.fireClick({ act: 'nav-next' })
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    root.onkeydown?.({ target: undefined, key: 'Enter', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
  })

  it('列表层 Enter 与 nav-next 共用脏草稿保护；干净时直接下一句', async () => {
    const dirty = await mount()
    dirty.root.oninput?.({ target: textTarget('Dirty before Enter.') })
    const target = { matches: () => false, closest: () => null }
    dirty.root.onkeydown?.({ target, key: 'Enter', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(dirty.root)).toContain('class="dirty-bar" role="alert"')
    expect(htmlOf(dirty.root)).toContain('data-act="leave-save"')
    expect(htmlOf(dirty.root)).toContain('data-seg-id="set-1:0" data-current="true"')

    const clean = await mount()
    clean.root.onkeydown?.({ target, key: 'Enter', preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(clean.root)).toContain('data-seg-id="set-1:1" data-current="true"')
  })

  it('0 词句显示「无文字 · 不进入听写」标签（A2）', async () => {
    const rows = [seg(0, 'She has a dog.'), seg(1, ' , . !')]
    const { root } = await mount(undefined, true, rows)
    expect(htmlOf(root)).toContain('无文字 · 不进入听写')
  })
})

describe('句单核对 controller · 未保存修改确认（IMP-012）', () => {
  it('dirty 时切换行 / 时间轴 / 拆分 / 导出 / 确认显示确认条', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('Dirty text.') })
    const acts = ['tl', 'split', 'export', 'confirm']
    for (const act of acts) {
      const action = await mount()
      const { root: actionRoot } = action
      actionRoot.oninput?.({ target: textTarget(`Dirty for ${act}.`) })
      if (act === 'tl') actionRoot.fireClick({ act, idx: '1' })
      else if (act === 'split') actionRoot.fireClick({ act, segId: 'set-1:1' })
      else actionRoot.fireClick({ act })
      expect(htmlOf(actionRoot)).toContain('class="dirty-bar" role="alert"')
      expect(htmlOf(actionRoot)).toContain('有未保存的修改')
      expect(htmlOf(actionRoot)).toContain('data-act="leave-save"')
      expect(htmlOf(actionRoot)).toContain('data-act="leave-discard"')
      expect(htmlOf(actionRoot)).toContain('data-act="leave-stay"')
    }
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
  })

  it('路由离开经 setLeaveGuard：dirty 返回 false 并渲染确认条；leave-save 成功后继续导航', async () => {
    const { root } = await mount()
    const guard = (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as () => boolean
    root.oninput?.({ target: textTarget('Route dirty.') })
    expect(guard()).toBe(false)
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    root.fireClick({ act: 'leave-save' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).toHaveBeenCalledWith('set-1:0', { text: 'Route dirty.' })
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
  })

  it('路由 leave-stay 调 cancelPendingNavigation 一次', async () => {
    const { root } = await mount()
    const guard = (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as () => boolean
    root.oninput?.({ target: textTarget('Stay dirty.') })
    expect(guard()).toBe(false)
    root.fireClick({ act: 'leave-stay' })
    expect(routerMocks.cancelPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(htmlOf(root)).not.toContain('class="dirty-bar"')
  })

  it('路由放弃修改调 proceedPendingNavigation 一次，不取消导航、不写库', async () => {
    const { root } = await mount()
    const guard = (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as () => boolean
    root.oninput?.({ target: textTarget('Discard dirty.') })
    expect(guard()).toBe(false)
    root.fireClick({ act: 'leave-discard' })
    await vi.advanceTimersByTimeAsync(0)
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
  })

  it('pagehide dirty 存 sessionStorage，重入恢复草稿并提示', async () => {
    const first = await mount()
    first.root.oninput?.({ target: textTarget('Reload draft.') })
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'pagehide')?.[1] as () => void
    listener()
    expect(sessionStorage.setItem).toHaveBeenCalledWith(
      'dictbee.sentenceDraft.set-1',
      expect.stringContaining('"text":"Reload draft."'),
    )

    const second = stubRoot()
    const screen = await loadScreen()
    ;(repoMocks.getSettings as Mock).mockResolvedValue({ rate: 1, loopTimes: 3, loopGapMs: 600 })
    ;(repoMocks.getCourse as Mock).mockResolvedValue(courseOf())
    screen(second, { setId })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(second)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(htmlOf(second)).toContain('已恢复上次未保存的修改')
    expect(htmlOf(second)).toContain('data-ref="text-in"')
  })
})

describe('句单核对 controller · 拆分 / 并句 / 生命周期', () => {
  it('拆分确认即时落库，没有撤销倒计时', async () => {
    const first = seg(0, 'First half.')
    const second = seg(1, 'Second half.')
    const { root } = await mount()
    root.fireClick({ act: 'split', segId: 'set-1:0' })
    await vi.advanceTimersByTimeAsync(0)
    const before = htmlOf(root)
    root.oninput?.({ target: splitTimeTarget('0:02.5') })
    expect(htmlOf(root)).toBe(before) // 拆分 input 不重建 .split-actions
    ;(repoMocks.splitSegment as Mock).mockResolvedValue([first, second])
    root.fireClick({ act: 'split-confirm' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.splitSegment).toHaveBeenCalledWith('set-1:0', 2, 2500)
    expect(htmlOf(root)).not.toContain('panel-undo')
    expect(htmlOf(root)).not.toContain('undo-toast')
  })

  it('±100ms 起点变负提示起点不能小于 0', async () => {
    const rows = [seg(0, 'Tiny start.')]
    rows[0].startMs = 50
    const { root } = await mount(undefined, true, rows)
    root.fireClick({ act: 'step', field: 'start', dir: '-1' })
    expect(htmlOf(root)).toContain('起点不能小于 0')
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
  })

  it('收起编辑经确认条放弃修改后不再重新展开', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('Collapse after discard.') })
    root.fireClick({ act: 'edit', segId: 'set-1:0' })
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    root.fireClick({ act: 'leave-discard' })
    await vi.advanceTimersByTimeAsync(0)
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
  })

  it('并句确认即时落库，没有撤销倒计时', async () => {
    const merged = seg(0, 'She has a dog. Next sentence.')
    const { root } = await mount()
    ;(repoMocks.mergeSegments as Mock).mockResolvedValue(merged)
    root.fireClick({ act: 'merge', segId: 'set-1:1' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.mergeSegments).toHaveBeenCalledWith('set-1:0', 'set-1:1')
    expect(htmlOf(root)).not.toContain('panel-undo')
    expect(htmlOf(root)).not.toContain('undo-toast')
  })

  it('删除动作先站内确认，未确认不落库', async () => {
    const { root } = await mount()
    root.fireClick({ act: 'delete', segId: 'set-1:1' })
    expect(htmlOf(root)).toContain('class="dirty-bar delete-bar" role="alert"')
    expect(htmlOf(root)).toContain('删除第 2 句？该句的听写记录会一并删除。')
    expect(htmlOf(root)).toContain('data-act="delete-confirm"')
    expect(htmlOf(root)).toContain('data-act="delete-cancel"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()
  })

  it('删除确认渲染后焦点落到取消，覆盖旧删除按钮的渲染快照焦点', async () => {
    const { root } = await mount()
    const HTMLElementStub = globalThis.HTMLElement as unknown as new () => any
    const activeDelete = new HTMLElementStub()
    activeDelete.dataset = { act: 'delete', segId: 'set-1:1' }
    const restoredDelete = { focus: vi.fn(() => { (document as unknown as { activeElement: unknown }).activeElement = restoredDelete }) }
    const cancel = { focus: vi.fn(() => { (document as unknown as { activeElement: unknown }).activeElement = cancel }) }
    const originalQuery = root.querySelector.bind(root)
    ;(root as unknown as { querySelector: (selector: string) => unknown }).querySelector = (selector: string) =>
      selector === '[data-act="delete-cancel"]' ? cancel : originalQuery(selector)
    ;(root as unknown as { querySelectorAll: (selector: string) => unknown[] }).querySelectorAll = (selector: string) =>
      selector === '[data-act="delete"]' ? [restoredDelete] : []
    ;(document as unknown as { activeElement: unknown }).activeElement = activeDelete

    root.fireClick({ act: 'delete', segId: 'set-1:1' })

    expect(restoredDelete.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(cancel.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect((document as unknown as { activeElement: unknown }).activeElement).toBe(cancel)
    expect(htmlOf(root)).toContain('class="dirty-bar delete-bar" role="alert"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()
  })

  it('删除确认可取消 / Esc 关闭，未落库且编辑面板状态不变', async () => {
    const { root } = await mount()
    root.fireClick({ act: 'delete', segId: 'set-1:1' })
    root.fireClick({ act: 'delete-cancel' })
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(htmlOf(root)).toContain('data-ref="text-in"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()

    root.fireClick({ act: 'delete', segId: 'set-1:1' })
    root.onkeydown?.({ key: 'Escape', preventDefault: vi.fn() })
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0" data-current="true"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()
  })

  it('删除确认后行消失，选中移到同序号后一行', async () => {
    const { root, course } = await mount()
    ;(repoMocks.deleteSegment as Mock).mockImplementation(async () => {
      course.segments = course.segments.filter((row) => row.id !== 'set-1:0')
      course.segments.forEach((row, index) => {
        row.index = index
      })
      if (course.set) course.set.sentenceCount = 2
    })
    root.fireClick({ act: 'delete', segId: 'set-1:0' })
    root.fireClick({ act: 'delete-confirm' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.deleteSegment).toHaveBeenCalledWith('set-1:0')
    expect(course.segments.some((row) => row.id === 'set-1:0')).toBe(false)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
  })

  it('dirty 时点删除先走未保存确认条，不进入删除确认', async () => {
    const { root } = await mount()
    root.oninput?.({ target: textTarget('Unsaved before delete.') })
    root.fireClick({ act: 'delete', segId: 'set-1:0' })
    expect(htmlOf(root)).toContain('class="dirty-bar" role="alert"')
    expect(htmlOf(root)).toContain('data-act="leave-save"')
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()
  })

  it('确认条期间再 dirty 时删除确认先走保存条，保存后继续删除', async () => {
    const { root, course } = await mount()
    ;(repoMocks.updateSegment as Mock).mockImplementation(async (id: string, patch: any) => {
      Object.assign(course.segments[0], savedRow(id, patch))
      return savedRow(id, patch)
    })
    ;(repoMocks.deleteSegment as Mock).mockImplementation(async () => {
      course.segments = course.segments.filter((row) => row.id !== 'set-1:0')
      course.segments.forEach((row, index) => {
        row.index = index
      })
      if (course.set) course.set.sentenceCount = 2
    })
    root.fireClick({ act: 'delete', segId: 'set-1:0' })
    root.oninput?.({ target: timeTarget('start', '0:01.7') })
    root.fireClick({ act: 'delete-confirm' })
    expect(htmlOf(root)).toContain('data-act="leave-save"')
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
    expect(repoMocks.updateSegment).not.toHaveBeenCalled()
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()

    root.fireClick({ act: 'leave-save' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.updateSegment).toHaveBeenCalledWith('set-1:0', {
      startMs: 1700,
      endMs: 4000,
    })
    expect(repoMocks.deleteSegment).toHaveBeenCalledWith('set-1:0')
    expect(course.segments.some((row) => row.id === 'set-1:0')).toBe(false)
    expect(htmlOf(root)).toContain('data-seg-id="set-1:1" data-current="true"')
    expect(htmlOf(root)).not.toContain('data-ref="text-in"')
    expect(htmlOf(root)).not.toContain('class="dirty-bar delete-bar"')
  })

  it('课程只剩一句时删除按钮禁用', async () => {
    const { root } = await mount(undefined, false, [seg(0, 'Only sentence.')])
    expect(htmlOf(root)).toContain('data-seg-id="set-1:0"')
    expect(htmlOf(root)).toContain('title="至少保留一句"')
    expect(htmlOf(root)).not.toContain('data-act="delete"')
    expect(repoMocks.deleteSegment).not.toHaveBeenCalled()
  })

  it('无画面停靠区交给 data-media / CSS 塌缩，不再 toggle .audio', async () => {
    const { root } = await mount(stubRoot(), false, undefined, 'audio')
    expect(zoneMocks.mountVideoZone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mediaKind: 'audio' }),
    )
    const dock = (root as unknown as { dock: { classList: { toggle: Mock } } }).dock
    expect(dock.classList.toggle).not.toHaveBeenCalled()
    expect(root.innerHTML).not.toContain('class="audio')
    expect(root.innerHTML).toContain('data-ref="video-dock"')
    expect(root.innerHTML).toContain('aria-label="课程播放区"')
  })

  it('路由 / 页面离开回调注册，旧屏重入不复用旧状态', async () => {
    const first = await mount()
    first.root.oninput?.({ target: textTarget('First screen draft.') })
    expect(window.addEventListener).toHaveBeenCalledWith('pagehide', expect.any(Function), expect.anything())
    expect(routerMocks.setLeaveGuard).toHaveBeenCalledWith(expect.any(Function))

    const second = await mount(stubRoot(), false)
    expect(htmlOf(second.root)).not.toContain('First screen draft.')
    expect(htmlOf(second.root)).not.toContain('data-ref="text-in"')
  })

  it('路由离开守卫停试听并销毁视频区', async () => {
    await mount()
    const guard = (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as (() => boolean) | undefined
    const zone = (zoneMocks.mountVideoZone as Mock).mock.results.at(-1)!.value as { destroy: Mock }
    expect(guard?.()).toBe(true)
    expect(auditionInstances.at(-1)!.stop).toHaveBeenCalled()
    expect(zone.destroy).toHaveBeenCalled()
    expect(routerMocks.setLeaveGuard).toHaveBeenLastCalledWith(null)
  })

  it('视频控制写设置失败显示错误', async () => {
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
})
