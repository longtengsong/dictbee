import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { importScreen } from './import'
import * as probeModule from '../media/probe'

const { clientMocks, repoMocks, playerInstances, zoneMock } = vi.hoisted(() => ({
  clientMocks: {
    cancelJob: vi.fn(async () => undefined),
    getJob: vi.fn(),
    getJobResult: vi.fn(),
    importCourse: vi.fn(),
    probeServe: vi.fn(),
    startParse: vi.fn(),
  },
  repoMocks: {
    confirmSet: vi.fn(async () => undefined),
    getCourse: vi.fn(async () => null),
    importCourse: vi.fn(),
    saveMediaDraft: vi.fn(async () => 'm1'),
  },
  playerInstances: [] as Array<{ load: Mock; destroy: Mock }>,
  zoneMock: { mountVideoZone: vi.fn() },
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
    humanizeCliError: (error: unknown) => (error instanceof Error ? error.message : String(error)),
    humanizeJobError: (raw: string | null | undefined) => raw ?? '',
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
    constructor() {
      playerInstances.push(this as unknown as { load: Mock; destroy: Mock })
    }
  },
}))
vi.mock('../components/video-zone', () => zoneMock)
vi.mock('../media/probe', () => ({ probeMedia: vi.fn() }))
vi.mock('../storage/repo', () => repoMocks)

const probeMedia = vi.mocked(probeModule.probeMedia)

const ping = { tool: 'dictbee-cli', version: '1', model: 'small' }
const BASE = 'http://127.0.0.1:8765'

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
      text: 'one two three',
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
  const refs = new Map<string, { dataset: Record<string, string>; innerHTML: string; remove?: Mock; insertAdjacentHTML?: Mock }>()
  refs.set('page', { dataset: {}, innerHTML: '' })
  refs.set('card', { dataset: {}, innerHTML: '' })
  refs.set('steps', { dataset: {}, innerHTML: '' })
  refs.set('player', { dataset: {}, innerHTML: '' })
  refs.set('drop-foot', { dataset: {}, innerHTML: '', remove: vi.fn() })
  refs.get('player')!.insertAdjacentHTML = vi.fn((_: string, html: string) => {
    refs.get('drop-foot')!.innerHTML = html
  })
  const root = {
    isConnected: true,
    innerHTML: '',
    scrollTop: 0,
    fileIn,
    jsonIn,
    playerHost: refs.get('player'),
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
        closest: (selector: string) => (selector === '[data-act]' ? { dataset, hasAttribute: () => false } : null),
        hasAttribute: () => false,
      }
      for (const handler of clickHandlers) handler({ target })
    },
  } as unknown as HTMLElement & {
    fileIn: ReturnType<typeof input>
    jsonIn: ReturnType<typeof input>
    playerHost: { dataset: Record<string, string>; innerHTML: string }
    clickHandlers: Listener[]
    fireClick: (dataset: Record<string, string>) => void
  }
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

