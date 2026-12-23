/**
 * U5 · Home 素材库页（S1）。样式源 design/dictation/home.html（类名照抄，见 styles/screens/home.css）。
 * 数据只经 storage/repo 公开 API（listMedia/getCourse/deleteMedia），不触碰 IndexedDB 内部。
 * 模板与类型在 ./home-view（纯函数）；本文件 = 状态对象 + 显式 render()（§1.1，禁止散落式 DOM 修改）。
 *
 * 课时卡三态（mvp.md §6 U5）：
 *  ① 解析中 —— media 草稿落库、句单未建（set=null）：cli/client 轮询 GET /api/jobs（1s，§7.2），
 *     显示 pct 与「完成后：核对句单或直接听写」；任务尚未入队 → 「等待解析开始」，连续
 *     PARSE_MISS_LIMIT 次仍无对应 job → 「解析失败」+ 重试/删除；CLI 不可达 → 「解析失败」。
 *  ② 待核对 —— set.confirmed=false：核对句单（主）/ 直接听写（#/dictation/:setId）/ 编辑句单三入口。
 *  ③ 进行中/已完成 —— 进度 = passed 句数 / 总句数；继续听写（落点=首个非终态句，FR-5.3）。
 *
 * 轮询生命周期（U8 走查修复 + U5 回归修复）：1s 轮询绑定卡片生命周期，三种情况即停 GET /api/jobs：
 *  a) 路由离开 / 组件卸载 —— router 复用同一个 #view（root.isConnected 恒真，不能作卸载信号），
 *     改以本屏渲染出的 .home-shell 哨兵元素判活：root.replaceChildren 摘除它 → 立即停表，
 *     且在途异步链（refresh/tick）不再回写 DOM（旧实现会把别的屏覆盖回 home）。
 *  b) 卡片消失 —— tick 每次重读卡片（loadCards），解析完成（set 已建）或被删除 → 无解析中卡即停表。
 *  c) 任务丢失 —— 草稿卡连续 PARSE_MISS_LIMIT 次在 /api/jobs 无对应 job → 转解析失败/可删除态，停表。
 *     但「job 从未完成列表消失」≠ 丢失：job 完成即离开 GET /api/jobs（server 只列未完成），
 *     此时解析没人收尾（import 页已关 → /result 无人取、句单永不落库）。修复：applyJobs 每次记住
 *     解析中卡最近一次匹配到的 jobId；tick 发现 job 消失时先按记住的 jobId GET /api/jobs/:id →
 *     phase=done 则取 /result → validate → importCourse 落库，卡转「待核对」；取不到才按 c) 判失败。
 */
import { CliError, POLL_INTERVAL_MS, cancelJob, getJob, getJobResult, listJobs, serveBase } from '../cli/client'
import type { JobProgress, UnfinishedJob } from '../cli/client'
import { validateSentenceJson } from '../core/sentences'
import { probeStorage } from '../storage/db'
import { deleteMedia, getCourse, importCourse, listMedia } from '../storage/repo'
import type { Course } from '../storage/repo'
import { currentInstallEntry, takeInstallPrompt } from './a2hs'
import { exportAndDownload } from './sentences-edit.io'
import { template } from './home-view'
import type { CardModel, FilterKey, HomeState } from './home-view'

const TERMINAL: readonly CardModel['segments'][number]['status'][] = ['passed', 'given-up', 'skipped']

/** 草稿卡连续 N 次轮询在 /api/jobs 无对应 job → 判定任务丢失（等待解析开始 → 解析失败，§4.6） */
export const PARSE_MISS_LIMIT = 5

