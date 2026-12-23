/**
 * U6 · Import 导入页（S2 · ★主流程：选视频 → 自动解析 → 双出口）。编排层：状态对象 + 显式
 * render（§1.1）；渲染纯函数在 ./import.view，dev 走查 mock 在 ./import.mock（仅 DEV 动态引入）。
 *
 * 流程（§6 U6 / 派发口径）：选文件（accept + mkv/mov/avi 礼貌拒绝，<video> 元数据读 durationMs）
 * → saveMediaDraft 先落草稿（离开本页 home 卡片仍可见）→「开始解析」探针（800ms 超时 = CLI 未运行）
 * → serve 提交 + 1s 轮询（parsing 态四阶段）→ result → validateSentenceJson → importCourse 落库
 * → done 态摘要 + 双出口（#/sentences/:setId 推荐 / #/dictation/:setId，confirmed 保持 false 待核对）。
 * 降级：CLI 不可达 → 「CLI 未运行（cli/README.md 有启动方法）」+ 弱化「手动导入句单 JSON」兜底
 * （走同一完成态/双出口）；「粘贴文本 → 手动标句」为 P2 占位入口。
 */
import '../styles/screens/import.css'
import {
  POLL_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  cancelJob,
  getJob,
  getJobResult,
  humanizeCliError,
  humanizeJobError,
  probeServeUntil,
  serveBase,
  startParse,
} from '../cli/client'
import type { JobPhase, PingInfo } from '../cli/client'
import { validateSentenceJson } from '../core/sentences'
import type { SentenceJson } from '../core/sentences'
import { importCourse, saveMediaDraft } from '../storage/repo'
import { cardHtml, median, playerHtml, stepsHtml } from './import.view'

export type Step = 'idle' | 'ready' | 'parsing' | 'done'

/** done 态摘要（chips + 双出口所需的最小数据） */
export interface Summary {
  setId: string
  created: boolean
  warnings: string[]
  count: number
  medianWords: number
  maxWords: number
  totalMs: number
}

export interface State {
  step: Step
  file: File | null
  fileName: string
  /** saveMediaDraft 落的草稿（解析启动即落，importCourse 用它配对/建课） */
  mediaId: string | null
  durationMs: number
  jobId: string | null
  phase: JobPhase | 'upload'
  pct: number
  etaSec: number | null
  cli: PingInfo | null
  cliProbed: boolean
  notice: string | null
  error: string | null
  summary: Summary | null
}

let session = 0 // 路由重入代际：轮询/探针闭包对不上代际即静默退出
let state: State = freshState()
let objectUrl = ''
let playerKey = ''
/** 本屏事件监听的寿命句柄：#view 跨路由常驻，委托监听不自清会逐次叠加（重入 N 次后
 * 一次点击触发 N 个委托 → 文件框连弹、选文件/解析动作双发）。新挂载先 abort 上一屏的。 */
let screenEvents: AbortController | null = null

function freshState(): State {
  return {
    step: 'idle', file: null, fileName: '', mediaId: null, durationMs: 0, jobId: null,
    phase: 'upload', pct: 0, etaSec: null, cli: null, cliProbed: false,
    notice: null, error: null, summary: null,
  }
}

/** 浏览器放不了/不受支持的容器 → 礼貌拒绝（§6 U6：mkv/mov/avi 等） */
const UNSUPPORTED_EXT = new Set(['mkv', 'avi', 'mov', 'wmv', 'flv'])
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 回归修复锚点（U6）：卡内带 data-act 的锚点是 <a href="#"> 兜底入口——不拦默认事件时点击会把
 * location.hash 打成 ''（路由回 home、本屏卸载、renderCard/pollLoop 打在 null 引用上抛 TypeError）。
 * 锚点动作（选 JSON / 粘贴提示）必须全部在本屏内完成，一律 preventDefault；按钮类不受影响。
 */
export function isNakedAnchor(t: Element | null): boolean {
  return t?.tagName === 'A'
}

/**
 * renderPlayer 键去重口径（纯函数，供单测锁定）：键未变不重绘（轮询重渲染不打断播放）；
 * dev mock 持有该区域且无真实文件时不重绘。重挂载必须先复位 playerKey（见 importScreen 头部），
 * 否则「键未变」在跨挂载时为假象——重入后按钮区整个不渲染（U6 实测回归）。
 */