const playerInsert = (root: ReturnType<typeof stubRoot>) =>
  (root.playerHost as unknown as { insertAdjacentHTML: Mock }).insertAdjacentHTML

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  probeMedia.mockResolvedValue({ playable: true, hasVideo: true, durationMs: 10_000, reason: null })
  ;(clientMocks.startParse as Mock).mockResolvedValue({ jobId: 'j1' })
  ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'transcribe', pct: 0 })
  zoneMock.mountVideoZone.mockImplementation(() => ({ destroy: vi.fn(), video: { className: '' } }))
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
  vi.stubGlobal('document', { activeElement: null } as unknown as Document)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('导入编排 · 可播放探测（IMP-016）', () => {
  it('probe pending 期间显示检查提示，不挂视频区、不建草稿、不起解析', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    probeMedia.mockImplementationOnce(() => gate.then(() => ({
      playable: true,
      hasVideo: true,
      durationMs: 10_000,
      reason: null,
    })))
    const root = await mount()
    await pick(root)
    expect(root.playerHost.innerHTML).toContain('probe-hint')
    expect(root.playerHost.innerHTML).toContain('正在检查这个文件能否播放…')
    expect(root.playerHost.innerHTML).not.toContain('data-media')
    expect(repoMocks.saveMediaDraft).not.toHaveBeenCalled()
    expect(clientMocks.startParse).not.toHaveBeenCalled()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
  })

  it('可播放更新 duration/hasVideo，草稿带 kind，自动解析并先挂视频区再 load', async () => {
    const root = await mount()
    const file = await pick(root)
    expect(repoMocks.saveMediaDraft).toHaveBeenCalledWith(file, { durationMs: 10_000, kind: 'video' })
    expect(clientMocks.startParse).toHaveBeenCalledWith(BASE, file, 'lesson.mp4', {}, expect.anything())
    expect(pageState(root)).toBe('parsing')
    expect(zoneMock.mountVideoZone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mediaKind: 'video' }),
    )
    expect(playerInstances.at(-1)!.load).toHaveBeenCalledWith('blob:media', 0, 10_000)
    const mountOrder = (zoneMock.mountVideoZone as Mock).mock.invocationCallOrder.at(-1)!
    const loadOrder = playerInstances.at(-1)!.load.mock.invocationCallOrder.at(-1)!
    expect(mountOrder).toBeLessThan(loadOrder)
  })

  it('hasVideo=false 视频区收到 audio，草稿也写 audio', async () => {
    probeMedia.mockResolvedValue({ playable: true, hasVideo: false, durationMs: 10_000, reason: null })
    const root = await mount()
    const file = await pick(root)
    expect(zoneMock.mountVideoZone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mediaKind: 'audio' }),
    )
    expect(repoMocks.saveMediaDraft).toHaveBeenCalledWith(file, { durationMs: 10_000, kind: 'audio' })
  })

  it('不可播放进入 unplayable，不建草稿不起解析，给出仍然解析入口', async () => {
    probeMedia.mockResolvedValue({ playable: false, hasVideo: false, durationMs: 0, reason: 'error' })
    const root = await mount()
    await pick(root)
    expect(pageState(root)).toBe('unplayable')
    expect(card(root)).toContain('这个文件浏览器放不出')
    expect(card(root)).toContain('data-act="parse-anyway"')
    expect(card(root)).toContain('仍然解析')
    expect(zoneMock.mountVideoZone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mediaKind: 'none' }),
    )
    expect(repoMocks.saveMediaDraft).not.toHaveBeenCalled()
    expect(clientMocks.startParse).not.toHaveBeenCalled()
  })

  it('unplayable 不叠加 cli-off', async () => {
    probeMedia.mockResolvedValue({ playable: false, hasVideo: false, durationMs: 0, reason: 'timeout' })
    const root = await mount(stubRoot(), null)
    await pick(root)
    expect(pageState(root)).toBe('unplayable')
    expect(card(root)).not.toContain('CLI 未就绪')
    expect(card(root)).not.toContain('data-act="reconnect"')
  })

  it('点仍然解析走草稿链与自动解析', async () => {
    probeMedia.mockResolvedValue({ playable: false, hasVideo: false, durationMs: 0, reason: 'error' })
    const root = await mount()
    const file = await pick(root, videoFile('lesson.mkv', 'video/x-matroska'))
    root.fireClick({ act: 'parse-anyway' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.saveMediaDraft).toHaveBeenCalledWith(file, { durationMs: 0, kind: 'audio' })
    expect(clientMocks.startParse).toHaveBeenCalledWith(BASE, file, 'lesson.mkv', {}, expect.anything())
    expect(pageState(root)).toBe('parsing')
  })

  it('探测超时按画面轨未知处理：预览 video，仍然解析草稿也是 video', async () => {
    probeMedia.mockResolvedValue({ playable: false, hasVideo: false, durationMs: 0, reason: 'timeout' })
    const root = await mount()
    const file = await pick(root, videoFile('lesson.mkv', 'video/x-matroska'))
    expect(zoneMock.mountVideoZone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mediaKind: 'video' }),
    )

    root.fireClick({ act: 'parse-anyway' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.saveMediaDraft).toHaveBeenCalledWith(file, { durationMs: 0, kind: 'video' })
    expect(pageState(root)).toBe('parsing')
  })

  it('扩展名黑名单已删：.mkv 只要浏览器可播就走完整导入', async () => {
    const root = await mount()
    const file = await pick(root, videoFile('lesson.mkv', 'video/x-matroska'))
    expect(pageState(root)).toBe('parsing')
    expect(clientMocks.startParse).toHaveBeenCalledWith(BASE, file, 'lesson.mkv', {}, expect.anything())
    expect(card(root)).not.toContain('先转 mp4')
  })

  it('文案统一素材术语', async () => {
    const root = await mount()
    expect(root.innerHTML).toContain('选素材文件')
    expect(root.innerHTML).toContain('素材预览')
  })

  it('草稿保存配额错误展示清理课程库的引导文案', async () => {
    const quotaError = Object.assign(new Error('storage quota exceeded'), { name: 'QuotaExceededError' })
    ;(repoMocks.saveMediaDraft as Mock).mockRejectedValueOnce(quotaError)
    const root = await mount()
    await pick(root)
    expect(pageState(root)).toBe('error')
    expect(card(root)).toContain('浏览器存储空间已满，视频没能保存。')
    expect(card(root)).toContain('请到课程库删除不再使用的课程后重试，或换更小的视频。')
  })

  it('草稿保存错误仅 message 含 quota 也识别为配额错误', async () => {
    const quotaError = Object.assign(new Error('the quota has been exceeded'), { name: 'UnknownError' })
    ;(repoMocks.saveMediaDraft as Mock).mockRejectedValueOnce(quotaError)
    const root = await mount()
    await pick(root)
    expect(pageState(root)).toBe('error')
    expect(card(root)).toContain('浏览器存储空间已满，视频没能保存。')
  })
})

