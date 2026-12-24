/**
 * 听写槽位「槽宽统一留宽 + 居中」CSS 契约（styles/screens/dictation.css）：
 * 用户口径「每个词的宽度可以留宽，居中展示即可，只要整个句子长度不变来变去就能接受」→
 * 所有槽态（空 / 打字中 / 已填对 / 错 / 跳过 / 中性）同一条宽度公式 max(n×0.82em, 1.1em) + 8px，
 * 词与角标在槽内居中；已填槽不裁字（靠 min-width 撑开）；整句布局从进入到交卷静止。
 * jsdom/node 无布局，无法断言渲染宽度 → 以 CSS 契约钉住关键规则（真实布局守卫见 e2e/acceptance.mjs C0 组：
 * 公式数值 / 宽字母词不裁切 / 交词前后首槽位置不变）。照 home-go-row.test.ts 模式读 css 正则断言。
 */
import { describe, expect, it } from 'vitest'
// web 是零框架静态站（tsconfig types 仅 vite/client，无 @types/node）；vitest 跑在 node 侧，
// node:fs 运行时可用，仅类型层报 TS2307 → @ts-expect-error 压掉（?raw 会被 vitest CSS 管线吞成空串，不可用）。
// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('./dictation.css', import.meta.url), 'utf8')
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '') // 注释剥掉：系数标定说明里的数字（含旧 0.62）不参与规则断言

/** 所有 `selector { body }` 规则（@media 头因体内含花括号不会被整条匹配，内部规则逐条落出） */
const rules = (): Array<[string, string]> =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]] as [string, string])

/** 逗号分组选择器展开（`.dict-host .slot--w, .dict-host .slot-cur` → 两条） */
const parts = (sel: string): string[] => sel.split(',').map((x) => x.trim())

/** 选择器（分组展开后）精确含 sel 的规则体（可多条） */
const bodies = (sel: string): string[] => rules().filter(([s]) => parts(s).includes(sel)).map(([, b]) => b)

/** 统一宽度公式：width / min-width 共用一份（系数 0.82em/字、地板 1.1em、留白 8px） */
const FORMULA = /calc\(max\(var\(--n\) \* 0\.82em,\s*1\.1em\) \+ 8px\)/

describe('听写槽位 · 槽宽统一留宽 + 居中（所有槽态同一公式，整句布局静止）', () => {
  it('空槽 .slot--w / 当前打字槽 .slot-cur 同一条定宽公式 width: calc(max(var(--n) * 0.82em, 1.1em) + 8px)（替换旧 0.62 系数）', () => {
    const found = rules().filter(([s]) => parts(s).includes('.dict-host .slot--w') && parts(s).includes('.dict-host .slot-cur'))
    expect(found.length).toBeGreaterThanOrEqual(1)
    for (const [, body] of found) expect(body).toMatch(new RegExp(`width:\\s*${FORMULA.source};?`))
  })

  it('.dict-host .slot 基类 min-width 同一公式：已填槽（对/错/跳过/中性/检查态）不设 width，靠它撑到公式宽 → 同一个词交词前后宽度不变', () => {
    const found = bodies('.dict-host .slot')
    expect(found.length).toBeGreaterThanOrEqual(1)
    expect(found.join('\n')).toMatch(new RegExp(`min-width:\\s*${FORMULA.source};?`))
  })

  it('居中：.dict-host .slot text-align:center（词在槽内居中）+ .dict-host .slot .mark 角标 left:50% + translateX(-50%)（覆盖 app.css 的 left:0 贴左）', () => {
    expect(bodies('.dict-host .slot').join('\n')).toMatch(/text-align:\s*center/)
    const mark = bodies('.dict-host .slot .mark').join('\n')
    expect(mark).toMatch(/left:\s*50%/)
    expect(mark).toMatch(/transform:\s*translateX\(-50%\)/)
  })

  it('.slot-cur .tw 裁切层保留：块级 + overflow hidden + nowrap（超宽隐藏左侧、不换行、不出滚动条）', () => {
    const found = bodies('.dict-host .slot-cur .tw')
    expect(found.length).toBeGreaterThanOrEqual(1)
    expect(found[0]).toMatch(/display:\s*block/)
    expect(found[0]).toMatch(/overflow:\s*hidden/)
    expect(found[0]).toMatch(/white-space:\s*nowrap/)
  })

  it('反向守卫：已填槽不裁字——.slot / .slot-ok / .slot-bad / .slot-miss（非当前槽、非 .tw）不许 overflow hidden/clip、不许定宽 width（只许 min-width 撑开）', () => {
    // 裸 .slot 或 .slot-ok/.slot-bad/.slot-miss（.slot--w 空槽与 .slot-cur 当前槽按设计定宽，不在此列）
    const filledPart = (p: string): boolean => /(^|\s)\.slot(-ok|-bad|-miss)?(\s|$)/.test(p) && !/\.slot-cur|\.tw\b/.test(p)
    let checked = 0
    for (const [sel, body] of rules()) {
      if (!parts(sel).some(filledPart)) continue
      checked++
      expect(body, `已填槽不许裁字：${sel}`).not.toMatch(/overflow(?:-[xy])?:\s*(hidden|clip)/)
      expect(body, `已填槽靠 min-width 撑开、不定宽：${sel}`).not.toMatch(/(^|[^-])width:/)
    }
    expect(checked).toBeGreaterThanOrEqual(1) // 至少命中 .dict-host .slot 基类（选择器改名的守卫）
  })

  it('反向守卫：旧 0.62 系数公式不再出现；当前槽不许 auto/fit-content 宽；.tw 不许 auto/scroll 溢出或换行', () => {
    for (const [, body] of rules()) expect(body).not.toMatch(/0\.62em/)
    for (const [sel, body] of rules()) {
      const ps = parts(sel)
      if (ps.includes('.dict-host .slot-cur')) expect(body).not.toMatch(/width:\s*(auto|fit-content|max-content|min-content)/)
      if (ps.includes('.dict-host .slot-cur .tw')) {
        expect(body).not.toMatch(/overflow(?:-[xy])?:\s*(auto|scroll)/)
        expect(body).not.toMatch(/white-space:\s*(normal|pre-wrap)/)
      }
    }
  })
})
