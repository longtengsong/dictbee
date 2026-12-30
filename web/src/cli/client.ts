/**
 * serve 桥接客户端（docs/design/mvp.md §4.5 / §1.3）。
 * 纯 fetch、零运行时依赖；依赖方向 cli → core（仅类型，§2.2）。契约（与 cli/server.py 对齐）：
 *   GET  /api/ping            探活 {"tool","version","model"}（探针 800ms 超时 = 「CLI 未运行」，RK9）
 *   POST /api/parse           multipart 上传（字段名必须是 file）+ 可选断句参数 → {"jobId"}
 *   GET  /api/jobs/:id        {"phase":"queued|decode|transcribe|build|done|error|cancelled","pct","etaSec","error"}
 *   GET  /api/jobs/:id/result 终态句单 JSON（§3.1）；未完成/失败 → 409 {"error": 人话}
 *   POST /api/jobs/:id/cancel 取消 → {"jobId","phase","cancelled"}
 * 地址推导三级化（localhost→::1 假阴性回归）：回环场景（localhost/127.0.0.1/::1）探针与数据固定走
 *   127.0.0.1 字面量，不依赖 hostname 解析——浏览器把 localhost 解析成 IPv6 ::1、而 serve 只绑
 *   IPv4 时，探针一律拒连（用户环境实测 curl -6 → ECONNREFUSED → 永远「CLI 未运行」）。
 *   探针另备 localhost 变体各探一次，任一成功即在线（覆盖 serve 单栈监听的两种方向）；
 *   私网 hostname（iPad Safari = Mac 局域网 IP）原样保留，CLI 需 --host 0.0.0.0；公网
 *   hostname（含 *.github.io）回退 127.0.0.1。?cliHost= 仅在本机 / 局域网页面生效，且只接受
 *   回环 / 私网地址（防恶意公网页把请求指向任意主机）；公网来源一律忽略并告警。
 */

import { isDesktop } from './desktop'

export { isDesktop } from './desktop'

export const DEFAULT_PORT = 8765
/** 探针超时（§1.3/RK9：800ms，≈1s 量级）——超时即判「CLI 未运行」，走降级兜底 */
export const PROBE_TIMEOUT_MS = 800
/** 进度轮询间隔（§7.2：MVP 轮询 1s，SSE 为加分项且接口不改） */
export const POLL_INTERVAL_MS = 1000

/** CLI 不可达时的统一重连间隔（5s；去掉导入页内的多层短重试）。 */
export const PROBE_INTERVAL_MS = 5000
/** serve 对 `/api/jobs/:id` 的 404 前缀；单测 / E2E 桩用它锁定真实契约。 */
export const SERVE_JOB_MISSING_TEXT = 'job 不存在'

export interface PingInfo {
  tool: string
  version: string
  model: string
}

export type JobPhase = 'queued' | 'decode' | 'transcribe' | 'build' | 'done' | 'error' | 'cancelled'

export interface JobProgress {
  phase: JobPhase
  /** 0–100，按「已转写音频时长/总时长」估算 */
  pct: number
  etaSec?: number | null
  error?: string | null
}

/**
 * 断句参数快照（§4.5 可选表单字段；不传 = CLI 默认 pauseSplitMs 900 /
 * maxWords 30 / maxSec 20 / minWords 3）。pauseSplitMs = 强停顿必断阈值：
 * 词间隙 ≥ 该值必断且短句并入不跨越（停顿优先断句，用户实测回归：句内长静音）。
 */
export interface ParseParams {
  pauseSplitMs?: number
  maxWords?: number
  maxSec?: number
  minWords?: number
}

/** 前端三步展示；error/cancelled 单列，避免伪装成解析步骤。 */
export type ParseStep = 'waiting' | 'transcribe' | 'segment' | 'align' | 'failed' | 'cancelled'

/** serve 调用失败。kind 供 UI 区分降级呈现：unavailable = 探不过/不可达（CLI 未运行） */
export class CliError extends Error {
  readonly kind: 'unavailable' | 'http' | 'bad-response' | 'cancelled'
  readonly status?: number
  constructor(
    kind: 'unavailable' | 'http' | 'bad-response' | 'cancelled',
    message: string,
    status?: number,
  ) {
    super(message)
    this.name = 'CliError'
    this.kind = kind
    this.status = status
  }
}

/** 同机回环主机名集合：这些 hostname 下探针/数据统一改写为 127.0.0.1 字面量（不做域名解析） */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', ''])

function hostname(): string {
  return typeof location === 'undefined' ? '127.0.0.1' : location.hostname
}

