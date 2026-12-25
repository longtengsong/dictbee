import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BAR_CONTENT, backHtml, barActTarget } from './app-bar'

function selfAct(act: string): Record<string, unknown> {
  const node: Record<string, unknown> = { dataset: { act } }
  node.closest = () => node
  return node
}

describe('barActTarget（#bar-slot data-act 点击结算）', () => {
  it('槽内 data-act 接通；子元素落到祖先；槽外返回 null', () => {
    const btn = selfAct('export')
    const span = { closest: () => btn, dataset: {} }
    const slot = { contains: (x: unknown) => x === btn }
    expect(barActTarget(btn, slot)).toEqual({ el: btn, act: 'export' })
    expect(barActTarget(span, slot)).toEqual({ el: btn, act: 'export' })
    expect(barActTarget(btn, { contains: () => false })).toBeNull()
    expect(barActTarget(selfAct(''), slot)).toBeNull()
    expect(barActTarget(btn, null)).toBeNull()
  })

  it('默认壳槽内容不包含屏动作', () => {
    expect(DEFAULT_BAR_CONTENT).not.toContain('data-act')
    expect(backHtml()).toContain('data-act="back"')
  })

  it('barActTarget 支持 closest 祖先链；槽 contains 只认槽内节点', () => {
    const root = selfAct('video')
    const mid = { closest: () => root, dataset: {} }
    const unrelated = selfAct('gear')
    const slot = { contains: (node: unknown) => node === root }
    expect(barActTarget(mid, slot)).toEqual({ el: root, act: 'video' })
    expect(barActTarget(unrelated, slot)).toBeNull()
  })

  it('backHtml 默认/自定义 aria-label；带 role/tabindex', () => {
    expect(backHtml()).toContain('aria-label="返回上一页"')
    expect(backHtml('返回素材库')).toContain('aria-label="返回素材库"')
    expect(backHtml()).toContain('role="button" tabindex="0"')
  })

  it('backHtml 自定义 label 转义，避免属性注入', () => {
    expect(backHtml('a"b<c>')).toContain('aria-label="a&quot;b&lt;c&gt;"')
  })

  it('DEFAULT_BAR_CONTENT 只保留 grow，不带 data-ref', () => {
    expect(DEFAULT_BAR_CONTENT).toBe('<span class="bar-grow"></span>')
    expect(DEFAULT_BAR_CONTENT).not.toContain('data-ref')
  })
})

describe('backHtml 返回行为（有 history.back，无历史回 home）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  async function clickBack(historyLength: number): Promise<{ back: ReturnType<typeof vi.fn>; hash: string }> {
    const back = vi.fn()
    let handlers: Array<(ev: unknown) => void> = []
    const lead = {
      contains: (node: unknown) => node === target,
    }
    const target = {
      closest: (selector: string) => (selector === '[data-act="back"]' ? target : null),
      dataset: { act: 'back' },
    }
    const documentStub = {
      addEventListener: (_type: string, handler: (ev: unknown) => void) => {
        handlers = [...handlers, handler]
      },
      getElementById: (id: string) => (id === 'bar-lead' ? lead : null),
    } as unknown as Document
    vi.stubGlobal('document', documentStub)
    vi.stubGlobal('history', { length: historyLength, back })
    let hash = ''
    vi.stubGlobal('location', { get hash() { return hash }, set hash(value: string) { hash = value } })
    vi.resetModules()
    await import('./app-bar')
    handlers[0]?.({ target, preventDefault: () => {} })
    return { back, hash }
  }

  it('有历史 → history.back()', async () => {
    const { back, hash } = await clickBack(2)
    expect(back).toHaveBeenCalledTimes(1)
    expect(hash).toBe('')
  })

  it('无历史 → location.hash = "#/home"', async () => {
    const { back, hash } = await clickBack(1)
    expect(back).not.toHaveBeenCalled()
    expect(hash).toBe('#/home')
  })
})