const state: HomeState = {
  cards: [],
  filter: 'all',
  cliUp: null,
  storage: { ok: true, persisted: null, usage: '' },
  latestSetId: '',
  install: 'hidden',
}
let pollTimer: ReturnType<typeof setInterval> | undefined
/** 最近一次渲染的内容签名：tick 只在卡片/job/CLI 状态真正变化时重绘 */
let renderSig = ''
/** 挂载序号：每次 homeView 挂载自增，使上一轮挂载的在途异步链作废 */
let mountSeq = 0
/** 本屏哨兵元素（.home-shell）；路由离开（root.replaceChildren）即从文档摘除 → alive() 为假 */
let shell: HTMLElement | null = null
/** tick 重入保护（fetch 慢于 1s 间隔时不叠加轮询） */
let ticking = false
/** mediaId → 连续无对应 job 的轮询次数（仅解析中卡计数） */
const parseMisses = new Map<string, number>()
/** mediaId → 最近一次在 /api/jobs 见到的 jobId：job 完成即离开未完成列表，凭它取结果落库（U5 回归修复） */
const lastJobs = new Map<string, string>()

// ---------- 数据装载 ----------

function toCard(course: Course): CardModel {
  const { media, set, segments } = course
  const passed = segments.filter((s) => s.status === 'passed').length
  const total = segments.length
  const next = segments.find((s) => !TERMINAL.includes(s.status)) ?? null
  return {
    media,
    set,
    segments,
    state: !set ? 'parsing' : !set.confirmed ? 'pending' : total > 0 && passed === total ? 'done' : 'active',
    passed,
    total,
    nextIndex: next ? next.index : null,
    firstTry: segments.filter((s) => s.firstTryPass === true).length,
    lastActiveAt: segments.reduce((n, s) => Math.max(n, s.lastActiveAt), 0),
    job: null,
    jobLost: false,
  }
}

async function loadCards(): Promise<CardModel[]> {
  const mediaList = await listMedia()
  return Promise.all(
    mediaList.map(async (m): Promise<CardModel> => {
      const course = await getCourse(m.id)
      return toCard(course ?? { media: m, set: null, segments: [] })
    }),
  )
}

/**
 * 存储状态（批次 B 接线 §3.3 写-读-删探针）：探针真写不进（无痕 / 配额被禁 / 打不开库）→
 * ok=false，存储卡转警示态「本地存储不可用，进度无法保存」；探针通过再看 estimate/persisted。
 */
