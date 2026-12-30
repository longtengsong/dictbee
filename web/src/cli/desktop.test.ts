import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDesktop as fromClient } from './client'
import { isDesktop } from './desktop'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('desktop 桌面态判定', () => {
  it('无 location 时不是桌面态', () => {
    expect(typeof location).toBe('undefined')
    expect(isDesktop()).toBe(false)
  })

  it('窗口 URL 的 desktop=1 标记桌面态', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    expect(isDesktop()).toBe(true)
  })

  it('desktop=0 与无参数都不是桌面态', () => {
    for (const search of ['?desktop=0', '']) {
      vi.stubGlobal('location', { search })
      expect(isDesktop()).toBe(false)
    }
  })

  it('client re-export 与 desktop 模块导出同一函数', () => {
    expect(isDesktop).toBe(fromClient)
  })
})
