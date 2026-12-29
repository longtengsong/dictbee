/**
 * MaskEditor —— 听写遮挡区的可复用拖拽编辑器（阶段 A 基础设施）。
 *
 * 零 storage / 零 screen 依赖：只认 `<video>`、定位宿主与归一化 MaskRect；
 * 保存/清除由调用方注入（导入页 / 听写页各自落库）。DOM 自建并 append 到 host，
 * 覆盖 video 的包围盒；坐标经 object-fit:contain 内容区换算，窗口/视频尺寸变化时
 * 按归一化草稿重排（不记旧 px）。
 *
 * 交互（Pointer Events，触屏与鼠标同源）：
 *  - 角柄 = 对角缩放；矩形内 = 平移；空白处拖拽 = 重新框选；轻点 = 默认字幕带。
 *  - document 级 pointermove/up/cancel（拖出窗口也跟手），松手/取消即摘监听；
 *    pointercancel 回滚手势开始时的 draft。
 *  - data-nofocus：听写页宿主 pointerdown 不抢输入焦点（软键盘不掉）。
 */
import type { MaskRect } from '../core/types'
import {
  MASK_RECT_MIN,
  clampMaskRect,
  maskRectToPx,
  normalizeMaskRect,
  pxToMaskRect,
} from '../core/mask-rect'
  import { openLayer } from '../components/dialog'
import '../styles/mask-editor.css'

export interface MaskEditorLabels {
  hint: string
  hintWithRect?: string
  save: string
  clear: string
  cancel: string
}

export interface MaskEditorOptions {
  video: HTMLVideoElement
  /** 已定位的宿主（.player / .player-card 均满足）；编辑器绝对定位其内 */
  host: HTMLElement
  /** 初始遮挡区；null = 未设置（等用户拖拽/轻点） */
  initial: MaskRect | null
  onSave: (rect: MaskRect) => void | Promise<void>
  onClear?: () => void | Promise<void>
  onCancel: () => void
  /** standalone（导入页）自带焦点陷阱；embedded（遮挡弹窗）由外层弹窗接管。 */
  layerMode?: 'standalone' | 'embedded'
  /** 外部操作栏宿主；缺省时操作栏留在编辑层内。 */
  barHost?: HTMLElement
  labels?: Partial<MaskEditorLabels>
}

export interface MaskEditorHandle {
  destroy(): void
  setBusy(busy: boolean): void
  setWritable(writable: boolean): void
  setError(message: string | null): void
  relayout(): void
}

const DEFAULT_LABELS: MaskEditorLabels = {
  hint: '拖拽框住字幕区域 · 轻点放一条默认字幕带',
  save: '保存',
  clear: '清除',
  cancel: '取消',
}

const DEFAULT_HINT_WITH_RECT = '拖动框移动位置 · 拖四角调整大小 · 轻点空白处把框移过去'

const META_LOADING_TEXT = '视频信息读取中…'
const TOO_SMALL_TEXT = '遮挡区太小，请拖大一点'

interface Point {
  x: number
  y: number
}

type Gesture =
  | { kind: 'draw'; pointerId: number; start: Point; startDraft: MaskRect | null }
  | { kind: 'move'; pointerId: number; start: Point; startDraft: MaskRect; restoreDraft?: MaskRect }
  | { kind: 'resize'; pointerId: number; anchor: Point; startDraft: MaskRect }

type GestureCursor = 'move' | 'resize-nwse' | 'resize-nesw' | 'draw'

