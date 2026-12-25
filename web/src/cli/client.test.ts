import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CliError,
  DEFAULT_PORT,
  PROBE_INTERVAL_MS,
  cancelJob,
  getJob,
  getJobResult,
  humanizeCliError,
  humanizeJobError,
  listJobs,
  phaseToStep,
  probeServe,
  serveBase,
  serveProbeBases,
  SERVE_JOB_MISSING_TEXT,
  startParse,
} from './client'

const BASE = serveBase()
const outer = new AbortController()
const jsonRes = (obj: unknown, status = 200): Response =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (url: string, init?: RequestInit) => handler(url, init))
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('serve 契约', () => {
  it('探针成功回显；拒连 → null', async () => {
    expect(DEFAULT_PORT).toBe(8765)
    const fetchMock = mockFetch((url) => {
      expect(url).toBe(`${BASE}/api/ping`)
      return jsonRes({ tool: 'dictbee-cli', version: '0.1.0', model: 'small' })
    })
    await expect(probeServe(BASE)).resolves.toEqual({ tool: 'dictbee-cli', version: '0.1.0', model: 'small' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    mockFetch(() => Promise.reject(new TypeError('fetch failed')))
    await expect(probeServe(BASE)).resolves.toBeNull()
  })

  it('startParse(base, blob, fileName?) 组 multipart 表单，fileName 可覆盖 Blob 名', async () => {
    const fetchMock = mockFetch((url, init) => {
      expect(url).toBe(`${BASE}/api/parse`)
      expect(init?.method).toBe('POST')
      const body = init?.body as FormData
      expect(body).toBeInstanceOf(FormData)
      const file = body.get('file')
      expect(file).toBeInstanceOf(Blob)
      expect((file as File).name).toBe('blob-media.mp4')
      expect(body.get('maxWords')).toBe('30')
      expect(body.get('pauseSplitMs')).toBe('1200')
      return jsonRes({ jobId: 'j1' })
    })
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' })
    await expect(startParse(BASE, blob, 'blob-media.mp4', { maxWords: 30, pauseSplitMs: 1200 })).resolves.toEqual({ jobId: 'j1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('startParse 无 fileName 时用 upload；非法响应抛 bad-response', async () => {
    mockFetch((_url, init) => {
      const file = (init?.body as FormData).get('file')
      expect((file as File).name).toBe('upload')
      return jsonRes({ notJobId: true })
    })
    await expect(startParse(BASE, new Blob())).rejects.toMatchObject({ kind: 'bad-response' })
  })

  it('phaseToStep 全枚举映射', () => {
    expect(phaseToStep('queued')).toBe('waiting')
    expect(phaseToStep('decode')).toBe('transcribe')
    expect(phaseToStep('transcribe')).toBe('transcribe')
    expect(phaseToStep('build')).toBe('segment')
    expect(phaseToStep('done')).toBe('align')
    expect(phaseToStep('error')).toBe('failed')
    expect(phaseToStep('cancelled')).toBe('cancelled')
  })

  it('PROBE_INTERVAL_MS=5000；CLI 未连接文案含启动命令', () => {
    expect(PROBE_INTERVAL_MS).toBe(5000)
    const message = humanizeCliError(new CliError('unavailable', 'offline'))
    expect(message).toContain('cd cli && ./serve.sh')
    expect(message).toContain('http://127.0.0.1:8765')
    expect(message).toContain('http://localhost:8765')
  })

  it('轮询 / 结果 / 取消 / 列表函数签名保持 GET/POST 契约', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.endsWith('/api/jobs/j1')) return jsonRes({ phase: 'transcribe', pct: 62, etaSec: 40, error: null })
      if (url.endsWith('/api/jobs/j1/result')) return jsonRes({ error: 'job 尚未完成' }, 409)
      if (url.endsWith('/api/jobs/j1/cancel')) return jsonRes({ jobId: 'j1', cancelled: true })
      if (url.endsWith('/api/jobs')) return jsonRes([{ jobId: 'j1', fileName: 'a.mp4', phase: 'transcribe', pct: 20 }])
      throw new Error(`unexpected ${url}`)
    })
    await expect(getJob(BASE, 'j1')).resolves.toEqual({ phase: 'transcribe', pct: 62, etaSec: 40, error: null })
    const err = await getJobResult(BASE, 'j1').catch((value: unknown) => value)
    expect(err).toBeInstanceOf(CliError)
    expect((err as CliError).kind).toBe('http')
    await expect(cancelJob(BASE, 'j1')).resolves.toBeUndefined()
    await expect(listJobs(BASE)).resolves.toEqual([{ jobId: 'j1', fileName: 'a.mp4', phase: 'transcribe', pct: 20 }])
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(humanizeJobError('RuntimeError: 模型下载失败')).toContain('退出码 4')
    expect(humanizeJobError('ValueError: 参数非法')).toContain('退出码 2')
  })
})

