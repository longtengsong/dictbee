/**
 * A2HS（添加到主屏幕）接线（批次 B；manifest.webmanifest / bee.svg 已就位）：
 *  - Chromium 系（桌面 / Android）：main.ts 启动即捕获 beforeinstallprompt（preventDefault 后
 *    存模块态），home 侧栏「安装到主屏幕」按钮点击时 prompt()；事件是一次性的（prompt 过 /
 *    appinstalled）→ 消费后入口收起。
 *  - iOS Safari：无 beforeinstallprompt → 侧栏给「分享 → 添加到主屏幕」手动引导（不可点）。
 *  - 已安装（standalone 运行）或其他不支持环境（如桌面 Firefox 无事件）→ 不出入口，不给假按钮。
 * 纯判定函数（isIos / installEntryOf）与副作用（事件捕获 / prompt）分离，单测只测纯函数。
 */

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

let deferred: BeforeInstallPromptEvent | null = null

/** main.ts 启动即调：事件可能在用户走到 home 前就发（Chromium 页面加载后数秒内）；node 环境空转 */
export function captureInstallPrompt(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault()
    deferred = ev as BeforeInstallPromptEvent
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
  })
}

/** 未消费的安装事件在手？（peek 不消费：渲染侧栏时判定入口显隐） */
export function hasInstallPrompt(): boolean {
  return deferred !== null
}

/** 取走安装事件（消费）：prompt() 对同一事件只能调一次，用后入口收起 */
export function takeInstallPrompt(): BeforeInstallPromptEvent | null {
  const ev = deferred
  deferred = null
  return ev
}

/** 已安装并以独立窗口运行中：桌面看 display-mode，iOS 看导航器 standalone 标志 */
export function isStandaloneDisplay(): boolean {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(display-mode: standalone)').matches) return true
  }
  return typeof navigator !== 'undefined' && (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** iOS Safari / 主屏 WebKit（iPadOS 13+ 伪装桌面 UA，靠触摸点数识别） */
export function isIos(ua: string, maxTouchPoints = 0): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (maxTouchPoints > 1 && /Macintosh/.test(ua))
}

/** home 侧栏安装入口的形态；DOM 缺失（node 单测环境）按 hidden 降级，不抛错 */
export type InstallEntry = 'hidden' | 'prompt' | 'manual'

export function installEntryOf(input: { standalone: boolean; promptable: boolean; ios: boolean }): InstallEntry {
  if (input.standalone) return 'hidden'
  if (input.promptable) return 'prompt'
  if (input.ios) return 'manual'
  return 'hidden'
}

/** home.ts 用：当前环境下的入口形态（DOM 缺失 → hidden） */
export function currentInstallEntry(): InstallEntry {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const touch = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints ?? 0) : 0
  return installEntryOf({
    standalone: typeof window !== 'undefined' ? isStandaloneDisplay() : false,
    promptable: hasInstallPrompt(),
    ios: isIos(ua, touch),
  })
}
