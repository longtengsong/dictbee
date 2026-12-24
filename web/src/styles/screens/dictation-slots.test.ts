/**
 * 听写槽位「零重排」CSS 契约（styles/screens/dictation.css）：
 * 用户口径「每个词的 input 框固定，但不能出现滚动条，用户如果输入超出宽度，隐藏左侧即可」。
 * jsdom/node 无布局，无法断言渲染宽度 → 以 CSS 契约钉住关键规则，防止回归
 * （历史 bug：当前打字槽由内容撑宽，打一个字母整行槽位左右漂移；E2E C0 组做真实布局守卫）。
 * 照 home-go-row.test.ts 模式读 css 正则断言。
 */
import { describe, expect, it } from 'vitest'
// web 是零框架静态站（tsconfig types 仅 vite/client，无 @types/node）；vitest 跑在 node 侧，
// node:fs 运行时可用，仅类型层报 TS2307 → @ts-expect-error 压掉（?raw 会被 vitest CSS 管线吞成空串，不可用）。
// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('./dictation.css', import.meta.url), 'utf8')

describe('听写槽位 · 当前打字槽固定宽 + 槽内尾部可见（零重排）', () => {
  it('当前槽与空槽同一套定宽公式：width 只由 --n（词长）决定，打字内容不改变槽宽 → 后续槽零重排', () => {
    expect(css).toMatch(/\.dict-host \.slot--w,\s*\.dict-host \.slot-cur\s*\{[^}]*width:\s*calc\(var\(--n\) \* 0\.62em \+ 8px\);?[^}]*\}/)
  })

  it('.slot-cur .tw：块级 + overflow hidden + nowrap（超宽裁掉左侧、不换行、不出滚动条）', () => {
    expect(css).toMatch(/\.dict-host \.slot-cur \.tw\s*\{[^}]*display:\s*block;[^}]*overflow:\s*hidden;[^}]*white-space:\s*nowrap;[^}]*\}/)
  })

  it('不许回到「内容撑宽 / 可滚动」实现：.slot-cur 不用 auto/fit-content 宽，.tw 不用 auto/scroll 溢出', () => {
    expect(css).not.toMatch(/\.dict-host \.slot-cur\s*\{[^}]*width:\s*(auto|fit-content|max-content|min-content)/)
    expect(css).not.toMatch(/\.slot-cur \.tw\s*\{[^}]*overflow(?:-[xy])?:\s*(auto|scroll)/)
    expect(css).not.toMatch(/\.slot-cur \.tw\s*\{[^}]*white-space:\s*(normal|pre-wrap)/)
  })
})
