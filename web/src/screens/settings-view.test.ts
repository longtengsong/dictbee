/**
 * 设置面板渲染层用例（收尾批次 A · P0 设置体系）：规则开关组/分段选择/整屏面板
 * 与 settings store 字段的对账。纯字符串模板，无 DOM。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_NORM_RULES, resolveRules } from '../core/normalize'
import { LOOP_GAPS, LOOP_TIMES, RULE_META, applyRulePatch, panelHtml, ruleRowsHtml, segGroupHtml, shellHtml } from './settings-view'

const DEFAULT_REC = {
  normRules: { ...DEFAULT_NORM_RULES },
  loopTimes: 3,
  loopGapMs: 600,
  autoSubmit: true,
  defaultMode: 'free-text', // 与 DEFAULT_SETTINGS.defaultMode 对齐（B1 批次翻转）
  autoReplay: true,
}

/** 取某个规则 key 所在的 .set-row 块（行内断言用） */
const rowOf = (html: string, key: string): string => {
  const m = html.match(new RegExp(`<div class="set-row">[\\s\\S]*?normRules\\.${key}[\\s\\S]*?</div>`))
  return m ? m[0] : ''
}

describe('设置面板 · 归一化规则开关组（settings.normRules → UI）', () => {
  it('RULE_META 覆盖 N2–N9 全部开关位（N1/N10 常开无开关位，§5.1）', () => {
    expect(RULE_META.map((r) => r.key).sort()).toEqual(['n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9'])
  })

  it('ruleRowsHtml：aria-checked 与 DEFAULT_NORM_RULES 一致（N3/N4/N5 默认关，一体一槽口径）', () => {
    const html = ruleRowsHtml(resolveRules(DEFAULT_REC.normRules))
    expect(rowOf(html, 'n3')).toContain('aria-checked="false"')
    expect(rowOf(html, 'n3')).toContain('默认关')
    expect(rowOf(html, 'n4')).toContain('aria-checked="false"')
    expect(rowOf(html, 'n5')).toContain('aria-checked="false"')
    expect(rowOf(html, 'n9')).toContain('aria-checked="true"')
    expect(html).toContain('role="switch"')
  })

  it('applyRulePatch：只翻指定位、不改入参（深浅拷贝互不污染）', () => {
    const next = applyRulePatch({ ...DEFAULT_NORM_RULES }, 'n4')
    expect(next.n4).toBe(true)
    expect(next.n3).toBe(DEFAULT_NORM_RULES.n3)
    expect(DEFAULT_NORM_RULES.n4).toBe(false)
    expect(applyRulePatch(next, 'n4').n4).toBe(false) // 再翻一次还原
  })
})

describe('设置面板 · 循环分段（settings.loopTimes / loopGapMs → UI）', () => {
  it('loopTimes：0 显示 ∞，当前档 aria-checked=true', () => {
    const html = segGroupHtml('loopTimes', LOOP_TIMES, 0)
    expect(html).toContain('∞')
    expect(html).toMatch(/data-set-val="0"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-set-val="0"/)
    expect(html).toContain('aria-checked="false"')
  })

  it('loopGapMs：带 ms 角标，当前档选中（默认 600）', () => {
    const html = segGroupHtml('loopGapMs', LOOP_GAPS, 600)
    expect(html).toContain('<small>ms</small>')
    expect(html).toMatch(/data-set-val="600"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-set-val="600"/)
  })
})

describe('设置面板 · 整屏模板（settings store 全字段对账）', () => {
  it('D6 自动交卷开关默认开（aria-checked=true）', () => {
    const html = panelHtml(DEFAULT_REC)
    expect(html).toContain('自动交卷')
    expect(html).toMatch(/data-set-key="autoSubmit"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-set-key="autoSubmit"/)
  })

  it('D9 模式分段：两档可选（无 disabled/set-soon），默认 free-text 选中（与数字档同构）', () => {
    const html = panelHtml(DEFAULT_REC)
    expect(html).toContain('逐词填空')
    expect(html).toContain('整句输入')
    expect(html).not.toContain('set-soon')
    expect(html).not.toMatch(/整句输入<small>/) // 旧禁用档角标不回归
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-set-key="defaultMode"/)
    expect(html).toMatch(/data-set-key="defaultMode" data-set-val="cloze"/)
    expect(html).toMatch(/data-set-key="defaultMode" data-set-val="free-text"/)
    expect(html).toMatch(/aria-checked="true"[^>]*data-set-val="free-text"[^>]*class="on"/)
    expect(html).toMatch(/aria-checked="false"[^>]*data-set-val="cloze"/)
  })

  it('D9 模式分段：cloze 记录渲染时逐词填空选中（选中态随记录走，数字档同构）', () => {
    const html = panelHtml({ ...DEFAULT_REC, defaultMode: 'cloze' })
    expect(html).toMatch(/aria-checked="true"[^>]*data-set-val="cloze"[^>]*class="on"/)
    expect(html).toMatch(/aria-checked="false"[^>]*data-set-val="free-text"/)
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-set-key="defaultMode"/)
    expect(html).not.toMatch(/整句输入<small>/)
  })

  it('autoReplay 开关与恢复默认规则按钮在面板上', () => {
    const html = panelHtml(DEFAULT_REC)
    expect(html).toMatch(/data-set-key="autoReplay"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-set-key="autoReplay"/)
    expect(html).toContain('data-set-act="reset-rules"')
    expect(html).toContain('恢复默认规则')
  })

  it('浮层壳是 dialog 且可关闭（role/aria-modal/关闭钮/scrim），改动即存口径有文案', () => {
    const shell = shellHtml()
    expect(shell).toContain('role="dialog"')
    expect(shell).toContain('aria-modal="true"')
    expect(shell).toContain('aria-labelledby="settings-title"')
    expect(shell).toContain('data-set-act="close"')
    const html = panelHtml(DEFAULT_REC)
    expect(html).toContain('id="settings-title"') // labelledby 目标
    expect(html).toContain('data-set-act="close"')
    expect(html).toContain('改动即存')
  })
})
