import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { DEFAULT_SETTINGS } from '../storage/settings'
import type { Course, SettingsRecord } from '../storage/repo'
import type { SentenceJudge } from '../core/types'
import { dictationView } from './dictation'
import * as slotModule from '../components/slot-input'
import { mountVideoZone } from '../components/video-zone'
import * as playerModule from '../media/player'

vi.mock('../components/slot-input', () => {
  const instances: Array<Record<string, unknown>> = []
  class SlotInput {
    session = {
      state: {
        phase: 'typing',
        cur: 0,
        typing: '',
        judges: 0,
        lastJudge: null,
      },
      nextOutcome: vi.fn(() => 'first-pass'),
      hasContent: vi.fn(() => true),
    }
    load = vi.fn()
    setRules = vi.fn()
    setAutoJudge = vi.fn()
    undo = vi.fn()
    focus = vi.fn()
    destroy = vi.fn()
    constructor(
      public host: unknown,
      public rules: unknown,
      public cb: Record<string, unknown> = {},
      public options: Record<string, unknown> = {},
    ) {
      instances.push(this as unknown as Record<string, unknown>)
    }
  }
  return { SlotInput, __instances: instances }
})
vi.mock('../components/video-zone', () => {
  const calls: Array<Record<string, unknown>> = []
  return {
    mountVideoZone: vi.fn((host: unknown, options: Record<string, unknown>) => {
      calls.push({ host, options })
      return {
        video: { paused: true, controls: false },
        sync: vi.fn(),
        applyMask: vi.fn(),
        destroy: vi.fn(),
      }
    }),
  }
})
vi.mock('../components/mask-dialog', () => ({ openMaskDialog: vi.fn() }))
vi.mock('../media/player', () => {
  const instances: Array<Record<string, unknown>> = []
  class SegmentPlayer {
    playing = false
    on = vi.fn(() => () => {})
    load = vi.fn()
    setLoop = vi.fn()
    setRate = vi.fn()
    pause = vi.fn()
    play = vi.fn()
    replay = vi.fn()
    destroy = vi.fn()
    constructor() {
      instances.push(this as unknown as Record<string, unknown>)
    }
  }
  return { SegmentPlayer, __instances: instances }
})
vi.mock('../storage/repo', () => ({
  getSettings: vi.fn(),
  getCourse: vi.fn(),
  nextSegment: vi.fn(),
  saveAttempt: vi.fn(),
  setMediaMaskRect: vi.fn(),
  setSetting: vi.fn(),
}))

const settings = (over: Partial<SettingsRecord> = {}): SettingsRecord => ({ ...DEFAULT_SETTINGS, ...over })

const mountedRoots: Array<{ refs: Map<string, ReturnType<typeof refEl>> }> = []

function seg(index: number, outcome: 'first-pass' | 'rewritten-pass' | 'failed' | null = null) {
  return {
    id: `set-1:${index}`,
    setId: 'set-1',
    mediaId: 'm1',
    index,
    startMs: index * 4_000,
    endMs: index * 4_000 + 4_000,
    text: index === 0 ? 'one two three' : 'four five',
    textSource: 'asr' as const,
    boundaryAdjusted: false,
    outcome,
    lastActiveAt: 0,
  }
}

function course(segments = [seg(0), seg(1)]): Course {
  return {
    media: {
      id: 'm1',
      fileName: 'unit4-modal.mp4',
      kind: 'video',
      mime: 'video/mp4',
      durationMs: 30_000,
      sizeBytes: 100,
      blob: new Blob(),
      createdAt: 0,
    },
    set: {
      id: 'set-1',
      mediaId: 'm1',
      format: 'dictbee.sentences',
      version: 2,
      generator: { tool: 'cli', toolVersion: '1', engine: 'x', model: 'small', language: 'en', device: 'cpu', computeType: 'int8' },
      options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
      sentenceCount: segments.length,
      confirmed: true,
      createdAt: 0,
      lastActiveAt: 0,
    },
    segments,
  }
}

type Listener = (ev: unknown) => void

function refEl(_name: string, over: Record<string, unknown> = {}) {
  return {
    dataset: {},
    attrs: new Map<string, string>(),
    style: {} as Record<string, string>,
    hidden: true,
    textContent: '',
    innerHTML: '',
    setAttribute: vi.fn(),
    classList: { toggle: vi.fn() },
    ...over,
  }
}