/** 判断私网主机：先按 WHATWG URL 归一，再分 IP / IPv6 / 受限名称三类。 */
export function isPrivateHost(host: string): boolean {
  const value = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  // 单标签整数 / 八进制 / 十六进制是浏览器兼容性陷阱；即使归一成回环，也拒绝歧义原文。
  if (/^(?:0[xX][0-9a-fA-F]+|0[0-7]+|[0-9]+)$/.test(value)) return false
  let normalized: string
  try {
    normalized = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  const parts = normalized.split('.')
  const isDottedIpv4 = parts.length === 4 && parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  if (isDottedIpv4) {
    return (
      normalized.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(normalized) ||
      normalized.startsWith('192.168.') ||
      normalized.startsWith('169.254.') ||
      normalized.startsWith('127.')
    )
  }
  if (normalized.includes(':')) {
    // IPv4-mapped 形式经 URL 归一后为十六进制组，不在此识别（安全回退 127.0.0.1）。
    const lower = normalized.toLowerCase()
    return /^(?:f[cd]|fe[89ab])/.test(lower) || lower === '::1'
  }
  const lower = normalized.toLowerCase()
  return lower.endsWith('.local') || lower.endsWith('.home.arpa') || /^[a-z][a-z0-9-]*$/.test(lower)
}

/** cliHost 覆写：本地 / 局域网页面才允许读；只接受回环 / 私网字面量或受限名称，非法忽略并告警一次。 */
let warnedCliHost: string | undefined

function warnCliHostOnce(message: string): void {
  if (message === warnedCliHost) return
  console.warn(message)
  warnedCliHost = message
}

export function cliHost(): string | null {
  if (typeof location === 'undefined') return null
  const raw = new URLSearchParams(location.search).get('cliHost')
  if (raw === null) return null
  const value = raw.trim()
  if (value === '') return null
  const pageHost = hostname()
  const localPage = LOOPBACK_HOSTNAMES.has(pageHost) || isPrivateHost(pageHost)
  if (!localPage) {
    warnCliHostOnce('[cli] 公网页面忽略 cliHost 覆写（只允许在本机 / 局域网页面使用）')
    return null
  }
  const hasPortSuffix = value.startsWith('[') ? value.slice(value.indexOf(']') + 1).includes(':') : value.includes(':')
  const allowed = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/.test(raw) && !hasPortSuffix &&
    (LOOPBACK_HOSTNAMES.has(value) || isPrivateHost(value))
  if (!allowed || raw !== value) {
    warnCliHostOnce(`[cli] cliHost 只接受回环 / 私网地址（IPv6 需方括号，如 [::1]；端口请用 cliPort），已忽略：<${value}>`)
    return null
  }
  return value
}

/** 主机推导：回环统一 127.0.0.1；私网原样；公网 / 未知回退 127.0.0.1。 */
function deriveHost(host: string): string {
  if (LOOPBACK_HOSTNAMES.has(host)) return '127.0.0.1'
  return isPrivateHost(host) ? host : '127.0.0.1'
}

/** 端口覆写：?cliPort=（RK9；非法值回落默认 8765） */
export function cliPort(): number {
  if (typeof location === 'undefined') return DEFAULT_PORT
  const raw = Number(new URLSearchParams(location.search).get('cliPort'))
  return Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : DEFAULT_PORT
}

const DESKTOP_MODEL_HINT = 'DictBee 安装包已内置 small 模型，默认解析不需要联网；只有另行指定了其他模型档位时才需要下载'
const DESKTOP_MODEL_REINSTALL = '若没有指定过其他模型，请重新安装 DictBee'

/** serve 主地址：?cliHost= 优先；否则回环固定 127.0.0.1 字面量（localhost 可能被解析成 ::1，
 * 探针会被 IPv4 单栈拒连）、私网 hostname 原样保留（此时 CLI 需 --host 0.0.0.0）、公网回退回环。 */
export function serveBase(port: number = cliPort()): string {
  const host = cliHost() ?? deriveHost(hostname())
  return `http://${host}:${port}`
}

/** 探针候选地址：主地址之外补一个回环对端变体（127.0.0.1 ↔ localhost），任一通即在线——
 * 覆盖 serve 只绑 IPv4（localhost→::1 拒连）或只绑 ::1 两种单栈部署；非回环 base 原样单候选。 */
export function serveProbeBases(base: string = serveBase()): string[] {
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return [base]
  }
  const alt = url.hostname === '127.0.0.1' ? 'localhost' : url.hostname === 'localhost' ? '127.0.0.1' : null
  if (alt === null) return [base]
  return [base, `${url.protocol}//${alt}${url.port ? `:${url.port}` : ''}`]
}

const cancellationError = (): CliError => new CliError('cancelled', '已取消')

