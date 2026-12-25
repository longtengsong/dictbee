/**
 * 复盘 controller 集成回归：重点钉住 strictNorm 下复盘重建槽位与听写判分同源。
 * node 环境：repo / attempts 用最小 mock，view 用真实模板渲染，避免只 spy resolveRules。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../storage/settings'
import type { Course } from '../storage/repo'
import type { AttemptRow, SegmentRow } from '../storage/db'
import { DEFAULT_NORM_RULES, resolveRules } from '../core/normalize'
import { buildSlots, judgeSentence } from '../core/judge'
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
  resetSegments: vi.fn(),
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
  return {
    isConnected: true,
    innerHTML: '',
    addEventListener: vi.fn(),
    querySelector(selector: string) {
      return selector === '.review-host' || selector === 'main.review-page' ? screen : null
    },
  } as unknown as HTMLElement
}

describe('复盘 controller · strictNorm 判分同源（L12）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    dbMocks.attempts = []
    vi.stubGlobal('MutationObserver', class {
      observe = vi.fn()
      disconnect = vi.fn()
    })
    vi.stubGlobal('navigator', {} as Navigator)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('strictNorm=true 时错词本展示词与严格判分结果一致', async () => {
    const strictRules = resolveRules(DEFAULT_NORM_RULES, true)
    const strictSlots = buildSlots(answerText, strictRules)
    const judge = judgeSentence(
      strictSlots,
      ['The', 'x', 'cat', 'sat.'],
      strictRules,
    )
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
    const segment: SegmentRow = {
      id: 'set-1:0',
      setId: 'set-1',
      mediaId: 'm1',
      index: 0,
      startMs: 0,
      endMs: 4_000,
      text: answerText,
      textSource: 'asr',
      boundaryAdjusted: false,
      outcome: 'failed',
      lastActiveAt: 100,
    }
    const course: Course = {
      media: {
        id: 'm1',
        fileName: 'strict-norm.mp4',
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
        sentenceCount: 1,
        confirmed: true,
        createdAt: 0,
        lastActiveAt: 100,
      },
      segments: [segment],
    }
    dbMocks.attempts = [attempt]
    repoMocks.getCourse.mockResolvedValue(course)
    repoMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, normRules: DEFAULT_NORM_RULES, strictNorm: true })

    const root = stubRoot()
    reviewView(root, { setId: 'set-1' })
    await vi.advanceTimersByTimeAsync(0)

    // 夹具本身要有区分力：严格模式保留独立 -，而宽容模式会把它归一化掉。
    expect(strictSlots.map((slot) => slot.answer)).toEqual(['The', '-', 'cat', 'sat.'])
    expect(judge.wordAttempts[1]).toEqual({ slotIndex: 1, input: 'x', final: 'wrong' })

    expect(root.innerHTML).toContain('data-word="-"')
    expect(root.innerHTML).toContain('<span class="word">-</span>')
    expect(root.innerHTML).toContain('写成 x')
    expect(root.innerHTML).not.toContain('data-word="cat"')
  })
})