function stubRoot() {
  const refs = new Map<string, ReturnType<typeof refEl>>()
  for (const name of [
    'prog', 'bar-done', 'seg-no', 'seg-total', 'rh-center', 'first-pass', 'badge',
    'result-banner', 'result-text', 'undo-link', 'submit-error', 'submit-error-text',
    'media-error', 'media-error-text',
  ]) refs.set(name, refEl(name))
  const dictPage = { setAttribute: vi.fn() }
  const root = {
    isConnected: true,
    innerHTML: '',
    refs,
    dictPage,
    slotsHost: { appendChild: vi.fn() },
    videoHost: { appendChild: vi.fn() },
    clickHandlers: [] as Listener[],
    pointerHandlers: [] as Listener[],
    querySelector(selector: string): unknown {
      const match = /\[data-ref="([^"]+)"\]/.exec(selector)
      if (match) return refs.get(match[1]) ?? null
      if (selector === '.dict-page') return dictPage
      if (selector === '[data-ref="slots-host"]') return root.slotsHost
      if (selector === '[data-ref="video-zone"]') return root.videoHost
      return null
    },
    addEventListener(type: string, handler: Listener): void {
      if (type === 'click') root.clickHandlers.push(handler)
      if (type === 'pointerdown') root.pointerHandlers.push(handler)
    },
    fireClick(dataset: Record<string, string>): void {
      const target = { closest: (sel: string) => (sel === '[data-act]' ? { dataset } : null) }
      for (const handler of root.clickHandlers) handler({ target, preventDefault: () => {} })
    },
  } as unknown as HTMLElement & { refs: typeof refs; dictPage: typeof dictPage; slotsHost: { appendChild: (v: unknown) => void }; videoHost: { appendChild: (v: unknown) => void }; clickHandlers: Listener[]; pointerHandlers: Listener[]; fireClick: (dataset: Record<string, string>) => void }
  mountedRoots.push(root as unknown as { refs: typeof refs })
  return root
}