/** 统一请求：外部 signal 可取消；超时/拒连 → unavailable；非 2xx 取 {"error"} 人话；空/非 JSON → bad-response */
async function requestJson<T>(
  base: string,
  path: string,
  init: RequestInit = {},
  timeoutMs?: number,
): Promise<T> {
  const ctl = new AbortController()
  const outer = init.signal
  let timedOut = false
  const onOuterAbort = (): void => ctl.abort()
  if (outer?.aborted) ctl.abort()
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
    timedOut = true
    ctl.abort()
  }, timeoutMs)
  outer?.addEventListener('abort', onOuterAbort, { once: true })
  let res: Response
  try {
    res = await fetch(base + path, { ...init, signal: ctl.signal })
  } catch (err) {
    if (timedOut) throw new CliError('unavailable', `连不上本机解析服务（${base}）：CLI 可能未启动或端口不通`)
    if (outer?.aborted || (err instanceof Error && err.name === 'AbortError')) throw cancellationError()
    throw new CliError('unavailable', `连不上本机解析服务（${base}）：CLI 可能未启动或端口不通`)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
  let data: unknown = null
  try {
    data = await res.json()
  } catch (err) {
    if (outer?.aborted || (err instanceof Error && err.name === 'AbortError')) throw cancellationError()
    /* 空响应体 / 非 JSON，走下方分支 */
  }
  if (!res.ok) {
    const msg =
      data !== null && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `服务返回 ${res.status}`
    throw new CliError('http', msg, res.status)
  }
  if (data === null) throw new CliError('bad-response', '服务返回的不是 JSON 数据')
  return data as T
}

/** 探活（§4.5）。非 DictBee 服务占住端口 → bad-response（端口被其他程序占用） */
export async function ping(base: string, timeoutMs: number = PROBE_TIMEOUT_MS, signal?: AbortSignal): Promise<PingInfo> {
  const info = await requestJson<PingInfo>(base, '/api/ping', { signal }, timeoutMs)
  if (info === null || typeof info !== 'object' || typeof info.tool !== 'string') {
    throw new CliError('bad-response', `${base} 上探测到的不是 DictBee CLI（端口被其他程序占用？）`)
  }
  return info
}

/** 探针便捷封装：候选地址（127.0.0.1 与 localhost）逐个探，任一成功即在线；
 * 全部不可达/超时 → null（调用方走降级兜底，RK9）；端口被非 DictBee 程序占用（bad-response）
 * 说明该地址上有响应，不换址、照常抛出 */
export async function probeServe(
  base: string,
  timeoutMs: number = PROBE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<PingInfo | null> {
  for (const candidate of serveProbeBases(base)) {
    try {
      return await ping(candidate, timeoutMs, signal)
    } catch (err) {
      // unavailable = 该候选拒连/超时（地址不可达，非服务异常）→ 换下一个候选；
      // bad-response / http = 地址可达，是服务或占用问题，静默换址只会掩盖真相
      if (err instanceof CliError && err.kind === 'unavailable') continue
      throw err
    }
  }
  return null
}

/** 提交解析：multipart 字段名必须是 file；支持 File 或 IDB 取出的 Blob 重传。 */
export async function startParse(
  base: string,
  blob: Blob,
  fileName?: string,
  params: ParseParams = {},
  signal?: AbortSignal,
): Promise<{ jobId: string }> {
  const fd = new FormData()
  const rawName = fileName ?? (blob as { name?: unknown }).name
  const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName : 'upload'
  fd.append('file', blob, name)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) fd.append(key, String(value))
  }
  const out = await requestJson<{ jobId: string }>(base, '/api/parse', { method: 'POST', body: fd, signal })
  if (out === null || typeof out !== 'object' || typeof out.jobId !== 'string') {
    throw new CliError('bad-response', '服务没有返回 jobId，无法轮询进度')
  }
  return out
}

/** job 后端 phase → 前端三步。`done` 表示 CLI 已产出，前端入库/校验是第三步「对齐」。 */
export function phaseToStep(phase: JobPhase): ParseStep {
  switch (phase) {
    case 'queued':
      return 'waiting'
    case 'decode':
    case 'transcribe':
      return 'transcribe'
    case 'build':
      return 'segment'
    case 'done':
      return 'align'
    case 'error':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
  }
}

export function getJob(base: string, jobId: string, signal?: AbortSignal): Promise<JobProgress> {
  return requestJson<JobProgress>(base, `/api/jobs/${encodeURIComponent(jobId)}`, { signal })
}

/** 终态句单 JSON（§3.1）。调用方须再过 validateSentenceJson（校验属 core，客户端只搬运） */
export function getJobResult(base: string, jobId: string, signal?: AbortSignal): Promise<unknown> {
  return requestJson<unknown>(base, `/api/jobs/${encodeURIComponent(jobId)}/result`, { signal })
}

