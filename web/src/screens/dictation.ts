/**
 * 听写 controller（单一整句检查屏）。
 * - `slot-input` 管键盘会话；controller 只接线视频、设置、保存与页眉。
 * - 检查不落库：只有检查态「下一句」（回车）才 saveAttempt 并更新本地 outcome。
 * - 规则 / 严格模式在下一句 load 前生效；播放参数经 video-zone 即时同步。
 */
import '../styles/screens/dictation.css'
import type { View } from '../router'
import { SlotInput } from '../components/slot-input'
import { openMaskDialog } from '../components/mask-dialog'
import { mountVideoZone, type VideoZoneHandle } from '../components/video-zone'
import { SegmentPlayer } from '../media/player'
import { buildSlots } from '../core/judge'
import { resolveDictationPlan, scopeFromParams, scopeKey } from '../core/dictation-plan'
import type { DictationPlan } from '../core/dictation-plan'
import { resolveRules } from '../core/normalize'
import {
  clearCursor,
  getCourse,
  getSettings,
  saveAttempt,
  setCursor,
  setMediaMaskRect,
  setSetting,
} from '../storage/repo'
import type { Course, SettingsRecord } from '../storage/repo'
import { LOOP_GAP_MS, LOOP_TIMES, SETTINGS_EVENT } from '../core/settings'
import type { MaskRect, SentenceJudge } from '../core/types'
import { backHtml, setBarActHandler, setBarContent, setBarLead } from './app-bar'
import {
  barHtml,
  emptyHtml,
  template,
} from './dictation-view'
import type { MaskDialogHandle } from '../components/mask-dialog'

interface DictationState {
  course: Course | null
  seg: Course['segments'][number] | null
  plan: DictationPlan | null
  pos: number
  settings: SettingsRecord | null
  startedAt: number
  submitting: boolean
}

const s: DictationState = {
  course: null,
  seg: null,
  plan: null,
  pos: 0,
  settings: null,
  startedAt: 0,
  submitting: false,
}

let host: HTMLElement | null = null
let input: SlotInput | null = null
let videoZone: VideoZoneHandle | null = null
let controller: AbortController | null = null
let maskDialog: MaskDialogHandle | null = null
const player = new SegmentPlayer()
let dead = false
let mountId = 0
let undoTimer = 0

const $ref = <T extends HTMLElement>(name: string): T =>
  (host?.querySelector<HTMLElement>(`[data-ref="${name}"]`) ?? null) as T

const total = (): number => s.course?.segments.length ?? 0
const doneCount = (): number => s.course?.segments.filter((seg) => seg.outcome !== null).length ?? 0

function setBar(): void {
  if (!s.course || !s.seg || !s.settings) return
  const badge = s.course.set?.confirmed === false
  setBarContent(barHtml({
    title: s.course.media.fileName.replace(/\.[^.]+$/, '') || s.course.media.fileName,
    setId: s.course.set?.id ?? '',
    total: total(),
    done: doneCount(),
    badgeHidden: !badge,
  }))
  const prog = $ref<HTMLElement>('prog')
  if (prog) prog.style.width = `${Math.round((doneCount() / Math.max(1, total())) * 100)}%`
  const doneEl = $ref<HTMLElement>('bar-done')
  if (doneEl) doneEl.textContent = String(doneCount())
}

function setRunningHead(): void {
  if (!s.course || !s.seg || !s.settings || !host?.isConnected) return
  const segNo = $ref<HTMLElement>('seg-no')
  if (segNo) segNo.textContent = String(s.seg.index + 1)
  const totalEl = $ref<HTMLElement>('seg-total')
  if (totalEl) totalEl.textContent = String(total())
  const center = $ref<HTMLElement>('rh-center')
  if (center) {
    const times = s.settings.loopTimes === 0 ? '∞' : s.settings.loopTimes
    center.textContent = `词数 ${wordCount()} · ${durationSec().toFixed(1)}s · 循环 ${times} · 间停 ${s.settings.loopGapMs}ms · 速度 ${s.settings.rate.toFixed(1)}×`
  }
  const scopeChip = $ref<HTMLElement>('scope-chip')
  if (scopeChip) {
    const plan = s.plan
    if (!plan || plan.scope.kind === 'remaining') {
      scopeChip.hidden = true
    } else {
      const label = plan.scope.kind === 'all'
        ? '重新听写'
        : plan.scope.kind === 'failed'
          ? '只听写没听对的'
          : '听写选中'
      scopeChip.textContent = `${label} · ${s.pos + 1}/${plan.ids.length}`
      scopeChip.hidden = false
    }
  }
  const badge = $ref<HTMLElement>('badge')
  if (badge) badge.hidden = s.course.set?.confirmed !== false
}

