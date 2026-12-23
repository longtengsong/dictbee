/**
 * B2 · 整句模式渲染层单测（free-text-view.ts 纯函数）：
 * alignOpsHtml 四态标色（复用 .w-ok/.w-bad/.w-miss/.w-extra 既有 CSS）、
 * wrong 词「输入 → 正确词」提示格式、检查钮禁用判据、foot/状态 chips。
 */
import { describe, expect, it } from 'vitest'
import type { AlignOp } from '../core/types'
import type { FreeTextJudge } from '../core/free-text'
import { alignOpsHtml, checkDisabled, footHtml, legendChipsHtml, statusChipHtml } from './free-text-view'

const T = {
  answer: ['i', 'love', 'the', 'cat'],
  input: ['i', 'luv', 'cat', 'so', 'much'],
}

const judgeOver = (over: Partial<FreeTextJudge>): FreeTextJudge => ({
  ops: [],
  inputTokens: [],
  answerTokens: [],
  wordAttempts: [],
  correctCount: 0,
  wrongCount: 0,
  missedCount: 0,
  extraCount: 0,
  passed: false,
  ...over,
})

describe('alignOpsHtml（四态标色，复用 .w-ok/.w-bad/.w-miss/.w-extra）', () => {
  it('match → 原文绿章 .w-ok', () => {
    const html = alignOpsHtml([{ kind: 'match', answerIdx: 1, inputIdx: 1 }], T)
    expect(html).toContain('<span class="w w-ok">love</span>')
  })

  it('wrong → 用户词红章 + 「输入 → 正确词」拼写提示（.w-fix 独立元素不吃删除线）', () => {
    const html = alignOpsHtml([{ kind: 'wrong', answerIdx: 1, inputIdx: 1 }], T)
    expect(html).toContain('class="w w-bad"')
    expect(html).toContain('luv')
    expect(html).toMatch(/<i class="w-fix">luv → love<\/i>/)
    expect(html).toContain('aria-label="错词 luv，应为 love"')
  })

  it('miss → 缺失词（答案词）高亮 .w-miss + 「漏」角标', () => {
    const html = alignOpsHtml([{ kind: 'miss', answerIdx: 2 }], T)
    expect(html).toContain('class="w w-miss"')
    expect(html).toContain('the')
    expect(html).toMatch(/<i class="mark">漏<\/i>/)
  })

  it('extra → 多余词划线 .w-extra + 「多余」角标', () => {
    const html = alignOpsHtml([{ kind: 'extra', inputIdx: 3 }], T)
    expect(html).toContain('class="w w-extra"')
    expect(html).toContain('so')
    expect(html).toMatch(/<i class="mark">多余<\/i>/)
  })

  it('四态混排按 op 序渲染；特殊字符经 esc 转义', () => {
    const ops: AlignOp[] = [
      { kind: 'match', answerIdx: 0, inputIdx: 0 },
      { kind: 'wrong', answerIdx: 1, inputIdx: 1 },
      { kind: 'miss', answerIdx: 2 },
      { kind: 'extra', inputIdx: 2 },
    ]
    const html = alignOpsHtml(ops, { answer: ['a', 'b&c', 'd'], input: ['a', '<x>', '"q"'] })
    const order = ['w-ok', 'w-bad', 'w-miss', 'w-extra'].map((cls) => html.indexOf(cls))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html).toContain('b&amp;c')
    expect(html).toContain('&lt;x&gt;')
    expect(html).toContain('&quot;q&quot;')
  })
})

describe('checkDisabled / footHtml（检查钮未输入禁用；重写钮检查后才出现）', () => {
  it('禁用判据：空串/纯空白/已检查 → 禁用；有输入未检查 → 可点', () => {
    expect(checkDisabled('', false)).toBe(true)
    expect(checkDisabled('   ', false)).toBe(true)
    expect(checkDisabled('i love bees', false)).toBe(false)
    expect(checkDisabled('i love bees', true)).toBe(true)
  })

  it('footHtml：未输入 → 检查钮带 disabled、重写钮 hidden；已检查 → 检查钮锁定禁用、重写钮放开', () => {
    expect(footHtml('', false)).toContain('data-act="check"')
    expect(footHtml('', false)).toContain(' disabled')
    expect(footHtml('', false)).toContain('data-act="rewrite"')
    expect(footHtml('', false)).toMatch(/data-ref="rewrite-btn" hidden/)
    const locked = footHtml('i love bees', true)
    expect(locked).toContain('data-ref="check-btn" disabled') // 检查后检查钮锁定禁用（重写是唯一出口）
    expect(locked).toMatch(/data-ref="rewrite-btn">/) // 无 hidden
  })
})

describe('statusChipHtml / legendChipsHtml（结论 chip）', () => {
  it('未检查给输入引导；检查后给结论与计数口径', () => {
    expect(statusChipHtml(false, null)).toContain('检查')
    const fail = judgeOver({ wrongCount: 1, missedCount: 1, extraCount: 1 })
    expect(statusChipHtml(true, fail)).toContain('未通过 · 3 处（错 1 · 漏 1 · 多 1）')
    expect(statusChipHtml(true, judgeOver({ passed: true, correctCount: 4 }))).toContain('通过 · 逐词全对')
  })

  it('图例 chips：对/错/漏/多 + 重写引导（fail）或「一字不差」（pass）', () => {
    const fail = legendChipsHtml(judgeOver({ correctCount: 2, wrongCount: 1, missedCount: 1 }))
    expect(fail).toContain('对 2')
    expect(fail).toContain('错 1')
    expect(fail).toContain('漏 1')
    expect(fail).toContain('重写')
    expect(legendChipsHtml(judgeOver({ passed: true, correctCount: 4 }))).toContain('一字不差 · 过')
  })
})
