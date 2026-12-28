import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { DEFAULT_SETTINGS } from '../storage/settings'
import type { Course, SettingsRecord } from '../storage/repo'
import type { SentenceJudge } from '../core/types'
import { dictationView } from './dictation'
import * as slotModule from '../components/slot-input'
import { mountVideoZone } from '../components/video-zone'
import * as playerModule from '../media/player'

const { appBarMocks, maskDialogMocks, repoMocks, routerMocks } = vi.hoisted(() => ({
  appBarMocks: { backHtml: vi.fn(() => 'back'), setBarActHandler: vi.fn(), setBarContent: vi.fn(), setBarLead: vi.fn() },
  maskDialogMocks: { openMaskDialog: vi.fn() },
  repoMocks: {
    clearCursor: vi.fn(async () => undefined),
    getCourse: vi.fn(),
    getSettings: vi.fn(),
    saveAttempt: vi.fn(),
    setCursor: vi.fn(async () => undefined),
    setMediaMaskRect: vi.fn(),
    setSetting: vi.fn(),
  },
  routerMocks: {
    cancelPendingNavigation: vi.fn(),
    proceedPendingNavigation: vi.fn(),
    setLeaveGuard: vi.fn(),
  },
}))

vi.mock('./app-bar', () => appBarMocks)
vi.mock('../router', () => routerMocks)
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
vi.mock('../components/video-zone', () => ({
  mountVideoZone: vi.fn(() => ({
    video: { paused: true, play: vi.fn(), controls: false },
    sync: vi.fn(),
    applyMask: vi.fn(),
    destroy: vi.fn(),
  })),
}))
vi.mock('../components/mask-dialog', () => maskDialogMocks)
vi.mock('../media/player', () => {
  const instances: Array<Record<string, unknown>> = []
  class SegmentPlayer {
    playing = false
    positionMs = vi.fn(() => 1234)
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
vi.mock('../storage/repo', () => repoMocks)

const settings = (over: Partial<SettingsRecord> = {}): SettingsRecord => ({ ...DEFAULT_SETTINGS, ...over })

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

function course(segments = [seg(0), seg(1)], cursor?: { segId: string; scopeKey: string }): Course {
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
      cursor,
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
    'prog', 'bar-done', 'seg-no', 'seg-total', 'rh-center', 'badge', 'scope-chip',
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
      const target = { closest: (selector: string) => (selector === '[data-act]' ? { dataset } : null) }
      for (const handler of root.clickHandlers) handler({ target, preventDefault: vi.fn() })
    },
  } as unknown as HTMLElement & {
    refs: typeof refs
    dictPage: typeof dictPage
    slotsHost: { appendChild: (v: unknown) => void }
    videoHost: { appendChild: (v: unknown) => void }
    clickHandlers: Listener[]
    pointerHandlers: Listener[]
    fireClick: (dataset: Record<string, string>) => void
  }
  return root
}

async function mount(
  params: Record<string, string> = { setId: 'set-1' },
  courseRow = course(),
) {
  const repo = await import('../storage/repo')
  ;(repo.getSettings as Mock).mockResolvedValue(settings())
  ;(repo.getCourse as Mock).mockResolvedValue(courseRow)
  ;(repo.saveAttempt as Mock).mockResolvedValue({ id: 'attempt', segmentId: seg(0).id, seq: 1 })
  const root = stubRoot()
  dictationView(root, params)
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
    onCollapse?: () => void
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

function simulateJudge(input: Parameters<typeof mount> extends never ? never : any, value: SentenceJudge): void {
  input.session.state.phase = 'checking'
  input.session.state.lastJudge = value
  input.cb.onJudge?.(value)
}

type DictationGuard = (() => boolean) & { onCancel?: () => void }

function lastGuard(): DictationGuard | undefined {
  return (routerMocks.setLeaveGuard as Mock).mock.calls.at(-1)?.[0] as DictationGuard | undefined
}

function lastHashHandler(): (() => void) | undefined {
  return (addEventListener as unknown as Mock).mock.calls.at(-1)?.[1] as (() => void) | undefined
}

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

describe('听写编排 · 范围与游标（DIC-016/023/024）', () => {
  it('默认 remaining 从首个未听写句开始；下一句按计划句序推进并每句写游标', async () => {
    const { input, repo, course: mountedCourse } = await mount({ setId: 'set-1' }, course([seg(0), seg(1)]))
    expect(input.load).toHaveBeenLastCalledWith(mountedCourse.segments[0].text)
    expect(repo.setCursor).toHaveBeenCalledTimes(1)
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:0', 'remaining')
    simulateJudge(input, judge())
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledWith(expect.objectContaining({ segmentId: 'set-1:0', outcome: 'first-pass' }))
    expect(input.load).toHaveBeenLastCalledWith('four five')
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:1', 'remaining')
    expect(repo.clearCursor).not.toHaveBeenCalled()
  })

  it('?scope=failed 只计划没听对句并从首个 failed 开始；范围 chip 正确', async () => {
    const { root, input, repo } = await mount({ setId: 'set-1', scope: 'failed' }, course([seg(0, 'first-pass'), seg(1, 'failed'), seg(2, 'failed')]))
    expect(input.load).toHaveBeenLastCalledWith('four five')
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:1', 'failed')
    expect(root.refs.get('scope-chip')!.textContent).toBe('只听写没听对的 · 1/2')
  })

  it('?ids= 只听写选中并按句序推进；范围 chip 正确', async () => {
    const { input, repo, root } = await mount(
      { setId: 'set-1', scope: 'ids', ids: 'set-1:1,set-1:0' },
      course([seg(0, 'first-pass'), seg(1, 'rewritten-pass')]),
    )
    expect(input.load).toHaveBeenLastCalledWith('one two three')
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:0', 'ids:set-1:0,set-1:1')
    expect(root.refs.get('scope-chip')!.textContent).toBe('听写选中 · 1/2')
  })

  it('scope=all 从第一句开始并显示重新听写 chip', async () => {
    const { input, repo, root } = await mount({ setId: 'set-1', scope: 'all' }, course([seg(0, 'failed'), seg(1, 'failed')]))
    expect(input.load).toHaveBeenLastCalledWith('one two three')
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:0', 'all')
    expect(root.refs.get('scope-chip')!.textContent).toBe('重新听写 · 1/2')
  })

  it('深链 :segId 在范围内定位优先于游标', async () => {
    const { input } = await mount(
      { setId: 'set-1', segId: 'set-1:1' },
      course([seg(0), seg(1)], { segId: 'set-1:0', scopeKey: 'remaining' }),
    )
    expect(input.load).toHaveBeenLastCalledWith('four five')
  })

  it('游标 scopeKey 匹配优先于首句；不匹配忽略', async () => {
    const matched = await mount({ setId: 'set-1' }, course([seg(0), seg(1)], { segId: 'set-1:1', scopeKey: 'remaining' }))
    expect(matched.input.load).toHaveBeenLastCalledWith('four five')
    const unmatched = await mount({ setId: 'set-1' }, course([seg(0), seg(1)], { segId: 'set-1:1', scopeKey: 'all' }))
    expect(unmatched.input.load).toHaveBeenLastCalledWith('one two three')
  })

  it('走完计划先清游标再跳复盘；保存失败显示新文案并保留重试', async () => {
    const { input, repo } = await mount({ setId: 'set-1', scope: 'all' }, course([seg(0, 'first-pass')]))
    simulateJudge(input, judge())
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.clearCursor).toHaveBeenCalledWith('set-1')
    expect(location.hash).toBe('#/review/set-1')

    const failed = await mount({ setId: 'set-1', scope: 'all' }, course([seg(0, 'first-pass')]))
    simulateJudge(failed.input, judge())
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB busy'))
    failed.input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(failed.root.refs.get('submit-error')!.hidden).toBe(false)
    expect(failed.root.refs.get('submit-error-text')!.textContent).toContain('本句听写记录保存失败')
    expect(failed.root.refs.get('submit-error-text')!.textContent).toContain('IDB busy')
  })

  it('remaining 深链到范围外已听写句不写游标；之后到范围内句照写', async () => {
    const courseRow = course([seg(0, 'first-pass'), seg(1)])
    const { input, repo } = await mount({ setId: 'set-1', segId: courseRow.segments[0].id }, courseRow)
    expect(repo.setCursor).not.toHaveBeenCalled()
    expect(input.load).toHaveBeenLastCalledWith('one two three')

    simulateJudge(input, judge())
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(repo.setCursor).toHaveBeenCalledTimes(1)
    expect(repo.setCursor).toHaveBeenLastCalledWith('set-1', 'set-1:1', 'remaining')
  })

  it('归一化后 0 词句不进入计划、不计入总数；深链被忽略', async () => {
    const zero = { ...seg(0), text: ' , . !' }
    const courseRow = course([zero, seg(1), seg(2)])
    const { root, input } = await mount({ setId: 'set-1', segId: zero.id }, courseRow)
    expect(input.load).toHaveBeenLastCalledWith('four five')
    expect(root.refs.get('seg-total')!.textContent).toBe('2')
    expect(root.refs.get('bar-done')!.textContent).toBe('0')
    expect(root.refs.get('scope-chip')!.hidden).toBe(true)
  })

  it('检查态离开守卫先落库恰一次再继续导航', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo } = await mount()
    simulateJudge(input, judge({ wrongCount: 1, passed: false }))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(repo.saveAttempt).toHaveBeenCalledWith(expect.objectContaining({
      segmentId: 'set-1:0',
      outcome: 'first-pass',
      extraCount: 0,
    }))
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
    expect(routerMocks.setLeaveGuard).toHaveBeenCalledWith(null)
  })

  it('检查态离开守卫保存成功先 cleanup 再继续导航', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input } = await mount()
    simulateJudge(input, judge())
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)

    const zone = (mountVideoZone as Mock).mock.results.at(-1)!.value as { destroy: Mock }
    const player = (playerModule as unknown as { __instances: Array<{ destroy: Mock }> }).__instances.at(-1)!
    expect(input.destroy).toHaveBeenCalled()
    expect(zone.destroy).toHaveBeenCalled()
    expect(player.destroy).toHaveBeenCalled()
    expect(appBarMocks.setBarActHandler).toHaveBeenLastCalledWith(null)
    expect((input.destroy as Mock).mock.invocationCallOrder.at(-1)!)
      .toBeLessThan((routerMocks.proceedPendingNavigation as Mock).mock.invocationCallOrder.at(-1)!)
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
    expect(guard?.()).toBe(true)
  })

  it('检查态守卫保存进行中重复导航不重复落库', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo } = await mount()
    simulateJudge(input, judge())
    let resolveSave: (() => void) | undefined
    ;(repo.saveAttempt as Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    expect(guard?.()).toBe(false)
    resolveSave?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
  })

  it('打字态离开守卫直接放行，不落库', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { repo } = await mount()
    expect(lastGuard()?.()).toBe(true)
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
  })

  it('末句保存后离开守卫不二次落库', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo } = await mount({ setId: 'set-1', scope: 'all' }, course([seg(0, 'first-pass')]))
    simulateJudge(input, judge())
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(location.hash).toBe('#/review/set-1')
    expect(lastGuard()?.()).toBe(true)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
  })

  it('检查态守卫保存失败留在本页并显示错误', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo, root } = await mount()
    simulateJudge(input, judge())
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB busy'))
    expect(lastGuard()?.()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(routerMocks.cancelPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(root.refs.get('submit-error')!.hidden).toBe(false)
    expect(root.refs.get('submit-error-text')!.textContent).toContain('IDB busy')
  })

  it('守卫保存期间取消导航：留在本页并推进下一句，不二次落库', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo, root, course: courseRow } = await mount()
    simulateJudge(input, judge())
    let resolveSave: (() => void) | undefined
    ;(repo.saveAttempt as Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    const destroyBefore = (input.destroy as Mock).mock.calls.length
    guard?.onCancel?.()
    location.hash = '#/dictation/set-1'
    lastHashHandler()?.()
    resolveSave?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect((input.destroy as Mock).mock.calls.length).toBe(destroyBefore)
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
    expect(input.load).toHaveBeenLastCalledWith(courseRow.segments[1].text)
    expect(root.refs.get('submit-error')!.hidden).toBe(true)
    input.session.state.phase = 'typing'
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
  })

  it('守卫保存期间再次导航：hashchange 不销毁，resolve 后 cleanup 且 proceed 恰一次', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo } = await mount()
    simulateJudge(input, judge())
    let resolveSave: (() => void) | undefined
    ;(repo.saveAttempt as Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    const destroyBefore = (input.destroy as Mock).mock.calls.length
    expect(guard?.()).toBe(false)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    location.hash = '#/home'
    lastHashHandler()?.()
    expect((input.destroy as Mock).mock.calls.length).toBe(destroyBefore)
    resolveSave?.()
    await vi.advanceTimersByTimeAsync(0)

    expect((input.destroy as Mock).mock.calls.length).toBe(destroyBefore + 1)
    expect((mountVideoZone as Mock).mock.results.at(-1)!.value.destroy).toHaveBeenCalled()
    expect((playerModule as unknown as { __instances: Array<{ destroy: Mock }> }).__instances.at(-1)!.destroy).toHaveBeenCalled()
    expect(routerMocks.proceedPendingNavigation).toHaveBeenCalledTimes(1)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
  })

  it('守卫保存失败且有 pending：取消导航留在本页', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo, root } = await mount()
    simulateJudge(input, judge())
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB busy'))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(routerMocks.cancelPendingNavigation).toHaveBeenCalledTimes(1)
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect((input.destroy as Mock).mock.calls.length).toBe(0)
    expect(root.refs.get('submit-error-text')!.textContent).toContain('IDB busy')
  })

  it('守卫保存失败但导航已取消：仅显示错误，不 cancel/proceed', async () => {
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input, repo, root } = await mount()
    simulateJudge(input, judge())
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB busy'))
    const guard = lastGuard()
    expect(guard?.()).toBe(false)
    guard?.onCancel?.()
    location.hash = '#/dictation/set-1'
    lastHashHandler()?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(routerMocks.cancelPendingNavigation).not.toHaveBeenCalled()
    expect(routerMocks.proceedPendingNavigation).not.toHaveBeenCalled()
    expect((input.destroy as Mock).mock.calls.length).toBe(0)
    expect(root.refs.get('submit-error-text')!.textContent).toContain('IDB busy')
  })

  it('0 词句存在时听写句号为可听写序号', async () => {
    const zero = { ...seg(0), text: ' , . !' }
    const courseRow = course([zero, seg(1), seg(2)])
    const { root } = await mount({ setId: 'set-1', segId: courseRow.segments[2].id }, courseRow)
    expect(root.refs.get('seg-no')!.textContent).toBe('2')
    expect(root.innerHTML).toContain('第 <span data-ref="seg-no">2</span> 句')
    expect(root.innerHTML).toContain('共 <span data-ref="seg-total">2</span> 句')
  })
})