describe('地址推导', () => {
  const stubLocation = (hostname: string, search = '') => vi.stubGlobal('location', { hostname, search })

  it('回环统一 127.0.0.1；非回环原样', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', '']) {
      stubLocation(host)
      expect(serveBase()).toBe('http://127.0.0.1:8765')
    }
    stubLocation('192.168.1.5')
    expect(serveBase()).toBe('http://192.168.1.5:8765')
  })

  it('?cliPort 覆写端口且探针带对端变体', () => {
    stubLocation('localhost', '?cliPort=9000')
    expect(serveBase()).toBe('http://127.0.0.1:9000')
    expect(serveProbeBases()).toEqual(['http://127.0.0.1:9000', 'http://localhost:9000'])
  })

  it('非法 / 越界 cliPort 回默认；非回环地址单候选', async () => {
    for (const search of ['?cliPort=abc', '?cliPort=0', '?cliPort=70000', '?cliPort=-1']) {
      vi.stubGlobal('location', { hostname: 'localhost', search })
      const { cliPort, serveBase, serveProbeBases } = await import('./client')
      expect(cliPort()).toBe(8765)
      expect(serveBase()).toBe('http://127.0.0.1:8765')
      expect(serveProbeBases()).toHaveLength(2)
    }
    vi.stubGlobal('location', { hostname: '192.168.1.5' })
    const { serveProbeBases } = await import('./client')
    expect(serveProbeBases('http://192.168.1.5:8765')).toEqual(['http://192.168.1.5:8765'])
  })

  it('probeServe 超时返回 null，不抛 AbortError', async () => {
    mockFetch((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const { probeServe } = await import('./client')
    await expect(probeServe(BASE, 10)).resolves.toBeNull()
  })

  it('probeServe 对 127.0.0.1 拒连自动探 localhost', async () => {
    const fetchMock = mockFetch((url) => {
      if (url === 'http://127.0.0.1:8765/api/ping') return Promise.reject(new TypeError('ECONNREFUSED'))
      if (url === 'http://localhost:8765/api/ping') return jsonRes({ tool: 'dictbee-cli', version: '1', model: 'small' })
      throw new Error(`unexpected ${url}`)
    })
    await expect(probeServe('http://127.0.0.1:8765')).resolves.toEqual({ tool: 'dictbee-cli', version: '1', model: 'small' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('非 JSON / 非 2xx 人话错误；cancel POST 不带 body', async () => {
    mockFetch((url, init) => {
      if (url.endsWith('/api/jobs/j1/result')) return new Response('not-json', { status: 409 })
      if (url.endsWith('/api/jobs/j2/cancel')) {
        expect(init?.method).toBe('POST')
        return jsonRes({ jobId: 'j2', cancelled: true })
      }
      throw new Error(`unexpected ${url}`)
    })
    const resultError = await getJobResult(BASE, 'j1').catch((value: unknown) => value)
    expect(resultError).toBeInstanceOf(CliError)
    await expect(cancelJob(BASE, 'j2')).resolves.toBeUndefined()
  })

  it('humanizeJobError 保留服务端模型文案并映射解码/参数错误', () => {
    const model = humanizeJobError('ModelNotFoundError: 模型未下载且网络无法访问')
    expect(model).toContain('模型未下载')
    expect(humanizeJobError('PyAV: invalid container')).toContain('退出码 3')
    expect(humanizeJobError('ValueError: invalid param')).toContain('退出码 2')
    expect(humanizeJobError('')).toContain('解析失败')
  })

  it('startParse 显式空 fileName / Blob 无 name 回 upload；参数 undefined 不入表单', async () => {
    mockFetch((_url, init) => {
      const body = init?.body as FormData
      expect((body.get('file') as File).name).toBe('upload')
      expect(body.get('maxWords')).toBe('20')
      expect(body.get('pauseSplitMs')).toBeNull()
      return jsonRes({ jobId: 'j1' })
    })
    await expect(startParse(BASE, new Blob(), undefined, { maxWords: 20, pauseSplitMs: undefined })).resolves.toEqual({ jobId: 'j1' })
  })

  it('404 响应保留 HTTP status 和 serve 真实任务丢失文案', async () => {
    mockFetch(() => jsonRes({ error: `${SERVE_JOB_MISSING_TEXT}：j1` }, 404))
    const err = await getJob(BASE, 'j1').catch((value: unknown) => value)
    expect(err).toBeInstanceOf(CliError)
    expect(err).toMatchObject({ kind: 'http', status: 404, message: `${SERVE_JOB_MISSING_TEXT}：j1` })
  })
})

describe('AbortSignal 取消语义', () => {
  it('网络函数透传外部 signal 给 fetch（上传 / 轮询 / 结果 / 列表 / 取消）', async () => {
    const cases: Array<[() => Promise<unknown>, string, RequestInit?]> = [
      [() => listJobs(BASE, outer.signal), '/api/jobs', undefined],
      [() => getJob(BASE, 'j1', outer.signal), '/api/jobs/j1', undefined],
      [() => getJobResult(BASE, 'j1', outer.signal), '/api/jobs/j1/result', undefined],
      [() => cancelJob(BASE, 'j1', outer.signal), '/api/jobs/j1/cancel', undefined],
    ]
    for (const [call, path] of cases) {
      const fetchMock = mockFetch((url, init) => {
        expect(url).toBe(`${BASE}${path}`)
        expect(init?.signal).toBeInstanceOf(AbortSignal)
        return jsonRes(path.endsWith('/cancel') ? { jobId: 'j1', cancelled: true } : path === '/api/jobs' ? [] : { phase: 'done', pct: 100 })
      })
      await call()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
    const fetchMock = mockFetch((_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      expect(init?.body).toBeInstanceOf(FormData)
      return jsonRes({ jobId: 'j1' })
    })
    await expect(startParse(BASE, new Blob(), 'lesson.mp4', {}, outer.signal)).resolves.toEqual({ jobId: 'j1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('已 abort 的 signal 直接转为 CliError.kind=cancelled，不把 AbortError 漏给调用方', async () => {
    const controller = new AbortController()
    controller.abort()
    mockFetch((_url, init) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return jsonRes({ phase: 'done', pct: 100 })
    })
    const error = await getJob(BASE, 'j1', controller.signal).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(CliError)
    expect((error as CliError).kind).toBe('cancelled')
  })

  it('AbortError / cancelled 统一人话为「已取消」', () => {
    expect(humanizeCliError(new DOMException('aborted', 'AbortError'))).toBe('已取消')
    expect(humanizeCliError(new CliError('cancelled', '已取消'))).toBe('已取消')
  })
})
