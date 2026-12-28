/**
 * hash 路由：#/home #/import #/dictation #/sentences #/review。
 * hash 路由避免静态站 404 回退配置；未知路由（含旧判定屏深链）回 #/home。
 */

export type RouteParams = Record<string, string>
export type View = (root: HTMLElement, params: RouteParams) => void
/**
 * 返回 true 放行导航；返回 false 由当前屏渲染确认条并暂留导航。
 * onCancel 在被拦截导航因 URL 回到当前路由而取消时通知守卫屏。
 */
export type LeaveGuard = (() => boolean) & { onCancel?: () => void }

export interface Route {
  /** 以 / 开头，支持 `:param` 段，如 `/review/:setId` */
  pattern: string
  /** 浏览器标签标题（可选），渲染时设为 `DictBee · <title>` */
  title?: string
  view: View
}

function match(pattern: string, path: string): RouteParams | null {
  const ps = pattern.split('/')
  const xs = path.split('/')
  if (ps.length !== xs.length) return null
  const params: RouteParams = {}
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]
    if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(xs[i])
    else if (p !== xs[i]) return null
  }
  return params
}

let leaveGuard: LeaveGuard | null = null
let pendingPath: string | null = null
let pendingApply: (() => void) | null = null
let activeApply: (() => void) | null = null
let activeRaw: string | null = null

/** 设置离开守卫；`null` 清除守卫。 */
export function setLeaveGuard(guard: LeaveGuard | null): void {
  leaveGuard = guard
}

/** 用户确认离开后继续被拦下的那次导航。 */
export function proceedPendingNavigation(): void {
  const apply = pendingApply
  if (pendingPath === null || !apply) return
  pendingPath = null
  pendingApply = null
  leaveGuard = null
  apply()
}

/** 用户留下后把 hash 拨回当前路由；守卫保留给下一次导航。 */
export function cancelPendingNavigation(): void {
  if (pendingPath === null) return
  pendingPath = null
  pendingApply = null
  if (!activeApply || activeRaw === null) return
  location.hash = activeRaw
}

export function startRouter(root: HTMLElement, routes: Route[], onNavigate?: () => void): void {
  activeRaw = null
  activeApply = null
  const apply = (): void => {
    const rawPath = (location.hash || '#/home').replace(/^#/, '')
    const queryStart = rawPath.indexOf('?')
    const path = queryStart === -1 ? rawPath : rawPath.slice(0, queryStart)
    const query = queryStart === -1 ? '' : rawPath.slice(queryStart + 1)
    for (const r of routes) {
      const pathParams = match(r.pattern, path)
      if (!pathParams) continue
      if (rawPath === activeRaw) {
        if (pendingPath !== null) {
          pendingPath = null
          pendingApply = null
          leaveGuard?.onCancel?.()
        }
        return
      }
      if (leaveGuard && !leaveGuard()) {
        pendingPath = path
        pendingApply = apply
        return
      }
      const queryParams: RouteParams = Object.fromEntries(new URLSearchParams(query))
      const params: RouteParams = { ...queryParams, ...pathParams }
      if (r.title) document.title = `DictBee · ${r.title}`
      pendingPath = null
      pendingApply = null
      onNavigate?.() // 先清上一屏残留在全局壳 app-bar 槽位里的内容（screens/app-bar.ts）
      root.replaceChildren()
      r.view(root, params)
      activeRaw = rawPath
      return
    }
    location.replace('#/home')
  }
  activeApply = apply
  addEventListener('hashchange', apply)
  apply()
}
