/**
 * U9 判定页渲染层纯函数用例：逐槽回顾槽类/角标、错漏 chip、输入原文、
 * D2 一次过徽章、提示用量 chip、两态 data-state（DOM 逻辑本体靠 dev 走查）。
 */
import { describe, expect, it } from 'vitest'
import {
  badgeOf,
  hintChipOf,
  inputEchoOf,
  missedChipOf,
  missTotalOf,
  passSlotsHtml,
  progressPct,
  screenHtml,
  slotReviewHtml,
  wrongChipOf,
} from './verdict.view'
import type { VerdictState } from './verdict.view'
import type { AttemptRow, SegmentRow } from '../storage/db'
import type { WordAttempt } from '../core/types'

const SENTENCE = 'She has already finished her homework.'

const wa = (slotIndex: number, input: string, final: WordAttempt['final'], missCount = 0): WordAttempt => ({
  slotIndex,
  input,
  missCount,
  hintUsed: false,
  final,
})

const FAIL_WORDS: WordAttempt[] = [
  wa(0, 'She', 'correct'),
  wa(1, 'hva', 'wrong', 1),
  wa(2, 'already', 'correct'),
  wa(3, 'finish', 'wrong', 2),
  wa(4, '', 'missed'),
  wa(5, 'homework', 'correct'),
]

const mkAttempt = (over: Partial<AttemptRow> = {}): AttemptRow => ({
  id: 'set:0#1',
  segmentId: 'set:0',
  seq: 1,
  mode: 'cloze',
  wordAttempts: FAIL_WORDS,
  passed: false,
  hintLevel: 0,
  elapsedMs: 80,
  at: 1_700_000_000_000,
  ...over,
})

const mkSeg = (over: Partial<SegmentRow> = {}): SegmentRow => ({
  id: 'set:0',
  setId: 'set',
  mediaId: 'set',
  index: 0,
  startMs: 1000,
  endMs: 4000,
  text: SENTENCE,
  textSource: 'asr',
  boundaryAdjusted: false,
  status: 'attempting',
  attemptsCount: 1,
  hintsUsed: 0,
  lastActiveAt: 0,
  ...over,
})

describe('U9 verdict.view · 逐槽回顾', () => {
  it('fail 态：绿槽/红槽（含错词与角标）/虚线槽（槽宽=字母数）与设计稿一致', () => {
    const html = slotReviewHtml(SENTENCE, mkAttempt())
    expect(html).toContain('<span class="slot slot-ok">She</span>')
    expect(html).toContain('class="slot slot-bad">hva<i class="mark">✗ 未改 · 第 2 词</i>')
    expect(html).toContain('class="slot slot-bad">finish<i class="mark">✗ 未改 · 第 4 词</i>')
    expect(html).toContain('slot-miss slot--w" style="--n:3"><i class="mark">漏 · 3 字母</i>')
  })

  it('pass 态：全槽 slot-ok，槽文取最终提交输入', () => {
    const passed = mkAttempt({
      passed: true,
      wordAttempts: SENTENCE.split(' ').map((w, i) => wa(i, w, 'correct')),
    })
    const html = passSlotsHtml(passed)
    expect(html.match(/slot-ok/g)?.length).toBe(6)
    expect(html).toContain('finished')
    expect(html).not.toContain('slot-bad')
  })

  it('错/漏 chip：错词给「输入 → 正确词（第 n 词）」，漏词给答案与位置', () => {
    const a = mkAttempt()
    expect(wrongChipOf(SENTENCE, a)).toBe('错 2：hva → has（第 2 词）· finish → finished（第 4 词）')
    expect(missedChipOf(SENTENCE, a)).toBe('漏 1：her（第 5 词）')
    expect(missTotalOf(a)).toBe(3)
  })

  it('输入原文：漏槽不占位；全空给占位说明', () => {
    expect(inputEchoOf(mkAttempt())).toBe('She hva already finish homework')
    expect(inputEchoOf(mkAttempt({ wordAttempts: [wa(0, '', 'missed')] }))).toBe('（本句未提交任何词）')
  })

  it('槽文转义：恶意输入不注入 html', () => {
    const html = slotReviewHtml('<b>x</b>', mkAttempt({ wordAttempts: [wa(0, '<img>', 'wrong')] }))
    expect(html).toContain('&lt;img&gt;')
    expect(html).not.toContain('<img>')
  })
})

describe('U9 verdict.view · D2 徽章与提示用量', () => {
  it('一次过：首个 passed 且 hintLevel==0（前面带错的 fail 不降档）', () => {
    const attempts = [mkAttempt({ seq: 1, passed: false }), mkAttempt({ seq: 2, passed: true })]
    expect(badgeOf(attempts)).toEqual({ firstTryPass: true, label: '一次过 · 0 提示' })
  })

  it('提示后过：passed attempt 用过 H2/H3 → 按档位标注', () => {
    expect(badgeOf([mkAttempt({ passed: true, hintLevel: 3 })]).label).toBe('提示后过 · H3')
    expect(badgeOf([mkAttempt({ passed: true, hintLevel: 2 })]).label).toBe('提示后过 · H2')
  })

  it('看一眼=放弃：passed attempt 带 H4（video-peek / 揭示整句）→ 徽章不再标「过」（§3.2 口径同步）', () => {
    expect(badgeOf([mkAttempt({ passed: true, hintLevel: 4, hintKind: 'video-peek' })])).toEqual({
      firstTryPass: false,
      label: '看一眼=放弃 · H4',
    })
    expect(badgeOf([mkAttempt({ passed: true, hintLevel: 4, hintKind: 'text' })]).label).toBe('看一眼=放弃 · H4')
  })

  it('提示用量 chip：次数据 seg.hintsUsed、档位取本句最高（已用 H3 等）', () => {
    expect(hintChipOf(mkSeg({ hintsUsed: 1 }), [mkAttempt({ hintLevel: 3 })])).toBe('已用提示 1（H3）')
    expect(hintChipOf(mkSeg({ hintsUsed: 0 }), [])).toBe('未用提示')
  })

  it('顶栏进度：终态句占比', () => {
    const segs = [
      mkSeg({ id: 'a', status: 'passed' }),
      mkSeg({ id: 'b', status: 'attempting' }),
      mkSeg({ id: 'c', status: 'unstarted' }),
      mkSeg({ id: 'd', status: 'given-up' }),
    ]
    expect(progressPct(segs)).toBe(50)
  })
})

