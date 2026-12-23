/**
 * U9 · 判定页的渲染层（(state) → html 纯函数，零副作用）。
 * 类名与两态结构照抄 design/dictation/verdict.html（事实源：上视频帧+标准答案 ≈42%、
 * 下判定回顾；.session data-state="fail|pass" 切 .fail-only/.pass-only）。
 * 顶部顶栏件（barLeadHtml/barHtml，写入壳 app-bar 槽位）、.answer-edit、.verdict-msg、完成行为实现补充（缘由见 css「实现补充」）。
 */
import { buildSlots, computeFirstTryPass } from '../core/judge'
import type { NormRules } from '../core/types'
import type { AttemptRow, SegmentRow } from '../storage/db'
import type { Course } from '../storage/repo'

export type { AttemptRow, SegmentRow }

/** D6 通过自动下一句倒计时（秒，设计稿 .next-row「2s」口径） */
export const COUNTDOWN_S = 2

export interface VerdictState {
  setId: string
  attemptId: string
  course: Course | null
  /** 当前判定句（attempt.segmentId 对应句） */
  seg: SegmentRow | null
  attempt: AttemptRow | null
  /** 本句全部 attempt（seq 升序，含当前）——D2 一次过徽章与提示用量用 */
  attempts: AttemptRow[]
  /** 归一化规则开关（settings.normRules，槽位/槽宽与其同口径 RK7） */
  rules: Partial<NormRules>
  /** settings.autoReplay（fail 态 banner 文案与自动重播开关） */
  autoReplay: boolean
  /** nextSegment(setId)：null = 本句已是最后一句（全终态 → 复盘出口） */
  next: SegmentRow | null
  editOpen: boolean
  textDraft: string
  /** 「看答案」二次确认：第一次点击置 armed，再点执行 */
  giveupArmed: boolean
  /** 倒计时剩余秒（null = 未启动/已停） */
  countdown: number | null
  /** 倒计时进行中（停在本句后置 false，next-row 转手动态） */
  autoNext: boolean
  notice: string | null
  error: string | null
  /** 视频无画面（素材缺失/解码失败）→ 降级为设计稿页帧 */
  frameFallback: boolean
  replaying: boolean
}

const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)

export const displayTitle = (course: Course | null): string =>
  course ? course.media.fileName.replace(/\.[^.]+$/, '') || course.media.fileName : ''

/** 判定用时（设计稿「判定用时 0.08s」口径） */
export const fmtElapsed = (ms: number): string => `${(ms / 1000).toFixed(2)}s`

const TERMINAL: readonly SegmentRow['status'][] = ['passed', 'given-up', 'skipped']

/** 顶栏进度：已到终态句占比（与听写页「课程进度」同口径） */
export const progressPct = (segments: readonly SegmentRow[]): number => {
  if (segments.length === 0) return 0
  const done = segments.filter((s) => TERMINAL.includes(s.status)).length
  return Math.round((done / segments.length) * 100)
}

/** 顶栏提示用量（「已用 H3 等」）：次数据 seg.hintsUsed，最深档取本句 attempt 最高档 */
export function hintChipOf(seg: SegmentRow, attempts: readonly AttemptRow[]): string {
  if (seg.hintsUsed <= 0) return '未用提示'
  const maxLevel = attempts.reduce((m, a) => Math.max(m, a.hintLevel), 0)
  const lv = maxLevel >= 2 ? `（H${maxLevel}）` : '（H1 免费）'
  return `已用提示 ${seg.hintsUsed}${lv}`
}

// ---------- 逐槽回顾（纯函数，测试直测） ----------

const slotsOf = (segText: string, rules?: Partial<NormRules>) => buildSlots(segText, rules)

