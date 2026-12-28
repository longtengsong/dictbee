import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { CliError } from '../cli/client'
import { PARSE_MISS_LIMIT, homeView } from './home'
import { openMaskDialog } from '../components/mask-dialog'
import { showUndoToast } from '../components/undo-toast'

const clientMocks = vi.hoisted(() => ({
  cancelJob: vi.fn(async () => undefined),
  getJob: vi.fn(),
  getJobResult: vi.fn(),
  listJobs: vi.fn(),
  startParse: vi.fn(),
}))

const componentMocks = vi.hoisted(() => ({
  openMaskDialog: vi.fn(),
  showUndoToast: vi.fn(),
}))

vi.mock('../cli/client', () => {
  class CliError extends Error {
    constructor(public kind: 'unavailable' | 'http' | 'bad-response', message: string) {
      super(message)
    }
  }
  return {
    CliError,
    POLL_INTERVAL_MS: 1000,
    serveBase: () => 'http://127.0.0.1:8765',
    cancelJob: clientMocks.cancelJob,
    getJob: clientMocks.getJob,
    getJobResult: clientMocks.getJobResult,
    listJobs: clientMocks.listJobs,
    startParse: clientMocks.startParse,
    phaseToStep: (phase: string) =>
      phase === 'queued'
        ? 'waiting'
        : phase === 'build'
          ? 'segment'
          : phase === 'done'
            ? 'align'
            : phase === 'error'
              ? 'failed'
              : phase === 'cancelled'
                ? 'cancelled'
                : 'transcribe',
  }
})
vi.mock('../core/sentences', () => ({ validateSentenceJson: vi.fn() }))
vi.mock('../storage/db', () => ({ probeStorage: vi.fn(async () => ({ ok: true })) }))
vi.mock('../storage/repo', () => ({
  deleteMedia: vi.fn(async () => undefined),
  exportSetJson: vi.fn(),
  getCourse: vi.fn(),
  getSettings: vi.fn(async () => ({
    normRules: { n2: true, n6: true, n7: true, n8: true },
    strictNorm: false,
  })),
  importCourse: vi.fn(),
  listMedia: vi.fn(),
  setMediaMaskRect: vi.fn(),
}))
vi.mock('../components/mask-dialog', () => ({ openMaskDialog: componentMocks.openMaskDialog }))
vi.mock('../components/undo-toast', () => ({ showUndoToast: componentMocks.showUndoToast }))

const media = (id = 'm1') => ({
  id,
  fileName: 'unit4-modal.mp4',
  kind: 'video',
  mime: 'video/mp4',
  durationMs: 30_000,
  sizeBytes: 10,
  blob: new Blob([new Uint8Array([1])]),
  createdAt: 1,
})

function course(
  id = 'm1',
  outcomes: Array<'first-pass' | 'rewritten-pass' | 'failed' | null> = [null, null],
  cursor?: { segId: string; scopeKey: string },
) {
  return {
    media: media(id),
    set: {
      id,
      mediaId: id,
      format: 'dictbee.sentences',
      version: 2,
      generator: { tool: 'cli', toolVersion: '1', engine: 'x', model: 'small', language: 'en', device: 'cpu', computeType: 'int8' },
      options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
      sentenceCount: outcomes.length,
      confirmed: true,
      createdAt: 0,
      lastActiveAt: 10,
      cursor,
    },
    segments: outcomes.map((outcome, index) => ({
      id: `${id}:${index}`,
      setId: id,
      mediaId: id,
      index,
      startMs: index * 4000,
      endMs: index * 4000 + 4000,
      text: `word ${index}`,
      textSource: 'asr',
      boundaryAdjusted: false,
      outcome,
      lastActiveAt: index * 10,
    })),
  }
}

function draftCourse(id = 'm1') {
  return { media: media(id), set: null, segments: [] }
}

type Listener = (ev: unknown) => void

