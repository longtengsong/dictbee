/**
 * Import 屏编排层回归：选文件即自动解析（IMP-001）、CLI 未就绪等待重连、取消 / 重试复用同一文件、
 * 任务失败与完成链路、手动 JSON 兜底（IMP-006）、媒体 URL 生命周期（IMP-015）。
 * node 环境无 DOM：refs / 事件用最小桩，整模块 mock CLI 与仓储；CSS 与媒体播放器不参与行为断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { importScreen } from './import'

const { clientMocks } = vi.hoisted(() => ({
  clientMocks: {
    cancelJob: vi.fn(async () => undefined),
    getJob: vi.fn(),
    getJobResult: vi.fn(),
    importCourse: vi.fn(),
    probeServe: vi.fn(),
    startParse: vi.fn(),
  },
}))

vi.mock('../cli/client', () => {
  class CliError extends Error {
    constructor(
      public kind: 'unavailable' | 'http' | 'bad-response' | 'cancelled',
      message: string,
      public status?: number,
    ) {
      super(message)
      this.name = 'CliError'
    }
  }
  return {
    CliError,
    POLL_INTERVAL_MS: 1000,
    PROBE_INTERVAL_MS: 5000,
    PROBE_TIMEOUT_MS: 100,
    cancelJob: clientMocks.cancelJob,
    getJob: clientMocks.getJob,
    getJobResult: clientMocks.getJobResult,
    humanizeCliError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
    humanizeJobError: (raw: string | null | undefined) => raw ?? '',
    phaseToStep: (phase: string) =>
      phase === 'queued' ? 'waiting' : phase === 'build' ? 'segment' : phase === 'done' ? 'align'
        : phase === 'error' ? 'failed' : phase === 'cancelled' ? 'cancelled' : 'transcribe',
    probeServe: clientMocks.probeServe,
    serveBase: () => 'http://127.0.0.1:8765',
    startParse: clientMocks.startParse,
  }
})
vi.mock('../core/sentences', async () => {
  const actual = await vi.importActual<typeof import('../core/sentences')>('../core/sentences')
  return { validateSentenceJson: vi.fn(actual.validateSentenceJson) }
})
vi.mock('../media/player', () => ({
  SegmentPlayer: class {
    load = vi.fn()
    destroy = vi.fn()
  },
}))
vi.mock('../components/video-zone', () => ({
  mountVideoZone: vi.fn(() => ({ destroy: vi.fn(), video: { className: '' } })),
}))
vi.mock('../storage/repo', () => ({
  confirmSet: vi.fn(async () => undefined),
  getCourse: vi.fn(async () => null),
  importCourse: clientMocks.importCourse,
  saveMediaDraft: vi.fn(async () => 'm1'),
}))

const ping = { tool: 'dictbee-cli', version: '1', model: 'small' }
const BASE = 'http://127.0.0.1:8765'

/** 合法契约夹具（含 30 词句供 summary 词数路径）；L8 最长内容边界由 E2E C0 组覆盖。 */
const validSentenceJson = () => ({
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
  media: { fileName: 'lesson.mp4', durationMs: 10_000, sizeBytes: 10 },
  options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 1, dropLowConf: true },
  sentences: [
    {
      index: 0,
      startMs: 0,
      endMs: 8_000,
      text: Array.from({ length: 30 }, (_, index) => `word${index + 1}`).join(' '),
      source: 'asr',
    },
    { index: 1, startMs: 8_000, endMs: 9_000, text: 'yes.', source: 'asr' },
  ],
})

type Listener = (event: any) => void

function stubRoot() {
  const input = () => ({
    files: null as Array<File> | null,
    value: '',
    click: vi.fn(),
    listeners: new Map<string, Listener[]>(),
    addEventListener(type: string, handler: Listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler])
    },
    fireChange() {
      for (const handler of this.listeners.get('change') ?? []) handler({ target: this })
    },
  })
  const fileIn = input()
  const jsonIn = input()
  const clickHandlers: Listener[] = []
  const refs = new Map<string, { dataset: Record<string, string>; innerHTML: string }>()
  refs.set('page', { dataset: {}, innerHTML: '' })
  refs.set('card', { dataset: {}, innerHTML: '' })
  refs.set('steps', { dataset: {}, innerHTML: '' })
  refs.set('player', { dataset: {}, innerHTML: '' })
  const root = {
    isConnected: true,
    innerHTML: '',
    scrollTop: 0,
    fileIn,
    jsonIn,
    clickHandlers,
    addEventListener(type: string, handler: Listener) {
      if (type === 'click') clickHandlers.push(handler)
    },
    querySelector(selector: string): unknown {
      const match = /\[data-ref="([^"]+)"\]/.exec(selector)
      if (!match) return null
      if (match[1] === 'file-in') return fileIn
      if (match[1] === 'json-in') return jsonIn
      return refs.get(match[1]) ?? null
    },
    fireClick(dataset: Record<string, string>) {
      const target = {
        closest: (sel: string) => (sel === '[data-act]' ? { dataset, hasAttribute: () => false } : null),
        hasAttribute: () => false,
      }
      for (const handler of clickHandlers) handler({ target })
    },
  } as unknown as HTMLElement & { fileIn: ReturnType<typeof input>; jsonIn: ReturnType<typeof input>; clickHandlers: Listener[]; fireClick: (dataset: Record<string, string>) => void }
  return root
}

