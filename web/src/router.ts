/**
 * hash 路由（§1.3）：#/home #/import #/dictation #/verdict #/review/:setId。
 * hash 路由避免静态站 404 回退配置；未知路由回 #/home。
 */

export type RouteParams = Record<string, string>
export type View = (root: HTMLElement, params: RouteParams) => void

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

export function startRouter(root: HTMLElement, routes: Route[], onNavigate?: () => void): void {
  const apply = (): void => {
    const path = (location.hash || '#/home').replace(/^#/, '')
    for (const r of routes) {
      const params = match(r.pattern, path)
      if (!params) continue
      if (r.title) document.title = `DictBee · ${r.title}`
      onNavigate?.() // 先清上一屏残留在全局壳 app-bar 槽位里的内容（screens/app-bar.ts）
      root.replaceChildren()
      r.view(root, params)
      return
    }
    location.replace('#/home')
  }
  addEventListener('hashchange', apply)
  apply()
}
