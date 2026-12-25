import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { CliError } from '../cli/client'
import { PARSE_MISS_LIMIT, homeView } from './home'
import { showUndoToast } from '../components/undo-toast'
import { openMaskDialog } from '../components/mask-dialog'

const { openMaskDialogMock, showUndoToastMock } = vi.hoisted(() => ({
  openMaskDialogMock: vi.fn(),
  showUndoToastMock: vi.fn(),
}))

vi.mock('../cli/client', () => {
  class CliError extends Error {
    constructor(
      public kind: 'unavailable' | 'http' | 'bad-response',
      message: string,
    ) {
      super(message)
    }
  }
  return {
    CliError,
    POLL_INTERVAL_MS: 1000,
    serveBase: () => 'http://127.0.0.1:8765',
    listJobs: vi.fn(),
    getJob: vi.fn(async () => {
      throw new CliError('http', 'job not found')
    }),
    getJobResult: vi.fn(),
    cancelJob: vi.fn(async () => undefined),
    startParse: vi.fn(),
    phaseToStep: (phase: string) =>
      phase === 'queued' ? 'waiting' : phase === 'build' ? 'segment' : phase === 'done' ? 'align' : phase === 'error' ? 'failed' : phase === 'cancelled' ? 'cancelled' : 'transcribe',
  }
})
vi.mock('../core/sentences', () => ({
  validateSentenceJson: vi.fn(() => ({ ok: true, data: { stub: true } })),
}))
vi.mock('../storage/db', () => ({ probeStorage: vi.fn(async () => ({ ok: true })) }))
vi.mock('../storage/repo', () => ({
  listMedia: vi.fn(),
  getCourse: vi.fn(),
  importCourse: vi.fn(),
  deleteMedia: vi.fn(async () => undefined),
  setMediaMaskRect: vi.fn(),
  exportSetJson: vi.fn(),
}))
vi.mock(import('../components/mask-dialog'), () => ({
  openMaskDialog: openMaskDialogMock,
}))
vi.mock(import('../components/undo-toast'), () => ({ showUndoToast: showUndoToastMock }))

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

const draftCourse = (id = 'm1') => ({ media: media(id), set: null, segments: [] })

function builtCourse(id = 'm1', outcomes: Array<'first-pass' | 'rewritten-pass' | 'failed' | null> = [null, null]) {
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
      lastActiveAt: outcomes.includes(null) ? 10 : 20,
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
        closest: (sel: string) => (sel.includes('[data-act]') || sel.includes('[data-filter]') ? { dataset, hasAttribute: () => false } : null),
        hasAttribute: () => false,
      }
      for (const handler of (root as unknown as { clickHandlers: Array<(ev: unknown) => void> }).clickHandlers) {
        try {
          handler({ target, preventDefault: () => {} })
        } catch (error) {
          console.error('handler error', error)
        }
      }
    },
  } as unknown as HTMLElement & { clickHandlers: Listener[]; fireClick: (dataset: Record<string, string>) => void }
  return root
}