function stubRoot(video?: unknown) {
  const root = {
    isConnected: true,
    innerHTML: '',
    firstElementChild: { isConnected: true },
    clickHandlers: [] as Listener[],
    querySelector: vi.fn((selector: string): unknown => {
      return video && selector.startsWith('video[data-media-id') ? video : null
    }),
    querySelectorAll: vi.fn(() => []),
    addEventListener(type: string, handler: Listener) {
      if (type === 'click') root.clickHandlers.push(handler)
    },
    fireClick(dataset: Record<string, string>) {
      const target = {
        closest: (selector: string) =>
          selector.includes('[data-act]') || selector.includes('[data-filter]')
            ? { dataset, hasAttribute: () => false }
            : null,
        hasAttribute: () => false,
      }
      for (const handler of root.clickHandlers) handler({ target, preventDefault: vi.fn() })
    },
  } as unknown as HTMLElement & { clickHandlers: Listener[]; fireClick: (dataset: Record<string, string>) => void }
  return root
}

async function mount(root: ReturnType<typeof stubRoot>) {
  homeView(root)
  await vi.advanceTimersByTimeAsync(0)
  return root
}

async function mountCourse(row: ReturnType<typeof course>) {
  const repo = await import('../storage/repo')
  ;(repo.listMedia as Mock).mockResolvedValue([row.media])
  ;(repo.getCourse as Mock).mockResolvedValue(row)
  ;(clientMocks.listJobs as Mock).mockResolvedValue([])
  return mount(stubRoot())
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { storage: {} })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('document', {
    getElementById: () => ({
      innerHTML: '',
      firstElementChild: { isConnected: true },
      querySelectorAll: () => [],
    }),
  } as unknown as Document)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('home controller · 卡片模型推导', () => {
  it('素材列表读取失败渲染「读取课程库失败」', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockRejectedValue(new Error('IDB closed'))
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('读取课程库失败：IDB closed')
    expect(root.innerHTML).toContain('data-act="retry-load"')
    expect(root.innerHTML).not.toContain('还没有课程')
  })

  it('failedCount 来自 failed 句并显示「只听写没听对的」工具（HOME-009）', async () => {
    const root = await mountCourse(course('m1', ['failed', null]))
    expect(root.innerHTML).toContain('进行中')
    expect(root.innerHTML).toContain('只听写没听对的')
    expect(root.innerHTML).toContain('href="#/dictation/m1?scope=failed"')
  })

  it('无 failed 句时隐藏重练工具，但保留修改句单', async () => {
    const root = await mountCourse(course('m1', ['first-pass', null]))
    expect(root.innerHTML).not.toContain('只听写没听对的')
    expect(root.innerHTML).toContain('修改句单')
  })

  it('游标句存在时 resumeIndex 用 1 基句号，scope=failed 保留在续读 href', async () => {
    const root = await mountCourse(course('m1', ['first-pass', null], { segId: 'm1:1', scopeKey: 'failed' }))
    expect(root.innerHTML).toContain('第 2 句 / 共 2 句')
    expect(root.innerHTML).toContain('href="#/dictation/m1?scope=failed"')
    expect(root.innerHTML).toContain('继续 · 第 2 句')
  })

  it('无游标时 resumeIndex 用首个未听写句，续读回到整课', async () => {
    const root = await mountCourse(course('m1', ['first-pass', null]))
    expect(root.innerHTML).toContain('第 2 句 / 共 2 句')
    expect(root.innerHTML).toContain('href="#/dictation/m1"')
    expect(root.innerHTML).not.toContain('href="#/dictation/m1?scope=')
  })

  it('游标 scopeKey 为 all 保留 scope=all；ids 保留 ids 范围链接', async () => {
    const all = await mountCourse(course('m1', ['first-pass', null], { segId: 'm1:1', scopeKey: 'all' }))
    expect(all.innerHTML).toContain('href="#/dictation/m1?scope=all"')
    const ids = await mountCourse(course('m2', ['first-pass', null], { segId: 'm2:1', scopeKey: 'ids:m2:0' }))
    expect(ids.innerHTML).toContain('href="#/dictation/m2?ids=m2%3A0"')
    const href = /href="#\/dictation\/m2\?ids=[^"]+"/.exec(ids.innerHTML)![0].slice(6, -1)
    expect(new URL(`http://local${href.slice(1)}`).searchParams.get('ids')).toBe('m2:0')
  })

  it('课程卡进度只统计可听写句', async () => {
    const row = course('m1', ['failed', null])
    row.segments[0].text = '!!!'
    row.segments[1].text = 'one two'
    const root = await mountCourse(row)
    expect(root.innerHTML).toContain('0 / 1 句')
    expect(root.innerHTML).not.toContain('0 / 2 句')
    expect(root.innerHTML).not.toContain('只听写没听对的')
  })

  it('全部句都没有可听写词时 total=0 且不判已完成', async () => {
    const row = course('m1', [null, null])
    row.segments.forEach((segment) => { segment.text = '!!!' })
    const root = await mountCourse(row)
    expect(root.innerHTML).toContain('0 / 0 句')
    expect(root.innerHTML).toContain('data-state="active"')
    expect(root.innerHTML).not.toContain('查看复盘')
  })
})