/** 逐槽回顾（fail 态）：绿槽＝对 · 红槽＝错（含错词） · 虚线槽＝漏（槽宽=字母数，--n 照设计稿） */
export function slotReviewHtml(segText: string, attempt: AttemptRow, rules?: Partial<NormRules>): string {
  const slots = slotsOf(segText, rules)
  return attempt.wordAttempts
    .map((w) => {
      const slot = slots[w.slotIndex]
      const input = w.input.trim()
      if (w.final === 'correct') {
        return `<span class="slot slot-ok">${esc(input || slot?.answer || '')}</span>`
      }
      if (w.final === 'wrong') {
        return `<span class="slot slot-bad">${esc(input)}<i class="mark">✗ 未改 · 第 ${w.slotIndex + 1} 词</i></span>`
      }
      const width = slot?.width ?? Math.max(input.length, 3)
      return `<span class="slot slot-miss slot--w" style="--n:${width}"><i class="mark">漏 · ${width} 字母</i></span>`
    })
    .join('')
}

/** 逐槽回顾（pass 态）：全绿锁定，槽文取最终提交输入 */
export function passSlotsHtml(attempt: AttemptRow): string {
  return attempt.wordAttempts.map((w) => `<span class="slot slot-ok">${esc(w.input.trim())}</span>`).join('')
}

/** 你的输入（整句原文）：提交输入按槽序拼回（漏槽不占位），全空给占位说明 */
export function inputEchoOf(attempt: AttemptRow): string {
  const echo = attempt.wordAttempts
    .map((w) => w.input.trim())
    .filter((s) => s.length > 0)
    .join(' ')
  return echo || '（本句未提交任何词）'
}

/** 错词 chip：「错 2：hva → has（第 2 词）· finish → finished（第 4 词）」 */
export function wrongChipOf(segText: string, attempt: AttemptRow, rules?: Partial<NormRules>): string {
  const slots = slotsOf(segText, rules)
  const wrongs = attempt.wordAttempts.filter((w) => w.final === 'wrong')
  const detail = wrongs
    .map((w) => `${w.input.trim()} → ${slots[w.slotIndex]?.answer ?? '?'}（第 ${w.slotIndex + 1} 词）`)
    .join('· ')
  return `错 ${wrongs.length}${detail ? `：${detail}` : ''}`
}

/** 漏词 chip：「漏 1：her（第 5 词）」 */
export function missedChipOf(segText: string, attempt: AttemptRow, rules?: Partial<NormRules>): string {
  const slots = slotsOf(segText, rules)
  const missed = attempt.wordAttempts.filter((w) => w.final === 'missed')
  const detail = missed
    .map((w) => `${slots[w.slotIndex]?.answer ?? '?'}（第 ${w.slotIndex + 1} 词）`)
    .join(' · ')
  return `漏 ${missed.length}${detail ? `：${detail}` : ''}`
}

/** 错误总次数（D2 口径展示：当场改对的 missCount 也计入，但不降档） */
export const missTotalOf = (attempt: AttemptRow): number =>
  attempt.wordAttempts.reduce((n, w) => n + w.missCount, 0)

/** 本句 attempt 是否为「看一眼/揭示整句」（H4）：§3.2 口径 = 看到答案 = 放弃，无论槽位对错 */
export function isPeekAttempt(a: AttemptRow): boolean {
  return a.hintLevel >= 4 || a.hintKind === 'video-peek'
}

/** 一次过徽章（D2：computeFirstTryPass 按本句全历史口径）：一次过 / 看一眼=放弃 / 提示后过 · H 档
 * （「看一眼=放弃」优先于全对展示：repo 层已把该句记 given-up，徽章不再标「过」） */
export function badgeOf(attempts: readonly AttemptRow[]): { label: string; firstTryPass: boolean } {
  const firstTryPass = computeFirstTryPass(
    attempts.map((a) => ({ passed: a.passed, hintLevel: a.hintLevel, missCount: missTotalOf(a) })),
  )
  if (firstTryPass) return { firstTryPass: true, label: '一次过 · 0 提示' }
  const last = attempts[attempts.length - 1]
  if (last && isPeekAttempt(last)) return { firstTryPass: false, label: '看一眼=放弃 · H4' }
  const lv = last && last.hintLevel >= 2 ? `H${last.hintLevel}` : 'H1'
  return { firstTryPass: false, label: `提示后过 · ${lv}` }
}