async function mount(root: ReturnType<typeof stubRoot>) {
  homeView(root)
  await vi.advanceTimersByTimeAsync(0)
  return root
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

describe('home controller 六态与轮询', () => {
  it('素材列表读取失败渲染错误态而非空态', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockRejectedValue(new Error('IDB closed'))
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('读取素材库失败：IDB closed')
    expect(root.innerHTML).toContain('data-act="retry-load"')
    expect(root.innerHTML).not.toContain('还没有课程')
  })

  it('有解析草稿时探测 CLI：不可达 → 等待 CLI；可达无 job → 等待解析', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(client.listJobs as Mock).mockRejectedValue(new CliError('unavailable', 'offline'))
    let root = stubRoot()
    await mount(root)
    expect(root.innerHTML).toContain('等待 CLI')
    expect(root.innerHTML).toContain('cd cli &amp;&amp; ./serve.sh')

    ;(client.listJobs as Mock).mockResolvedValue([])
    root = stubRoot()
    await mount(root)
    expect(root.innerHTML).toContain('等待解析')
    expect(root.innerHTML).not.toContain('等待 CLI')
  })

  it('仅解析中卡轮询；无解析中卡后停表', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 }])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('解析中 42%')
    expect(root.innerHTML).toContain('取消')
    const before = (client.listJobs as Mock).mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect((client.listJobs as Mock).mock.calls.length).toBeGreaterThan(before)

    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1', ['first-pass']))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    const stopped = (client.listJobs as Mock).mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect((client.listJobs as Mock).mock.calls.length).toBe(stopped)
  })

  it('失败卡重试使用原 blob 与文件名，不弹文件框', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    const course = draftCourse()
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course)
    ;(client.listJobs as Mock).mockResolvedValue([])
    const root = await mount(stubRoot())
    await vi.advanceTimersByTimeAsync(1000 * (PARSE_MISS_LIMIT + 2))
    expect(root.innerHTML).toContain('重试解析')
    ;(client.startParse as Mock).mockResolvedValue({ jobId: 'j2' })
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j2', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 5 }])
    root.fireClick({ act: 'retry', mediaId: 'm1' })
    console.log('handlers', (root as unknown as { clickHandlers: unknown[] }).clickHandlers.length)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.startParse).toHaveBeenCalledWith(
      'http://127.0.0.1:8765',
      course.media.blob,
      'unit4-modal.mp4',
      {},
      expect.anything(),
    )
    expect(root.innerHTML).toContain('解析中')
  })

  it('取消解析：卡片回等待，cancelJob 被调用', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 }])
    const root = await mount(stubRoot())
    ;(client.listJobs as Mock).mockResolvedValue([])
    root.fireClick({ act: 'cancel', mediaId: 'm1', jobId: 'j1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.cancelJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1')
    expect(root.innerHTML).toContain('等待解析')
  })

  it('解析完成整链校验入库并进入待核对', async () => {
    const id = 'm-chain-ok'
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse(id))
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 20 }])
    const root = await mount(stubRoot())
    ;(client.listJobs as Mock).mockResolvedValue([])
    ;(client.getJob as Mock).mockResolvedValue({ jobId: 'j1', phase: 'done', pct: 100 })
    ;(client.getJobResult as Mock).mockResolvedValue({ sentences: [] })
    ;(sentences.validateSentenceJson as Mock).mockReturnValue({ ok: true, data: { sentences: [] } })
    ;(repo.importCourse as Mock).mockImplementation(async () => {
      ;(repo.getCourse as Mock).mockResolvedValue(builtCourse(id, [null]))
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(client.getJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1', expect.anything())
    expect(client.getJobResult).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1', expect.anything())
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith({ sentences: [] })
    expect(repo.importCourse).toHaveBeenCalledWith(id, { sentences: [] })
    expect(root.innerHTML).toContain('待核对')
  })

  it('解析结果校验失败时失败卡带具体原因', async () => {
    const id = 'm-chain-invalid'
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse(id))
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 20 }])
    const root = await mount(stubRoot())
    ;(client.listJobs as Mock).mockResolvedValue([])
    ;(client.getJob as Mock).mockResolvedValue({ jobId: 'j1', phase: 'done', pct: 100 })
    ;(client.getJobResult as Mock).mockResolvedValue({ sentences: [] })
    ;(sentences.validateSentenceJson as Mock).mockReturnValue({ ok: false, errors: ['句单格式不正确'] })
    await vi.advanceTimersByTimeAsync(1000)
    expect(repo.importCourse).not.toHaveBeenCalled()
    expect(root.innerHTML).toContain('解析失败')
    expect(root.innerHTML).toContain('解析失败：句单格式不正确')
  })

  it('删除写库失败显示无撤销提示并保留卡片', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1', ['first-pass']))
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
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse(id, ['first-pass']))
    const dismiss = vi.fn()
    showUndoToastMock.mockReturnValue({ undo: vi.fn(), dismiss })
    const root = await mount(stubRoot())
    root.fireClick({ act: 'delete', mediaId: id, title: 'unit4-modal' })
    const listener = (window.addEventListener as Mock).mock.calls.find(([type]) => type === 'hashchange')?.[1]
    listener?.({ newURL: 'http://localhost/#/dictation/set' })
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('遮挡入口打开 openMaskDialog 并传递视频、标题与初始 rect', async () => {
    const repo = await import('../storage/repo')
    const video = { dataset: { mediaId: 'm1' } }
    const course = builtCourse('m1', [null])
    const maskRect = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }
    ;(course.media as { maskRect?: typeof maskRect }).maskRect = maskRect
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(course)
    const root = stubRoot(video)
    await mount(root)
    root.fireClick({ act: 'mask', mediaId: 'm1', title: 'unit4-modal' })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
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
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1', ['first-pass']))
    const root = await mount(stubRoot())
    root.fireClick({ act: 'delete', mediaId: 'm1', title: 'unit4-modal' })
    expect(root.innerHTML).not.toContain('data-media-id="m1"')
    expect(showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已删除「unit4-modal」', durationMs: 5000 }))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(repo.deleteMedia).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(repo.deleteMedia).toHaveBeenCalledWith('m1')

    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1', ['first-pass']))
    const undoRoot = await mount(stubRoot())
    undoRoot.fireClick({ act: 'delete', mediaId: 'm1', title: 'unit4-modal' })
    const options = (showUndoToast as Mock).mock.calls.at(-1)?.[0] as { onUndo?: () => Promise<void> }
    await options.onUndo?.()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(repo.deleteMedia).toHaveBeenCalledTimes(1)
    expect(undoRoot.innerHTML).toContain('data-media-id="m1"')
  })

  it('续读带选择最近活跃课程', async () => {
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media('a'), media('b')])
    const older = builtCourse('a', [null, null])
    const newer = builtCourse('b', [null, null])
    newer.set.lastActiveAt = 50
    ;(repo.getCourse as Mock).mockImplementation(async (id: string) => (id === 'a' ? older : newer))
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('href="#/dictation/b"')
    expect(root.innerHTML).toContain('第 1 句 / 共 2 句')
  })

  it('job error 标解析失败；cancelled 回等待', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse())
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'error', pct: 10 }])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('解析失败')

    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j2', fileName: 'unit4-modal.mp4', phase: 'cancelled', pct: 10 }])
    const cancelledRoot = await mount(stubRoot())
    expect(cancelledRoot.innerHTML).toContain('等待解析')
    expect(cancelledRoot.innerHTML).not.toContain('解析失败')
  })

  it('解析完成句单不建时不再轮询；已建句单且无解析卡 cliUp=null', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media()])
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1', ['first-pass']))
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('进行中')
    expect(client.listJobs).not.toHaveBeenCalled()
    const before = (client.listJobs as Mock).mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect((client.listJobs as Mock).mock.calls.length).toBe(before)
  })

  it('重试失败但 CLI 可达：标 job 失败', async () => {
    const id = 'm-retry-fail'
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    const course = draftCourse(id)
    ;(repo.listMedia as Mock).mockResolvedValue([media(id)])
    ;(repo.getCourse as Mock).mockResolvedValue(course)
    ;(client.listJobs as Mock).mockResolvedValue([])
    const root = await mount(stubRoot())
    ;(client.startParse as Mock).mockRejectedValue(new CliError('http', 'bad parse'))
    root.fireClick({ act: 'retry', mediaId: id })
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析失败')

  })

  it('存储探针失败渲染侧栏警示文案', async () => {
    const db = await import('../storage/db')
    const repo = await import('../storage/repo')
    ;(db.probeStorage as Mock).mockResolvedValue({ ok: false, reason: '本地存储不可用（无痕模式）' })
    ;(repo.listMedia as Mock).mockResolvedValue([])
    const root = await mount(stubRoot())
    expect(root.innerHTML).toContain('本地存储不可用，进度无法保存')
    expect(root.innerHTML).toContain('可退出无痕模式后刷新')
  })

  it('删除解析中卡时展示撤销并停轮询后级联删除', async () => {
    const client = await import('../cli/client')
    const repo = await import('../storage/repo')
    ;(repo.listMedia as Mock).mockResolvedValue([media('m-delete-parsing')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m-delete-parsing'))
    ;(client.listJobs as Mock).mockResolvedValue([{ jobId: 'j-del', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 10 }])
    const root = await mount(stubRoot())
    root.fireClick({ act: 'delete', mediaId: 'm-delete-parsing', title: 'unit4-modal' })
    expect(showUndoToast).toHaveBeenCalledWith(expect.objectContaining({ message: '已删除「unit4-modal」', durationMs: 5000 }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(repo.deleteMedia).toHaveBeenCalledWith('m-delete-parsing')
    expect(client.cancelJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j-del')
  })
})