describe('U9 verdict.view · 两态壳', () => {
  const base: VerdictState = {
    setId: 'set',
    attemptId: 'set:0#1',
    course: null,
    seg: mkSeg(),
    attempt: mkAttempt(),
    attempts: [mkAttempt()],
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
    frameFallback: true,
    replaying: false,
  }

  it('fail 态：data-state=fail，banner 计数「未通过 · 3 处（错 2 · 漏 1）」', () => {
    const html = screenHtml(base)
    expect(html).toContain('data-state="fail"')
    expect(html).toContain('未通过 · 3 处（错 2 · 漏 1）')
    expect(html).not.toContain('badge-once')
  })

  it('F2 · 整句模式 extra-only：错漏全 0 的未通过 → banner「仅多余词」+ 图例「多 ≥1」（多词不入 wordAttempts）', () => {
    const words = SENTENCE.split(' ').map((w, i) => wa(i, w, 'correct'))
    const extraOnly: VerdictState = {
      ...base,
      attempt: mkAttempt({ mode: 'free-text', passed: false, wordAttempts: words }),
      attempts: [mkAttempt({ mode: 'free-text', passed: false })],
    }
    const html = screenHtml(extraOnly)
    expect(html).toContain('data-state="fail"')
    expect(html).toContain('未通过 · 仅多余词（错 0 · 漏 0 · 多 ≥1）') // extra 数不在 attempt 行（Attempt 只插不改），按 ≥1 呈现
    expect(html).toContain('多 ≥1（整句多余词，不占槽）')
    // 逐词模式无 extra 概念（槽位 1:1）→ 维持「多 0」口径
    const clozeHtml = screenHtml({ ...base, attempt: mkAttempt({ passed: false, wordAttempts: words }) })
    expect(clozeHtml).toContain('多 0')
  })

  it('pass 态：data-state=pass + 一次过徽章 + 最后一句完成行（复盘出口）', () => {
    const passed: VerdictState = {
      ...base,
      attempt: mkAttempt({ passed: true, wordAttempts: SENTENCE.split(' ').map((w, i) => wa(i, w, 'correct')) }),
      attempts: [mkAttempt({ passed: true })],
    }
    const html = screenHtml(passed)
    expect(html).toContain('data-state="pass"')
    expect(html).toContain('badge-once')
    expect(html).toContain('一次过 · 0 提示')
    expect(html).toContain('错误 0 次（改对不降档，D2）')
    expect(html).toContain('最后一句完成')
    expect(html).toContain('data-act="review"')
    // 批次 B：复盘页已实现，完成态文案不得再出现「复盘未实现」占位标注（点击去 #/review/:setId）
    expect(html).not.toContain('尚未实现')
    expect(html).not.toContain('占位页标注')
    expect(html).toContain('错词本 · 成绩统计 · 导出备份')
  })

  it('fail 态拇指区：重听/看答案（二次确认文案）/修改重写；pass 态换倒计时与立即下一句', () => {
    expect(screenHtml(base)).toContain('本句记放弃 · 二次确认')
    expect(screenHtml(base)).toContain('清空本句槽位 · 重听再写')
    const passWords = SENTENCE.split(' ').map((w, i) => wa(i, w, 'correct'))
    const next: VerdictState = {
      ...base,
      attempt: mkAttempt({ passed: true, wordAttempts: passWords }),
      attempts: [mkAttempt({ passed: true })],
      next: mkSeg({ id: 'set:1', index: 1 }),
      autoNext: true,
      countdown: 2,
    }
    const html = screenHtml(next)
    expect(html).toContain('立即下一句')
    expect(html).toContain('2 秒后自动进入第 2 句并播放')
    expect(html).toContain('停在本句')
  })

  it('pass 态看一眼：banner/徽章改「看一眼 = 放弃」口径，优先于全对展示（repo 已记 given-up）', () => {
    const peekWords = SENTENCE.split(' ').map((w, i) => wa(i, w, 'correct'))
    const peekAttempt = mkAttempt({ passed: true, hintLevel: 4, hintKind: 'video-peek', wordAttempts: peekWords })
    const peek: VerdictState = {
      ...base,
      seg: mkSeg({ status: 'given-up', hintsUsed: 1 }), // repo.statusAfterAttempt 已强制 given-up
      attempt: peekAttempt,
      attempts: [peekAttempt],
    }
    const html = screenHtml(peek)
    expect(html).toContain('data-state="pass"') // 槽位事实仍是全对：pass 布局逐槽全绿保留
    expect(html).toContain('看一眼 · 槽位全对，但本句按「看一眼 = 放弃」记 given-up')
    expect(html).not.toContain('通过 · 逐词全对')
    expect(html).toContain('看一眼=放弃 · H4')
    expect(html).toContain('看一眼=放弃：本句已记 given-up（H4）')
    expect(html).not.toContain('一次过')
  })
})
