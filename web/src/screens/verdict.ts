/**
 * U9 · 判定页（#/verdict/:setId/:attemptId）。
 * 样式源 design/dictation/verdict.html（类名照抄，css 在 styles/screens/verdict.css）。
 * 编排层：状态对象 + 显式 render（§1.1）；模板纯函数在 ./verdict.view。
 *
 * 数据只读经 storage 公开 API：getCourse / getSettings / nextSegment / updateSegment /
 * updateSegmentText。repo 未暴露 attempt 读 API（U3 面向 U8/U9 的缺口），本屏按 §2.2
 * 依赖方向经 storage/db 薄封装做只读访问（不改 storage/ 任何文件）。
 * 不变量（§3.2）：attempt 历史只读不回溯；答案修正 textSource=user 只影响后续判定。
 */
import '../styles/screens/verdict.css'
import type { RouteParams } from '../router'
import { STORE, allByIndex, getRow, withTransaction } from '../storage/db'
import type { AttemptRow } from '../storage/db'
import { getCourse, getSettings, nextSegment, updateSegment, updateSegmentText } from '../storage/repo'
import type { Course, SettingsRecord } from '../storage/repo'
import { RepoError } from '../storage/repo'
import { SegmentPlayer } from '../media/player'
import { SETTINGS_EVENT } from './settings-view'
import { COUNTDOWN_S, barHtml, barLeadHtml, fatalHtml, screenHtml } from './verdict.view'
import type { VerdictState } from './verdict.view'
import { setBarContent, setBarLead } from './app-bar'

let state: VerdictState = freshState('', '')
let host: HTMLElement | null = null
let player: SegmentPlayer | null = null
let videoEl: HTMLVideoElement | null = null
let loadedKey = ''
let countdownTimer = 0
/** 设置面板广播（SETTINGS_EVENT）解绑器：teardown 摘掉，不跨屏触发 */
let offSettings: (() => void) | null = null

function freshState(setId: string, attemptId: string): VerdictState {
  return {
    setId,
    attemptId,
    course: null,
    seg: null,
    attempt: null,
    attempts: [],
    rules: {},
    autoReplay: true,
    next: null,
    editOpen: false,
    textDraft: '',
    giveupArmed: false,
    countdown: null,
    autoNext: false,
    notice: null,
    error: null,
    frameFallback: true, // 视频元数据就绪前先按降级页帧占位，避免空帧区
    replaying: false,
  }
}

// ---------- attempt 只读（repo 缺口的薄封装，见文件头注释） ----------

async function loadAttempt(attemptId: string): Promise<AttemptRow | null> {
  const row = await withTransaction([STORE.attempts], 'readonly', (tx) =>
    getRow<AttemptRow>(tx, STORE.attempts, attemptId),
  )
  return row ?? null
}

async function loadAttempts(segmentId: string): Promise<AttemptRow[]> {
  const rows = await withTransaction([STORE.attempts], 'readonly', (tx) =>
    allByIndex<AttemptRow>(tx, STORE.attempts, 'segmentId', segmentId),
  )
  return rows.sort((a, b) => a.seq - b.seq)
}

// ---------- 渲染 ----------

function render(): void {
  if (!host || !host.isConnected) return
  const fatal = state.error !== null && (state.attempt === null || state.seg === null)
  // 顶栏件收编进壳 app-bar（收尾批次 A · 单顶栏统一）：返回键 + crumb/进度/统计 chip
  setBarLead(barLeadHtml(state))
  setBarContent(barHtml(state))
  host.innerHTML = `
    <div class="verdict-host">
      <div class="verdict-body">${fatal ? fatalHtml(state) : screenHtml(state)}</div>
    </div>`
  if (!fatal) attachPlayer()
}

function attachPlayer(): void {
  const frameHost = host?.querySelector<HTMLElement>('[data-ref="frame-video"]')
  if (frameHost && player) videoEl = player.attach(frameHost)
}

/** 倒计时逐秒只补丁 ring/文案（整屏重渲染会打断「答案有错？」输入焦点） */
function patchCountdown(): void {
  const remain = state.countdown
  const next = state.next
  if (remain === null || !next || !host?.isConnected) return
  const ring = host.querySelector<HTMLElement>('.next-row .ring')
  if (ring) {
    ring.style.background = `conic-gradient(var(--accent) ${Math.round((remain / COUNTDOWN_S) * 360)}deg, var(--surface-2) 0)`
    const b = ring.querySelector('b')
    if (b) b.textContent = `${remain}s`
  }
  const label = host.querySelector<HTMLElement>('.next-row .txt b')
  if (label) label.textContent = `${remain} 秒后自动进入第 ${next.index + 1} 句并播放`
}

