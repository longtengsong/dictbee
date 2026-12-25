// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./slot-input.css', import.meta.url), 'utf8')

describe('slot-input CSS 契约（L5）', () => {
  it('.slot--w 与 .slot-cur 的 width 公式完全一致，.slot 的 min-width 用同一公式', () => {
    const formula = 'calc(max(var(--n) * 0.82em, 1.1em) + 8px)'
    const slot = /\.slot-input \.slot\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const grouped = /\.slot-input \.slot--w,\s*\.slot-input \.slot-cur\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(slot).toContain(`min-width: ${formula};`)
    expect(grouped).toContain(`width: ${formula};`)
    expect(grouped.match(/width\s*:/g)).toHaveLength(1)
  })

  it('.slots 横向安全居中且长句换行不裁切', () => {
    expect(css).toMatch(/\.slot-input \.slots\s*\{[\s\S]*?justify-content:\s*safe center;[\s\S]*?flex-wrap:\s*wrap;/)
    expect(css).toMatch(/\.slot-input \.slots\s*\{[\s\S]*?overflow:\s*visible;/)
  })

  it('dictation 布局不再把槽行封顶到 measure', () => {
    const dictationCss = readFileSync(new URL('../screens/dictation.css', import.meta.url), 'utf8')
    const slotInputRule = /\.slots-host \.slot-input\s*\{([^}]*)\}/.exec(dictationCss)?.[1] ?? ''
    expect(slotInputRule).not.toContain('max-width: var(--measure)')
    const slotsHostStart = dictationCss.indexOf('.slots-host {')
    const slotsHostBody = slotsHostStart >= 0 ? dictationCss.slice(slotsHostStart, dictationCss.indexOf('}', slotsHostStart)) : ''
    expect(slotsHostBody).toContain('overflow-y: auto')
  })

  it('.slot-ok / .slot-bad / .slot-miss 只换墨色，不改 width', () => {
    for (const cls of ['slot-ok', 'slot-bad', 'slot-miss']) {
      const starts = [...css.matchAll(new RegExp(`\\.slot-input \\.${cls}\\s*\\{`, 'g'))]
      expect(starts.length).toBeGreaterThan(0)
      for (const match of starts) {
        const body = css.slice(match.index, css.indexOf('}', match.index!))
        expect(body).not.toMatch(/\bwidth\s*:/)
      }
    }
  })
})
