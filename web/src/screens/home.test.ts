/**
 * U5 回归单测（home.ts 轮询 · 缺陷「解析完成时不在导入页 → 句单永不导入」）：
 * job 完成即离开 GET /api/jobs 未完成列表（server 只列未完成）——旧实现 home 卡 miss
 * PARSE_MISS_LIMIT 次 → 误判「解析失败·任务丢失」，/result 无人取、句单永不落库。
 * 修复后：applyJobs 记住 jobId；tick 发现 job 消失先 GET /api/jobs/:id → /result →
 * importCourse 落库 → 卡转「待核对」；取不到（jobId 没记上/终态非 done）才判失败。
 *
 * 环境 node（无 DOM 包）：home 的 render 只需要 root.innerHTML / firstElementChild 哨兵 /
 * onclick 存根；cli/client 与 storage/repo 整模块 mock（fetch 与 IndexedDB 均不打真）。
 * 可用性修复面（「导入的视频应该允许删除」入口显式化）：删除确认文案明确级联后果；
 * 解析中卡删除先 cancelJob（serve 可达才调；409/不可达吞掉照删）再 deleteMedia。
 * 卡片「⬇ 导出」：data-act=export-json 委托 → exportAndDownload(setId, 文件名去扩展名)，
 * 与句单编辑页导出同出口；解析中卡无句单不出入口，导出错被吞掉不炸页。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

vi.mock('../cli/client', () => {
  class CliError extends Error {
    constructor(
      public kind: 'unavailable' | 'http' | 'bad-response',
      message: string,
    ) {
      super(message)
      this.name = 'CliError'
    }
  }
  return {
    CliError,
    POLL_INTERVAL_MS: 1000,
    serveBase: () => 'http://127.0.0.1:8765',
    listJobs: vi.fn(),
    getJob: vi.fn(),
    getJobResult: vi.fn(),
    cancelJob: vi.fn(),
  }
})
vi.mock('../core/sentences', () => ({
  validateSentenceJson: vi.fn(() => ({ ok: true, data: { format: 'dictbee.sentences', stub: true } })),
}))
vi.mock('../storage/repo', () => ({
  listMedia: vi.fn(),
  getCourse: vi.fn(),
  importCourse: vi.fn(),
  deleteMedia: vi.fn(),
}))
// home「⬇ 导出」复用句单编辑页出口：mock 掉 io（其真实模块会 import repo 的 exportSetJson/confirmSet，
// 不在本文件的 repo mock 工厂里），导出行为断言落在 exportAndDownload 的调用参数上
vi.mock('./sentences-edit.io', () => ({ exportAndDownload: vi.fn(), confirmAndGo: vi.fn() }))

// node 环境可能没有 navigator（loadStorage 读 navigator.storage 探针）→ 补最小存根
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', { value: { storage: {} }, configurable: true })
}

const mediaRow = (id: string) => ({
  id,
  fileName: 'unit4-modal.mp4',
  kind: 'video',
  mime: 'video/mp4',
  durationMs: 192000,
  sizeBytes: 1024,
  blob: new Blob(),
  createdAt: Date.now(),
})
const draftCourse = (id: string) => ({ media: mediaRow(id), set: null, segments: [] })
const builtCourse = (id: string) => ({
  media: mediaRow(id),
  set: {
    id,
    mediaId: id,
    format: 'dictbee.sentences',
    version: 1,
    generator: { tool: 'dictbee-prep', toolVersion: '0.1.0', engine: 'faster-whisper', model: 'small', language: 'en', device: 'cpu', computeType: 'int8' },
    options: { gapMs: 600, maxWords: 30, maxSec: 20, minWords: 3 },
    sentenceCount: 1,
    confirmed: false,
    createdAt: Date.now(),
    lastActiveAt: 0,
  },
  segments: [
    {
      id: `${id}-s0`, setId: id, mediaId: id, index: 0, startMs: 0, endMs: 4000,
      text: 'Where is the bee?', textSource: 'asr', boundaryAdjusted: false,
      status: 'unstarted', attemptsCount: 0, hintsUsed: 0, lastActiveAt: 0,
    },
  ],
})

/** home 渲染只需这三个成员；firstElementChild 哨兵恒连（模拟仍挂载） */
const stubRoot = (): HTMLElement =>
  ({ innerHTML: '', firstElementChild: { isConnected: true }, onclick: null }) as unknown as HTMLElement