function showError(err: unknown): void {
  state.error = err instanceof RepoError ? err.errors.join('；') : err instanceof Error ? err.message : String(err)
}

async function reloadCourse(): Promise<void> {
  if (!state.course) return
  const course: Course | null = await getCourse(state.course.media.id)
  if (!host?.isConnected || !course) return
  state.course = course
  state.seg = course.segments.find((s) => s.id === state.attempt?.segmentId) ?? state.seg
  state.next = await nextSegment(state.setId)
  if (state.seg && state.editOpen) state.textDraft = state.seg.text
}

// ---------- 重听（SegmentPlayer：帧区常驻 video 节点，重听即区间播放） ----------

function watchFrame(video: HTMLVideoElement): void {
  let settled = false
  const settle = (fallback: boolean): void => {
    if (settled) return
    settled = true
    if (state.frameFallback === fallback) return
    state.frameFallback = fallback
    render()
  }
  video.addEventListener('loadedmetadata', () => settle(false), { once: true })
  video.addEventListener('error', () => settle(true), { once: true })
  window.setTimeout(() => settle(true), 2500)
}

function ensurePlayer(startMs: number, endMs: number): void {
  const blob = state.course?.media.blob
  if (!blob) return
  if (!player) {
    player = new SegmentPlayer()
    player.onEnded(() => {
      state.replaying = false
      render()
    })
    player.on('error', (e) => {
      state.replaying = false
      showError(new Error(`重听失败：${e.message}`))
      render()
    })
  }
  const key = `${state.seg?.id}:${startMs}-${endMs}`
  if (!videoEl) {
    const frameHost = host?.querySelector<HTMLElement>('[data-ref="frame-video"]')
    if (frameHost) videoEl = player.attach(frameHost)
  }
  if (!loadedKey || loadedKey !== key) {
    player.load(blob, startMs, endMs)
    loadedKey = key
    if (videoEl) watchFrame(videoEl)
  }
}

function startReplay(): void {
  const seg = state.seg
  if (!seg) return
  ensurePlayer(seg.startMs, seg.endMs)
  player?.setLoop(null)
  player?.play()
  state.replaying = true
  render()
}

function stopReplay(): void {
  if (!state.replaying) return
  player?.stop() // → ended 事件回 render（不在播则只归位播放头）
  state.replaying = false
}

// ---------- 倒计时（D6：通过 2s 自动下一句，可停） ----------

function startCountdown(): void {
  if (countdownTimer || !state.next) return
  state.autoNext = true
  state.countdown = COUNTDOWN_S
  countdownTimer = window.setInterval(() => {
    const remain = (state.countdown ?? 1) - 1
    if (remain <= 0) {
      goNext()
      return
    }
    state.countdown = remain
    patchCountdown()
  }, 1000)
  render() // 置状态后立即渲染倒计时行（bootstrap 的首渲染在启动前已完成）
}

function stopCountdown(): void {
  if (countdownTimer) {
    window.clearInterval(countdownTimer)
    countdownTimer = 0
  }
  state.autoNext = false
  state.countdown = null
}

function goNext(): void {
  stopCountdown()
  stopReplay()
  location.hash = `#/dictation/${state.setId}` // 听写页定位「首个非终态句」（FR-5.3）
}

// ---------- 动作 ----------

async function saveAnswer(): Promise<void> {
  const seg = state.seg
  if (!seg) return
  const text = state.textDraft
  if (text === seg.text) {
    state.notice = '文本未改动'
    render()
    return
  }
  try {
    await updateSegmentText(seg.id, text)
    state.editOpen = false
    state.notice = '已保存修正 · 历史判定不回溯，下句生效'
    state.error = null
    await reloadCourse()
    render()
  } catch (err) {
    showError(err)
    render()
  }
}

async function giveUp(): Promise<void> {
  const seg = state.seg
  if (!seg || seg.status === 'given-up') return
  if (!state.giveupArmed) {
    state.giveupArmed = true // 二次确认：第一次点击只武装按钮
    render()
    return
  }
  try {
    await updateSegment(seg.id, { status: 'given-up', lastActiveAt: Date.now() })
    state.giveupArmed = false
    stopReplay()
    state.notice = '已记为放弃 · 整句答案见上方'
    state.error = null
    await reloadCourse()
  } catch (err) {
    showError(err)
  }
  render()
}

// ---------- 事件（onclick/oninput 属性赋值：路由重入不叠加监听器） ----------

