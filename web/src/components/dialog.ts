/**
 * 弹层通用件：焦点陷阱 / Esc / 焦点还原。
 *
 * 调用方模板必须自备 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`
 * 或可见标题；本组件只负责键盘与焦点语义，不决定弹层视觉。
 */

export type LayerCloseReason = 'ok' | 'cancel' | 'destroy'

export interface OpenLayerOptions {
  /** 打开后优先聚焦的控件；未给时自动选第一个可聚焦件。 */
  initialFocus?: HTMLElement
  /** 显式还原目标（例如触发器）；缺省还原打开时的 activeElement。 */
  returnFocusTo?: HTMLElement | null
  /** 关闭回调（close/destroy/Esc 都会走）；调用方在此完成卸载与状态回滚。 */
  onClose?: (reason: LayerCloseReason) => void
}

export interface LayerHandle {
  /** 语义化关闭；默认 reason=ok。 */
  close(reason?: LayerCloseReason): void
  /** 强制拆除（路由切换 / 组件销毁）；默认 reason=destroy。 */
  destroy(reason?: LayerCloseReason): void
}

const FOCUSABLE = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusables(layer: HTMLElement): HTMLElement[] {
  return Array.from(layer.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    // dialog 可能仍在过渡动画中；offsetParent 能排除 hidden / display:none。
    return el.offsetParent !== null || el === document.activeElement
  })
}

function trapTab(layer: HTMLElement, ev: KeyboardEvent): void {
  const items = focusables(layer)
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (ev.shiftKey && (document.activeElement === first || !layer.contains(document.activeElement))) {
    ev.preventDefault()
    last.focus()
    return
  }
  if (!ev.shiftKey && (document.activeElement === last || !layer.contains(document.activeElement))) {
    ev.preventDefault()
    first.focus()
  }
}

/** 打开并接管一个已经完成模板填充的弹层节点。 */
export function openLayer(layer: HTMLElement, options: OpenLayerOptions = {}): LayerHandle {
  let active = true
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const restoreFocus = options.returnFocusTo ?? previousFocus
  const owned = !layer.isConnected
  if (owned) document.body.appendChild(layer)
  layer.removeAttribute('hidden')

  const focusFirst = (): void => {
    const target = options.initialFocus?.isConnected ? options.initialFocus : focusables(layer)[0]
    target?.focus()
  }
  focusFirst()

  const onKey = (ev: KeyboardEvent): void => {
    if (!active) return
    if (ev.key === 'Escape') {
      ev.stopPropagation()
      handle.close('cancel')
      return
    }
    if (ev.key === 'Tab') trapTab(layer, ev)
  }

  const handle: LayerHandle = {
    close(reason = 'ok') {
      if (!active) return
      active = false
      document.removeEventListener('keydown', onKey)
      layer.setAttribute('hidden', '')
      if (restoreFocus?.isConnected) restoreFocus.focus()
      options.onClose?.(reason)
    },
    destroy(reason = 'destroy') {
      if (!active) return
      handle.close(reason)
      if (owned) layer.remove()
    },
  }

  document.addEventListener('keydown', onKey)
  return handle
}