describe('U5 轮询回归：job 消失 ≠ 任务丢失（先取结果落库）', () => {
  let homeView: (root: HTMLElement) => void
  let client: typeof import('../cli/client')
  let repo: typeof import('../storage/repo')

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks() // mock 工厂单例：跨用例清调用史（resetModules 不重建 vi.fn 实例）
    vi.resetModules()
    ;({ homeView } = await import('./home'))
    client = await import('../cli/client')
    repo = await import('../storage/repo')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('复现路径：解析中回 home → job 完成（离开未完成列表）→ 卡转「待核对」而非「解析失败」', async () => {
    const root = stubRoot()
    let imported = false
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m1')])
    ;(repo.getCourse as Mock).mockImplementation(async (id: string) => (imported ? builtCourse(id) : draftCourse(id)))
    ;(repo.importCourse as Mock).mockImplementation(async () => {
      imported = true
      return { mediaId: 'm1', setId: 'm1', created: true, warnings: [] }
    })
    let jobsCalls = 0
    ;(client.listJobs as Mock).mockImplementation(async () => {
      jobsCalls += 1
      return jobsCalls <= 2 // 前 2 次（mount refresh + 第 1 tick）job 在解析；之后完成、离开未完成列表
        ? [{ jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 }]
        : []
    })
    ;(client.getJob as Mock).mockResolvedValue({ phase: 'done', pct: 100, etaSec: null })
    ;(client.getJobResult as Mock).mockResolvedValue({ format: 'dictbee.sentences', stub: true })

    homeView(root)
    await vi.advanceTimersByTimeAsync(0) // mount refresh：卡 = 解析中 42%，并记住 jobId=j1
    expect(root.innerHTML).toContain('解析中 42%')
    expect(client.getJob).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000) // tick1：job 仍在
    expect(root.innerHTML).toContain('解析中')

    await vi.advanceTimersByTimeAsync(1000) // tick2：job 消失 → 恢复链取结果落库
    await vi.advanceTimersByTimeAsync(0)
    expect(client.getJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1')
    expect(client.getJobResult).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1')
    expect(repo.importCourse).toHaveBeenCalledWith('m1', expect.objectContaining({ stub: true }))
    expect(root.innerHTML).toContain('待核对')
    expect(root.innerHTML).not.toContain('解析失败')

    const callsAfterDone = (client.listJobs as Mock).mock.calls.length
    await vi.advanceTimersByTimeAsync(3500) // 落库后无解析中卡 → 轮询停表
    expect((client.listJobs as Mock).mock.calls.length).toBe(callsAfterDone)
  })

  it('jobId 没记上（job 从未出现过）→ 照旧按任务丢失判「解析失败」，不误导入', async () => {
    const { PARSE_MISS_LIMIT } = await import('./home')
    const root = stubRoot()
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m2')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m2'))
    ;(client.listJobs as Mock).mockResolvedValue([]) // serve 活着但 job 列表里从来没有这张卡

    homeView(root)
    await vi.advanceTimersByTimeAsync(1000 * (PARSE_MISS_LIMIT + 3)) // mount+tick 共计 miss 超 LIMIT
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析失败')
    expect(client.getJob).not.toHaveBeenCalled()
    expect(repo.importCourse).not.toHaveBeenCalled()
  })

  it('记住了 jobId 但终态非 done（serve 重启 404）→ 判失败，不拿旧 id 反复重取', async () => {
    const { PARSE_MISS_LIMIT } = await import('./home')
    const { CliError } = client
    const root = stubRoot()
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m3')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m3'))
    let jobsCalls = 0
    ;(client.listJobs as Mock).mockImplementation(async () => {
      jobsCalls += 1
      return jobsCalls <= 2 ? [{ jobId: 'j9', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 10 }] : []
    })
    ;(client.getJob as Mock).mockRejectedValue(new CliError('http', 'job 不存在：j9'))

    homeView(root)
    await vi.advanceTimersByTimeAsync(1000) // tick1：job 在 → 记住 j9
    await vi.advanceTimersByTimeAsync(1000) // tick2：job 消失 → 取 j9 → 404 → 判不可恢复
    await vi.advanceTimersByTimeAsync(1000 * (PARSE_MISS_LIMIT + 2)) // miss 记满 → 解析失败
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析失败')
    expect(client.getJob).toHaveBeenCalledTimes(1) // 只试一次，不拿旧 id 无限重取
    expect(repo.importCourse).not.toHaveBeenCalled()
  })
})