function onClick(ev: MouseEvent): void {
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!t) return
  switch (t.dataset.act) {
    case 'replay':
      if (state.replaying) stopReplay()
      else startReplay()
      return render()
    case 'giveup':
      return void giveUp()
    case 'rewrite':
      stopCountdown()
      stopReplay()
      return goNext() // 「重写」= 清空本句回 S5 重听重写（新 attempt）
    case 'stay':
      stopCountdown()
      return render()
    case 'next':
      return goNext()
    case 'home':
      stopCountdown()
      stopReplay()
      location.hash = '#/home'
      return
    case 'review':
      stopCountdown()
      stopReplay()
      location.hash = `#/review/${state.setId}` // 复盘页（U11 已实现）：错词本 / 成绩统计 / 导出
      return
    case 'toggle-edit': {
      state.editOpen = !state.editOpen
      state.notice = null
      state.error = null
      if (state.editOpen && state.seg) state.textDraft = state.seg.text
      render()
      host?.querySelector<HTMLInputElement>('[data-ref="answer-in"]')?.focus()
      return
    }
    case 'save-answer':
      return void saveAnswer()
    case 'cancel-edit':
      state.editOpen = false
      state.error = null
      if (state.seg) state.textDraft = state.seg.text
      return render()
  }
}

function onInput(ev: Event): void {
  const t = ev.target as HTMLInputElement
  if (t.dataset.ref === 'answer-in') state.textDraft = t.value // 草稿即时记，不重渲染（保光标）
}

function onKeyDown(ev: KeyboardEvent): void {
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!t || t.tagName === 'BUTTON' || t.tagName === 'INPUT' || t.tagName === 'A') return
  ev.preventDefault()
  t.click()
}

function teardown(): void {
  stopCountdown()
  stopReplay()
  player?.stop()
  player = null
  videoEl = null
  loadedKey = ''
  if (offSettings) offSettings() // 设置面板广播解绑（hashchange once 监听器触发）
}

// ---------- 入口 ----------

async function bootstrap(): Promise<void> {
  const { setId, attemptId } = state
  try {
    const [attempt, course, settings] = await Promise.all([loadAttempt(attemptId), getCourse(setId), getSettings()])
    if (!host?.isConnected) return
    if (!attempt) {
      state.error = `找不到练习记录 ${attemptId}（链接可能过期）。`
      render()
      return
    }
    const seg = course?.segments.find((s) => s.id === attempt.segmentId) ?? null
    if (!course || !seg) {
      state.error = course ? `练习记录 ${attemptId} 不属于课程 ${setId}。` : `找不到课程 ${setId}：回素材库重新进入。`
      render()
      return
    }
    state.attempt = attempt
    state.course = course
    state.seg = seg
    state.textDraft = seg.text
    state.rules = { ...settings.normRules }
    state.autoReplay = settings.autoReplay
    state.attempts = await loadAttempts(seg.id)
    state.next = await nextSegment(setId)
    render()
    if (!attempt.passed && state.autoReplay) startReplay() // fail 态自动重播（可关）
    if (attempt.passed && state.next) startCountdown() // pass 态 D6 自动下一句
  } catch (err) {
    if (!host?.isConnected) return
    showError(err)
    render()
  }
}

export function verdictScreen(root: HTMLElement, params: RouteParams): void {
  teardown()
  host = root
  state = freshState(params.setId ?? '', params.attemptId ?? '')
  // 顶栏件收编进壳 app-bar（收尾批次 A · 单顶栏统一）：载入态也给出返回键 + crumb
  setBarLead(barLeadHtml(state))
  setBarContent(barHtml(state))
  root.innerHTML = `
    <div class="verdict-host">
      <div class="verdict-body"></div>
    </div>`
  root.onclick = onClick
  root.oninput = onInput
  root.onkeydown = onKeyDown
  // 设置面板改动即生效：autoReplay 开关切换时重渲染（banner 文案/自动重播行为随动）
  const onSettings = (ev: Event): void => {
    const next = (ev as CustomEvent<SettingsRecord>).detail
    if (!next || !host?.isConnected) return
    if (next.autoReplay !== state.autoReplay) {
      state.autoReplay = next.autoReplay
      render()
    }
  }
  window.addEventListener(SETTINGS_EVENT, onSettings)
  offSettings = () => window.removeEventListener(SETTINGS_EVENT, onSettings)
  // 离开本屏（hashchange 先于下一屏挂载）必须停播放/倒计时；once 避免监听器堆积
  window.addEventListener('hashchange', teardown, { once: true })
  void bootstrap()
}
