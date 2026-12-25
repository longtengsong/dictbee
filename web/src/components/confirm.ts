/**
 * 控件变色二次确认：替代原生 confirm（CFM-001）。
 *
 * 首次点击 → 控件变红并换成确认文案；二次点击执行；失焦 / 超时回安全态。
 * 不弹站内第二层，恢复焦点给触发控件本身（CFM-008）。
 */

export interface ArmDangerOptions {
  confirmLabel: string
  onConfirm: () => void | Promise<void>
  revertMs?: number
}

export interface DangerArmHandle {
  /** 立即恢复安全态；路由卸载或父组件销毁时可调用。 */
  revert(): void
}

export function armDanger(ctrl: HTMLElement, options: ArmDangerOptions): DangerArmHandle {
  const revertMs = options.revertMs ?? 5000
  const originalHtml = ctrl.innerHTML
  const originalClass = ctrl.getAttribute('class') ?? ''
  let armed = false
  let busy = false
  let timer = 0

  const clearTimer = (): void => {
    if (timer) window.clearTimeout(timer)
    timer = 0
  }

  const revert = (): void => {
    if (!armed) return
    armed = false
    busy = false
    clearTimer()
    ctrl.classList.remove('armed')
    ctrl.removeAttribute('data-armed')
    ctrl.setAttribute('class', originalClass)
    ctrl.innerHTML = originalHtml
    ctrl.removeAttribute('aria-pressed')
  }

  const onWindowPointerDown = (ev: PointerEvent): void => {
    if (armed && !ctrl.contains(ev.target as Node)) revert()
  }

  const onFocusOut = (): void => {
    if (armed) revert()
  }

  const onClick = async (): Promise<void> => {
    if (busy) return
    if (!armed) {
      armed = true
      ctrl.classList.add('armed')
      ctrl.setAttribute('data-armed', '')
      ctrl.setAttribute('aria-pressed', 'true')
      ctrl.textContent = options.confirmLabel
      ctrl.focus()
      timer = window.setTimeout(revert, revertMs)
      return
    }
    busy = true
    clearTimer()
    ctrl.setAttribute('aria-busy', 'true')
    try {
      await options.onConfirm()
    } finally {
      revert()
      ctrl.focus()
    }
  }

  ctrl.classList.add('confirm-arm')
  ctrl.addEventListener('click', onClick)
  ctrl.addEventListener('focusout', onFocusOut)
  window.addEventListener('pointerdown', onWindowPointerDown)

  return {
    revert() {
      revert()
      ctrl.removeEventListener('click', onClick)
      ctrl.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('pointerdown', onWindowPointerDown)
    },
  }
}