describe('听写编排 · 检查 / 遮挡播放 / 设置', () => {
  it('onJudge 只展示横幅，不调用 saveAttempt；5 秒撤销入口隐藏', async () => {
    const { input, repo, root } = await mount()
    simulateJudge(input, judge({ passed: false }))
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    const refs = root.refs
    expect(refs.get('result-banner')!.hidden).toBe(false)
    expect(refs.get('result-text')!.innerHTML).toContain('没听对')
    expect(refs.get('undo-link')!.hidden).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(refs.get('undo-link')!.hidden).toBe(true)
    root.fireClick({ act: 'undo-judge' })
    expect(input.undo).toHaveBeenCalledWith('restore')
    expect(refs.get('result-banner')!.hidden).toBe(true)
  })

  it('遮挡弹窗播放控制分别绑定 video 元素、SegmentPlayer 和播放态（MSK-011）', async () => {
    const { zoneOptions } = await mount()
    zoneOptions.onMaskEdit?.()
    expect(maskDialogMocks.openMaskDialog).toHaveBeenCalledWith(expect.objectContaining({
      mediaId: 'm1',
      title: '设置遮挡区 · unit4-modal.mp4',
      seekToMs: expect.any(Function),
    }))
    const options = maskDialogMocks.openMaskDialog.mock.calls.at(-1)![0] as {
      playback: { play: () => unknown; pause: () => unknown; resume: () => unknown; isPlaying: () => boolean }
      seekToMs?: () => number
    }
    const video = (mountVideoZone as Mock).mock.results.at(-1)!.value.video
    video.paused = false
    expect(options.playback.play()).toBe(video.play.mock.results.at(-1)?.value)
    expect(options.playback.isPlaying()).toBe(true)
    const player = (playerModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances.at(-1)! as unknown as {
      play: Mock
      pause: Mock
    }
    expect(options.playback.resume()).toBe(player.play.mock.results.at(-1)?.value)
    expect(options.playback.pause()).toBe(player.pause.mock.results.at(-1)?.value)
    expect(options.seekToMs?.()).toBe(1234)
  })

  it('循环气口期打开遮挡弹窗，关闭后按播放意图恢复循环', async () => {
    const { zoneOptions } = await mount()
    const player = (playerModule as unknown as { __instances: Array<Record<string, unknown>> })
      .__instances.at(-1)! as unknown as { wantsPlay: boolean; play: Mock; pause: Mock }
    player.wantsPlay = true
    const video = (mountVideoZone as Mock).mock.results.at(-1)!.value.video
    video.paused = true

    maskDialogMocks.openMaskDialog.mockImplementationOnce((options: {
      playback: { pause(): void; resume(): void; isPlaying(): boolean }
    }) => {
      const wasPlaying = options.playback.isPlaying()
      const playCountBefore = player.play.mock.calls.length
      const pauseCountBefore = player.pause.mock.calls.length
      options.playback.pause()
      if (wasPlaying) options.playback.resume()
      expect(player.pause.mock.calls.length).toBe(pauseCountBefore + 1)
      expect(player.play.mock.calls.length).toBe(playCountBefore + 1)
      return Object.assign(Promise.resolve('cancelled'), { close: vi.fn() })
    })

    zoneOptions.onMaskEdit?.()
    const returned = maskDialogMocks.openMaskDialog.mock.results.at(-1)!.value
    expect(maskDialogMocks.openMaskDialog).toHaveBeenCalledTimes(1)
    expect(typeof (returned as { close?: unknown })?.close).toBe('function')
    await vi.advanceTimersByTimeAsync(0)
  })

  it('控制条 loop / gap / rate 写 settings 并同步状态行', async () => {
    const { input, repo } = await mount()
    const zoneOptions = (mountVideoZone as Mock).mock.calls.at(-1)?.[1] as {
      onControl?: (control: string, value: number | string | null) => void
    }
    zoneOptions.onControl?.('loop', 5)
    zoneOptions.onControl?.('gap', 1500)
    zoneOptions.onControl?.('rate', 1.25)
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.setSetting).toHaveBeenNthCalledWith(1, 'loopTimes', 5)
    expect(repo.setSetting).toHaveBeenNthCalledWith(2, 'loopGapMs', 1500)
    expect(repo.setSetting).toHaveBeenNthCalledWith(3, 'rate', 1.25)
    const handler = (window.addEventListener as Mock).mock.calls.find(([event]) => event === 'dictbee:settings')?.[1] as (ev: unknown) => void
    handler({ detail: settings({ autoJudge: false, loopTimes: 5, loopGapMs: 1500, rate: 1.25 }) })
    expect(input.setAutoJudge).toHaveBeenCalledWith(false)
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
    expect(root.innerHTML).toContain('课程库')
    expect(root.innerHTML).not.toContain('素材库')
    expect((slotModule as unknown as { __instances: Array<Record<string, unknown>> }).__instances).toHaveLength(before)
  })

  it('video-zone 折叠为 none 时收掉 media-error', async () => {
    const { root, zoneOptions } = await mount()
    const bar = root.refs.get('media-error')!
    const text = root.refs.get('media-error-text')!
    zoneOptions.onError?.('媒体加载失败（MediaError code=4）')
    expect(bar.hidden).toBe(false)
    expect(text.textContent).toBe('媒体加载失败（MediaError code=4）')

    zoneOptions.onCollapse?.()
    expect(bar.hidden).toBe(true)
  })
})

