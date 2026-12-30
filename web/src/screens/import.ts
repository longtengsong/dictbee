/**
 * Import 屏编排层（方向 B ·「藏书入库」）。
 *
 * 新口径：选素材先真实探测可播性，随后落草稿并自动解析；没有「开始解析」二段确认。草稿态（ready）与解析态（parsing）
 * 分离：CLI 未就绪或用户取消时停留在 ready，文件与草稿都保留；重试复用同一个 File/Blob。
 * 手动 JSON 是常驻兜底；导入页不再提供遮挡区编辑（MSK-003）。
 */
import '../styles/screens/import.css'
import {
  POLL_INTERVAL_MS,
  PROBE_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  CliError,
  cancelJob,
  getJob,
  getJobResult,
  humanizeCliError,
  humanizeJobError,
  probeServe,
  serveBase,
  startParse,
} from '../cli/client'
import type { PingInfo } from '../cli/client'
import { validateSentenceJson } from '../core/sentences'
import { SegmentPlayer } from '../media/player'
import { probeMedia } from '../media/probe'
import { mountVideoZone, type VideoZoneHandle, type VideoZoneSettings } from '../components/video-zone'
import { LOOP_GAP_MS, LOOP_TIMES, RATES } from '../core/settings'
import { confirmSet, getCourse, importCourse, saveMediaDraft } from '../storage/repo'
import { dropZoneHtml, idleFootHtml, importShellHtml, probeHintHtml, statusHtml, stepsHtml, toSummary, viewStep } from './import.view'

export type Step = 'idle' | 'ready' | 'unplayable' | 'parsing' | 'done' | 'error'
/** DOM 呈现态：cli-off 是 idle/ready 上的叠加态，底层 step 保留，重连成功后能回原状态。 */
export type ViewStep = Step | 'cli-off'

/** done 态摘要（完成态 chips + 双出口所需的最小数据）。 */
export interface Summary {
  setId: string
  created: boolean
  warnings: string[]
  count: number
  medianWords: number
  maxWords: number
  totalMs: number
  /** 事实口径只展示 CLI generator；不臆测“推荐”或质量结论。 */
  generator: string
  /** done 态来源：auto = 本机解析；json = 手动句单兜底。 */
  source: 'auto' | 'json'
}

export interface State {
  step: Step
  file: File | null
  fileName: string
  /** saveMediaDraft 落的草稿（探测通过即落，离开本页课程库可见）。 */
  mediaId: string | null
  durationMs: number
  jobId: string | null
  phase: 'upload' | 'queued' | 'decode' | 'transcribe' | 'build' | 'done' | 'error' | 'cancelled'
  pct: number
  etaSec: number | null
  cli: PingInfo | null
  cliProbed: boolean
  /** true = 已选文件、草稿可解析，但因 CLI 未就绪还没真正开始。 */
  autoParsePending: boolean
  /** true = 浏览器可播性探测仍在进行；此时不挂播放区、不落草稿。 */
  probePending: boolean
  /** 画面轨口径：timeout 时未知也先按 video 交给听写页自纠正；未探测完成前为 false。 */
  hasVideo: boolean
  /** 不可播放原因；仅 step === 'unplayable' 时有值。 */
  unplayableReason: 'error' | 'timeout' | null
  notice: string | null
  error: string | null
  summary: Summary | null
}

let session = 0
let state = freshState()
let objectUrl = ''
let playerKey = ''
let screenEvents: AbortController | null = null
let parseCtl: AbortController | null = null
let zone: VideoZoneHandle | null = null
let player: SegmentPlayer | null = null
let pickSeq = 0

function freshState(): State {
  return {
    step: 'idle',
    file: null,
    fileName: '',
    mediaId: null,
    durationMs: 0,
    jobId: null,
    phase: 'upload',
    pct: 0,
    etaSec: null,
    cli: null,
    cliProbed: false,
    autoParsePending: false,
    probePending: false,
    hasVideo: false,
    unplayableReason: null,
    notice: null,
    error: null,
    summary: null,
  }
}

function abortParse(): void {
  parseCtl?.abort()
  parseCtl = null
}

function disposePlayer(): void {
  zone?.destroy()
  player?.destroy()
  zone = null
  player = null
}

function releaseObjectUrl(): void {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = ''
}

/** 路由离开 / 旧屏重入：立即停止轮询，撤销媒体 URL，并拆掉共享组件。 */
function leaveSession(my: number): void {
  if (session !== my) return
  session += 1
  abortParse()
  disposePlayer()
  releaseObjectUrl()
}

