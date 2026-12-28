import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../storage/settings'
import type { Course } from '../storage/repo'
import type { AttemptRow, SegmentRow } from '../storage/db'
import { DEFAULT_NORM_RULES, resolveRules } from '../core/normalize'
import { buildSlots, judgeSentence } from '../core/judge'
import { setBarContent } from './app-bar'
import { reviewView } from './review'

const repoMocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  getSettings: vi.fn(),
}))

const dbMocks = vi.hoisted(() => ({
  attempts: [] as AttemptRow[],
}))

vi.mock('../storage/repo', () => ({
  RepoError: class extends Error {},
  deleteMedia: vi.fn(),
  exportReviewJson: vi.fn(),
  getCourse: repoMocks.getCourse,
  getSettings: repoMocks.getSettings,
}))

vi.mock('../storage/db', () => ({
  STORE: { attempts: 'attempts' },
  allRows: vi.fn(async () => dbMocks.attempts),
  withTransaction: vi.fn(async (_names: unknown, _mode: unknown, body: (tx: never) => unknown) => body(undefined as never)),
}))

vi.mock('../components/confirm', () => ({
  armDanger: vi.fn(() => ({ revert: vi.fn() })),
}))
vi.mock('../components/undo-toast', () => ({ showUndoToast: vi.fn() }))
vi.mock('./app-bar', () => ({
  backHtml: vi.fn(() => 'back'),
  setBarActHandler: vi.fn(),
  setBarContent: vi.fn(),
  setBarLead: vi.fn(),
}))

const answerText = 'The - cat sat.'

function stubRoot() {
  const screen = {
    isConnected: true,
    innerHTML: '',
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
  }
  const clickHandlers: Array<(event: unknown) => void> = []
  const root = {
    isConnected: true,
    innerHTML: '',
    clickHandlers,
    addEventListener(type: string, handler: (event: unknown) => void) {
      if (type === 'click') clickHandlers.push(handler)
    },
    querySelector(selector: string) {
      return selector === '.review-host' || selector === 'main.review-page' ? screen : null
    },
    fireClick(dataset: Record<string, string>) {
      const target = { closest: (selector: string) => (selector === '[data-act]' ? { dataset } : null) }
      for (const handler of clickHandlers) handler({ target, preventDefault: vi.fn() })
    },
  } as unknown as HTMLElement & { clickHandlers: Array<(event: unknown) => void>; fireClick: (dataset: Record<string, string>) => void }
  return root
}

function segment(index: number, text = `Sentence ${index + 1}.`, outcome: SegmentRow['outcome'] = null): SegmentRow {
  return {
    id: `set-1:${index}`,
    setId: 'set-1',
    mediaId: 'm1',
    index,
    startMs: index * 4_000,
    endMs: index * 4_000 + 4_000,
    text,
    textSource: 'asr',
    boundaryAdjusted: false,
    outcome,
    lastActiveAt: 100 + index,
  }
}

function course(
  segments: SegmentRow[],
  cursor?: { segId: string; scopeKey: string },
): Course {
  return {
    media: {
      id: 'm1',
      fileName: 'unit4-modal.mp4',
      kind: 'video',
      mime: 'video/mp4',
      durationMs: 30_000,
      sizeBytes: 10,
      blob: new Blob([]),
      createdAt: 0,
    },
    set: {
      id: 'set-1',
      mediaId: 'm1',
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
      options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 1, dropLowConf: true },
      sentenceCount: segments.length,
      confirmed: true,
      createdAt: 0,
      lastActiveAt: 100,
      ...(cursor ? { cursor } : {}),
    },
    segments,
  }
}

function attempt(segmentId: string, seq = 1): AttemptRow {
  return {
    id: `a-${segmentId}-${seq}`,
    segmentId,
    seq,
    outcome: 'failed',
    wordAttempts: [],
    extraCount: 0,
    elapsedMs: 1_000,
    at: 100 + seq,
  }
}

async function mount(root = stubRoot(), rows: SegmentRow[] = [segment(0, 'One.', 'failed'), segment(1, 'Two.', 'first-pass'), segment(2, 'Three.', null)]) {
  dbMocks.attempts = [attempt('set-1:0')]
  repoMocks.getCourse.mockResolvedValue(course(rows))
  repoMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, normRules: DEFAULT_NORM_RULES, strictNorm: false })
  reviewView(root, { setId: 'set-1' })
  await vi.advanceTimersByTimeAsync(0)
  return root
}

function lastBarHtml(): string {
  return String(vi.mocked(setBarContent).mock.lastCall?.[0] ?? '')
}