/** 取消（段粒度协作取消；job 已结束 → 409，由调用方决定是否吞掉） */
export async function cancelJob(base: string, jobId: string, signal?: AbortSignal): Promise<void> {
  await requestJson<{ jobId: string; cancelled?: boolean }>(
    base,
    `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST', signal },
  )
}

/**
 * job 失败文案 → 人话，映射 one-shot 退出码语义（§4.1：2 参数/文件、3 解码、4 模型下载）。
 * serve 的 error 是服务端异常串（如 "RuntimeError: …"），按关键词归类后附原话。
 * 桌面态模型下载分支的两种触发：用户 --model tiny/base/medium（HF 名下载）；或包内 small 缺文件 →
 * is_file() 为假回落 HF 名 small。包内 small 损坏但文件在 → 落到模型加载失败分支。
 * 两条路径都必须同时给出「指定了其他档位→需要联网下载」与「未指定→重装」。
 */
export function humanizeJobError(raw: string | null | undefined, desktop: boolean = isDesktop()): string {
  let s = raw ?? ''
  if (desktop) s = s.replace('运行 cli/download-model.sh 安装本地模型后重试', `${DESKTOP_MODEL_HINT}。${DESKTOP_MODEL_REINSTALL}。`)
  if (/download-model\.sh|模型未下载且网络无法访问/.test(s)) {
    return s // 服务端已转成人话（ModelNotFoundError/MODEL_FIX_HINT），原样透传不再二次包装
  }
  if (/模型|model|下载|HF|huggingface|ctranslate/i.test(s)) {
    if (/LocalEntryNotFoundError|ConnectError|Connection refused|HF_HUB_OFFLINE|无法访问/i.test(s)) {
      return desktop
        ? `模型未下载且网络无法访问 HuggingFace。${DESKTOP_MODEL_HINT}。${DESKTOP_MODEL_REINSTALL}。服务原话：${s}`
        : `模型未下载且网络无法访问 HuggingFace。运行 cli/download-model.sh 安装本地模型后重试（对应 CLI 退出码 4）。服务原话：${s}`
    }
    return desktop
      ? `模型加载失败：${DESKTOP_MODEL_HINT}。若问题持续，请重新安装 DictBee。服务原话：${s}`
      : `模型加载或下载失败（对应 CLI 退出码 4）：检查网络，国内可 export HF_ENDPOINT=https://hf-mirror.com 加速；离线机器用 --model-dir 预置模型。服务原话：${s}`
  }
  if (/解码|decode|PyAV|容器|format|audio/i.test(s)) {
    return desktop
      ? `音频解码失败：该容器可能不被支持，可先转成 m4a 音频再导入。服务原话：${s}`
      : `音频解码失败（对应 CLI 退出码 3）：该容器可能不被支持，可先 ffmpeg -i 输入.mp4 -vn out.m4a 转一道再导入。服务原话：${s}`
  }
  if (/参数|param|invalid|ValueError/i.test(s)) {
    return desktop
      ? `解析参数或文件有问题。服务原话：${s}`
      : `解析参数或文件有问题（对应 CLI 退出码 2）。服务原话：${s}`
  }
  return s || (desktop ? '解析失败：DictBee 没有给出原因，请重试' : '解析失败：CLI 没有给出原因，请重试或查看 CLI 终端输出')
}

/** 任意错误 → 人话：unavailable 统一引导到 cli/README.md 的启动方法 */
export function humanizeCliError(err: unknown, desktop: boolean = isDesktop()): string {
  if (err instanceof CliError && err.kind === 'cancelled') return '已取消'
  if (err instanceof Error && err.name === 'AbortError') return '已取消'
  if (err instanceof CliError && err.kind === 'unavailable') {
    return desktop
      ? `听写服务暂不可用，正在自动重连；若持续失败请重新打开 DictBee（探测地址 ${serveProbeBases().join(' 或 ')}）`
      : `CLI 未运行：在本机执行 cd cli && ./serve.sh 后重试（探测地址 ${serveProbeBases().join(' 或 ')}）`
  }
  return err instanceof Error ? err.message : String(err)
}

// ---- GET /api/jobs：home「解析中」卡片轮询用 ----

/** 未完成 job（server.py JobManager.list_unfinished：jobId/fileName/phase/pct；phase = queued|decode|transcribe|build） */
export interface UnfinishedJob {
  jobId: string
  fileName: string
  phase: string
  pct: number
}

/** 列出未完成 job（§4.5）。home 用它把「解析中」media 草稿（set 未建，无 jobId 映射）按 fileName 对上进度 */
export function listJobs(base: string, signal?: AbortSignal): Promise<UnfinishedJob[]> {
  return requestJson<UnfinishedJob[]>(base, '/api/jobs', { signal })
}