// ---------- 模板 ----------

/** 返回键（收尾批次 A · 单 app-bar 统一）：写入壳 app-bar 的 lead 槽（brand 之前） */
export function barLeadHtml(state: VerdictState): string {
  const inSession = state.seg !== null && state.attempt !== null
  return `<a class="icon-btn" href="${inSession ? `#/dictation/${esc(state.setId)}` : '#/home'}" aria-label="${inSession ? '返回听写' : '返回素材库'}"><svg><use href="/icons.svg#i-back"/></svg></a>`
}

/** 顶栏内容（写入壳 app-bar 的 #bar-slot）：crumb + 课程进度 + 句/次/提示用量 chip，文案口径照设计稿顶栏 */
export function barHtml(state: VerdictState): string {
  const { seg, attempt, course } = state
  if (!seg || !attempt) {
    return `<div class="bar-crumb"><span>判定</span></div><span class="bar-grow"></span>${
      state.error
        ? '<span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>打不开</span>'
        : '<span class="chip">载入中…</span>'
    }`
  }
  const segments = course?.segments ?? []
  const pct = progressPct(segments)
  return `
    <div class="bar-crumb"><span>听写 · ${esc(displayTitle(course))}</span><span class="sep">/</span><b>第 ${seg.index + 1} 句判定</b></div>
    <span class="bar-grow"></span>
    <div class="bar-progress" role="progressbar" aria-label="课程进度" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
    <span class="chip">句 ${seg.index + 1}/${segments.length} · 第 ${attempt.seq} 次尝试 · ${hintChipOf(seg, state.attempts)}</span>`
}

/** 视频无画面时的降级页帧：前一句 / 当前句（.cur 高亮）/ 后一句，仿设计稿教材页 */
function pageFrameHtml(state: VerdictState): string {
  const { seg, course, attempt } = state
  if (!seg) return ''
  const all = course?.segments ?? []
  const prev = all.find((s) => s.index === seg.index - 1)
  const nextLine = all.find((s) => s.index === seg.index + 1)
  const head = `<span>${esc(displayTitle(course))} · 句 ${seg.index + 1}/${all.length}</span><span>第 ${attempt?.seq ?? 1} 次尝试</span>`
  const lines = [
    prev ? `<p>${esc(prev.text)}</p>` : '',
    `<p class="cur"><span>${esc(seg.text)}</span></p>`,
    nextLine ? `<p>${esc(nextLine.text)}</p>` : '',
  ]
  return `<div class="pg-head">${head}</div>${lines.join('')}`
}

function sourceChipHtml(state: VerdictState): string {
  const engine = state.course?.set?.generator.engine ?? 'whisper'
  return state.seg?.textSource === 'user'
    ? '<span class="chip">来源：人工修正 · 可再改</span>'
    : `<span class="chip">来源：${esc(engine)} 直出 · 可修正</span>`
}

function answerEditHtml(state: VerdictState): string {
  return `
    <div class="answer-edit">
      <span class="lbl">修正本句答案</span>
      <input type="text" value="${esc(state.textDraft)}" data-ref="answer-in" aria-label="修正本句答案文本">
      <a class="btn btn-sm btn-primary" data-act="save-answer" role="button">保存</a>
      <a class="btn btn-sm btn-ghost" data-act="cancel-edit" role="button">取消</a>
      <span class="chip chip-honey">保存标 textSource=user · 历史判定不回溯，下句生效</span>
    </div>`
}