function wordCount(): number {
  if (!s.seg || !s.settings) return 0
  return buildSlots(s.seg.text, resolveRules(s.settings.normRules, s.settings.strictNorm)).length
}

function durationSec(): number {
  return s.seg ? (s.seg.endMs - s.seg.startMs) / 1000 : 0
}

function setPhase(phase: 'typing' | 'checking'): void {
  if (!host?.isConnected) return
  host.querySelector<HTMLElement>('.dict-page')?.setAttribute('data-state', phase)
}

function hideSubmitError(): void {
  const bar = $ref<HTMLElement>('submit-error')
  if (bar) bar.hidden = true
}

function showSubmitError(message: string): void {
  if (dead || !host?.isConnected) return
  const bar = $ref<HTMLElement>('submit-error')
  const text = $ref<HTMLElement>('submit-error-text')
  if (!bar || !text) return
  text.textContent = message
  bar.hidden = false
}

function hideMediaError(): void {
  const bar = $ref<HTMLElement>('media-error')
  if (bar) bar.hidden = true
}

function showMediaError(message: string): void {
  if (dead || !host?.isConnected) return
  const bar = $ref<HTMLElement>('media-error')
  const text = $ref<HTMLElement>('media-error-text')
  if (!bar || !text) return
  text.textContent = message
  bar.hidden = false
}

function clearUndoTimer(): void {
  window.clearTimeout(undoTimer)
  undoTimer = 0
}

function showJudgeBanner(judge: SentenceJudge): void {
  if (!host?.isConnected) return
  const banner = $ref<HTMLElement>('result-banner')
  const text = $ref<HTMLElement>('result-text')
  const undo = $ref<HTMLElement>('undo-link')
  if (!banner || !text) return
  banner.hidden = false
  banner.classList.toggle('passed', judge.passed)
  banner.classList.toggle('failed', !judge.passed)
  text.classList.toggle('bad', !judge.passed)
  text.innerHTML = `
    <span class="dot" aria-hidden="true"></span>${judge.passed ? '听对' : '没听对'} · 对 ${judge.correctCount} · 错 ${judge.wrongCount} · 漏 ${judge.missedCount}${judge.extraCount > 0 ? ` · 多 ${judge.extraCount}` : ''}`
  setPhase('checking')
  if (undo) undo.hidden = false
  clearUndoTimer()
  // CFM-007：撤销入口 5 秒后消失；检查态与已检查槽色保留，退格 / 点槽仍可回改。
  undoTimer = window.setTimeout(() => {
    const link = $ref<HTMLElement>('undo-link')
    if (link) link.hidden = true
  }, 5000)
}

function hideJudgeBanner(): void {
  clearUndoTimer()
  const banner = $ref<HTMLElement>('result-banner')
  if (banner) banner.hidden = true
}

function loadSeg(seg: Course['segments'][number]): void {
  if (!s.course?.set || !s.settings || !input || !videoZone || !s.plan) return
  s.seg = seg
  s.startedAt = Date.now()
  s.submitting = false
  hideSubmitError()
  hideMediaError()
  hideJudgeBanner()
  input.setRules(s.settings.normRules, s.settings.strictNorm)
  input.load(seg.text)
  player.load(s.course.media.blob, seg.startMs, seg.endMs)
  player.setLoop({
    times: s.settings.loopTimes === 0 ? Number.POSITIVE_INFINITY : s.settings.loopTimes,
    gapMs: s.settings.loopGapMs,
  })
  player.setRate(s.settings.rate)
  videoZone.applyMask(s.course.media.maskRect ?? null)
  setPhase('typing')
  setRunningHead()
  void setCursor(s.course.set.id, seg.id, scopeKey(s.plan.scope)).catch(console.error)
  void player.play()
}