async function mount(root = stubRoot(), next: Course['segments'][number] | null = seg(1)) {
  const courseRow = course()
  ;(await import('../storage/repo')).getSettings as Mock
  const repo = await import('../storage/repo')
  ;(repo.getSettings as Mock).mockResolvedValue(settings())
  ;(repo.getCourse as Mock).mockResolvedValue(courseRow)
  ;(repo.nextSegment as Mock).mockResolvedValue(next)
  ;(repo.saveAttempt as Mock).mockResolvedValue({ id: 'attempt', segmentId: seg(0).id, seq: 1 })
  dictationView(root, { setId: 'set-1', segId: seg(0).id })
  await vi.advanceTimersByTimeAsync(0)
  const input = (slotModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances.at(-1)! as unknown as {
    cb: { onChange?: () => void; onJudge?: (judge: SentenceJudge) => void; onNext?: () => void }
    session: { state: { phase: 'typing' | 'checking'; lastJudge: SentenceJudge | null }; nextOutcome: Mock }
    load: Mock
    setRules: Mock
    setAutoJudge: Mock
    undo: Mock
    destroy: Mock
  }
  const zoneOptions = (mountVideoZone as Mock).mock.calls.at(-1)?.[1] as {
    onControl?: (control: string, value: number | string | null) => void
    onMaskEdit?: () => void
    onError?: (message: string) => void
  }
  return { root, course: courseRow, input, zoneOptions, repo }
}

const judge = (over: Partial<SentenceJudge> = {}): SentenceJudge => ({
  wordAttempts: [{ slotIndex: 0, input: 'one', final: 'correct' }] as SentenceJudge['wordAttempts'],
  correctCount: 1,
  wrongCount: 0,
  missedCount: 0,
  extraCount: 0,
  passed: true,
  ...over,
})

function simulateJudge(
  input: {
    session: { state: { phase: 'typing' | 'checking'; lastJudge: SentenceJudge | null } }
    cb: { onJudge?: (judge: SentenceJudge) => void }
  },
  value: SentenceJudge,
): void {
  input.session.state.phase = 'checking'
  input.session.state.lastJudge = value
  input.cb.onJudge?.(value)
}

describe('听写编排（判分不落库 / 撤销 / 下一句落库）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.stubGlobal('addEventListener', vi.fn())
    vi.stubGlobal('location', { hash: '' })
    vi.stubGlobal('document', {
      addEventListener: vi.fn(),
      getElementById: (id: string) => (id === 'bar-lead' || id === 'bar-slot'
        ? { innerHTML: '', addEventListener: vi.fn(), removeEventListener: vi.fn() }
        : null),
    } as unknown as Document)
    vi.stubGlobal('window', { addEventListener: vi.fn(), setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('onJudge 只展示横幅，不调用 saveAttempt', async () => {
    const { input, repo } = await mount()
    simulateJudge(input, judge())
    expect(input.session.state.phase).toBe('checking')
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    const banner = rootRefs().get('result-banner')!
    expect(banner.hidden).toBe(false)
  })

  it('5 秒撤销入口自动隐藏；撤销恢复打字态并隐藏横幅', async () => {
    const { input } = await mount()
    simulateJudge(input, judge())
    const refs = rootRefs()
    expect(refs.get('undo-link')!.hidden).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(refs.get('undo-link')!.hidden).toBe(true)

    const { zoneOptions } = await mount()
    zoneOptions.onMaskEdit?.()
    const current = (slotModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances.at(-1)! as unknown as {
      cb: { onJudge?: (j: SentenceJudge) => void; onChange?: () => void }
      undo: (mode: 'restore' | 'first-unresolved') => void
    }
    simulateJudge(current as unknown as Parameters<typeof simulateJudge>[0], judge())
    ;(current as unknown as { session: { state: { phase: string } } }).session.state.phase = 'typing'
    current.cb.onChange?.()
    current.undo('restore')
    expect(rootRefs().get('result-banner')!.hidden).toBe(true)
  })

  it('检查态回车调用 saveAttempt({... nextOutcome}) 一次，然后加载下一句', async () => {
    const { input, repo } = await mount()
    simulateJudge(input, judge())
    input.session.nextOutcome.mockReturnValueOnce('rewritten-pass')
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(repo.saveAttempt).toHaveBeenCalledWith(expect.objectContaining({
      segmentId: 'set-1:0',
      outcome: 'rewritten-pass',
      wordAttempts: judge().wordAttempts,
      extraCount: 0,
    }))
    expect(input.load).toHaveBeenLastCalledWith('four five')
  })

  it('outcome 三档口径由 session.nextOutcome 决定', async () => {
    for (const outcome of ['first-pass', 'rewritten-pass', 'failed'] as const) {
      const { input, repo } = await mount()
      simulateJudge(input, judge())
      input.session.nextOutcome.mockReturnValueOnce(outcome)
      input.cb.onNext?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(repo.saveAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ outcome }))
    }
  })

  it('保存失败显示错误条 + 重试；重试成功后清错并继续', async () => {
    const { input, repo, root } = await mount()
    simulateJudge(input, judge())
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB busy'))
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    const refs = rootRefs()
    expect(refs.get('submit-error')!.hidden).toBe(false)
    expect(refs.get('submit-error-text')!.textContent).toContain('IDB busy')
    ;(repo.saveAttempt as Mock).mockResolvedValueOnce({ id: 'ok', seq: 1 })
    root.fireClick({ act: 'retry-submit' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(2)
    expect(refs.get('submit-error')!.hidden).toBe(true)
  })

  it('进度 n/N 与 badge 更新；一次过数来自 segments', async () => {
    const { zoneOptions } = await mount()
    zoneOptions.onMaskEdit?.()
    const refs = rootRefs()
    expect(refs.get('bar-done')!.textContent).toBe('0')
    expect(refs.get('seg-total')!.textContent).toBe('2')
    expect(refs.get('seg-no')!.textContent).toBe('1')
    expect(refs.get('first-pass')!.textContent).toBe('0')
    expect(refs.get('badge')!.hidden).toBe(true)
  })

  it('SETTINGS_EVENT 只同步当前播放/autoJudge；规则在下一句 load 前调用', async () => {
    const { input, repo } = await mount()
    const handler = (window.addEventListener as Mock).mock.calls.find(([event]) => event === 'dictbee:settings')?.[1] as (ev: unknown) => void
    handler({ detail: settings({ autoJudge: false, loopTimes: 5 }) })
    expect(input.setAutoJudge).toHaveBeenCalledWith(false)
    simulateJudge(input, judge())
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    const setOrder = input.setRules.mock.invocationCallOrder[0]
    const loadOrder = input.load.mock.invocationCallOrder.at(-1)!
    expect(setOrder).toBeLessThan(loadOrder)
    expect(repo.setSetting).not.toHaveBeenCalled()
  })

  it('控制条 loop / gap / rate 写 settings 并同步状态行', async () => {
    const { zoneOptions, repo } = await mount()
    zoneOptions.onControl?.('loop', 5)
    zoneOptions.onControl?.('gap', 1500)
    zoneOptions.onControl?.('rate', 1.25)
    expect(repo.setSetting).toHaveBeenNthCalledWith(1, 'loopTimes', 5)
    expect(repo.setSetting).toHaveBeenNthCalledWith(2, 'loopGapMs', 1500)
    expect(repo.setSetting).toHaveBeenNthCalledWith(3, 'rate', 1.25)
  })

  it('路由离开 abort / cleanup 销毁 input、videoZone、player', async () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    const { input } = await mount()
    const hashHandler = addEventListener.mock.calls.at(-1)?.[1] as () => void
    hashHandler()
    expect(input.destroy).toHaveBeenCalled()
    expect((playerModule as unknown as { __instances: Array<{ destroy: Mock }> }).__instances.at(-1)!.destroy).toHaveBeenCalled()
  })

  it('路由离开强制关闭仍打开的遮挡弹窗', async () => {
    const close = vi.fn()
    const mask = await import('../components/mask-dialog')
    ;(mask.openMaskDialog as Mock).mockImplementationOnce(() => Object.assign(Promise.resolve('cancelled'), { close }))
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    const { zoneOptions } = await mount()
    zoneOptions.onMaskEdit?.()
    const hashHandler = addEventListener.mock.calls.at(-1)?.[1] as () => void
    hashHandler()
    expect(close).toHaveBeenCalledWith('destroy')
  })

  it('遮挡弹窗注入播放器暂停/恢复/状态，不再依赖裸 video 控制', async () => {
    const close = vi.fn()
    const mask = await import('../components/mask-dialog')
    let captured: Record<string, unknown> | undefined
    ;(mask.openMaskDialog as Mock).mockImplementationOnce((options: Record<string, unknown>) => {
      captured = options
      return Object.assign(Promise.resolve('cancelled'), { close })
    })
    const { course } = await mount()
    course.media.maskRect = { x: 0, y: 0, w: 0.2, h: 0.2 }
    ;(mountVideoZone as Mock).mock.calls.at(-1)?.[1].onMaskEdit?.()
    expect(captured?.pause).toBeTypeOf('function')
    expect(captured?.resume).toBeTypeOf('function')
    expect(captured?.isPlaying).toBeTypeOf('function')
    expect(captured?.onError).toBeTypeOf('function')
  })

  it('播放器 error 显示可关闭的媒体错误行', async () => {
    const { zoneOptions } = await mount()
    zoneOptions.onError?.('视频格式不受支持，请重新导入可用素材。')
    const refs = rootRefs()
    expect(refs.get('media-error')!.hidden).toBe(false)
    expect(refs.get('media-error-text')!.textContent).toContain('视频格式不受支持')
    // 关闭按钮走 root data-act 委托；这里直接验证回调文案后，由 view 测试钉模板语义。
  })

  it('strictNorm=true 时状态行词数与槽数同源', async () => {
    const root = stubRoot()
    const courseRow = course()
    courseRow.segments[0].text = 'one , two'
    const repo = await import('../storage/repo')
    ;(repo.getSettings as Mock).mockResolvedValue(settings({ strictNorm: true }))
    ;(repo.getCourse as Mock).mockResolvedValue(courseRow)
    ;(repo.nextSegment as Mock).mockResolvedValue(courseRow.segments[1])
    dictationView(root, { setId: 'set-1', segId: courseRow.segments[0].id })
    await vi.advanceTimersByTimeAsync(0)
    expect(rootRefs().get('rh-center')!.textContent).toContain('词数 3')
    expect(root.innerHTML).toContain('3 词')
  })
})

describe('听写设置载入与下一句播放', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.stubGlobal('addEventListener', vi.fn())
    vi.stubGlobal('location', { hash: '' })
    vi.stubGlobal('document', {
      addEventListener: vi.fn(),
      getElementById: (id: string) => (id === 'bar-lead' || id === 'bar-slot'
        ? { innerHTML: '', addEventListener: vi.fn(), removeEventListener: vi.fn() }
        : null),
    } as unknown as Document)
    vi.stubGlobal('window', { addEventListener: vi.fn(), setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loadSeg 应用 setRules、load、loop/rate 并播放', async () => {
    const { input, course } = await mount()
    const player = (playerModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances.at(-1)! as unknown as {
      load: Mock
      setLoop: Mock
      setRate: Mock
      play: Mock
    }
    expect(input.setRules).toHaveBeenCalledWith(DEFAULT_SETTINGS.normRules, false)
    expect(input.load).toHaveBeenLastCalledWith(course.segments[0].text)
    expect(player.load).toHaveBeenLastCalledWith(course.media.blob, 0, 4_000)
    expect(player.setLoop).toHaveBeenLastCalledWith({ times: 3, gapMs: 600 })
    expect(player.setRate).toHaveBeenLastCalledWith(1)
    expect(player.play).toHaveBeenCalled()
  })

  it('课程不存在渲染 emptyHtml', async () => {
    const repo = await import('../storage/repo')
    const before = (slotModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances.length
    ;(repo.getSettings as Mock).mockResolvedValue(settings())
    ;(repo.getCourse as Mock).mockResolvedValue(null)
    const root = stubRoot()
    dictationView(root, { setId: 'missing' })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('课程不存在或还没建好')
    expect((slotModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances).toHaveLength(before)
  })
})

describe('听写屏动作细节', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.stubGlobal('addEventListener', vi.fn())
    vi.stubGlobal('location', { hash: '' })
    vi.stubGlobal('document', {
      addEventListener: vi.fn(),
      getElementById: (id: string) => (id === 'bar-lead' || id === 'bar-slot'
        ? { innerHTML: '', addEventListener: vi.fn(), removeEventListener: vi.fn() }
        : null),
    } as unknown as Document)
    vi.stubGlobal('window', { addEventListener: vi.fn(), setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('撤销判定按钮调用 input.undo 并回 typing、隐藏横幅', async () => {
    const { input, root } = await mount()
    simulateJudge(input, judge({ passed: false }))
    root.fireClick({ act: 'undo-judge' })
    expect(input.undo).toHaveBeenCalledWith('restore')
    expect(rootRefs().get('result-banner')!.hidden).toBe(true)
    expect(rootRefs().get('result-text')!.classList.toggle).toHaveBeenCalledWith('bad', true)
  })

  it('非 checking 态回车不落库；retry / dismiss 只操作错误条', async () => {
    const { input, repo, root } = await mount()
    input.session.state.phase = 'typing'
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    root.fireClick({ act: 'dismiss-submit-err' })
    expect(rootRefs().get('submit-error')!.hidden).toBe(true)
  })

  it('SETTINGS_EVENT malformed detail 不炸屏', async () => {
    const { input } = await mount()
    const handler = (window.addEventListener as Mock).mock.calls.find(([event]) => event === 'dictbee:settings')?.[1] as (ev: unknown) => void
    expect(() => handler({ detail: null })).not.toThrow()
    expect(input.setAutoJudge).not.toHaveBeenCalled()
  })

  it('进度条按已判分句比例更新，badge 未确认才显示', async () => {
    const { course } = await mount()
    course.segments[0].outcome = 'first-pass'
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    const root = stubRoot()
    ;(await import('../storage/repo')).getSettings as Mock
    const repo = await import('../storage/repo')
    ;(repo.getSettings as Mock).mockResolvedValue(settings())
    ;(repo.getCourse as Mock).mockResolvedValue(course)
    ;(repo.nextSegment as Mock).mockResolvedValue(course.segments[1])
    dictationView(root, { setId: 'set-1', segId: course.segments[1].id })
    await vi.advanceTimersByTimeAsync(0)
    const refs = rootRefs()
    expect(refs.get('bar-done')!.textContent).toBe('1')
    expect(refs.get('prog')!.style.width).toBe('50%')
    expect(refs.get('badge')!.hidden).toBe(true)
  })

  it('loadSeg 先 setRules 再 load；重入 cleanup 销毁 videoZone', async () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    const { input } = await mount()
    expect(input.setRules.mock.invocationCallOrder[0]).toBeLessThan(input.load.mock.invocationCallOrder.at(-1)!)
    const hashHandler = addEventListener.mock.calls.at(-1)?.[1] as () => void
    hashHandler()
    expect(input.destroy).toHaveBeenCalled()
  })
})

function rootRefs() {
  return mountedRoots.at(-1)!.refs
}