async function loadStorage(): Promise<HomeState['storage']> {
  const probe = await probeStorage()
  if (!probe.ok) return { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' }
  try {
    const persisted =
      typeof navigator.storage?.persisted === 'function' ? await navigator.storage.persisted() : null
    const est = typeof navigator.storage?.estimate === 'function' ? await navigator.storage.estimate() : null
    return { ok: true, persisted, usage: est?.usage != null ? `已用 ${fmtSize(est.usage)}` : '存储可用' }
  } catch {
    return { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' }
  }
}

/** 错词本入口落点（批次 B 接线）：最近一次练习的已建课程（复盘页聚合错词本/成绩）；无则 '' */
function latestSetIdOf(cards: readonly CardModel[]): string {
  let best: { id: string; at: number } | null = null
  for (const c of cards) {
    if (!c.set) continue
    const at = Math.max(c.set.lastActiveAt, c.lastActiveAt)
    if (!best || at > best.at) best = { id: c.set.id, at }
  }
  return best?.id ?? ''
}

/** A2HS 入口形态重算：挂载刷新 / prompt 消费后各调一次（事件是一次性的，消费即收起入口） */
function refreshInstallState(): void {
  state.install = currentInstallEntry()
}

const fmtSize = (bytes: number): string =>
  bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`

// ---------- 挂载判活与轮询（GET /api/jobs，§4.6；home「解析中」卡片） ----------

/** 本屏仍挂载中：哨兵元素仍在文档里（路由离开 / 组件卸载后即失效） */
function alive(): boolean {
  return shell !== null && shell.isConnected
}

function stopPolling(): void {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}

/** 轮询绑定卡片生命周期：仅当本屏挂载且存在未判丢的解析中卡时开表，否则停表 */
function ensurePolling(root: HTMLElement, seq: number): void {
  const need = seq === mountSeq && alive() && state.cards.some((c) => c.state === 'parsing' && !c.jobLost)
  if (need && pollTimer === undefined) pollTimer = setInterval(() => void tick(root, seq), POLL_INTERVAL_MS)
  else if (!need) stopPolling()
}

/** CLI 不可达 / 端口被占/坏响应 一律按「CLI 不可达」降级（RK9，不抛错白屏） */
async function fetchJobs(): Promise<UnfinishedJob[] | null> {
  try {
    return await listJobs(serveBase())
  } catch (err) {
    if (!(err instanceof CliError)) throw err
    return null
  }
}

/** serve 对 fileName 做过 `[^\w.\- ]+ → _` 清洗（cli/server.py create）；按原名/清洗名/去符号名匹配 */
function matchJob(fileName: string, jobs: readonly UnfinishedJob[]): UnfinishedJob | null {
  const bare = (s: string): string => s.replace(/[^a-z0-9]+/gi, '')
  const keys = new Set([fileName, fileName.replace(/[^\w.\- ]+/g, '_'), bare(fileName)])
  let best: UnfinishedJob | null = null
  for (const j of jobs) {
    if (!keys.has(j.fileName) && bare(j.fileName) !== bare(fileName)) continue
    if (!best || j.pct > best.pct) best = j
  }
  return best
}

function applyJobs(jobs: readonly UnfinishedJob[] | null): void {
  for (const c of state.cards) {
    if (c.state !== 'parsing') continue
    c.job = jobs ? matchJob(c.media.fileName, jobs) : null
    if (c.job) lastJobs.set(c.media.id, c.job.jobId) // 记住 jobId：job 消失（完成）后凭它取结果
  }
}

/** 草稿卡无对应 job 的连续次数记账；超 PARSE_MISS_LIMIT → jobLost（转解析失败/可删除态） */
function applyMisses(parsing: readonly CardModel[]): void {
  const live = new Set(parsing.map((c) => c.media.id))
  for (const id of parseMisses.keys()) if (!live.has(id)) parseMisses.delete(id)
  for (const c of parsing) {
    if (c.job) parseMisses.delete(c.media.id)
    else parseMisses.set(c.media.id, (parseMisses.get(c.media.id) ?? 0) + 1)
    c.jobLost = (parseMisses.get(c.media.id) ?? 0) > PARSE_MISS_LIMIT
  }
}

const uiSig = (): string => JSON.stringify([state.cards, state.cliUp, state.filter])

/**
 * U5 回归修复：解析中卡的 job 从未完成列表消失 ≠ 任务丢失（可能刚完成，import 页已关没人收尾）。
 * 按记住的 jobId 取终态：GET /api/jobs/:id phase=done → GET /result → validateSentenceJson →
 * importCourse 落库 → 卡转「待核对」。serve 不可达时保留 jobId 待恢复后重试；其余取不到 → false，
 * 照旧按任务丢失记账（PARSE_MISS_LIMIT）。同 mediaId 已建 set → importCourse 走 reimportSet，幂等。
 */
async function recoverJob(seq: number, c: CardModel): Promise<boolean> {
  const jobId = lastJobs.get(c.media.id)
  if (!jobId) return false
  let st: JobProgress
  try {
    st = await getJob(serveBase(), jobId)
  } catch (err) {
    if (!(err instanceof CliError && err.kind === 'unavailable')) lastJobs.delete(c.media.id)
    return false
  }
  if (seq !== mountSeq) return false
  if (st.phase !== 'done') {
    lastJobs.delete(c.media.id) // error/cancelled：结束即无结果可取，交回任务丢失记账
    return false
  }
  try {
    const raw = await getJobResult(serveBase(), jobId)
    if (seq !== mountSeq) return false
    const vr = validateSentenceJson(raw)
    if (!vr.ok) throw new Error(vr.errors.join('；'))
    await importCourse(c.media.id, vr.data)
    if (seq !== mountSeq) return false
    lastJobs.delete(c.media.id)
    return true
  } catch {
    lastJobs.delete(c.media.id) // 结果取不到/契约不过/落库失败 → 判失败（卡上有重试/删除出口）
    return false
  }
}

function render(root: HTMLElement): void {
  if (!alive()) return
  root.innerHTML = template(state)
  shell = root.firstElementChild as HTMLElement
  renderSig = uiSig()
  root.onclick = (ev) => {
    const t = ev.target as HTMLElement | null
    if (!t) return
    const filter = t.closest<HTMLElement>('[data-filter]')
    if (filter) {
      state.filter = (filter.dataset.filter ?? 'all') as FilterKey
      render(root)
      return
    }
    const del = t.closest<HTMLElement>('[data-del]')
    if (del) void handleDelete(root, del.dataset.del ?? '', del.dataset.name ?? '', del.dataset.job ?? '')
    const act = t.closest<HTMLElement>('[data-act]')
    if (act?.dataset.act === 'install') void handleInstall(root)
    if (act?.dataset.act === 'export-json') void handleExport(act.dataset.setId ?? '', act.dataset.base ?? '')
  }
}

/** tick 用：内容没变就不重绘（避免每秒整树重建 DOM） */
function renderIfChanged(root: HTMLElement): void {
  const sig = uiSig()
  if (sig === renderSig) return
  render(root)
}

/**
 * 侧栏「安装到主屏幕」（批次 B，A2HS）：消费 main.ts 捕获的 beforeinstallprompt → prompt()。
 * 事件一次性：无论接受/取消都置空（refreshInstallState 收起入口）；已装成 standalone 后入口不再出。
 * iOS 引导行没有 data-act（纯信息性），不会走到这里。
 */
async function handleInstall(root: HTMLElement): Promise<void> {
  const ev = takeInstallPrompt()
  if (!ev) return
  try {
    await ev.prompt()
    await ev.userChoice
  } catch {
    /* 用户取消 / 浏览器拒绝：事件已消费，入口收起，下次启动满足条件会再触发 */
  }
  refreshInstallState()
  render(root)
}

async function refresh(root: HTMLElement, seq: number): Promise<void> {
  // 库打不开（无痕/存储被禁）时列表按空处理、不停在白壳：原因由存储卡警示态说明（探针口径）
  const [cards, storage] = await Promise.all([loadCards().catch(() => [] as CardModel[]), loadStorage()])
  if (seq !== mountSeq) return // 已有更新的挂载接管（快速进出 import 等），旧链作废
  state.cards = cards
  state.storage = storage
  state.latestSetId = latestSetIdOf(cards)
  refreshInstallState()
  parseMisses.clear()
  if (cards.some((c) => c.state === 'parsing')) {
    const jobs = await fetchJobs()
    if (seq !== mountSeq) return
    state.cliUp = jobs !== null
    applyJobs(jobs)
    if (jobs) applyMisses(cards.filter((c) => c.state === 'parsing'))
  } else {
    state.cliUp = null
    applyJobs(null)
  }
  render(root)
  ensurePolling(root, seq)
}

/**
 * 1s 轮询（§7.2）。生命周期再校验：每 tick 重读卡片（解析完成/被删除的卡不会滞留为「解析中」），
 * 无解析中卡或任务全部判丢 → 停表；路由离开 / 组件卸载 → 停表。
 */
async function tick(root: HTMLElement, seq: number): Promise<void> {
  if (seq !== mountSeq || ticking) return
  if (!alive()) return stopPolling()
  ticking = true
  try {
    state.cards = await loadCards()
    if (seq !== mountSeq) return
    if (!alive()) return stopPolling()
    const parsing = state.cards.filter((c) => c.state === 'parsing')
    if (parsing.length === 0) {
      parseMisses.clear()
      state.cliUp = null
      applyJobs(null)
      stopPolling() // 卡片生命周期结束（完成解析/被删除）→ 轮询即止
      renderIfChanged(root)
      return
    }
    const jobs = await fetchJobs()
    if (seq !== mountSeq) return
    if (!alive()) return stopPolling()
    if (jobs === null) {
      // CLI 暂不可达：展示「解析失败」并保留 1s 重试（CLI 恢复后卡片自愈），不算任务丢失
      if (state.cliUp !== false) {
        state.cliUp = false
        applyJobs(null)
        renderIfChanged(root)
      }
      return
    }
    state.cliUp = true
    applyJobs(jobs)
    // U5 回归修复：消失的 job 先按记住的 jobId 取结果落库（转「待核对」），取不到才按任务丢失记账
    let recovered = false
    for (const c of parsing) {
      if (c.job || c.jobLost) continue
      if (await recoverJob(seq, c)) recovered = true
      if (seq !== mountSeq) return
      if (!alive()) return stopPolling()
    }
    if (recovered) {
      state.cards = await loadCards() // 落库后 set 已建：重读卡片，解析中列表收窄
      if (seq !== mountSeq) return
      if (!alive()) return stopPolling()
    }
    const live = recovered ? state.cards.filter((c) => c.state === 'parsing') : parsing
    applyMisses(live) // 只记账一次：recovered 卡已不在 live（set 已建），其 miss 计数随之清掉
    renderIfChanged(root)
    if (!live.some((c) => !c.jobLost)) stopPolling() // 任务全部判丢 → 不再无限轮询
  } finally {
    ticking = false
  }
}

export function homeView(root: HTMLElement): void {
  mountSeq++
  const seq = mountSeq
  stopPolling()
  parseMisses.clear()
  // 同步立壳哨兵：路由离开 = router 对常驻 #view 做 replaceChildren，会摘掉它 → alive() 失效即停表；
  // 同时挡住旧挂载在途 refresh 误写后续路由的屏（旧实现只查 root.isConnected，恒真）。
  root.innerHTML = '<div class="home-shell"></div>'
  shell = root.firstElementChild as HTMLElement
  void refresh(root, seq)
}

// ---------- 渲染与交互（render 内联于上方） ----------

/**
 * 卡片「⬇ 导出」（素材库直接导出句单）：复用句单编辑页的 exportAndDownload（同一 exportSetJson
 * 契约 + 同 .sentences.json 命名），baseName 口径与该页 doExport 一致（媒体文件名去扩展名，
 * 由模板算好随 data-base 带上）。下载纯前端动作，不改状态不重绘；素材库无错误横幅，
 * 契约校验失败（RepoError）静默吞掉（编辑页导出路径有 showError 面板兜底同类失败）。
 */
async function handleExport(setId: string, base: string): Promise<void> {
  if (!setId) return
  try {
    await exportAndDownload(setId, base || 'sentences')
  } catch {
    /* 句单契约校验/落库读取出错：无横幅出口，静默（句单编辑页可正常导出时走那边的错误面板） */
  }
}

/**
 * 删除课程（二次确认 → 级联，§3.2 不变量走 repo.deleteMedia）。
 * 可用性修复（用户反馈「导入的视频应该允许删除」——功能一直在，28px 图标入口发现不了）：
 *  - 确认文案明确级联后果：视频引用/句单/听写记录一并清除；视频文件本身不受影响（仍在本地）；
 *  - 解析中卡删除先 cancelJob 停掉本机解析任务（serve 不可达 / job 已结束 409·404 均 CliError →
 *    吞掉照删，不挡删除），并清掉该卡的 miss/jobId 记账，避免残留恢复链。
 */
async function handleDelete(root: HTMLElement, mediaId: string, name: string, jobId = ''): Promise<void> {
  if (!mediaId) return
  if (
    !confirm(
      `删除课程「${name}」？删除后该课视频引用、句单、听写记录将一并清除（视频文件本身不受影响，仍在你电脑上），不可恢复。`,
    )
  )
    return
  if (jobId && state.cliUp !== false) {
    try {
      await cancelJob(serveBase(), jobId)
    } catch (err) {
      if (!(err instanceof CliError)) throw err // 409（job 已结束）/ 不可达 → 吞掉；其余照常抛
    }
  }
  parseMisses.delete(mediaId)
  lastJobs.delete(mediaId)
  await deleteMedia(mediaId)
  await refresh(root, mountSeq)
}