/** 上区：视频帧（SegmentPlayer 常驻节点，无画面降级页帧）+ 标准答案 + 答案修正入口 */
export function stageHtml(state: VerdictState): string {
  const fb = state.frameFallback
  return `
    <div class="stage">
      <div class="frame-card">
        ${fb ? `<div class="frame page-frame">${pageFrameHtml(state)}</div>` : ''}
        <div class="frame-video${fb ? ' hidden' : ''}" data-ref="frame-video"></div>
      </div>
      <div class="card answer-card">
        <span class="tx">${esc(state.seg?.text ?? '')}</span>
        <span class="side">
          ${sourceChipHtml(state)}
          <a class="chip" data-act="toggle-edit" role="button" aria-expanded="${state.editOpen}"><svg><use href="/icons.svg#i-help"/></svg>答案有错？</a>
        </span>
      </div>
      ${state.editOpen ? answerEditHtml(state) : ''}
    </div>`
}

function bannerHtml(state: VerdictState): string {
  const attempt = state.attempt!
  if (!attempt.passed) {
    const wrong = attempt.wordAttempts.filter((w) => w.final === 'wrong').length
    const missed = attempt.wordAttempts.filter((w) => w.final === 'missed').length
    // F2 · 整句模式（free-text）extra-only：多余词不入 wordAttempts（core/free-text 契约），
    // passed 又要求 extra=0 → 错漏全 0 的未通过只能是「仅多余词」。attempt 行不携带 extra 数
    // （Attempt 只插不改，加字段属 schema 变更，范围外），此处按「多 ≥1」口径呈现。
    const extraOnly = attempt.mode === 'free-text' && wrong + missed === 0
    const headline = extraOnly
      ? '未通过 · 仅多余词（错 0 · 漏 0 · 多 ≥1）'
      : `未通过 · ${wrong + missed} 处（错 ${wrong} · 漏 ${missed}）`
    const replayNote = state.autoReplay ? '已自动重播（可关）' : '自动重播已关'
    return `
      <div class="banner fail fail-only">
        <svg><use href="/icons.svg#i-x"/></svg>
        <span>${headline}<span class="sub">　带错交卷已确认 · 未改错词按错计入 · ${replayNote}</span></span>
        <span class="grow"></span>
        <span class="chip" style="background:var(--surface); color:var(--bad)">第 ${attempt.seq} 次</span>
      </div>`
  }
  const peek = isPeekAttempt(attempt)
  return `
    <div class="banner pass pass-only">
      <svg><use href="/icons.svg#i-check"/></svg>
      <span>${peek ? '看一眼 · 槽位全对，但本句按「看一眼 = 放弃」记 given-up' : '通过 · 逐词全对'}<span class="sub">　判定用时 ${fmtElapsed(attempt.elapsedMs)}</span></span>
      <span class="grow"></span>
      <span class="badge-once"><svg><use href="/icons.svg#i-bee"/></svg>${esc(badgeOf(state.attempts).label)}</span>
    </div>`
}

