import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { cancelPendingNavigation, proceedPendingNavigation, setLeaveGuard, startRouter } from './router'
import type { Route, RouteParams } from './router'

type RootStub = { replaceChildren: Mock; children: unknown[] }

function rootStub(): RootStub {
  return { replaceChildren: vi.fn(), children: [] }
}

beforeEach(() => {
  let currentHash = '#/home'
  vi.stubGlobal('location', {
    get hash() {
      return currentHash
    },
    set hash(value: string) {
      currentHash = value.startsWith('#') ? value : `#${value}`
    },
    replace: vi.fn(),
  })
  vi.stubGlobal('document', { title: '' })
  vi.stubGlobal('addEventListener', vi.fn())
})

afterEach(() => {
  setLeaveGuard(null)
  vi.unstubAllGlobals()
})

function start(
  routes: Route[],
  root: RootStub = rootStub(),
): { location: { hash: string; replace: Mock }; hashchange: Mock } {
  startRouter(root as unknown as HTMLElement, routes)
  const hashchange = (addEventListener as unknown as Mock).mock.calls.find(
    (call) => call[0] === 'hashchange',
  )?.[1] as Mock
  if (!hashchange) throw new Error('hashchange handler was not registered')
  return {
    location: globalThis.location as unknown as { hash: string; replace: Mock },
    hashchange,
  }
}

function navigate(r: ReturnType<typeof start>, hash: string): void {
  r.location.hash = hash
  r.hashchange()
}

describe('NAV-005：hash query 解析', () => {
  it('剥 query 并合入 RouteParams；路径参数优先', () => {
    let received: RouteParams | null = null
    const r = start([
      {
        pattern: '/dictation/:setId',
        view: (_root, params) => {
          received = params
        },
      },
    ])
    navigate(r, '#/dictation/set-1?scope=ids&ids=s2,s1&setId=from-query')
    expect(received).toEqual({ setId: 'set-1', scope: 'ids', ids: 's2,s1' })
  })

  it('无匹配路由重定向 #/home', () => {
    const r = start([{ pattern: '/home', view: () => {} }])
    navigate(r, '#/ghost/deep/link')
    expect(r.location.replace).toHaveBeenCalledWith('#/home')
  })

  it('同路径同 query 不重挂视图', () => {
    const homeView = vi.fn()
    const root = rootStub()
    const r = start([{ pattern: '/home', view: homeView }], root)
    expect(homeView).toHaveBeenCalledTimes(1)
    navigate(r, '#/home')
    expect(homeView).toHaveBeenCalledTimes(1)
    expect(root.replaceChildren).toHaveBeenCalledTimes(1)
  })

  it('同路径不同 query 重挂视图并更新 params', () => {
    const homeView = vi.fn()
    const root = rootStub()
    const r = start([{ pattern: '/home', view: homeView }], root)
    navigate(r, '#/home?tab=a')
    expect(homeView).toHaveBeenCalledTimes(2)
    expect(homeView).toHaveBeenLastCalledWith(root, { tab: 'a' })
    navigate(r, '#/home?tab=b')
    expect(homeView).toHaveBeenCalledTimes(3)
    expect(homeView).toHaveBeenLastCalledWith(root, { tab: 'b' })
  })
})

describe('离开守卫', () => {
  function twoScreens(): {
    r: ReturnType<typeof start>
    root: RootStub
    homeView: Mock
    importView: Mock
  } {
    const homeView = vi.fn()
    const importView = vi.fn()
    const root = rootStub()
    const r = start(
      [
        { pattern: '/home', view: homeView },
        { pattern: '/import', view: importView },
      ],
      root,
    )
    return { r, root, homeView, importView }
  }

  it('守卫返回 false：不拆旧屏，URL 暂指向目标', () => {
    const { r, root, homeView, importView } = twoScreens()
    setLeaveGuard(() => false)
    navigate(r, '#/import?step=2')
    expect(importView).not.toHaveBeenCalled()
    expect(homeView).toHaveBeenCalledTimes(1)
    expect(root.replaceChildren).toHaveBeenCalledTimes(1)
    expect(r.location.hash).toBe('#/import?step=2')
  })

  it('cancelPendingNavigation 拨回含 query 的完整 hash，不进入目标', () => {
    const { r, importView } = twoScreens()
    setLeaveGuard(() => false)
    navigate(r, '#/import?step=2')
    cancelPendingNavigation()
    expect(r.location.hash).toBe('#/home')
    expect(importView).not.toHaveBeenCalled()
  })

  it('proceedPendingNavigation 放行并清空守卫', () => {
    const { r, root, importView } = twoScreens()
    const guard = vi.fn(() => false)
    setLeaveGuard(guard)
    navigate(r, '#/import?step=2')
    expect(guard).toHaveBeenCalledTimes(1)
    proceedPendingNavigation()
    expect(importView).toHaveBeenCalledWith(root, { step: '2' })
    expect(root.replaceChildren).toHaveBeenCalledTimes(2)
    expect(guard).toHaveBeenCalledTimes(1)

    navigate(r, '#/home')
    expect(root.replaceChildren).toHaveBeenCalledTimes(3)
  })

  it('pending 后 hash 回到 active：清 pending 并通知守卫屏取消', () => {
    const { r, root, importView } = twoScreens()
    const onCancel = vi.fn()
    setLeaveGuard(Object.assign(vi.fn(() => false), { onCancel }))
    navigate(r, '#/import?step=2')
    expect(importView).not.toHaveBeenCalled()
    navigate(r, '#/home')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(importView).not.toHaveBeenCalled()
    expect(root.replaceChildren).toHaveBeenCalledTimes(1)

    proceedPendingNavigation()
    expect(importView).not.toHaveBeenCalled()
    expect(root.replaceChildren).toHaveBeenCalledTimes(1)
  })
})
