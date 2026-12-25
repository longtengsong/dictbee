// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./home.css', import.meta.url), 'utf8')

describe('home .go 行防裁字', () => {
  it('主按钮优先保字：可压缩但不裁字', () => {
    expect(css).toMatch(/\.course \.go \.btn\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?min-width:\s*max-content;/)
    expect(css).not.toMatch(/\.course \.go \.btn\s*\{[^}]*min-width:\s*0/)
  })

  it('.go 允许换行兜底，放不下折行而非裁字', () => {
    expect(css).toMatch(/\.course \.go\s*\{[\s\S]*?flex-wrap:\s*wrap;/)
  })
})