async function saveNext(): Promise<void> {
  const course = s.course
  const seg = s.seg
  const plan = s.plan
  const settings = s.settings
  if (dead || !course?.set || !seg || !plan || !settings || !input || s.submitting) return
  const st = input.session.state
  if (st.phase !== 'checking' || !st.lastJudge) return
  const judge = st.lastJudge
  s.submitting = true
  hideSubmitError()
  player.pause()
  try {
    const outcome = input.session.nextOutcome()
    await saveAttempt({
      segmentId: seg.id,
      outcome,
      wordAttempts: judge.wordAttempts,
      extraCount: judge.extraCount,
      elapsedMs: Date.now() - s.startedAt,
    })
    if (dead || !host?.isConnected) return
    const segRow = course.segments.find((row) => row.id === seg.id)
    if (segRow) segRow.outcome = outcome
    setBar()
    setRunningHead()
    const next = s.pos + 1 < plan.ids.length
      ? course.segments.find((row) => row.id === plan.ids[s.pos + 1]) ?? null
      : null
    if (next) {
      s.pos += 1
      s.submitting = false
      loadSeg(next)
    } else {
      try {
        await clearCursor(course.set.id)
      } catch (error) {
        console.error(error)
      }
      if (dead || !host?.isConnected) return
      s.submitting = false
      location.hash = `#/review/${course.set.id}`
    }
  } catch (error) {
    s.submitting = false
    if (dead || !host?.isConnected) return
    const detail = error instanceof Error ? error.message : String(error)
    showSubmitError(`本句听写记录保存失败：${detail}。可点「重试保存」再试；反复失败请刷新页面后重进本句。`)
  }
}

function onClick(ev: MouseEvent): void {
  const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!target) return
  switch (target.dataset.act) {
    case 'undo-judge': {
      ev.preventDefault()
      input?.undo('restore')
      hideJudgeBanner()
      setPhase('typing')
      return
    }
    case 'retry-submit':
      void saveNext()
      return
    case 'dismiss-submit-err':
      hideSubmitError()
      return
    case 'dismiss-media-error':
      hideMediaError()
      return
  }
}

function onPointerDown(ev: PointerEvent): void {
  const target = ev.target as HTMLElement | null
  // 控制条 / 槽区 / 状态件不抢隐藏输入焦点（iPad 软键盘不收起，L6）。
  if (target?.closest('[data-nofocus], .answer-sheet, .player-controls')) ev.preventDefault()
}

function onSettingsEvent(ev: Event): void {
  const next = (ev as CustomEvent<SettingsRecord>).detail
  if (!next || dead || !host?.isConnected || !s.settings) return
  s.settings = next
  videoZone?.sync({
    playbackRate: next.rate,
    loopTimes: next.loopTimes,
    loopGapMs: next.loopGapMs,
  })
  input?.setAutoJudge(next.autoJudge)
  // 规则改变不改当前句；loadSeg 在下一句先调用 setRules。
  setRunningHead()
}

function cleanup(): void {
  dead = true
  clearUndoTimer()
  maskDialog?.close('destroy')
  maskDialog = null
  controller?.abort()
  controller = null
  input?.destroy()
  input = null
  videoZone?.destroy()
  videoZone = null
  player.destroy()
  setBarActHandler(null)
}