describe('home controller · 解析与删除回归保护', () => {
  it('仅解析中卡轮询；无解析中卡后停表', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 }])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('解析中 42%')
    expect(root.innerHTML).toContain('取消')
    const before = clientMocks.listJobs.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(clientMocks.listJobs.mock.calls.length).toBeGreaterThan(before)

    ;(repo.getCourse as Mock).mockResolvedValue(course('m1', ['first-pass']))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    const stopped = clientMocks.listJobs.mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(clientMocks.listJobs.mock.calls.length).toBe(stopped)
  })

  it('失败卡重试使用原 blob 与文件名，不弹文件框', async () => {
    const repo = await import('../storage/repo')
    const row = draftCourse()
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(row)
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 1 }])
    const root = await mount(stubRoot())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([])
    ;(clientMocks.getJob as Mock).mockRejectedValue(new CliError('http', 'job not found'))
    await vi.advanceTimersByTimeAsync(1000 * (PARSE_MISS_LIMIT + 2))
    expect(root.innerHTML).toContain('重试解析')
    ;(clientMocks.startParse as Mock).mockResolvedValue({ jobId: 'j2' })
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j2', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 5 }])
    root.fireClick({ act: 'retry', mediaId: 'm1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.startParse).toHaveBeenCalledWith(
      'http://127.0.0.1:8765',
      row.media.blob,
      'unit4-modal.mp4',
      {},
      expect.anything(),
    )
    expect(root.innerHTML).toContain('解析中')
  })

  it('取消解析：卡片回等待，cancelJob 被调用', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 }])
    const root = await mount(stubRoot())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([])
    root.fireClick({ act: 'cancel', mediaId: 'm1', jobId: 'j1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.cancelJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1')
    expect(root.innerHTML).toContain('等待解析')
  })

  it('解析完成整链校验入库并进入待核对', async () => {
    const id = 'm-chain-ok'
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse(id))
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 20 }])
    const root = await mount(stubRoot())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([])
    ;(clientMocks.getJob as Mock).mockResolvedValue({ jobId: 'j1', phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue({ sentences: [] })
    ;(sentences.validateSentenceJson as Mock).mockReturnValue({ ok: true, data: { sentences: [] } })
    ;(repo.importCourse as Mock).mockImplementation(async () => {
      ;(repo.getCourse as Mock).mockResolvedValue(course(id, [null]))
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(clientMocks.getJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1', expect.anything())
    expect(clientMocks.getJobResult).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1', expect.anything())
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith({ sentences: [] })
    expect(repo.importCourse).toHaveBeenCalledWith(id, { sentences: [] })
    expect(root.innerHTML).toContain('待核对')
  })

  it('解析结果校验失败时失败卡带具体原因', async () => {
    const id = 'm-chain-invalid'
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse(id))
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 20 }])
    const root = await mount(stubRoot())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([])
    ;(clientMocks.getJob as Mock).mockResolvedValue({ jobId: 'j1', phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue({ sentences: [] })
    ;(sentences.validateSentenceJson as Mock).mockReturnValue({ ok: false, errors: ['句单格式不正确'] })
    await vi.advanceTimersByTimeAsync(1000)
    expect(repo.importCourse).not.toHaveBeenCalled()
    expect(root.innerHTML).toContain('解析失败')
    expect(root.innerHTML).toContain('解析失败：句单格式不正确')
  })

  it('删除写库失败显示无撤销提示并保留卡片', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course('m1', ['first-pass']))
    ;(repo.deleteMedia as Mock).mockRejectedValue(new Error('IDB locked'))
    const root = stubRoot()
    vi.stubGlobal('document', { getElementById: vi.fn((id: string) => (id === 'view' ? root : null)) })
    await mount(root)
    root.fireClick({ act: 'delete', mediaId: 'm1', title: 'unit4-modal' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(showUndoToast).toHaveBeenLastCalledWith(expect.objectContaining({
      message: '删除失败：IDB locked',
      durationMs: 5000,
    }))
    const options = (showUndoToast as Mock).mock.calls.at(-1)?.[0]
    expect(options).not.toHaveProperty('onUndo')
    expect(root.innerHTML).toContain('data-media-id="m1"')
  })

  it('路由离开后撤销条被移除', async () => {
    const id = 'm-route-toast'
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(course(id, ['first-pass']))
    const dismiss = vi.fn()
    ;(showUndoToast as Mock).mockReturnValue({ undo: vi.fn(), dismiss })
    const root = await mount(stubRoot())
    root.fireClick({ act: 'delete', mediaId: id, title: 'unit4-modal' })
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'hashchange')?.[1]
    listener?.({ newURL: 'http://localhost/#/dictation/set' })
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('遮挡入口打开 openMaskDialog 并传递视频、标题与初始 rect', async () => {
    const repo = await import('../storage/repo')
    const video = { dataset: { mediaId: 'm1' } }
    const row = course('m1', [null])
    const maskRect = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }
    ;(row.media as { maskRect?: typeof maskRect }).maskRect = maskRect
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(row)
    const root = stubRoot(video)
    await mount(root)
    root.fireClick({ act: 'mask', mediaId: 'm1', title: 'unit4-modal' })
    await vi.runAllTimersAsync()
    expect(openMaskDialog).toHaveBeenCalledWith(expect.objectContaining({
      video,
      mediaId: 'm1',
      title: 'unit4-modal',
      initial: maskRect,
    }))
  })

  it('删除延迟级联；撤销恢复卡片且不删除', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course('m1', ['first-pass']))
    const root = await mount(stubRoot())
    root.fireClick({ act: 'delete', mediaId: 'm1', title: 'unit4-modal' })
    expect(root.innerHTML).not.toContain('data-media-id="m1"')
    expect(showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已删除「unit4-modal」', durationMs: 5000 }))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(repo.deleteMedia).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(repo.deleteMedia).toHaveBeenCalledWith('m1')

    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course('m1', ['first-pass']))
    const undoRoot = await mount(stubRoot())
    undoRoot.fireClick({ act: 'delete', mediaId: 'm1', title: 'unit4-modal' })
    const options = (showUndoToast as Mock).mock.calls.at(-1)?.[0] as { onUndo?: () => Promise<void> }
    await options.onUndo?.()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(repo.deleteMedia).toHaveBeenCalledTimes(1)
    expect(undoRoot.innerHTML).toContain('data-media-id="m1"')
  })

  it('job error 标解析失败；cancelled 回等待', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'error', pct: 10 }])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('解析失败')

    ;(clientMocks.listJobs as Mock).mockResolvedValue([{ jobId: 'j2', fileName: 'unit4-modal.mp4', phase: 'cancelled', pct: 10 }])
    const cancelledRoot = await mount(stubRoot())
    expect(cancelledRoot.innerHTML).toContain('等待解析')
    expect(cancelledRoot.innerHTML).not.toContain('解析失败')
  })

  it('解析完成句单不建时不再轮询；已建句单且无解析卡 cliUp=null', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course('m1', ['first-pass']))
    const root = await mountCourse(course('m1', ['first-pass']))
    expect(root.innerHTML).toContain('进行中')
    expect(clientMocks.listJobs).not.toHaveBeenCalled()
    const before = clientMocks.listJobs.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(clientMocks.listJobs.mock.calls.length).toBe(before)
  })

  it('重试失败但 CLI 可达：标 job 失败', async () => {
    const id = 'm-retry-fail'
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse(id))
    ;(clientMocks.listJobs as Mock).mockResolvedValue([])
    const root = await mount(stubRoot())
    ;(clientMocks.startParse as Mock).mockRejectedValue(new CliError('http', 'bad parse'))
    root.fireClick({ act: 'retry', mediaId: id })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析失败')
  })

  it('存储探针失败渲染侧栏警示文案', async () => {
    const db = await import('../storage/db')
    const repo = await import('../storage/repo')
    ;(db.probeStorage as Mock).mockRejectedValue(new Error('probe failed'))
    ;(repo.listMedia as Mock).mockResolvedValue([])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('本地存储不可用，进度无法保存')
    expect(root.innerHTML).toContain('可退出无痕模式后刷新')
  })
})