describe('复盘 controller', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    dbMocks.attempts = []
    vi.stubGlobal('MutationObserver', class {
      observe = vi.fn()
      disconnect = vi.fn()
    })
    vi.stubGlobal('navigator', {} as Navigator)
    vi.stubGlobal('location', { hash: '' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('strictNorm=true 时错词本展示词与检查判分同源', async () => {
    const strictRules = resolveRules(DEFAULT_NORM_RULES, true)
    const strictSlots = buildSlots(answerText, strictRules)
    const judge = judgeSentence(strictSlots, ['The', 'x', 'cat', 'sat.'], strictRules)
    const attempt: AttemptRow = {
      id: 'a-strict',
      segmentId: 'set-1:0',
      seq: 1,
      outcome: 'failed',
      wordAttempts: judge.wordAttempts,
      extraCount: judge.extraCount,
      elapsedMs: 1_000,
      at: 100,
    }
    const rows = [segment(0, answerText, 'failed')]
    dbMocks.attempts = [attempt]
    repoMocks.getCourse.mockResolvedValue(course(rows))
    repoMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, normRules: DEFAULT_NORM_RULES, strictNorm: true })
    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)

    expect(strictSlots.map((slot) => slot.answer)).toEqual(['The', '-', 'cat', 'sat.'])
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: 'x', final: 'wrong' })
    expect(root.innerHTML).toContain('data-word="-"')
    expect(root.innerHTML).toContain('<span class="word">-</span>')
    expect(root.innerHTML).toContain('写成 x')
    expect(root.innerHTML).not.toContain('data-word="cat"')
  })

  it('听写选中只构造 ids 深链，不写听写记录或重置句单（REV-004）', async () => {
    const repo = await import('../storage/repo')
    const root = await mount(stubRoot(), [
      segment(0, 'One.', 'failed'),
      segment(1, 'Two.', 'first-pass'),
      segment(2, 'Three.', 'failed'),
    ])
    root.fireClick({ act: 'dictate-selected' })
    await vi.advanceTimersByTimeAsync(0)
    expect(location.hash).toBe('#/dictation/set-1?ids=' + encodeURIComponent('set-1:0,set-1:2'))
    const repoApi = repo as unknown as Record<string, unknown>
    const exports = Object.keys(repoApi)
    expect(exports).not.toContain('saveAttempt')
    expect(exports).not.toContain('resetSegments')
    expect(exports).not.toContain('updateSegment')
    expect(dbMocks.attempts).toHaveLength(1)
  })

  it('导出 JSON 复用复盘模型的归一化规则', async () => {
    const repo = await import('../storage/repo')
    const strictRules = resolveRules(DEFAULT_NORM_RULES, true)
    dbMocks.attempts = [attempt('set-1:0')]
    repoMocks.getCourse.mockResolvedValue(course([segment(0, 'One.', 'failed')]))
    repoMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      normRules: DEFAULT_NORM_RULES,
      strictNorm: true,
    })
    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:review'), revokeObjectURL: vi.fn() })
    vi.stubGlobal('document', {
      createElement: vi.fn(() => ({ click: vi.fn(), remove: vi.fn() })),
      appendChild: vi.fn(),
    })
    vi.mocked(repo.exportReviewJson).mockResolvedValueOnce(
      {} as Awaited<ReturnType<typeof repo.exportReviewJson>>,
    )

    root.fireClick({ act: 'export-json' })
    await vi.advanceTimersByTimeAsync(0)

    expect(repo.exportReviewJson).toHaveBeenCalledWith('set-1', expect.any(Date), strictRules)
  })

  it('done + cursor 课程渲染继续按钮，N 与游标句的可听写序号一致', async () => {
    const cursor = { segId: 'set-1:2', scopeKey: 'failed' }
    dbMocks.attempts = []
    repoMocks.getCourse.mockResolvedValue(
      course(
        [
          segment(0, '—', 'first-pass'),
          segment(1, 'One.', 'first-pass'),
          segment(2, 'Two.', 'first-pass'),
        ],
        cursor,
      ),
    )
    repoMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      normRules: DEFAULT_NORM_RULES,
      strictNorm: false,
    })
    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)

    expect(lastBarHtml()).toContain('继续 · 第 2 句')
    expect(lastBarHtml()).toContain('href="#/dictation/set-1?scope=failed"')
    expect(lastBarHtml()).not.toContain('全部句已听写')
  })

  it('无游标且有未听写句时，N 为首个未听写句在可听写句中的序号', async () => {
    dbMocks.attempts = []
    repoMocks.getCourse.mockResolvedValue(
      course([
        segment(0, '—', 'first-pass'),
        segment(1, 'One.', 'first-pass'),
        segment(2, 'Two.', null),
      ]),
    )
    repoMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      normRules: DEFAULT_NORM_RULES,
      strictNorm: false,
    })
    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)

    expect(lastBarHtml()).toContain('继续 · 第 2 句')
    expect(lastBarHtml()).toContain('href="#/dictation/set-1"')
    expect(lastBarHtml()).not.toContain('href="#/dictation/set-1?scope=')
  })

  it('无未听写句且无游标时不渲染继续入口', async () => {
    dbMocks.attempts = []
    repoMocks.getCourse.mockResolvedValue(
      course([
        segment(0, 'One.', 'first-pass'),
        segment(1, 'Two.', 'rewritten-pass'),
      ]),
    )
    repoMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      normRules: DEFAULT_NORM_RULES,
      strictNorm: false,
    })
    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)

    expect(lastBarHtml()).toContain('全部句已听写')
    expect(lastBarHtml()).not.toContain('继续 · 第')
  })
})