/** 触发卡片删除：模拟点击 [data-del]（render 的根级 onclick 委托） */
function clickDel(root: HTMLElement, dataset: Record<string, string>): void {
  const target = { closest: (sel: string) => (sel === '[data-del]' ? { dataset } : null) }
  root.onclick?.({ target } as unknown as PointerEvent)
}

/** 触发卡片导出：模拟点击 [data-act]（render 的根级 onclick 委托，同 clickDel 口径） */
function clickAct(root: HTMLElement, dataset: Record<string, string>): void {
  const target = { closest: (sel: string) => (sel === '[data-act]' ? { dataset } : null) }
  root.onclick?.({ target } as unknown as PointerEvent)
}

describe('卡片「⬇ 导出」（素材库直接导出句单：委托 sentences-edit.io 的 exportAndDownload）', () => {
  let homeView: (root: HTMLElement) => void
  let client: typeof import('../cli/client')
  let repo: typeof import('../storage/repo')
  let io: typeof import('./sentences-edit.io')

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.resetModules()
    ;({ homeView } = await import('./home'))
    client = await import('../cli/client')
    repo = await import('../storage/repo')
    io = await import('./sentences-edit.io')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** 已建句单卡（confirmed=false → 待核对态）挂载 */
  async function mountBuilt(root: HTMLElement): Promise<void> {
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m1')])
    ;(repo.getCourse as Mock).mockResolvedValue(builtCourse('m1'))
    ;(io.exportAndDownload as Mock).mockResolvedValue({ sentences: [] })
    homeView(root)
    await vi.advanceTimersByTimeAsync(0)
  }

  it('已建句单卡渲染「⬇ 导出」；点击 → exportAndDownload(setId, 文件名去扩展名)，不影响删除链路', async () => {
    const root = stubRoot()
    await mountBuilt(root)
    expect(root.innerHTML).toContain('data-act="export-json"')
    expect(root.innerHTML).toContain('data-set-id="m1"')
    expect(root.innerHTML).toContain('data-base="unit4-modal"')

    clickAct(root, { act: 'export-json', setId: 'm1', base: 'unit4-modal' })
    await vi.advanceTimersByTimeAsync(0)
    expect(io.exportAndDownload).toHaveBeenCalledTimes(1)
    expect(io.exportAndDownload).toHaveBeenCalledWith('m1', 'unit4-modal')
    expect(repo.deleteMedia).not.toHaveBeenCalled() // 不串到删除分支
    expect(root.innerHTML).toContain('data-del="m1"') // 无重绘、卡片原样
  })

  it('解析中卡（无句单）不渲染导出按钮', async () => {
    const root = stubRoot()
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m1')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m1'))
    ;(client.listJobs as Mock).mockResolvedValue([])
    homeView(root)
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).not.toContain('data-act="export-json"')
    expect(root.innerHTML).toContain('data-del="m1"')
  })

  it('exportAndDownload 抛错（契约校验失败）→ 吞掉，不产生未处理拒绝、页面不崩', async () => {
    const root = stubRoot()
    await mountBuilt(root)
    ;(io.exportAndDownload as Mock).mockRejectedValue(new Error('句单契约校验失败'))

    clickAct(root, { act: 'export-json', setId: 'm1', base: 'unit4-modal' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('data-act="export-json"') // 卡片仍在，无白屏
  })
})