export function skipPlayerRender(playerKey: string, key: string, hasFile: boolean): boolean {
  return key === playerKey || (playerKey === 'mock' && !hasFile)
}

function toSummary(json: SentenceJson, r: { setId: string; created: boolean; warnings: string[] }): Summary {
  const words = json.sentences.map((s) => s.text.trim().split(/\s+/).filter(Boolean).length)
  return {
    setId: r.setId, created: r.created, warnings: r.warnings,
    count: json.sentences.length, medianWords: median(words), maxWords: words.length ? Math.max(...words) : 0,
    totalMs: json.media.durationMs,
  }
}

export function importScreen(root: HTMLElement): void {
  const my = ++session
  screenEvents?.abort()
  const events = new AbortController()
  screenEvents = events
  // 重入回归修复锚点（U6 实测：home→import 反复重入后「选择视频文件」不再可用）：
  // objectUrl/playerKey 是模块级缓存，不随 freshState 复位 → renderPlayer 键去重判「未变」早退，
  // .player 不渲染（按钮缺失、文件框无从弹起）。重挂载即复位；遗留 blob 一并撤销防泄漏。
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = ''
  playerKey = ''
  state = freshState()
  root.innerHTML = `
    <div class="flow-host">
      <div class="flow">
        <div class="steps" data-ref="steps"></div>
        <div class="player" data-ref="player"></div>
        <div class="card parse-card" data-ref="card" data-state="idle"></div>
      </div>
      <input type="file" data-ref="file-in" class="sr" accept="video/*,audio/*" aria-label="选择视频或音频文件" />
      <input type="file" data-ref="json-in" class="sr" accept=".json,application/json" aria-label="选择句单 JSON 文件" />
    </div>`
  const el = <T extends HTMLElement>(ref: string): T | null => root.querySelector<T>(`[data-ref="${ref}"]`)
  const renderAll = (): void => { renderSteps(); renderPlayer(); renderCard() }
  /** 渲染前判屏：router 复用 #view（replaceChildren），离开本屏后节点即 null——轮询/异步链不得越屏渲染 */
  const gone = (): boolean => el('card') === null
  const renderSteps = (): void => { const s = el('steps'); if (s) s.innerHTML = stepsHtml(state) }

  /** 预览只在文件变化时重建（轮询重渲染不打断播放）；dev mock 期间由 mock 持有该区域 */
  const renderPlayer = (): void => {
    const p = el('player')
    if (!p) return
    const key = objectUrl || 'idle'
    if (skipPlayerRender(playerKey, key, !!state.file)) return
    playerKey = key
    p.innerHTML = playerHtml(state, objectUrl)
  }
  const renderCard = (): void => {
    const card = el('card')
    if (!card) return // 本屏已被路由替换（U6 回归修复：不再打 null.dataset）
    card.dataset.state = state.step
    card.innerHTML = cardHtml(state)
    renderSteps()
  }
  /** chip 视图三态：探测中 → 离线（重试中）↔ 在线；只在该变了才整卡重绘（down→down 重探不重绘） */
  let probeChip: 'pending' | 'up' | 'down' = 'pending'
  const applyProbe = (cli: PingInfo | null): boolean => {
    const next = cli ? 'up' : 'down'
    const changed = probeChip !== next
    probeChip = next
    state.cli = cli
    state.cliProbed = true
    return changed
  }
  /** 解析中断（不可达/解析失败/契约不过）→ 回 ready 态 + 人话错误（不白屏，RK9） */
  const failBack = (msg: string): void => {
    if (session !== my) return
    state.step = 'ready'
    state.jobId = null
    state.error = msg
    renderCard()
  }

  async function beginParse(): Promise<void> {
    if (!state.file || state.step === 'parsing') return
    state.error = null
    state.notice = null
    renderCard()
    let cli: PingInfo | null = state.cli // 挂载探针已连上就直接用（免再探一遭）
    if (!cli) {
      // 没缓存就短暂重试（≤3 次 × 2s）：serve 冷启（faster-whisper import）慢于点击是正常时序，
      // 期间 onResult 实时翻 chip，不白等（U6 回归：探针失败态不再一锤定音）
      state.notice = '正在等待本机 CLI 就绪（自动重试中）…'
      renderCard()
      try {
        cli = await probeServeUntil(
          serveBase(),
          (c) => {
            if (session !== my) return
            if (applyProbe(c) && (state.step === 'idle' || state.step === 'ready')) renderCard()
          },
          () => session !== my,
          2000,
          PROBE_TIMEOUT_MS,
          3,
        )
      } catch (err) {
        state.cliProbed = true
        state.notice = null
        state.error = humanizeCliError(err)
        renderCard()
        return
      }
    }
    if (session !== my) return
    state.cli = cli
    state.cliProbed = true
    state.notice = null
    if (!cli) {
      state.error = 'CLI 未连接：若本机 serve 正在启动，chip 会在几秒内自动翻为「CLI 已连接」，届时再点「开始解析」；或先执行 cd cli && ./serve.sh（cli/README.md 有启动方法）。也可用下方「手动导入句单 JSON」兜底。'
      renderCard()
      return
    }
    state.mediaId ??= await saveMediaDraft(state.file, { durationMs: state.durationMs })
    if (session !== my) return
    state.step = 'parsing'
    state.phase = 'upload'
    state.pct = 0
    state.etaSec = null
    state.jobId = null
    renderCard()
    try {
      const { jobId } = await startParse(serveBase(), state.file)
      if (session !== my) return
      state.jobId = jobId
      void pollLoop(jobId)
    } catch (err) {
      if (session !== my) return
      state.step = 'ready'
      state.error = humanizeCliError(err)
      renderCard()
    }
  }

  async function pollLoop(jobId: string): Promise<void> {
    while (session === my) {
      await sleep(POLL_INTERVAL_MS) // §7.2：MVP 轮询 1s
      if (session !== my) return
      if (gone()) return // 路由已离开本屏：停表，不越屏渲染（U6 回归修复，import.ts:159）
      let st
      try {
        st = await getJob(serveBase(), jobId)
      } catch (err) {
        return failBack(humanizeCliError(err))
      }
      if (session !== my) return
      state.phase = st.phase
      state.pct = st.pct
      state.etaSec = st.etaSec ?? null
      if (st.phase === 'error') return failBack(humanizeJobError(st.error)) // 退出码语义映射见 client
      if (st.phase === 'cancelled') {
        state.step = 'ready'
        state.jobId = null
        state.notice = '已取消解析。'
        renderCard()
        return
      }
      if (st.phase === 'done') return void finish(jobId)
      renderCard()
    }
  }

  async function finish(jobId: string): Promise<void> {
    try {
      const raw = await getJobResult(serveBase(), jobId)
      if (session !== my) return
      const vr = validateSentenceJson(raw)
      if (!vr.ok) return failBack(`解析结果没过句单契约校验：${vr.errors.join('；')}`)
      const r = await importCourse(state.mediaId ?? '', vr.data)
      if (session !== my) return
      state.jobId = null
      state.notice = null
      state.summary = toSummary(vr.data, r)
      state.step = 'done'
      renderAll()
    } catch (err) {
      failBack(humanizeCliError(err))
    }
  }

  async function onCancel(): Promise<void> {
    const jobId = state.jobId
    if (!jobId) return
    session++ // 停轮询
    try {
      await cancelJob(serveBase(), jobId) // job 已结束 → 409，吞掉即可
    } catch {
      /* 取消意图已达成 */
    }
    if (session !== my) return
    state.step = 'ready'
    state.jobId = null
    state.notice = '已取消解析。'
    renderCard()
  }

  async function onJsonFile(file: File): Promise<void> {
    if (!state.mediaId) {
      state.notice = '先选择视频文件：「手动导入句单 JSON」会与它配对成课程。'
      renderCard()
      return
    }
    state.error = null
    state.notice = null
    try {
      let parsed: unknown
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        state.error = '这不是合法的 JSON 文件：请选择 CLI 产出的 .sentences.json'
        renderCard()
        return
      }
      const vr = validateSentenceJson(parsed)
      if (!vr.ok) {
        state.error = `句单没过校验：${vr.errors.join('；')}`
        renderCard()
        return
      }
      const r = await importCourse(state.mediaId, vr.data) // 命中已有 set → reimportSet（人工修正保留）
      state.summary = toSummary(vr.data, r)
      state.step = 'done'
      renderAll()
    } catch (err) {
      state.error = humanizeCliError(err)
      renderCard()
    }
  }

  async function onPickFile(file: File): Promise<void> {
    const ext = (file.name.split('.').pop() ?? '').toLowerCase()
    if (UNSUPPORTED_EXT.has(ext)) {
      state.error = `.${ext} 容器浏览器多半放不了：先转 mp4（ffmpeg -i 输入.${ext} -c copy 输出.mp4）再导入`
      renderCard()
      return
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = URL.createObjectURL(file)
    state.file = file
    state.fileName = file.name
    state.mediaId = null
    state.durationMs = 0
    state.summary = null
    state.error = null
    state.notice = null
    state.step = 'ready'
    renderAll()
    state.durationMs = await readDuration(objectUrl) // 读不到元数据按 0（跳过配对时长校验）
    state.mediaId = await saveMediaDraft(file, { durationMs: state.durationMs }) // 草稿先落库：home 卡即刻可见
    if (session !== my) return
    renderCard()
  }

  function readDuration(url: string): Promise<number> {
    return new Promise((resolve) => {
      const v = document.createElement('video')
      const t = setTimeout(() => resolve(0), 3000)
      v.preload = 'metadata'
      v.onloadedmetadata = () => {
        clearTimeout(t)
        resolve(Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0)
      }
      v.onerror = () => {
        clearTimeout(t)
        resolve(0)
      }
      v.src = url
    })
  }

  // ---------- 事件与启动 ----------

  const onFileInput = (act: (f: File) => void) => (ev: Event): void => {
    const input = ev.target as HTMLInputElement
    const f = input.files?.[0]
    if (f) void act(f)
    input.value = '' // 允许重复选择同一文件
  }
  const evOpts = { signal: events.signal } // 挂载即注册、离屏即随 AbortController 撤销（不叠加）
  el('file-in')!.addEventListener('change', onFileInput((f) => void onPickFile(f)), evOpts)
  el('json-in')!.addEventListener('change', onFileInput((f) => void onJsonFile(f)), evOpts)
  root.addEventListener('click', (ev) => {
    if (gone()) return // 上一屏残留委托（要等下次挂载 import 才 abort）：屏已不在，绝不代答他屏的点击
    const t = (ev.target as HTMLElement).closest('[data-act]')
    if (!t) return
    if (isNakedAnchor(t)) ev.preventDefault() // 兜底条 <a href="#" data-act>：不拦会把 hash 打回 home 卸载本屏（U6 回归修复）
    const act = t.getAttribute('data-act')
    if (act === 'pick') el('file-in')?.click()
    else if (act === 'parse') void beginParse()
    else if (act === 'cancel') void onCancel()
    else if (act === 'json') {
      if (!state.mediaId) {
        state.notice = '先选择视频文件：「手动导入句单 JSON」会与它配对成课程。'
        renderCard()
      } else el('json-in')?.click()
    } else if (act === 'paste') {
      state.notice = '「粘贴教材文本 → 手动标句」为 P2 兜底，暂未提供；当前可用「手动导入句单 JSON」。'
      renderCard()
    }
  }, evOpts) // 委托监听同样随 AbortController 撤销——漏传 evOpts 时重入叠加（一次点击弹 N 个文件框）

  // 进入即后台探针 + 每 5s 周期重试（U6 回归：CLI 比 vite 慢是正常时序；serve 一就绪即自动把
  // 「CLI 未运行」翻成「CLI 已连接 · :8765 就绪」，无需刷新页面；失败不打断选择文件）
  void probeServeUntil(
    serveBase(),
    (cli) => {
      if (session !== my) return
      if (!applyProbe(cli)) return
      if (state.step === 'idle' || state.step === 'ready') renderCard()
    },
    () => session !== my, // 路由重入代际对不上 / 离开本屏 → 停表
  ).catch(() => {
    // 端口被非 DictBee 程序占用（bad-response）：重试无意义；applyProbe 已置失败态，重绘露出提示
    if (session === my && (state.step === 'idle' || state.step === 'ready')) renderCard()
  })

  renderAll()

  // dev 走查钩子（仅 DEV 打包；?mockState=parsing|done 直接渲染两态供对照截屏）
  if (import.meta.env.DEV) {
    void import('./import.mock').then((m) => {
      const mock = m.applyDevMock()
      if (!mock || session !== my) return
      Object.assign(state, mock.state)
      playerKey = 'mock'
      const p = el('player')
      if (!p) return
      p.innerHTML = mock.playerHtml
      renderCard()
    })
  }
}
