/**
 * U6 单测：serve 桥接客户端对 §4.6 契约的调用口径（mock fetch，不发真请求）。
 * 覆盖：①探针 ping 成功回显 / 拒连与超时 → null（降级兜底，RK9）；
 * ②parse 提交（POST /api/parse、multipart 字段名必须是 file、断句参数随表单）；
 * ③进度轮询 / result 409 人话透出 / cancel POST / 失败文案退出码映射。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CliError,
  DEFAULT_PORT,
  cancelJob,
  getJob,
  getJobResult,
  humanizeJobError,
  probeServe,
  serveBase,
  serveProbeBases,
  startParse,
} from './client'

// node 测试环境无 location → serveBase() 回落 http://127.0.0.1:8765（同机默认地址）
const BASE = serveBase()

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

describe('cli/client（§4.6 serve 契约）', () => {
  it('探针：ping 成功回显 tool/version/model；拒连与超时 → probeServe=null 走降级', async () => {
    expect(DEFAULT_PORT).toBe(8765)
    const fetchMock = mockFetch((url) => {
      expect(url).toBe(`${BASE}/api/ping`)
      return jsonRes({ tool: 'dictbee-cli', version: '0.1.0', model: 'small' })
    })
    await expect(probeServe(BASE)).resolves.toEqual({ tool: 'dictbee-cli', version: '0.1.0', model: 'small' })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    mockFetch(() => Promise.reject(new TypeError('fetch failed'))) // 拒连/ECONNREFUSED（127.0.0.1 与 localhost 都不通）
    await expect(probeServe(BASE)).resolves.toBeNull()

    mockFetch((_url, init) => new Promise((_, reject) => {
      // 真实 fetch 在 abort 后会 reject；mock 须同样响应 signal，探针超时路径才走得通
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
    })) // 永不响应 → 每个候选都探针超时中止
    await expect(probeServe(BASE, 20)).resolves.toBeNull()
  })

  it('探针：127.0.0.1 拒连 → 自动改探 localhost 变体，任一通即在线（fetch 共 2 次）', async () => {
    const fetchMock = mockFetch((url) => {
      if (url === 'http://127.0.0.1:8765/api/ping') return Promise.reject(new TypeError('fetch failed'))
      if (url === 'http://localhost:8765/api/ping') return jsonRes({ tool: 'dictbee-cli', version: '0.1.0', model: 'small' })
      throw new Error(`意外请求：${url}`)
    })
    await expect(probeServe('http://127.0.0.1:8765')).resolves.toEqual({
      tool: 'dictbee-cli', version: '0.1.0', model: 'small',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('探针：候选全部拒连 → null；首候选响应非 DictBee（bad-response）不换址、照常抛出', async () => {
    mockFetch(() => Promise.reject(new TypeError('fetch failed')))
    await expect(probeServe('http://127.0.0.1:8765')).resolves.toBeNull()

    const bad = mockFetch((url) => {
      expect(url).toBe('http://127.0.0.1:8765/api/ping')
      return jsonRes({ hello: 'world' })
    })
    await expect(probeServe('http://127.0.0.1:8765')).rejects.toMatchObject({ name: 'CliError', kind: 'bad-response' })
    expect(bad).toHaveBeenCalledTimes(1)
  })

  it('parse 提交：POST /api/parse、multipart 字段名必须是 file、断句参数随表单提交', async () => {
    const fetchMock = mockFetch((url, init) => {
      expect(url).toBe(`${BASE}/api/parse`)
      expect(init?.method).toBe('POST')
      const body = init?.body as FormData
      expect(body).toBeInstanceOf(FormData)
      const file = body.get('file')
      expect(file).toBeInstanceOf(File)
      expect((file as File).name).toBe('a.mp4')
      expect(body.get('gapMs')).toBe('600')
      return jsonRes({ jobId: 'j1' })
    })
    const file = new File([new Uint8Array([1, 2, 3])], 'a.mp4', { type: 'video/mp4' })
    await expect(startParse(BASE, file, { gapMs: 600 })).resolves.toEqual({ jobId: 'j1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('parse 提交：pauseSplitMs 缺省按默认 900 随表单提交；显式值原样透传（停顿优先断句）', async () => {
    const bodies: FormData[] = []
    mockFetch((_url, init) => {
      bodies.push(init?.body as FormData)
      return jsonRes({ jobId: 'j1' })
    })
    const file = new File([new Uint8Array([1])], 'a.mp4', { type: 'video/mp4' })
    await startParse(BASE, file) // 不传 pauseSplitMs → 默认 900
    expect(bodies[0].get('pauseSplitMs')).toBe('900')
    await startParse(BASE, file, { pauseSplitMs: 1200 }) // 显式值透传
    expect(bodies[1].get('pauseSplitMs')).toBe('1200')
  })

  it('进度/结果/取消：GET jobs/:id 进度透传；result 409 → CliError(http) 带人话；cancel 为 POST；失败文案按退出码映射', async () => {
    mockFetch((url) => {
      if (url.endsWith('/api/jobs/j1')) return jsonRes({ phase: 'transcribe', pct: 62, etaSec: 40, error: null })
      if (url.endsWith('/api/jobs/j1/result')) return jsonRes({ error: 'job 尚未完成（phase=transcribe, pct=62）' }, 409)
      if (url.endsWith('/api/jobs/j1/cancel')) return jsonRes({ jobId: 'j1', phase: 'transcribe', cancelled: true })
      throw new Error(`意外请求：${url}`)
    })
    await expect(getJob(BASE, 'j1')).resolves.toEqual({ phase: 'transcribe', pct: 62, etaSec: 40, error: null })
    const err = await getJobResult(BASE, 'j1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CliError)
    expect((err as CliError).kind).toBe('http')
    expect((err as CliError).message).toContain('尚未完成')
    await expect(cancelJob(BASE, 'j1')).resolves.toBeUndefined()
    expect(humanizeJobError('RuntimeError: 模型下载失败：连接超时')).toContain('退出码 4')
    expect(humanizeJobError('OSError: 音频解码失败')).toContain('退出码 3')
    expect(humanizeJobError('ValueError: 参数非法')).toContain('退出码 2')
  })
})

describe('serveBase/探针候选地址（localhost→::1 探针假阴性回归）', () => {
  const stubLocation = (hostname: string, search = ''): void => {
    vi.stubGlobal('location', { hostname, search })
  }

  it('回环 hostname（含 ::1/空串）一律改写为 127.0.0.1 字面量，不随浏览器解析漂移', () => {
    for (const h of ['localhost', '127.0.0.1', '::1', '[::1]', '']) {
      stubLocation(h)
      expect(serveBase()).toBe('http://127.0.0.1:8765')
    }
  })

  it('非回环 hostname（iPad Safari 的 Mac 局域网 IP）原样保留，且探针只有单候选', () => {
    stubLocation('192.168.1.5')
    expect(serveBase()).toBe('http://192.168.1.5:8765')
    expect(serveProbeBases('http://192.168.1.5:8765')).toEqual(['http://192.168.1.5:8765'])
  })

  it('?cliPort= 覆写端口逻辑不变，候选同步带上该端口', () => {
    stubLocation('localhost', '?cliPort=9000')
    expect(serveBase()).toBe('http://127.0.0.1:9000')
    expect(serveProbeBases()).toEqual(['http://127.0.0.1:9000', 'http://localhost:9000'])
  })

  it('serveProbeBases：127.0.0.1 ↔ localhost 互为变体；非法 base / 非 http scheme 不猜', () => {
    expect(serveProbeBases('http://localhost:8765')).toEqual(['http://localhost:8765', 'http://127.0.0.1:8765'])
    expect(serveProbeBases('not a url')).toEqual(['not a url'])
    expect(serveProbeBases('unix://sock')).toEqual(['unix://sock'])
  })

  it('humanizeCliError（unavailable）提示全部探测地址，便于用户按地址自查', () => {
    stubLocation('localhost')
    return import('./client').then(({ humanizeCliError }) => {
      const msg = humanizeCliError(new CliError('unavailable', 'x'))
      expect(msg).toContain('http://127.0.0.1:8765')
      expect(msg).toContain('http://localhost:8765')
    })
  })
})