describe('删除课程（可用性修复：确认文案明确后果 + 解析中先 cancelJob）', () => {
  let homeView: (root: HTMLElement) => void
  let client: typeof import('../cli/client')
  let repo: typeof import('../storage/repo')

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.resetModules()
    ;({ homeView } = await import('./home'))
    client = await import('../cli/client')
    repo = await import('../storage/repo')
    vi.stubGlobal('confirm', vi.fn(() => true))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  /** 解析中卡挂载：serve 可达、job j1 在解析（记住 jobId） */
  async function mountParsing(root: HTMLElement): Promise<void> {
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m1')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m1'))
    ;(client.listJobs as Mock).mockResolvedValue([
      { jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 },
    ])
    homeView(root)
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析中 42%')
  }

  it('解析中卡删除：确认文案明确级联后果 → 先 cancelJob 再 deleteMedia → 卡片消失、轮询停表', async () => {
    const root = stubRoot()
    await mountParsing(root)
    expect(root.innerHTML).toContain('data-job="j1"') // 入口显式化：解析中卡删除按钮带 jobId
    ;(repo.deleteMedia as Mock).mockImplementation(async () => {
      ;(repo.listMedia as Mock).mockResolvedValue([]) // 级联后列表为空
    })

    clickDel(root, { del: 'm1', name: 'unit4-modal', job: 'j1' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    const msg = (confirm as unknown as Mock).mock.calls[0][0] as string
    expect(msg).toContain('删除后该课视频引用、句单、听写记录将一并清除')
    expect(msg).toContain('视频文件本身不受影响，仍在你电脑上')
    expect(client.cancelJob).toHaveBeenCalledWith('http://127.0.0.1:8765', 'j1')
    expect(repo.deleteMedia).toHaveBeenCalledWith('m1')
    // 先停本机解析任务，再级联删数据
    expect((client.cancelJob as Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (repo.deleteMedia as Mock).mock.invocationCallOrder[0],
    )
    expect(root.innerHTML).not.toContain('unit4-modal') // 卡片消失（空态）
    const calls = (client.listJobs as Mock).mock.calls.length
    await vi.advanceTimersByTimeAsync(3500)
    expect((client.listJobs as Mock).mock.calls.length).toBe(calls) // 无解析中卡 → 轮询停表
  })

  it('cancelJob 409（job 已结束）→ 吞掉照删，不挡删除', async () => {
    const root = stubRoot()
    await mountParsing(root)
    ;(client.cancelJob as Mock).mockRejectedValue(new client.CliError('http', '服务返回 409'))
    ;(repo.deleteMedia as Mock).mockImplementation(async () => {
      ;(repo.listMedia as Mock).mockResolvedValue([])
    })

    clickDel(root, { del: 'm1', name: 'unit4-modal', job: 'j1' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(repo.deleteMedia).toHaveBeenCalledWith('m1')
    expect(root.innerHTML).not.toContain('unit4-modal')
  })

  it('serve 不可达（cliUp=false）删除解析中卡：跳过 cancelJob，仍删除', async () => {
    const root = stubRoot()
    ;(repo.listMedia as Mock).mockResolvedValue([mediaRow('m1')])
    ;(repo.getCourse as Mock).mockResolvedValue(draftCourse('m1'))
    ;(client.listJobs as Mock).mockRejectedValue(new client.CliError('unavailable', '连不上本机解析服务'))
    homeView(root)
    await vi.advanceTimersByTimeAsync(0)
    expect(root.innerHTML).toContain('解析失败')
    ;(repo.deleteMedia as Mock).mockImplementation(async () => {
      ;(repo.listMedia as Mock).mockResolvedValue([])
    })

    clickDel(root, { del: 'm1', name: 'unit4-modal' }) // 失败卡无 data-job
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(client.cancelJob).not.toHaveBeenCalled()
    expect(repo.deleteMedia).toHaveBeenCalledWith('m1')
    expect(root.innerHTML).not.toContain('unit4-modal')
  })

  it('confirm 取消 → 不 cancelJob 不删除', async () => {
    const root = stubRoot()
    await mountParsing(root)
    ;(confirm as unknown as Mock).mockReturnValue(false)

    clickDel(root, { del: 'm1', name: 'unit4-modal', job: 'j1' })
    await vi.advanceTimersByTimeAsync(0)

    expect(client.cancelJob).not.toHaveBeenCalled()
    expect(repo.deleteMedia).not.toHaveBeenCalled()
    expect(root.innerHTML).toContain('unit4-modal') // 卡片仍在
  })
})
