/**
 * L1 视觉修复回归契约（styles/screens/home.css 的 .go 行防裁字）：
 * jsdom 无布局，无法断言渲染宽度 → 以 CSS 契约钉住关键规则，防止回归
 * （历史 bug：<1180px 三列卡 ≈238px 时，「继续 · 第 N 句」被右侧「昨天 HH:MM」chip 挤裁）。
 * 视觉断言（1028/1180 × 深浅色 无头截屏）见 .verify/l1/ 工装产出。
 */
import { describe, expect, it } from 'vitest'
// web 是零框架静态站（tsconfig types 仅 vite/client，无 @types/node）；vitest 跑在 node 侧，
// node:fs 运行时可用，仅类型层报 TS2307 → @ts-expect-error 压掉（?raw 会被 vitest CSS 管线吞成空串，不可用）。
// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('./home.css', import.meta.url), 'utf8')

describe('home .go 行防裁字（L1 视觉修复）', () => {
  it('主按钮优先保字：flex-basis auto + min-width:max-content（.btn 基类 nowrap，压缩即裁字）', () => {
    expect(css).toMatch(/\.course \.go \.btn \{ flex: 1 1 auto; min-width: max-content; \}/)
    // 不许再回到「min-width:0 让按钮被压瘪」的旧实现
    expect(css).not.toMatch(/\.course \.go \.btn \{[^}]*min-width:\s*0/)
  })

  it('.go 允许换行兜底：放不下折行而非裁字（旧 Safari 无容器查询时的降级路径）', () => {
    expect(css).toMatch(/\.course \.go \{[^}]*flex-wrap:\s*wrap/)
  })

  it('.course 是 inline-size 容器（容器查询生效前提），窄卡行尾 chip 隐藏降级', () => {
    expect(css).toContain('.course { container-type: inline-size; }')
    expect(css).toMatch(/@container \(max-width: 281px\) \{\s*\.course \.go > \.chip:last-child \{ display: none; \}\s*\}/)
  })

  it('行首「完成后：…」提示 chip 不在隐藏范围（隐藏只打行尾信息性 chip）', () => {
    const block = css.slice(css.indexOf('@container'))
    expect(block).not.toContain('first-child')
  })
})