export function mountMaskEditor(o: MaskEditorOptions): MaskEditorHandle {
  const labels: MaskEditorLabels = {
    hint: o.labels?.hint ?? DEFAULT_LABELS.hint,
    hintWithRect: o.labels?.hintWithRect ?? DEFAULT_HINT_WITH_RECT,
    save: o.labels?.save ?? DEFAULT_LABELS.save,
    clear: o.labels?.clear ?? DEFAULT_LABELS.clear,
    cancel: o.labels?.cancel ?? DEFAULT_LABELS.cancel,
  }
  const host = o.host
  const video = o.video

  let draft: MaskRect | null = normalizeMaskRect(o.initial)
  let busy = false
  let writable = true
  let metaReady = false
  let destroyed = false
  let gesture: Gesture | null = null
  let ro: ResizeObserver | null = null
    let layer: ReturnType<typeof openLayer> | null = null

  // ---------- DOM ----------

  const root = document.createElement('div')
  root.className = 'mask-editor'
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', '设置遮挡区')
  root.setAttribute('data-nofocus', '')
  root.innerHTML = `
    <div class="mask-editor-rect">
      <i class="mask-editor-handle" data-handle="nw"></i>
      <i class="mask-editor-handle" data-handle="ne"></i>
      <i class="mask-editor-handle" data-handle="sw"></i>
      <i class="mask-editor-handle" data-handle="se"></i>
    </div>
    <div class="mask-editor-hint"></div>
    <div class="mask-editor-bar">
      <button class="btn btn-sm btn-ghost" type="button" data-mask="cancel" data-nofocus></button>
      <button class="btn btn-sm btn-ghost" type="button" data-mask="clear" data-nofocus></button>
      <button class="btn btn-sm btn-primary" type="button" data-mask="save" data-nofocus></button>
    </div>`

  const rectEl = root.querySelector<HTMLElement>('.mask-editor-rect') as HTMLElement
  const hintEl = root.querySelector<HTMLElement>('.mask-editor-hint') as HTMLElement
  const barEl = root.querySelector<HTMLElement>('.mask-editor-bar') as HTMLElement
  const cancelBtn = root.querySelector<HTMLButtonElement>('[data-mask="cancel"]') as HTMLButtonElement
  const clearBtn = root.querySelector<HTMLButtonElement>('[data-mask="clear"]') as HTMLButtonElement
  const saveBtn = root.querySelector<HTMLButtonElement>('[data-mask="save"]') as HTMLButtonElement
  const errorEl = document.createElement('span')
  errorEl.className = 'mask-editor-error'
  errorEl.setAttribute('role', 'alert')
  const embedded = (o.layerMode ?? 'standalone') === 'embedded'

  cancelBtn.textContent = labels.cancel
  clearBtn.textContent = labels.clear
  saveBtn.textContent = labels.save
  hintEl.textContent = labels.hint
  clearBtn.hidden = !o.onClear // 无 onClear 不显示清除

  host.appendChild(root)
  if (o.barHost) o.barHost.appendChild(barEl)

  // ---------- 坐标 ----------

  function pointFromClient(clientX: number, clientY: number): Point {
    const r = root.getBoundingClientRect()
    const meta = metaSize()
    const p = pxToMaskRect(
      { left: clientX - r.left, top: clientY - r.top, width: 0, height: 0 },
      { width: r.width, height: r.height },
      meta,
    )
    return { x: p.x, y: p.y }
  }

  /** 元数据未到时用当前显示盒兜底，保证弹窗与占位视频也能立即编辑。 */
  function metaSize(): { width: number; height: number } {
    return {
      width: video.videoWidth || video.clientWidth,
      height: video.videoHeight || video.clientHeight,
    }
  }

  function clampPoint(p: Point): Point {
    return { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) }
  }

  /** 轻点/过小拖拽 → 默认字幕带（上下居中留边，不贴画面底） */
  function defaultBand(tapY: number): MaskRect {
    return { x: 0.1, y: Math.min(0.84, Math.max(0, tapY - 0.08)), w: 0.8, h: 0.16 }
  }

  function rectFromPoints(a: Point, b: Point): MaskRect {
    return clampMaskRect({
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x),
      h: Math.abs(a.y - b.y),
    })
  }

  function oppositeCorner(r: MaskRect, handle: string): Point {
    switch (handle) {
      case 'nw':
        return { x: r.x + r.w, y: r.y + r.h }
      case 'ne':
        return { x: r.x, y: r.y + r.h }
      case 'sw':
        return { x: r.x + r.w, y: r.y }
      default: // se
        return { x: r.x, y: r.y }
    }
  }

  // ---------- 渲染 ----------

  function render(): void {
    if (destroyed) return
    rectEl.hidden = !writable
    hintEl.hidden = !writable
    syncHint()
    if (!metaReady || !draft) {
      rectEl.style.display = 'none'
      return
    }
    const r = root.getBoundingClientRect()
    const px = maskRectToPx(draft, { width: r.width, height: r.height }, metaSize())
    rectEl.style.display = ''
    rectEl.style.left = `${px.left}px`
    rectEl.style.top = `${px.top}px`
    rectEl.style.width = `${px.width}px`
    rectEl.style.height = `${px.height}px`
  }

  function syncButtons(): void {
    cancelBtn.disabled = busy
    clearBtn.disabled = busy || !writable || !metaReady
    saveBtn.disabled = busy || !writable || !metaReady
    root.setAttribute('aria-busy', busy ? 'true' : 'false')
  }

  function syncHint(): void {
    hintEl.textContent = !metaReady
      ? META_LOADING_TEXT
      : draft
        ? labels.hintWithRect ?? DEFAULT_HINT_WITH_RECT
        : labels.hint
  }

  function syncMeta(): void {
    const meta = metaSize()
    const ready = meta.width > 0 && meta.height > 0
    metaReady = ready
    if (!ready) hintEl.textContent = META_LOADING_TEXT
    else if (draft) hintEl.textContent = labels.hintWithRect ?? DEFAULT_HINT_WITH_RECT
    else hintEl.textContent = labels.hint
    syncButtons()
  }

  function relayout(): void {
    if (destroyed || !root.isConnected) return
    const hr = host.getBoundingClientRect()
    const vr = video.getBoundingClientRect()
    // clientLeft/Top = 宿主边框宽：绝对定位原点是 padding box，rect 差值需扣掉边框
    root.style.left = `${vr.left - hr.left - host.clientLeft}px`
    root.style.top = `${vr.top - hr.top - host.clientTop}px`
    root.style.width = `${vr.width}px`
    root.style.height = `${vr.height}px`
    root.hidden = vr.width <= 0 || vr.height <= 0
    syncMeta()
    render()
  }

  // ---------- 状态对外 ----------

  function setBusy(next: boolean): void {
    if (destroyed) return
    busy = next
    syncButtons()
  }

  function setWritable(next: boolean): void {
    if (destroyed) return
    writable = next
    render()
    syncButtons()
  }

  function setError(message: string | null): void {
    if (destroyed) return
    if (message === null) {
      errorEl.remove()
      return
    }
    errorEl.textContent = message
    if (errorEl.parentNode !== barEl) barEl.prepend(errorEl)
  }

  // ---------- 手势 ----------

  function applyGesturePoint(point: Point): void {
    const g = gesture
    if (!g) return
    if (g.kind === 'draw') {
      draft = rectFromPoints(g.start, clampPoint(point))
    } else if (g.kind === 'move') {
      draft = clampMaskRect({
        ...g.startDraft,
        x: g.startDraft.x + (point.x - g.start.x),
        y: g.startDraft.y + (point.y - g.start.y),
      })
    } else {
      draft = rectFromPoints(g.anchor, clampPoint(point))
    }
    render()
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!gesture || ev.pointerId !== gesture.pointerId) return
    applyGesturePoint(pointFromClient(ev.clientX, ev.clientY))
  }

  function onPointerUp(ev: PointerEvent): void {
    if (!gesture || ev.pointerId !== gesture.pointerId) return
    applyGesturePoint(pointFromClient(ev.clientX, ev.clientY))
    endGesture(false)
  }

  function onPointerCancel(ev: PointerEvent): void {
    if (gesture && ev.pointerId !== gesture.pointerId) return
    endGesture(true)
  }

  function setGestureCursor(kind: GestureCursor): void {
    document.body.dataset.maskGesture = kind
  }

  function clearGestureCursor(): void {
    delete document.body.dataset.maskGesture
  }

  function endGesture(cancelled: boolean): void {
    const g = gesture
    gesture = null
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', onPointerUp)
    document.removeEventListener('pointercancel', onPointerCancel)
    clearGestureCursor()
    if (!g) return
    if (cancelled) {
      draft = g.kind === 'move' ? (g.restoreDraft ?? g.startDraft) : g.startDraft
    } else if (g.kind === 'draw') {
      // 轻点 / 过小拖拽 → 默认字幕带（起点所在高度）
      if (!draft || draft.w < MASK_RECT_MIN || draft.h < MASK_RECT_MIN) {
        draft = defaultBand(g.start.y)
      }
    }
    render()
  }

  function onPointerDown(ev: PointerEvent): void {
    if (busy || !writable || !metaReady || gesture) return
    if (!ev.isPrimary || ev.button !== 0) return
    const target = ev.target as HTMLElement | null
    if (target?.closest('button, .mask-editor-bar')) return // 按钮/控制条不当作拖拽起手
    ev.preventDefault() // 阻 native 选择/图片拖拽（照 sentences-edit.ts 既有模式）

    const point = pointFromClient(ev.clientX, ev.clientY)
    const handle = target?.closest<HTMLElement>('[data-handle]') ?? null
    if (handle && draft) {
      gesture = {
        kind: 'resize',
        pointerId: ev.pointerId,
        anchor: oppositeCorner(draft, handle.dataset.handle ?? 'se'),
        startDraft: draft,
      }
      const handleName = handle.dataset.handle ?? 'se'
      setGestureCursor(handleName === 'nw' || handleName === 'se' ? 'resize-nwse' : 'resize-nesw')
    } else if (target?.closest('.mask-editor-rect') && draft) {
      gesture = { kind: 'move', pointerId: ev.pointerId, start: point, startDraft: draft }
      setGestureCursor('move')
    } else if (draft) {
      // 空白处不再是“丢框重画”：立即把当前框中心对齐指针，后续拖动连续移动。
      const restoreDraft = draft
      const moved = clampMaskRect({
        ...draft,
        x: point.x - draft.w / 2,
        y: point.y - draft.h / 2,
      })
      draft = moved
      gesture = {
        kind: 'move',
        pointerId: ev.pointerId,
        start: point,
        startDraft: moved,
        restoreDraft,
      }
      setGestureCursor('move')
      render()
    } else {
      gesture = { kind: 'draw', pointerId: ev.pointerId, start: clampPoint(point), startDraft: draft }
      draft = null
      render()
      setGestureCursor('draw')
    }
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerCancel)
  }

  // ---------- 动作 ----------

  function onCancelClick(): void {
    if (busy) return
    if (embedded) o.onCancel()
    else layer?.close('cancel')
  }

  async function onClearClick(): Promise<void> {
    if (busy || !metaReady || !o.onClear) return
    setError(null)
    setBusy(true)
    try {
      await o.onClear()
    } catch (err) {
      if (destroyed || !root.isConnected) return
      setBusy(false)
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    if (destroyed || !root.isConnected) return
    setBusy(false)
      layer?.close('ok')
  }

  async function onSaveClick(): Promise<void> {
    if (busy || !metaReady) return
    const norm = draft ? normalizeMaskRect(draft) : null
    if (!norm) {
      setError(TOO_SMALL_TEXT)
      return
    }
    setError(null)
    setBusy(true)
    try {
      await o.onSave(norm)
    } catch (err) {
      if (destroyed || !root.isConnected) return
      setBusy(false)
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    if (destroyed || !root.isConnected) return
    setBusy(false)
      layer?.close('ok')
  }

  // ---------- 生命周期 ----------

  function onMetadata(): void {
    if (!destroyed) relayout()
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
      layer?.destroy('destroy') // 摘掉焦点陷阱/Esc，并回滚焦点
      layer = null
    endGesture(true) // 摘掉 document 级监听（幂等）
    ro?.disconnect()
    ro = null
    window.removeEventListener('resize', relayout)
    video.removeEventListener('loadedmetadata', onMetadata)
    video.removeEventListener('resize', onMetadata)
    root.removeEventListener('pointerdown', onPointerDown)
    cancelBtn.removeEventListener('click', onCancelClick)
    clearBtn.removeEventListener('click', onClearClick)
    saveBtn.removeEventListener('click', onSaveClick)
    barEl.remove()
    root.remove()
  }

  root.addEventListener('pointerdown', onPointerDown)
  cancelBtn.addEventListener('click', onCancelClick)
  clearBtn.addEventListener('click', onClearClick)
  saveBtn.addEventListener('click', onSaveClick)
  video.addEventListener('loadedmetadata', onMetadata)
  video.addEventListener('resize', onMetadata)
  window.addEventListener('resize', relayout)
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (!destroyed) relayout()
    })
    ro.observe(video)
    ro.observe(host)
  }

  relayout()

  if (!embedded) {
    // 弹层语义：这里复用焦点陷阱 / Esc；role/aria 状态由编辑器模板给出。
    layer = openLayer(root, {
      initialFocus: cancelBtn,
      onClose(reason) {
        if (reason === 'cancel') {
          destroy()
          o.onCancel()
        } else {
          destroy()
        }
      },
    })
  }

  return { destroy, setBusy, setWritable, setError, relayout }
}