describe('导入编排 · 完成链路（IMP-014）', () => {
  it('done 链路取结果、过契约校验、导入课程，并给双出口', async () => {
    const sentences = await import('../core/sentences')
    const json = validSentenceJson()
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue(json)
    ;(repoMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-1', created: true, warnings: [] })
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(clientMocks.getJobResult).toHaveBeenCalledWith(BASE, 'j1', expect.anything())
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith(json)
    expect(repoMocks.importCourse).toHaveBeenCalledWith('m1', json)
    expect(card(root)).toContain('解析完成')
    expect(card(root)).toContain('data-act="sentences"')
    expect(card(root)).toContain('href="#/sentences/set-1"')
    expect(card(root)).toContain('data-act="dictation"')
  })

  it('解析完成标题不使用旧「自动解析完成」', async () => {
    const json = validSentenceJson()
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue(json)
    ;(repoMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-1', created: true, warnings: [] })
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(card(root)).toContain('解析完成')
    expect(card(root)).not.toContain('自动解析完成')
  })
})

describe('导入编排 · 解析状态机回归保护', () => {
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

  it('直接听写先确认句单，再路由到听写（IMP-005）', async () => {
    const json = validSentenceJson()
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100 })
    ;(clientMocks.getJobResult as Mock).mockResolvedValue(json)
    ;(repoMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-1', created: true, warnings: [] })
    const root = await mount()
    await pick(root)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    root.fireClick({ act: 'dictation' })
    await vi.advanceTimersByTimeAsync(0)
    expect(repoMocks.confirmSet).toHaveBeenCalledWith('set-1')
    expect(location.hash).toBe('#/dictation/set-1')
  })

  it('手动 JSON 常驻兜底：校验后导入，无需 CLI job（IMP-006）', async () => {
    const sentences = await import('../core/sentences')
    const json = validSentenceJson()
    const root = await mount()
    await pick(root)
    ;(clientMocks.getJob as Mock).mockResolvedValue({ phase: 'transcribe', pct: 10 })
    await vi.advanceTimersByTimeAsync(1_000)
    ;(repoMocks.importCourse as Mock).mockResolvedValue({ setId: 'set-json', created: true, warnings: [] })
    root.jsonIn.files = [new File([JSON.stringify(json)], 'lesson.sentences.json', { type: 'application/json' })]
    root.jsonIn.fireChange()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(sentences.validateSentenceJson).toHaveBeenCalledWith(json)
    expect(repoMocks.importCourse).toHaveBeenCalledWith('m1', json)
    expect(card(root)).toContain('句单已导入（手动 JSON）')
    expect(card(root)).toContain('href="#/sentences/set-json"')
  })

  it('手动 JSON 契约失败显示错误，不落库也不破坏解析态（IMP-006）', async () => {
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
    expect(repoMocks.importCourse).not.toHaveBeenCalled()
    expect(pageState(root)).toBe('parsing')
    expect(card(root)).toContain('句单没过校验')
    expect(card(root)).toContain('maxWords 缺失或不是 ≥1 的整数')
    expect(card(root)).not.toContain('句单已导入')
  })

  it('移除 / 重选 / pagehide 撤销 object URL（IMP-015）', async () => {
    const url = URL as unknown as { revokeObjectURL: Mock; createObjectURL: Mock }
    const root = await mount()
    await pick(root)
    await pick(root, videoFile('again.mp4'))
    expect(url.revokeObjectURL).toHaveBeenNthCalledWith(1, 'blob:media')
    expect(url.createObjectURL).toHaveBeenNthCalledWith(2, expect.any(File))

    const pagehideListener = (window.addEventListener as Mock).mock.calls
      .find(([type]) => type === 'pagehide')?.[1] as (() => void) | undefined
    pagehideListener?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(url.revokeObjectURL).toHaveBeenNthCalledWith(2, 'blob:media')

    await pick(root, videoFile('third.mp4'))
    root.fireClick({ act: 'remove' })
    await vi.advanceTimersByTimeAsync(0)
    expect(url.revokeObjectURL).toHaveBeenNthCalledWith(3, 'blob:media')
    expect(root.innerHTML).toContain('data-act="pick"')
  })

  it('导入页不再有任何遮挡区入口（IMP-013）', async () => {
    const root = await mount()
    await pick(root)
    const html = root.innerHTML + card(root)
    expect(html).not.toContain('data-act="mask"')
    expect(html).not.toContain('遮挡区')
  })

  it('解析中掉线 → cli-off → 恢复自动重开解析（STA-010）', async () => {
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

  it('上传飞行中取消后，迟到 jobId 立即取消服务端 job（IMP-002）', async () => {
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
    const root = await mount()
    ;(repoMocks.saveMediaDraft as Mock).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      return 'm1'
    })
    await pick(root)
    root.fireClick({ act: 'parse' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(repoMocks.saveMediaDraft).toHaveBeenCalledTimes(1)
    expect(clientMocks.startParse).toHaveBeenCalledTimes(1)
  })
})

describe('导入编排 · 空态页脚与反馈卡片', () => {
  it('idle 初始只插入空态页脚，不重复追加', () => {
    const root = stubRoot()
    const insertAdjacentHTML = playerInsert(root)
    importScreen(root)
    expect(insertAdjacentHTML).toHaveBeenCalledTimes(1)
    expect(insertAdjacentHTML).toHaveBeenCalledWith(
      'afterend',
      expect.stringContaining('data-ref="drop-foot"'),
    )
  })

  it('选素材后移除空态页脚，且不再插入（IMP-006）', async () => {
    const root = await mount()
    const insertAdjacentHTML = playerInsert(root)
    const foot = root.querySelector('[data-ref="drop-foot"]') as unknown as { remove: Mock } | null
    insertAdjacentHTML.mockClear()
    foot?.remove.mockClear()
    await pick(root)
    expect(foot?.remove).toHaveBeenCalled()
    expect(insertAdjacentHTML).not.toHaveBeenCalled()
  })

  it('无文件 cli-off 移除空态页脚，不重新插入（IMP-006）', async () => {
    const root = stubRoot()
    ;(clientMocks.probeServe as Mock).mockResolvedValue(null)
    importScreen(root)
    const insertAdjacentHTML = playerInsert(root)
    const foot = root.querySelector('[data-ref="drop-foot"]') as unknown as { remove: Mock } | null
    insertAdjacentHTML.mockClear()
    foot?.remove.mockClear()
    await vi.advanceTimersByTimeAsync(0)
    expect(pageState(root)).toBe('cli-off')
    expect(foot?.remove).toHaveBeenCalledTimes(1)
    expect(insertAdjacentHTML).not.toHaveBeenCalled()
  })

  it('idle 无草稿时手动 JSON 的提示不被空卡片吞掉', async () => {
    const root = await mount()
    root.jsonIn.files = [new File(['{}'], 'lesson.sentences.json', { type: 'application/json' })]
    root.jsonIn.fireChange()
    await vi.advanceTimersByTimeAsync(0)
    expect(pageState(root)).toBe('idle')
    expect(card(root)).toContain('先选择素材文件')
    expect(playerInsert(root).mock.calls.at(-1)?.[1]).toEqual(
      expect.stringContaining('data-ref="drop-foot"'),
    )
    expect(playerInsert(root).mock.calls.at(-1)?.[1]).toEqual(
      expect.stringContaining('data-act="json"'),
    )
  })

  it('无文件重连探测返回异常响应时保持 idle/cli-off 并展示人话提示', async () => {
    const { CliError } = await import('../cli/client')
    const root = await mount(stubRoot(), null)
    const message = `${BASE} 上探测到的不是 DictBee CLI（端口被其他程序占用？）`
    ;(clientMocks.probeServe as Mock).mockRejectedValueOnce(new CliError('bad-response', message))
    root.fireClick({ act: 'reconnect' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pageState(root)).toBe('cli-off')
    expect(card(root)).not.toContain('解析没有完成')
    expect(card(root)).toContain(message)
  })

  it('无文件重连失败后，自动探针恢复 CLI 时清除旧提示', async () => {
    const root = await mount(stubRoot(), null)
    root.fireClick({ act: 'reconnect' })
    await vi.advanceTimersByTimeAsync(0)
    expect(card(root)).toContain('仍未连接')
    ;(clientMocks.probeServe as Mock).mockResolvedValue(ping)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pageState(root)).not.toBe('cli-off')
    expect(card(root)).not.toContain('仍未连接')
    expect(playerInsert(root).mock.calls.at(-1)?.[1]).toEqual(
      expect.stringContaining('data-service="on"'),
    )
  })
})