function diffCardHtml(state: VerdictState): string {
  const seg = state.seg!
  const attempt = state.attempt!
  const { rules } = state
  const correct = attempt.wordAttempts.filter((w) => w.final === 'correct').length
  const wrong = attempt.wordAttempts.filter((w) => w.final === 'wrong').length
  const missed = attempt.wordAttempts.filter((w) => w.final === 'missed').length
  // F2 · extra 数不在 attempt 行（契约见 core/free-text.ts opsToWordAttempts）：整句模式错漏全 0
  // 的未通过 = 仅多余词，按「多 ≥1」呈现；逐词模式无 extra 概念（槽位 1:1，记注释不做）。
  const extraChip =
    attempt.mode === 'free-text' && !attempt.passed && wrong + missed === 0
      ? '多 ≥1（整句多余词，不占槽）'
      : '多 0'
  const badge = badgeOf(state.attempts)
  const passChips = `
    <div class="slots-legend pass-only">
      <span class="chip chip-honey">${
        badge.firstTryPass
          ? '一次过：无 H2–H4 提示'
          : isPeekAttempt(attempt)
            ? '看一眼=放弃：本句已记 given-up（H4），不再进错句重练'
            : `提示后过：本句最高 H${attempt.hintLevel}`
      } · 错误 ${missTotalOf(attempt)} 次（改对不降档，D2）</span>
      <span class="chip">逐词即时判定 + 填完自动交卷，全对即过（BR-7）</span>
    </div>`
  return `
    <div class="card diff-card">
      <span class="lbl fail-only" style="display:block">逐槽回顾 —— 绿槽＝对 · 红槽＝错 · 虚线槽＝漏</span>
      <div class="slots fail-only" aria-label="逐词槽位判定回顾（未通过）">${slotReviewHtml(seg.text, attempt, rules)}</div>
      <div class="slots pass-only" aria-label="逐词槽位判定回顾（通过）">${passSlotsHtml(attempt)}</div>
      <div class="slots-legend fail-only">
        <span class="chip chip-bad">${esc(wrongChipOf(seg.text, attempt, rules))}</span>
        <span class="chip chip-honey">${esc(missedChipOf(seg.text, attempt, rules))}</span>
        <span class="chip">带错交卷已确认 · 未改错词按错计 fail · 已入错词本</span>
      </div>
      ${passChips}
      <div>
        <span class="lbl fail-only" style="display:block">你的输入（整句原文）</span>
        <p class="input-echo fail-only">${esc(inputEchoOf(attempt))}</p>
      </div>
      <div class="legend fail-only">
        <span class="chip"><span class="dot" style="background:var(--good)"></span>对 ${correct}</span>
        <span class="chip"><span class="dot" style="background:var(--bad)"></span>错 ${wrong}</span>
        <span class="chip"><span class="dot" style="background:var(--miss)"></span>漏 ${missed}</span>
        <span class="chip"><span class="dot" style="background:var(--line)"></span>${extraChip}</span>
        <span class="chip">容错：大小写 / 标点 / 缩写等价已归一（严格模式可全关）</span>
      </div>
    </div>`
}

/** 通过：2s 倒计时自动下一句（D6，可停）；最后一句 → 复盘出口（#/review/:setId，U11 已实现） */
function nextRowHtml(state: VerdictState): string {
  const next = state.next
  if (!next) {
    const total = state.course?.segments.length ?? 0
    return `
      <div class="next-row pass-only finish">
        <span class="ring"><svg><use href="/icons.svg#i-flag"/></svg></span>
        <span class="txt"><b>最后一句完成 · 全部 ${total} 句已练完</b><small>错词本 · 成绩统计 · 导出备份 → 复盘页</small></span>
        <span class="grow"></span>
        <a class="btn btn-ghost" data-act="home" role="button">回素材库</a>
        <a class="btn btn-primary btn-lg" data-act="review" role="button">去复盘<svg><use href="/icons.svg#i-arrow-r"/></svg></a>
      </div>`
  }
  if (!state.autoNext) {
    return `
      <div class="next-row pass-only">
        <span class="ring"><svg style="width:16px;height:16px"><use href="/icons.svg#i-pause"/></svg></span>
        <span class="txt"><b>自动下一句已停 · 停在本句</b><small>可点右侧「下一句」手动继续</small></span>
        <span class="grow"></span>
        <a class="btn btn-primary btn-lg" data-act="next" role="button">下一句<svg><use href="/icons.svg#i-arrow-r"/></svg></a>
      </div>`
  }
  const remain = state.countdown ?? COUNTDOWN_S
  const deg = Math.round((remain / COUNTDOWN_S) * 360)
  return `
    <div class="next-row pass-only">
      <span class="ring" style="background:conic-gradient(var(--accent) ${deg}deg, var(--surface-2) 0)"><b>${remain}s</b></span>
      <span class="txt"><b>${remain} 秒后自动进入第 ${next.index + 1} 句并播放</b><small>可停 · 一次过句不再进错句重练</small></span>
      <span class="grow"></span>
      <a class="btn btn-ghost" data-act="stay" role="button">停在本句</a>
      <a class="btn btn-primary btn-lg" data-act="next" role="button">下一句<svg><use href="/icons.svg#i-arrow-r"/></svg></a>
    </div>`
}