describe('听写编排 · 回归保护', () => {
  it('SETTINGS_EVENT 同步设置；malformed detail 不炸屏', async () => {
    const { input } = await mount()
    const handler = (window.addEventListener as Mock).mock.calls.find(([event]) => event === 'dictbee:settings')?.[1] as
      | ((ev: unknown) => void)
      | undefined
    handler?.({ detail: settings({ autoJudge: false, loopTimes: 5 }) })
    expect(input.setAutoJudge).toHaveBeenCalledWith(false)
    expect(() => handler?.({ detail: null })).not.toThrow()
    expect(input.setAutoJudge).toHaveBeenCalledTimes(1)
  })

  it('strictNorm=true 时状态行词数与模板槽数同源', async () => {
    const courseRow = course()
    courseRow.segments[0].text = 'one , two'
    ;(repoMocks.getSettings as Mock).mockResolvedValue(settings({ strictNorm: true }))
    ;(repoMocks.getCourse as Mock).mockResolvedValue(courseRow)
    const root = stubRoot()
    dictationView(root, { setId: 'set-1', segId: courseRow.segments[0].id })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.refs.get('rh-center')!.textContent).toContain('词数 3')
    expect(root.innerHTML).toContain('3 词')
  })

  it('路由离开 cleanup 销毁 input、videoZone 与 player', async () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { input } = await mount()
    location.hash = '#/review/set-1'
    const hashHandler = addEventListener.mock.calls.at(-1)?.[1] as (() => void) | undefined
    hashHandler?.()
    expect(input.destroy).toHaveBeenCalled()
    expect(routerMocks.setLeaveGuard).toHaveBeenLastCalledWith(null)
    expect((mountVideoZone as Mock).mock.results.at(-1)!.value.destroy).toHaveBeenCalled()
    expect((playerModule as unknown as { __instances: Array<{ destroy: Mock }> }).__instances.at(-1)!.destroy).toHaveBeenCalled()
  })

  it('路由离开强制关闭仍打开的遮挡弹窗', async () => {
    const close = vi.fn()
    maskDialogMocks.openMaskDialog.mockImplementationOnce(() => Object.assign(Promise.resolve('cancelled'), { close }))
    const addEventListener = vi.fn()
    vi.stubGlobal('addEventListener', addEventListener)
    vi.stubGlobal('location', { hash: '#/dictation/set-1' })
    const { zoneOptions } = await mount()
    zoneOptions.onMaskEdit?.()
    location.hash = '#/review/set-1'
    const hashHandler = addEventListener.mock.calls.at(-1)?.[1] as (() => void) | undefined
    hashHandler?.()
    expect(close).toHaveBeenCalledWith('destroy')
  })

  it('NotAllowedError 文案显示可关闭媒体错误行', async () => {
    const { root, zoneOptions } = await mount()
    zoneOptions.onError?.('浏览器拦住了自动播放，请点「播放」开始。')
    expect(root.refs.get('media-error')!.hidden).toBe(false)
    expect(root.refs.get('media-error-text')!.textContent).toContain('浏览器拦住了自动播放')
    root.fireClick({ act: 'dismiss-media-error' })
    expect(root.refs.get('media-error')!.hidden).toBe(true)
  })

  it('非 checking 态回车不落库；retry / dismiss 只操作错误条', async () => {
    const { input, repo, root } = await mount()
    input.session.state.phase = 'typing'
    input.cb.onNext?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    const submitError = root.refs.get('submit-error')!
    const mediaError = root.refs.get('media-error')!
    submitError.hidden = false
    root.refs.get('submit-error-text')!.textContent = '旧错误'
    mediaError.hidden = false
    root.refs.get('media-error-text')!.textContent = '媒体错误'

    root.fireClick({ act: 'retry-submit' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    expect(mediaError.hidden).toBe(false)
    expect(root.refs.get('media-error-text')!.textContent).toBe('媒体错误')

    root.fireClick({ act: 'dismiss-submit-err' })
    expect(submitError.hidden).toBe(true)
    expect(mediaError.hidden).toBe(false)
  })

  it('进度条按已听写句比例更新，badge 未确认才显示', async () => {
    const courseRow = course([seg(0, 'first-pass'), seg(1)])
    const { root } = await mount({ setId: 'set-1', segId: courseRow.segments[1].id }, courseRow)
    expect(root.refs.get('bar-done')!.textContent).toBe('1')
    expect(root.refs.get('prog')!.style.width).toBe('50%')
    expect(root.refs.get('badge')!.hidden).toBe(true)

    const draftCourseRow = course([seg(0, 'first-pass'), seg(1)])
    if (!draftCourseRow.set) throw new Error('fixture missing set')
    draftCourseRow.set.confirmed = false
    const draft = await mount({ setId: 'set-1', segId: draftCourseRow.segments[1].id }, draftCourseRow)
    expect(draft.root.refs.get('badge')!.hidden).toBe(false)
  })
})