const videoFile = (name = 'lesson.mp4', type = 'video/mp4') => new File([new Blob([new Uint8Array([1])])], name, { type })

async function mount(root = stubRoot(), cli: typeof ping | null = ping) {
  ;(clientMocks.probeServe as Mock).mockResolvedValue(cli)
  importScreen(root)
  await vi.advanceTimersByTimeAsync(0)
  return root
}

async function pick(root: ReturnType<typeof stubRoot>, file = videoFile()) {
  root.fileIn.files = [file]
  root.fileIn.fireChange()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
  return file
}

const card = (root: ReturnType<typeof stubRoot>) =>
  (root as unknown as { querySelector(selector: string): { innerHTML: string } | null }).querySelector('[data-ref="card"]')!.innerHTML

const pageState = (root: ReturnType<typeof stubRoot>) =>
  String((root as unknown as { querySelector(selector: string): { dataset: Record<string, string> } | null })
    .querySelector('[data-ref="page"]')?.dataset.state ?? '')

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  ;(clientMocks.startParse as Mock).mockResolvedValue({ jobId: 'j1' })
  ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'transcribe', pct: 0 })
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:media'),
    revokeObjectURL: vi.fn(),
  })
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('location', { hash: '#/import' })
  vi.stubGlobal('document', {
    activeElement: null,
    createElement(tag: string) {
      if (tag !== 'video') return { className: '' }
      const media: { duration: number; preload: string; onloadedmetadata: (() => void) | null; onerror: (() => void) | null } = {
        duration: 10,
        preload: '',
        onloadedmetadata: null,
        onerror: null,
      }
      Object.defineProperty(media, 'src', {
        set() {
          queueMicrotask(() => media.onloadedmetadata?.())
        },
      })
      return media
    },
  } as unknown as Document)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('导入编排 · 自动解析状态机', () => {
  it('选文件即保存草稿并自动上传解析，不需要点开始（IMP-001）', async () => {
    const repo = await import('../storage/repo')
    const root = await mount()
    const file = await pick(root)
    expect(repo.saveMediaDraft).toHaveBeenCalledWith(file, { durationMs: 10_000 })
    expect(pageState(root)).toBe('parsing')
    expect(clientMocks.startParse).toHaveBeenCalledWith(BASE, file, 'lesson.mp4', {}, expect.anything())
    expect(card(root)).toContain('正在自动解析')
    expect(card(root)).toContain('等待解析开始')
  })

  it('CLI 不可达时停在 ready/autoParsePending；探通后自动开跑（IMP-001）', async () => {
    const root = await mount(stubRoot(), null)
    await pick(root)
    expect(card(root)).toContain('CLI 未连接')
    expect(card(root)).toContain('data-act="reconnect"')
    expect(pageState(root)).toBe('cli-off')
    expect(card(root)).not.toContain('data-progress')
    expect(card(root)).not.toContain('data-progress-list')
    expect(clientMocks.startParse).not.toHaveBeenCalled()
    ;(clientMocks.probeServe as Mock).mockResolvedValue(ping)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
    expect(card(root)).toContain('正在自动解析')
  })

  it('取消会中止上传/轮询、调 cancelJob，并回 ready + 已取消解析（IMP-002）', async () => {
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    const signal = (clientMocks.startParse as Mock).mock.calls.at(-1)?.[4] as AbortSignal
    root.fireClick({ act: 'cancel' })
    await vi.advanceTimersByTimeAsync(0)
    expect(signal.aborted).toBe(true)
    expect(clientMocks.cancelJob).toHaveBeenCalledWith(BASE, 'j1')
    expect(card(root)).toContain('已取消解析。')
    expect(card(root)).toContain('未开始解析')
    expect(card(root)).toContain('data-act="remove"')
    expect(card(root)).not.toContain('data-progress')
    expect(card(root)).not.toContain('data-progress-list')
  })

  it('cancelJob 失败不反噬已回退的 ready 态（IMP-002）', async () => {
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    clientMocks.cancelJob.mockRejectedValueOnce(new Error('cancel rpc failed'))
    root.fireClick({ act: 'cancel' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pageState(root)).toBe('ready')
    expect(card(root)).toContain('已取消解析。')
    expect(card(root)).toContain('未开始解析')
    expect(card(root)).not.toContain('data-progress')
    expect(card(root)).not.toContain('data-progress-list')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(clientMocks.getJob).toHaveBeenCalledTimes(1)
  })

  it('重试复用当前 File/Blob，不再弹出文件选择（IMP-004）', async () => {
    const root = await mount()
    const file = await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    root.fireClick({ act: 'cancel' })
    await vi.advanceTimersByTimeAsync(0)
    ;(clientMocks.startParse as Mock).mockClear()
    root.fileIn.click.mockClear()
    root.fireClick({ act: 'parse' })
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.startParse).toHaveBeenCalledWith(BASE, file, 'lesson.mp4', {}, expect.anything())
    expect(root.fileIn.click).not.toHaveBeenCalled()
  })

  it('job error → error 态和人话；保留原文件重试', async () => {
    const root = await mount()
    await pick(root)
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'error', pct: 20, error: '模型未下载' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(card(root)).toContain('解析没有完成')
    expect(card(root)).toContain('模型未下载')
    expect(card(root)).toContain('data-act="parse"')
  })

  it('连续三次找不到任务 → 任务丢失错误，而不是无限轮询', async () => {
    const { CliError } = await import('../cli/client')
    const root = await mount()
    await pick(root)
    ;(clientMocks.getJob as Mock).mockRejectedValue(
      new CliError('http', 'job 不存在：j1（serve 重启后内存 job 会丢失，请重传）', 404),
    )
    await vi.advanceTimersByTimeAsync(3_000)
    expect(clientMocks.getJob).toHaveBeenCalledTimes(3)
    expect(card(root)).toContain('解析任务丢失')
  })

  it('done 链路取结果、过契约校验、导入课程，并给双出口（IMP-005）', async () => {
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    const json = validSentenceJson()
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue(json)
    ;(clientMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-1', created: true, warnings: [] })
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.getJobResult).toHaveBeenCalledWith(BASE, 'j1', expect.anything())
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith(json)
    expect(repo.importCourse).toHaveBeenCalledWith('m1', json)
    expect(card(root)).toContain('自动解析完成')
    expect(card(root)).toContain('data-act="sentences"')
    expect(card(root)).toContain('href="#/sentences/set-1"')
    expect(card(root)).toContain('data-act="dictation"')
  })

  it('直接听写先确认句单，再路由到听写（IMP-005）', async () => {
    const repo = await import('../storage/repo')
    const json = validSentenceJson()
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue(json)
    ;(clientMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-1', created: true, warnings: [] })
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    root.fireClick({ act: 'dictation' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repo.confirmSet).toHaveBeenCalledWith('set-1')
    expect(location.hash).toBe('#/dictation/set-1')
  })

  it('手动 JSON 常驻兜底：校验后导入，无需 CLI job（IMP-006）', async () => {
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    const json = validSentenceJson()
    const root = await mount()
    await pick(root)
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'transcribe', pct: 10 })
    await vi.advanceTimersByTimeAsync(1_000)
    clientMocks.importCourse.mockResolvedValue({ setId: 'set-json', created: true, warnings: [] })
    root.jsonIn.files = [new File([JSON.stringify(json)], 'lesson.sentences.json', { type: 'application/json' })]
    root.jsonIn.fireChange()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith(json)
    expect(repo.importCourse).toHaveBeenCalledWith('m1', json)
    expect(card(root)).toContain('句单已导入（手动 JSON）')
    expect(card(root)).toContain('href="#/sentences/set-json"')
  })

  it('手动 JSON 契约失败显示错误，不落库也不破坏解析态（IMP-006）', async () => {
    const repo = await import('../storage/repo')
    const sentences = await import('../core/sentences')
    const options: Record<string, unknown> = { ...validSentenceJson().options }
    delete options.maxWords
    const json = { ...validSentenceJson(), options }
    const root = await mount()
    await pick(root)
    root.jsonIn.files = [new File([JSON.stringify(json)], 'lesson.sentences.json', { type: 'application/json' })]
    root.jsonIn.fireChange()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith(json)
    expect(repo.importCourse).not.toHaveBeenCalled()
    expect(pageState(root)).toBe('parsing')
    expect(card(root)).toContain('句单没过校验')
    expect(card(root)).toContain('maxWords 缺失或不是 ≥1 的整数')
    expect(card(root)).not.toContain('句单已导入')
  })

  it('移除文件立即撤销 object URL；重选也先撤销旧 URL（IMP-015）', async () => {
    const url = URL as unknown as { revokeObjectURL: Mock; createObjectURL: Mock }
    const root = await mount()
    await pick(root)
    root.fireClick({ act: 'remove' })
    await vi.advanceTimersByTimeAsync(0)
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:media')
    expect(root.innerHTML).toContain('data-act="pick"')
    const second = videoFile('again.mp4')
    await pick(root, second)
    expect(url.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('pagehide 撤销未保存的媒体 URL（IMP-015）', async () => {
    const url = URL as unknown as { revokeObjectURL: Mock; createObjectURL: Mock }
    const root = await mount()
    await pick(root)
    const listener = (window.addEventListener as Mock).mock.calls
      .find(([type]) => type === 'pagehide')?.[1] as (() => void) | undefined
    listener?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:media')
  })

  it('不受支持的容器不建草稿、不启动解析', async () => {
    const repo = await import('../storage/repo')
    const root = await mount()
    await pick(root, videoFile('lesson.mkv', 'video/x-matroska'))
    expect(pageState(root)).toBe('idle')
    expect(card(root)).toContain('data-error')
    expect(card(root)).toContain('先转 mp4')
    expect(repo.saveMediaDraft).not.toHaveBeenCalled()
    expect(clientMocks.startParse).not.toHaveBeenCalled()
  })

  it('导入页不再有任何遮挡区入口（IMP-013）', async () => {
    const root = await mount()
    await pick(root)
    const html = root.innerHTML + card(root)
    expect(html).not.toContain('data-act="mask"')
    expect(html).not.toContain('遮挡区')
  })

  it('解析中掉线 → cli-off / 重连入口；恢复后自动重开解析（STA-010）', async () => {
    const { CliError } = await import('../cli/client')
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
    ;(clientMocks.getJob as Mock).mockRejectedValue(new CliError('unavailable', 'offline'))
    ;(clientMocks.probeServe as Mock).mockResolvedValue(null)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pageState(root)).toBe('cli-off')
    expect(card(root)).toContain('data-act="reconnect"')
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
    ;(clientMocks.probeServe as Mock).mockResolvedValue(ping)
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'transcribe', pct: 0 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(2)
    expect(pageState(root)).toBe('parsing')
  })

  it('解析中手动 JSON 失败不假成功，并取消服务端幽灵 job（IMP-014 / IMP-002）', async () => {
    const repo = await import('../storage/repo')
    const json = validSentenceJson()
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    ;(repo.importCourse as Mock).mockRejectedValue(new Error('storage full'))
    root.jsonIn.files = [new File([JSON.stringify(json)], 'lesson.sentences.json', { type: 'application/json' })]
    root.jsonIn.fireChange()
    await vi.advanceTimersByTimeAsync(0)
    expect(pageState(root)).toBe('parsing')
    expect(card(root)).not.toContain('自动解析完成')
    expect(card(root)).toContain('data-error')
    expect(card(root)).toContain('storage full')
    expect(clientMocks.cancelJob).toHaveBeenCalledWith(BASE, 'j1')
  })

  it('上传飞行中取消后，迟到 jobId 会立即取消服务端 job（IMP-002）', async () => {
    const root = await mount()
    ;(clientMocks.startParse as Mock).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      return { jobId: 'j1' }
    })
    await pick(root)
    root.fireClick({ act: 'cancel' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(clientMocks.cancelJob).toHaveBeenCalledWith(BASE, 'j1')
    expect(pageState(root)).toBe('ready')
  })

  it('草稿保存途中重试复用在途 promise，不重复落同一文件草稿（IMP-001）', async () => {
    const repo = await import('../storage/repo')
    const root = await mount()
    ;(repo.saveMediaDraft as Mock).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      return 'm1'
    })
    await pick(root)
    root.fireClick({ act: 'parse' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(repo.saveMediaDraft).toHaveBeenCalledTimes(1)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
  })

  it('重试连接仍离线给出短反馈（STA-010）', async () => {
    const root = await mount(stubRoot(), null)
    await pick(root)
    clientMocks.probeServe.mockResolvedValue(null)
    root.fireClick({ act: 'reconnect' })
    await vi.advanceTimersByTimeAsync(0)
    expect(card(root)).toContain('仍未连接到本机 CLI')
  })
})
