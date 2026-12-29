/**
 * 单 app-bar 壳控制器（收尾批次 A · 样式主项）：index.html 只有一条原型 app-bar
 * （类名与方向 B 设计稿 design/redesign/direction-b 一致），各屏把自己的「返回 + 面包屑 + 进度 + 动作」
 * 经本模块写进壳的两个槽位（#bar-lead / #bar-slot，display:contents），屏内不再
 * 自绘第二条顶栏（原 .dict-bar / .verdict-bar / .review-bar / .edit-bar 全部收编）。
 *
 * - setBarLead：brand 之前的槽（返回键；原型 app-bar 里 back 在 brand 之前）
 * - setBarContent：brand 之后的槽（bar-crumb / bar-grow / bar-progress / chip / 动作）
 * - resetBar：路由切换时由 router onNavigate 调（main.ts 接线），回到默认
 *   「brand + grow + 设置齿轮」；屏内异步载入完成后回填自己的内容。
 * - setBarActHandler：屏挂载时注册，把 #bar-slot 内的 [data-act] 点击接通到本屏
 *   onClick —— 顶栏在 #view 外（header.app-bar 是 #view 的兄弟节点），点击冒泡不进屏
 *   root，屏自身的 root.onclick 接不到（例：句单编辑顶栏「显示视频」）。委托监听在壳层
 *   只挂一份（#bar-slot 是 index.html 静态节点），resetBar 统一清掉屏注册，重入不累积。
 *
 * 空槽兜底：屏未挂载 / 屏清空后槽位为空串 → flex 布局仍成立（bar-actions 靠右贴边），
 * 默认态由 resetBar 写入一个 .bar-grow 把齿轮推到最右（与原型 home.html 一致）。
 */

import { iconHref } from '../components/icons'

const LEAD_ID = 'bar-lead'
const SLOT_ID = 'bar-slot'

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

function el(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id)
}

/** 默认槽内容：只有一个 grow（把右侧齿轮推到最右，原型 home.html 同款结构） */
export const DEFAULT_BAR_CONTENT = '<span class="bar-grow"></span>'

/** 返回键（NAV-004）：屏放进 #bar-lead；点击由壳层统一委托（有历史 back，无历史回 home）。 */
export function backHtml(label = '返回上一页'): string {
  return `<a class="icon-btn" data-act="back" role="button" tabindex="0" aria-label="${esc(label)}"><svg aria-hidden="true"><use href="${iconHref('i-arrow-l')}" /></svg></a>`
}

export function setBarLead(html: string): void {
  const node = el(LEAD_ID)
  if (node) node.innerHTML = html
}

export function setBarContent(html: string): void {
  ensureBarDelegation() // 静态槽节点上只挂一次的委托（见文末委托段）；槽内 html 换内容不影响监听
  const node = el(SLOT_ID)
  if (node) node.innerHTML = html
}

/** 路由切换 / 屏卸载：槽位回默认（brand + grow + 齿轮，无屏内容），屏注册的点击处理器一并清掉 */
export function resetBar(): void {
  setBarActHandler(null)
  setBarLead('')
  setBarContent(DEFAULT_BAR_CONTENT)
}

/**
 * data-ref 双落点查询：屏内件在 host 里，顶栏件在壳槽位里（同一屏只挂一份，
 * 路由切换先 reset 再挂新屏，不会串屏）。dictation.patchChrome 等局部补丁用。
 */
export function barQuery(name: string, host: HTMLElement | null): Element | null {
  return (
    host?.querySelector(`[data-ref="${name}"]`) ??
    el(SLOT_ID)?.querySelector(`[data-ref="${name}"]`) ??
    el(LEAD_ID)?.querySelector(`[data-ref="${name}"]`) ??
    null
  )
}

// ---------- 顶栏 data-act 点击委托（壳层接线；屏注册 → resetBar 清理，重入不累积） ----------

/** 屏注册的顶栏 data-act 点击处理器（同一时刻至多一个：路由切换先 reset 再挂新屏） */
export type BarActHandler = (ev: MouseEvent) => void

let barActHandler: BarActHandler | null = null

/**
 * 屏挂载时注册：#bar-slot 槽内 [data-act] 点击分发给本屏 onClick（处理器收到原始事件，
 * 屏内 onClick 照常用 ev.target.closest('[data-act]') 结算，语义与屏内点击完全一致）。
 * 未注册的屏顶栏点击保持原样（不接），行为不变。
 */
export function setBarActHandler(handler: BarActHandler | null): void {
  barActHandler = handler
}

/**
 * 纯函数（node 单测钉口径）：结算一次点击 → 是否命中 #bar-slot 内最近的 [data-act] 落点。
 * 槽外一律不接：brand、#bar-lead（返回键）、壳自己的 .bar-actions（设置齿轮）都不在分发范围。
 * 参数收 unknown 是为了 node 无 DOM 单测可用最小桩钉规则；真实调用传 ev.target 与 #bar-slot。
 */
export function barActTarget(target: unknown, slot: unknown): { el: HTMLElement; act: string } | null {
  const t = (target as HTMLElement | null | undefined)?.closest?.('[data-act]') as HTMLElement | null | undefined
  if (!t) return null
  const act = t.dataset.act ?? ''
  if (!act) return null
  const box = slot as Element | null | undefined
  if (!box || typeof box.contains !== 'function' || !box.contains(t)) return null
  return { el: t, act }
}

function onBarSlotClick(ev: MouseEvent): void {
  if (!barActHandler) return // 屏未注册（默认壳 / 未接线屏）：保持无动作，与既有行为一致
  if (!barActTarget(ev.target, el(SLOT_ID))) return
  barActHandler(ev)
}

/** 委托监听只挂一份：#bar-slot 是 index.html 静态节点（路由只换 innerHTML、不换节点），
 *  ensure 幂等 —— 首次 setBarContent 挂上即终身有效，路由重入不会叠加监听。 */
let delegated = false

function ensureBarDelegation(): void {
  if (delegated) return
  const slot = el(SLOT_ID)
  if (!slot) return // DOM 未就绪（如 node 单测 import）：等下一次 setBarContent 再试
  delegated = true
  slot.addEventListener('click', onBarSlotClick)
}

// ---------- 壳层返回键委托（NAV-004） ----------

function onShellBackClick(ev: MouseEvent): void {
  const target = ev.target as HTMLElement | null
  const lead = document.getElementById(LEAD_ID)
  const hit = target?.closest<HTMLElement>('[data-act="back"]')
  if (!hit || !lead?.contains(hit)) return
  ev.preventDefault()
  if (history.length > 1) history.back()
  else location.hash = '#/home'
}

function onShellBackKey(ev: KeyboardEvent): void {
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const target = ev.target as HTMLElement | null
  const lead = document.getElementById(LEAD_ID)
  const hit = target?.closest<HTMLElement>('[data-act="back"]')
  if (!hit || !lead?.contains(hit)) return
  ev.preventDefault()
  if (history.length > 1) history.back()
  else location.hash = '#/home'
}

let backDelegated = false

function ensureBackDelegation(): void {
  if (typeof document === 'undefined') return // node 单测 import：真实壳层委托由浏览器接线
  if (backDelegated) return
  document.addEventListener('click', onShellBackClick)
  document.addEventListener('keydown', onShellBackKey)
  backDelegated = true
}

ensureBackDelegation()