function sleepUntil(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (!signal || signal.aborted) {
      resolve()
      return
    }
    const timer = window.setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

function isAbort(err: unknown, signal: AbortSignal | null | undefined): boolean {
  return Boolean(signal?.aborted) || (err instanceof CliError && err.kind === 'cancelled') ||
    (err instanceof Error && err.name === 'AbortError')
}

function isMissingJob(err: unknown): boolean {
  return err instanceof CliError && err.kind === 'http' && err.status === 404
}

function isStorageQuotaError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'QuotaExceededError') return true
  const message = err instanceof Error ? err.message : String(err)
  return message.toLowerCase().includes('quotaexceeded') || message.toLowerCase().includes('quota')
}

const storageQuotaMessage = '浏览器存储空间已满，视频没能保存。请到课程库删除不再使用的课程后重试，或换更小的视频。'

export function importScreen(root: HTMLElement): void {
  const my = ++session
  // 重入清理：旧屏的事件 / 轮询 / 预览不残留（#view 跨路由常驻）。
  screenEvents?.abort()
  abortParse()
  disposePlayer()
  releaseObjectUrl()
  const events = new AbortController()
  screenEvents = events
  state = freshState()
  root.innerHTML = importShellHtml(state)

  const el = <T extends HTMLElement>(ref: string): T | null => root.querySelector<T>(`[data-ref="${ref}"]`)
  const gone = (): boolean => el('card') === null
  const stale = (): boolean => session !== my || events.signal.aborted
  const parseGone = (ctl: AbortController | null): boolean => stale() || ctl?.signal.aborted === true
  let probing = false
  let draftInFlight: Promise<string> | null = null

  const renderCard = (): void => {
    const page = el<HTMLElement>('page')
    const card = el<HTMLElement>('card')
    const steps = el<HTMLElement>('steps')
    const next = viewStep(state)
    if (card) {
      card.dataset.state = next
      card.innerHTML = statusHtml(state)
    }
    if (page) page.dataset.state = next
    if (steps) steps.innerHTML = stepsHtml(next, state.summary?.source)
    renderDropFoot()
  }

  const renderDropFoot = (): void => {
    el<HTMLElement>('drop-foot')?.remove()
    const player = el<HTMLElement>('player')
    const foot = idleFootHtml(state)
    if (!player || !foot) return
    player.insertAdjacentHTML('afterend', foot)
  }

  const renderAll = (): void => {
    const playerHost = el<HTMLElement>('player')
    if (!playerHost) return
    if (!state.file) {
      disposePlayer()
      playerKey = ''
      playerHost.innerHTML = dropZoneHtml()
      renderCard()
      return
    }
    if (state.probePending) {
      disposePlayer()
      playerKey = ''
      playerHost.innerHTML = probeHintHtml()
      renderCard()
      return
    }
    if (playerKey !== objectUrl) {
      disposePlayer()
      playerHost.innerHTML = ''
      playerKey = objectUrl
      player = new SegmentPlayer()
      const settings: VideoZoneSettings = { playbackRate: 1, loopTimes: 1, loopGapMs: 600 }
      // 先 mount 让 <video> 进入播放区，再 load，否则 SegmentPlayer 找不到节点。
      zone = mountVideoZone(playerHost, {
        player,
        settings,
        mediaKind: previewMediaKind(state),
        onControl: (control, value) => {
          if (control === 'rate' && typeof value === 'number') {
            const rate = RATES.find((candidate) => candidate === value)
            if (rate !== undefined) settings.playbackRate = rate
          }
          if (control === 'loop' && typeof value === 'number') {
            const times = LOOP_TIMES.find((candidate) => candidate === value)
            if (times !== undefined) settings.loopTimes = times
          }
          if (control === 'gap' && typeof value === 'number') {
            const gapMs = LOOP_GAP_MS.find((candidate) => candidate === value)
            if (gapMs !== undefined) settings.loopGapMs = gapMs
          }
        },
        onError: (message) => {
          state.notice = message
          renderCard()
        },
      })
      if (!suppressPreview(state)) {
        player.load(objectUrl, 0, state.durationMs > 0 ? state.durationMs : Number.POSITIVE_INFINITY)
      }
    }
    renderCard()
  }

  const failError = (message: string): void => {
    state.step = 'error'
    state.jobId = null
    state.notice = null
    state.error = message
    renderCard()
  }

  const backToReady = (message: string | null): void => {
    state.step = 'ready'
    state.jobId = null
    state.notice = message
    state.error = null
    renderCard()
  }

  const applyProbe = (cli: PingInfo | null): boolean => {
    const changed = !state.cliProbed || state.cli !== cli
    state.cli = cli
    state.cliProbed = true
    return changed
  }

  const previewMediaKind = (current: State): 'video' | 'audio' | 'none' =>
    current.unplayableReason === 'error'
      ? 'none'
      : current.hasVideo ? 'video' : 'audio'

  const suppressPreview = (current: State): boolean =>
    current.step === 'unplayable' || current.unplayableReason === 'error'

  const startProbing = async (): Promise<void> => {
    if (probing) return
    probing = true
    try {
      while (!stale()) {
        let cli: PingInfo | null = null
        try {
          cli = await probeServe(serveBase(), PROBE_TIMEOUT_MS, events.signal)
        } catch (err) {
          if (stale() || isAbort(err, events.signal)) return
          cli = null
        }
        if (stale()) return
        const changed = applyProbe(cli)
        if (cli && state.autoParsePending && state.step === 'ready') {
          state.autoParsePending = false
          renderCard()
          void beginParse()
          return
        }
        if (changed) {
          if (cli && viewStep(state) !== 'cli-off') state.notice = null
          renderCard()
        }
        if (cli) return
        await sleepUntil(PROBE_INTERVAL_MS, events.signal)
      }
    } finally {
      probing = false
    }
  }

  async function beginParse(): Promise<void> {
    if (!state.file || state.step === 'parsing') return
    abortParse()
    const ctl = new AbortController()
    parseCtl = ctl
    state.error = null
    state.notice = null
    state.autoParsePending = false
    if (!state.cli) {
      state.step = 'ready'
      state.autoParsePending = true
      renderCard()
      return
    }
    try {
      state.mediaId ??= await (draftInFlight ?? saveMediaDraft(state.file, { durationMs: state.durationMs }))
    } catch (err) {
      if (parseGone(ctl)) return
      failError(isStorageQuotaError(err) ? storageQuotaMessage : `保存媒体草稿失败：${err instanceof Error ? err.message : String(err)}`)
      return
    }
    if (parseGone(ctl)) return
    state.step = 'parsing'
    state.phase = 'upload'
    state.pct = 0
    state.etaSec = null
    state.jobId = null
    renderCard()
    try {
      const { jobId } = await startParse(serveBase(), state.file, state.fileName, {}, ctl.signal)
      if (parseGone(ctl)) {
        // startParse 已拿到 jobId，但 UI 意图已取消 / 重选 / 离开：立即清掉服务端幽灵 job。
        void cancelJob(serveBase(), jobId).catch(() => {})
        return
      }
      state.jobId = jobId
      void pollLoop(jobId, ctl)
    } catch (err) {
      if (parseGone(ctl) || isAbort(err, ctl.signal)) return
      if (err instanceof CliError && err.kind === 'unavailable') {
        state.step = 'ready'
        state.autoParsePending = true
        state.jobId = null
        applyProbe(null)
        renderCard()
        void startProbing()
        return
      }
      failError(humanizeCliError(err))
    }
  }

  async function pollLoop(jobId: string, ctl: AbortController): Promise<void> {
    let misses = 0
    while (!parseGone(ctl)) {
      await sleepUntil(POLL_INTERVAL_MS, ctl.signal)
      if (parseGone(ctl)) return
      let progress
      try {
        progress = await getJob(serveBase(), jobId, ctl.signal)
      } catch (err) {
        if (parseGone(ctl) || isAbort(err, ctl.signal)) return
        if (err instanceof CliError && err.kind === 'unavailable') {
          state.step = 'ready'
          state.autoParsePending = true
          state.jobId = null
          applyProbe(null)
          renderCard()
          void startProbing()
          return
        }
        if (isMissingJob(err)) {
          misses += 1
          if (misses >= 3) {
            failError('解析任务丢失：本机 CLI 里已找不到这个解析任务。可以复用当前文件重试解析，或改用手动导入句单 JSON。')
            return
          }
          continue
        }
        failError(humanizeCliError(err))
        return
      }
      if (parseGone(ctl)) return
      misses = 0
      state.phase = progress.phase
      state.pct = progress.pct
      state.etaSec = progress.etaSec ?? null
      if (progress.phase === 'error') {
        failError(humanizeJobError(progress.error))
        return
      }
      if (progress.phase === 'cancelled') {
        backToReady('已取消解析。')
        return
      }
      if (progress.phase === 'done') {
        void finish(jobId, ctl)
        return
      }
      renderCard()
    }
  }

  async function finish(jobId: string, ctl: AbortController): Promise<void> {
    try {
      const raw = await getJobResult(serveBase(), jobId, ctl.signal)
      if (parseGone(ctl)) return
      const validated = validateSentenceJson(raw)
      if (!validated.ok) {
        failError(`解析结果没过句单契约校验：${validated.errors.join('；')}`)
        return
      }
      const result = await importCourse(state.mediaId ?? '', validated.data)
      if (parseGone(ctl)) return
      state.step = 'done'
      state.jobId = null
      state.notice = null
      state.error = null
      state.summary = toSummary(validated.data, result, 'auto')
      renderCard()
    } catch (err) {
      if (parseGone(ctl) || isAbort(err, ctl.signal)) return
      failError(humanizeCliError(err))
    }
  }

  async function onCancel(): Promise<void> {
    const jobId = state.jobId
    abortParse()
    state.step = 'ready'
    state.jobId = null
    state.phase = 'upload'
    state.pct = 0
    state.etaSec = null
    state.autoParsePending = false
    state.notice = '已取消解析。'
    state.error = null
    renderCard()
    if (!jobId) return
    // 200/409 都视为取消意图已达成；不把取消请求失败反噬到已回退的 ready 态。
    await cancelJob(serveBase(), jobId).catch(() => {})
  }

  async function onManualJson(file: File): Promise<void> {
    if (!state.mediaId) {
      state.notice = '先选择素材文件：「手动导入句单 JSON」会与它配对成课程。'
      renderCard()
      return
    }
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const validated = validateSentenceJson(parsed)
      if (!validated.ok) {
        state.error = `句单没过校验：${validated.errors.join('；')}`
        state.notice = null
        renderCard()
        return
      }
      const jobId = state.jobId
      const hadAutoParse = state.step === 'parsing'
      if (hadAutoParse) {
        abortParse()
        // 手动 JSON 是用户明确接管：先取消服务端 job，避免 importCourse 失败后留下幽灵任务。
        if (jobId) void cancelJob(serveBase(), jobId).catch(() => {})
      }
      const result = await importCourse(state.mediaId, validated.data)
      if (stale()) return
      state.step = 'done'
      state.jobId = null
      state.notice = null
      state.error = null
      state.summary = toSummary(validated.data, result, 'json')
      renderCard()
    } catch (err) {
      if (stale()) return
      state.error = err instanceof SyntaxError
        ? '这不是合法的 JSON 文件：请选择 CLI 产出的 .sentences.json'
        : humanizeCliError(err)
      state.notice = null
      renderCard()
    }
  }

  async function saveDraftAndParse(pickId: number, nextUrl: string, durationMs: number, hasVideo: boolean): Promise<void> {
    const draftPromise = (async (): Promise<string> => {
      const mediaId = await saveMediaDraft(state.file!, {
        durationMs,
        kind: hasVideo ? 'video' : 'audio',
      })
      if (stale() || pickId !== pickSeq || objectUrl !== nextUrl) {
        throw new DOMException('aborted', 'AbortError')
      }
      state.mediaId = mediaId
      await getCourse(mediaId)
      if (stale() || pickId !== pickSeq || objectUrl !== nextUrl) {
        throw new DOMException('aborted', 'AbortError')
      }
      return mediaId
    })().finally(() => {
      if (draftInFlight === draftPromise) draftInFlight = null
    })
    draftInFlight = draftPromise
    try {
      await draftPromise
      if (stale() || pickId !== pickSeq || objectUrl !== nextUrl) return
      renderCard()
      void beginParse()
    } catch (err) {
      if (stale() || pickId !== pickSeq || objectUrl !== nextUrl) return
      failError(isStorageQuotaError(err) ? storageQuotaMessage : `保存媒体草稿失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function onPickFile(file: File): Promise<void> {
    const previousJobId = state.jobId
    const wasParsing = state.step === 'parsing'
    abortParse()
    const pickId = ++pickSeq
    disposePlayer()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    const nextUrl = URL.createObjectURL(file)
    objectUrl = nextUrl
    const cli = state.cli
    const cliProbed = state.cliProbed
    state = freshState()
    state.cli = cli
    state.cliProbed = cliProbed
    state.file = file
    state.fileName = file.name
    state.step = 'ready'
    state.probePending = true
    state.autoParsePending = false
    renderAll()
    const probe = await probeMedia(objectUrl)
    if (stale() || pickId !== pickSeq || objectUrl !== nextUrl) return
    state.probePending = false
    // 探测超时只说明首帧未在时限内解出，画面轨本身仍是未知；
    // 先按 video 交给听写页运行期自纠正，避免慢盘 / 大文件被永久定成 audio。
    state.hasVideo = probe.reason === 'timeout' || probe.hasVideo
    if (probe.playable) {
      state.durationMs = probe.durationMs
      state.autoParsePending = true
      renderAll()
      await saveDraftAndParse(pickId, nextUrl, probe.durationMs, probe.hasVideo)
    } else {
      state.step = 'unplayable'
      state.unplayableReason = probe.reason
      state.autoParsePending = false
      renderAll()
    }
    if (wasParsing && previousJobId) void cancelJob(serveBase(), previousJobId).catch(() => {})
  }

  async function onParseAnyway(): Promise<void> {
    if (!state.file || state.step !== 'unplayable') return
    const pickId = pickSeq
    const nextUrl = objectUrl
    abortParse()
    state.step = 'ready'
    state.autoParsePending = true
    playerKey = ''
    renderAll()
    await saveDraftAndParse(pickId, nextUrl, 0, state.hasVideo)
  }

  function onRemove(): void {
    const jobId = state.jobId
    abortParse()
    if (jobId) void cancelJob(serveBase(), jobId).catch(() => {})
    const cli = state.cli
    const cliProbed = state.cliProbed
    state = freshState()
    state.cli = cli
    state.cliProbed = cliProbed
    disposePlayer()
    releaseObjectUrl()
    renderAll()
  }

  async function onReconnect(): Promise<void> {
    try {
      const cli = await probeServe(serveBase(), PROBE_TIMEOUT_MS, events.signal)
      if (stale()) return
      const changed = applyProbe(cli)
      if (cli && state.autoParsePending && state.step === 'ready') {
        state.autoParsePending = false
        renderCard()
        void beginParse()
        return
      }
      if (changed) {
        state.notice = null
        renderCard()
      } else {
        state.notice = '仍未连接到本机 CLI。'
        renderCard()
      }
    } catch (err) {
      if (stale() || isAbort(err, events.signal)) return
      state.notice = humanizeCliError(err)
      renderCard()
    }
  }

  async function onDictation(): Promise<void> {
    const setId = state.summary?.setId
    if (!setId) return
    try {
      await confirmSet(setId)
      if (stale()) return
      location.hash = `#/dictation/${encodeURIComponent(setId)}`
    } catch (err) {
      if (stale()) return
      state.notice = `确认句单失败：${err instanceof Error ? err.message : String(err)}`
      renderCard()
    }
  }

  const onFileInput = (act: (file: File) => void) => (event: Event): void => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (file) void act(file)
    input.value = ''
  }

  const eventOptions = { signal: events.signal }
  el('file-in')?.addEventListener('change', onFileInput((file) => void onPickFile(file)), eventOptions)
  el('json-in')?.addEventListener('change', onFileInput((file) => void onManualJson(file)), eventOptions)

  root.addEventListener('click', (event) => {
    if (gone()) return
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
    if (!target || target.hasAttribute('disabled')) return
    const act = target.dataset.act
    if (act === 'pick') el('file-in')?.click()
    else if (act === 'remove') onRemove()
    else if (act === 'parse') void beginParse()
    else if (act === 'parse-anyway') void onParseAnyway()
    else if (act === 'cancel') void onCancel()
    else if (act === 'json') el('json-in')?.click()
    else if (act === 'reconnect') void onReconnect()
    else if (act === 'dictation') void onDictation()
  }, eventOptions)

  window.addEventListener('hashchange', () => {
    if (!location.hash.startsWith('#/import')) leaveSession(my)
  }, { signal: events.signal })
  window.addEventListener('pagehide', () => {
    disposePlayer()
    releaseObjectUrl()
  }, { signal: events.signal })
  window.addEventListener('pageshow', (event) => {
    if (!(event as PageTransitionEvent).persisted || !state.file) return
    releaseObjectUrl()
    objectUrl = URL.createObjectURL(state.file)
    playerKey = ''
    renderAll()
  }, { signal: events.signal })

  // 后台探针 + 每 5s 重试；探到 CLI 后，选了但没解析的草稿自动开跑。
  void startProbing()

  renderAll()
}