export const dictationView: View = (root, params) => {
  const my = ++mountId
  cleanup()
  controller = new AbortController()
  const signal = controller.signal
  dead = false
  s.course = null
  s.seg = null
  s.plan = null
  s.pos = 0
  s.settings = null
  s.startedAt = 0
  s.submitting = false
  addEventListener('hashchange', () => {
    if (mountId !== my) return
    cleanup()
  }, { once: true, signal })

  void (async () => {
    host = root
    s.settings = await getSettings()
    const course = await getCourse(params.setId ?? '')
    if (dead || !host?.isConnected) return
    if (!course || !course.set) {
      root.innerHTML = emptyHtml('<h2>课程不存在或还没建好</h2><p>回<a href="#/home">课程库</a>重新进入。</p>')
      return
    }
    s.course = course
    const scope = scopeFromParams({ scope: params.scope, ids: params.ids })
    const plan = resolveDictationPlan(course.segments, scope, {
      deepLinkSegId: params.segId ?? null,
      cursor: course.set.cursor ?? null,
    })
    if (!plan) {
      location.hash = `#/review/${course.set.id}`
      return
    }
    s.plan = plan
    s.pos = plan.startIndex
    const seg = course.segments.find((row) => row.id === plan.ids[s.pos]) ?? null
    if (dead || !host?.isConnected) return
    if (!seg) {
      location.hash = `#/review/${course.set.id}`
      return
    }
    s.seg = seg

    root.innerHTML = template({
      title: course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName,
      segIndex: seg.index,
      partIndex: seg.partIndex,
      partCount: seg.partCount,
      total: course.segments.length,
      words: buildSlots(seg.text, resolveRules(s.settings.normRules, s.settings.strictNorm)).length,
      durationSec: (seg.endMs - seg.startMs) / 1000,
      loopTimes: s.settings.loopTimes,
      loopGapMs: s.settings.loopGapMs,
      rate: s.settings.rate,
      setId: course.set.id,
    })
    host = root
    setBarLead(backHtml())
    setBarActHandler(null)
    setBar()
    setRunningHead()

    input = new SlotInput($ref<HTMLElement>('slots-host'), s.settings.normRules, {
      onChange: () => {
        setPhase(input?.session.state.phase ?? 'typing')
        setRunningHead()
        if (input?.session.state.phase === 'typing') {
          hideJudgeBanner()
          hideSubmitError()
        }
      },
      onJudge: (judge) => showJudgeBanner(judge),
      onNext: () => void saveNext(),
    }, { autoJudge: s.settings.autoJudge })

    videoZone = mountVideoZone($ref<HTMLElement>('video-zone'), {
      player,
      settings: {
        playbackRate: s.settings.rate,
        loopTimes: s.settings.loopTimes,
        loopGapMs: s.settings.loopGapMs,
      },
      mediaKind: course.media.kind,
      onError: (message) => showMediaError(message),
      onCollapse: () => hideMediaError(),
      maskRect: course.media.maskRect ?? null,
      onControl: (control, value) => {
        if (!s.settings || dead) return
        if (control === 'rate' && typeof value === 'number') {
          s.settings.rate = value as SettingsRecord['rate']
          void setSetting('rate', s.settings.rate)
        } else if (control === 'loop' && typeof value === 'number') {
          const loopTimes = LOOP_TIMES.find((candidate) => candidate === value)
          if (loopTimes === undefined) return
          s.settings.loopTimes = loopTimes
          void setSetting('loopTimes', loopTimes)
        } else if (control === 'gap' && typeof value === 'number') {
          const loopGapMs = LOOP_GAP_MS.find((candidate) => candidate === value)
          if (loopGapMs === undefined) return
          s.settings.loopGapMs = loopGapMs
          void setSetting('loopGapMs', loopGapMs)
        }
        setRunningHead()
      },
      onMaskEdit: () => {
        const video = videoZone?.video
        if (!video || !s.course) return
        let pendingRect: MaskRect | null = null
        maskDialog = openMaskDialog({
          video,
          mediaId: s.course.media.id,
          title: `设置遮挡区 · ${s.course.media.fileName}`,
          initial: s.course.media.maskRect ?? null,
          save: (rect) => {
            pendingRect = rect
            return setMediaMaskRect(s.course!.media.id, rect)
          },
          onDone: (result) => {
            maskDialog = null
            if (!s.course || result === 'cancelled') return
            s.course.media.maskRect = result === 'cleared' ? undefined : pendingRect ?? undefined
            videoZone?.applyMask(s.course.media.maskRect ?? null)
            input?.focus()
          },
          playback: {
            play: () => video.play(),
            pause: () => player.pause(),
            resume: () => player.play(),
            isPlaying: () => player.wantsPlay || !video.paused,
          },
          onError: (message) => showMediaError(message),
          seekToMs: player.positionMs,
        })
      },
    })

    root.addEventListener('click', onClick, { signal })
    root.addEventListener('pointerdown', onPointerDown, { signal })
    window.addEventListener(SETTINGS_EVENT, onSettingsEvent, { signal })
    loadSeg(seg)
  })()
}
