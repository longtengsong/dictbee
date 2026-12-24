/**
 * 听写「整句模式无拇指区」CSS 契约（styles/screens/dictation.css）：
 * 用户口径「整句模式去掉拇指区三钮（检查/重写/下一句），操作全走键盘；拇指条整个隐藏、
 * 作答卡吃掉这块高度；逐词（cloze）模式不受影响」。jsdom/node 无布局，无法断言渲染高度 →
 * 以 CSS 契约钉住关键规则，防止回归（真实高度守卫见 e2e/acceptance.mjs C1 组）。
 * 照 dictation-slots.test.ts / home-go-row.test.ts 模式读 css 正则断言。
 */
import { describe, expect, it } from 'vitest'
// web 是零框架静态站（tsconfig types 仅 vite/client，无 @types/node）；vitest 跑在 node 侧，
// node:fs 运行时可用，仅类型层报 TS2307 → @ts-expect-error 压掉（?raw 会被 vitest CSS 管线吞成空串，不可用）。
// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('./dictation.css', import.meta.url), 'utf8')
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '') // 注释剥掉：grid-template-rows 行尾注释会混进值
const mediaIdx = css.indexOf('@media (max-width: 900px)')
const desktop = mediaIdx >= 0 ? css.slice(0, mediaIdx) : css
const mobile = mediaIdx >= 0 ? css.slice(mediaIdx) : ''

/** 所有 `selector { body }` 规则（@media 头因体内含花括号不会被整条匹配，内部规则逐条落出） */
const rules = (src: string): Array<[string, string]> =>
  [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]] as [string, string])

/** 选择器精确等于 sel 的规则体（可多条；不含逗号分组展开） */
const bodies = (src: string, sel: string): string[] => rules(src).filter(([s]) => s === sel).map(([, b]) => b)

/** grid-template-rows 的值归一化（空白压成单空格）：轨道数/取值一并钉死 */
const rows = (body: string): string | null =>
  /grid-template-rows:\s*([^;]+);/.exec(body)?.[1].replace(/\s+/g, ' ').trim() ?? null

describe('听写 · 整句模式无拇指区（.session.no-thumb 收掉第三行，高度让给作答卡）', () => {
  it('两行网格：视频区 + 作答带（原第三行 auto 拇指条删除），底部补回内衬 sp-3（原靠拇指条自带留白）', () => {
    const found = bodies(desktop, '.dict-host .session.no-thumb')
    expect(found).toHaveLength(1)
    expect(rows(found[0])).toBe('clamp(220px, 44vh, 680px) minmax(200px, 1fr)') // 恰两轨：无 auto 尾行、作答带吃满剩余
    expect(found[0]).toMatch(/padding-bottom:\s*var\(--sp-3\);?/)
  })

  it('拇指条整个隐藏（不是只藏按钮）：.session.no-thumb .thumb-zone display:none', () => {
    const found = bodies(desktop, '.dict-host .session.no-thumb .thumb-zone')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatch(/display:\s*none/)
  })

  it('折叠视频区 + 无拇指区：单行网格，作答卡吃满整屏', () => {
    const found = bodies(desktop, '.dict-host .session.folded.no-thumb')
    expect(found).toHaveLength(1)
    expect(rows(found[0])).toBe('minmax(0, 1fr)')
  })

  it('≤900px 小屏：no-thumb 两行网格随媒体查询一起让一档（180px/40vh/460px + 180px 地板），规则必须落在媒体块内', () => {
    expect(bodies(desktop, '.dict-host .session.no-thumb')).toHaveLength(1) // 桌面只有 220/44vh/680 那条
    const found = bodies(mobile, '.dict-host .session.no-thumb')
    expect(found).toHaveLength(1) // 缺了它小屏会回到 220/44vh 的桌面值
    expect(rows(found[0])).toBe('clamp(180px, 40vh, 460px) minmax(180px, 1fr)')
  })

  it('反向守卫：逐词（cloze）模式拇指区不受影响——凡把 .thumb-zone 置 display:none 的规则必须带 .no-thumb；基规则仍 display:flex、.session 仍三行', () => {
    for (const [sel, body] of rules(css)) {
      if (sel.includes('.thumb-zone') && /display:\s*none/.test(body)) {
        expect(sel, `无条件隐藏拇指区会误伤逐词模式：${sel}`).toContain('.no-thumb')
      }
    }
    const base = bodies(desktop, '.dict-host .thumb-zone')
    expect(base).toHaveLength(1)
    expect(base[0]).toMatch(/display:\s*flex/)
    const sess = bodies(desktop, '.dict-host .session')
    expect(sess).toHaveLength(1)
    expect(rows(sess[0])).toBe('clamp(220px, 44vh, 680px) minmax(200px, 1fr) auto') // 逐词模式：第三行 thumb 照旧
  })

  it('no-thumb 规则全部带 .dict-host 前缀（压过 verdict.css 同名 .session 级联，照本屏既有提特异度口径）', () => {
    const noThumbRules = rules(css).filter(([sel]) => sel.includes('no-thumb'))
    expect(noThumbRules.length).toBeGreaterThanOrEqual(4)
    for (const [sel] of noThumbRules) expect(sel).toMatch(/^\.dict-host /)
  })
})