/** 底部拇指区：重听 / 看答案（fail，二次确认）/ 修改重写（fail）· 立即下一句 / 去复盘（pass） */
export function thumbHtml(state: VerdictState): string {
  const passed = state.attempt?.passed ?? false
  const givenUp = state.seg?.status === 'given-up'
  const replayBtn = `
    <a class="tbtn" data-act="replay" role="button"><svg><use href="/icons.svg#i-replay"/></svg><b>${state.replaying ? '停止重听' : '重听本句'}</b><small>答案句重播</small></a>`
  const giveupBtn = passed
    ? ''
    : `<a class="tbtn giveup${state.giveupArmed ? ' armed' : ''}${givenUp ? ' done' : ''}" data-act="giveup" role="button"><svg><use href="/icons.svg#i-eye-off"/></svg><b>${givenUp ? '已记放弃' : state.giveupArmed ? '确认看答案？' : '看答案'}</b><small>${givenUp ? '本句 given-up' : '本句记放弃 · 二次确认'}</small></a>`
  const primary = passed
    ? state.next
      ? `<a class="tbtn primary" data-act="next" role="button"><svg><use href="/icons.svg#i-arrow-r"/></svg><b>立即下一句</b><small>跳过倒计时</small></a>`
      : `<a class="tbtn primary" data-act="review" role="button"><svg><use href="/icons.svg#i-flag"/></svg><b>去复盘</b><small>全部句已完成</small></a>`
    : `<a class="tbtn primary" data-act="rewrite" role="button"><svg><use href="/icons.svg#i-pencil"/></svg><b>修改重写</b><small>清空本句槽位 · 重听再写</small></a>`
  return `
    <div class="thumb-zone">
      ${replayBtn}
      ${giveupBtn}
      <span class="grow"></span>
      ${primary}
    </div>`
}

/** 通知/错误条（保存反馈、放弃确认；占 note-strip 行位，空则不占高） */
export function msgHtml(state: VerdictState): string {
  const error = state.error ? `<span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>${esc(state.error)}</span>` : ''
  const notice = state.notice ? `<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>${esc(state.notice)}</span>` : ''
  return error + notice
}

/** 判定找不到 attempt / 课程等致命态 */
export function fatalHtml(state: VerdictState): string {
  return `
    <div class="card" style="margin:auto; padding:var(--sp-5); max-width:560px; align-self:center; display:grid; gap:var(--sp-3);">
      <h1 style="font-size:var(--fs-20); letter-spacing:-0.01em;">判定页打不开</h1>
      <p style="color:var(--muted);">${esc(state.error ?? '练习记录不存在（可能已被清理）。')}</p>
      <div style="display:flex; gap:var(--sp-2);">
        <a class="btn btn-primary" href="#/dictation/${esc(state.setId)}"><svg><use href="/icons.svg#i-play"/></svg>回听写</a>
        <a class="btn btn-ghost" href="#/home"><svg><use href="/icons.svg#i-book"/></svg>回素材库</a>
      </div>
    </div>`
}

/** .session 全量（data-state 切 fail/pass 两态；致命态由编排层换 fatalHtml） */
export function screenHtml(state: VerdictState): string {
  const passed = state.attempt?.passed ?? false
  return `
    <div class="session-wrap">
      <div class="session" data-state="${passed ? 'pass' : 'fail'}">
        ${stageHtml(state)}
        <div class="content">
          ${bannerHtml(state)}
          ${diffCardHtml(state)}
          ${nextRowHtml(state)}
        </div>
        ${thumbHtml(state)}
        <div class="verdict-msg">${msgHtml(state)}</div>
      </div>
    </div>`
}
