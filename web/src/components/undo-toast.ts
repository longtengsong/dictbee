/**
 * 5 秒撤销条：破坏性动作 / 判定与保存反馈共用。
 *
 * 多条策略：右下角纵向栈，最新在最下；互不覆盖，用户可分别撤销。
 * 超时后整条移除；撤销后立即移除，不再留失效入口（CFM-007）。
 */

export interface UndoToastOptions {
  message: string
  undoLabel?: string
  onUndo?: () => void | Promise<void>
  durationMs?: number
}

export interface UndoToastHandle {
  undo(): void
  dismiss(): void
}

let stack: HTMLElement | null = null

function toastStack(): HTMLElement {
  if (!stack || !stack.isConnected) {
    stack = document.createElement('div')
    stack.className = 'undo-toast-stack'
    stack.setAttribute('aria-live', 'polite')
    stack.setAttribute('aria-label', '可撤销操作')
    document.body.appendChild(stack)
  }
  return stack
}

export function showUndoToast(options: UndoToastOptions): UndoToastHandle {
  const durationMs = options.durationMs ?? 5000
  const root = document.createElement('div')
  root.className = 'undo-toast'
  root.setAttribute('role', 'status')
  root.setAttribute('aria-live', 'polite')
  root.innerHTML = `
    <div class="undo-toast-copy">
      <span class="undo-toast-message"></span>
      <span class="undo-toast-count" aria-hidden="true"></span>
    </div>
    <button class="undo-toast-btn" type="button"></button>
    <span class="undo-toast-progress" aria-hidden="true"></span>`
  const msg = root.querySelector<HTMLElement>('.undo-toast-message')
  const count = root.querySelector<HTMLElement>('.undo-toast-count')
  const progress = root.querySelector<HTMLElement>('.undo-toast-progress')
  const btn = root.querySelector<HTMLButtonElement>('.undo-toast-btn')
  if (msg) msg.textContent = options.message
  if (btn) {
    btn.textContent = options.undoLabel ?? '撤销'
    // 纯状态提示（如「已保存遮挡区」）没有撤销动作：不渲染失效按钮。
    if (!options.onUndo) btn.hidden = true
  }

  let removed = false
  let busy = false
  let timer = 0
  let startedAt = 0

  const remove = (): void => {
    if (removed) return
    removed = true
    window.clearInterval(timer)
    root.remove()
    const parent = stack
    if (parent && !parent.hasChildNodes()) {
      parent.remove()
      if (stack === parent) stack = null
    }
  }

  const syncCountdown = (): void => {
    if (removed || !count || !progress) return
    const left = Math.max(0, durationMs - (Date.now() - startedAt))
    count.textContent = `${Math.ceil(left / 1000)}s`
    progress.style.width = `${durationMs <= 0 ? 0 : (left / durationMs) * 100}%`
  }

  const undo = async (): Promise<void> => {
    if (removed || busy) return
    busy = true
    if (btn) btn.disabled = true
    try {
      await options.onUndo?.()
    } finally {
      remove()
    }
  }

  btn?.addEventListener('click', () => void undo())
  toastStack().appendChild(root)
  startedAt = Date.now()
  syncCountdown()
  timer = window.setInterval(syncCountdown, 100)
  window.setTimeout(remove, durationMs)

  return {
    undo() {
      void undo()
    },
    dismiss() {
      remove()
    },
  }
}
