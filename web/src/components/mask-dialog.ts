/**
 * 遮挡区弹窗：听写控制条与素材库课程卡共用一个入口实现。
 *
 * 组件只负责暂停/恢复、controls=false、焦点与 toast；`save` 由屏注入，
 * 组件不知道 IndexedDB（依赖方向：components → media/core，不 import storage）。
 */
import type { MaskRect } from '../core/types'
import type { LayerCloseReason } from './dialog'
import { openLayer } from './dialog'
import { mountMaskEditor } from '../media/mask-editor'
import { mountMaskPlayback } from '../media/mask-playback'
import '../styles/mask-playback.css'
import { showUndoToast } from './undo-toast'

export type MaskDialogResult = 'saved' | 'cleared' | 'cancelled'

export interface MaskDialogOptions {
  video: HTMLVideoElement
  /** 仅作为语义参数传给屏层回调；组件不查询 media 记录。 */
  mediaId: string
  title: string
  initial: MaskRect | null
  /** 屏注入：保存 rect，或 null 表示清除。失败抛错则弹窗保留并显示编辑器错误。 */
  save(rect: MaskRect | null): void | Promise<void>
  /** 关闭后的统一回调；通常用于同步三处遮挡区状态。 */
  onDone?: (result: MaskDialogResult) => void
  /** 屏注入播放器状态机；未注入时回退操作 video 节点。 */
  playback?: {
    pause(): void
    play(): void | Promise<void>
    resume(): void | Promise<void>
    isPlaying(): boolean
  }
  /** 打开后定位的帧；缺省 = 素材中点（duration 有限且 > 0 时）。 */
  seekToMs?: number
  /** resume 失败时的人话提示；屏显示一行可关闭提示。 */
  onError?: (message: string) => void
}

let activeMaskDialog = false

const NO_FRAME_TEXT =
  '这个文件没有画面——浏览器解不出它的视频编码，只能按音频播放，无法设置遮挡区。'
const UNPLAYABLE_TEXT = '素材无法播放，不能设置遮挡区。'

export type MaskDialogHandle = Promise<MaskDialogResult> & {
  close(reason?: LayerCloseReason): void
}

/** 遮挡弹窗全站唯一：重复触发直接忽略，避免控制条连点堆叠多层弹窗。 */
export function openMaskDialog(options: MaskDialogOptions): MaskDialogHandle {
  if (activeMaskDialog) {
    const cancelled = Promise.resolve('cancelled' as MaskDialogResult) as MaskDialogHandle
    cancelled.close = () => {}
    return cancelled
  }
  activeMaskDialog = true
  let layer: { close(reason?: LayerCloseReason): void } | null = null
  const promise = openMaskDialogOnce(options, (handle) => {
    layer = handle
  }).finally(() => {
    activeMaskDialog = false
  })
  return Object.assign(promise, {
    close(reason: LayerCloseReason = 'destroy') {
      layer?.close(reason)
    },
  })
}

async function openMaskDialogOnce(
  options: MaskDialogOptions,
  registerLayer: (handle: { close(reason?: LayerCloseReason): void }) => void,
): Promise<MaskDialogResult> {
  const video = options.video
  const playback = options.playback ?? {
    pause: () => video.pause(),
    play: () => video.play(),
    resume: () => video.play(),
    isPlaying: () => !video.paused,
  }
  const wasPlaying = playback.isPlaying()
  const hadControls = video.controls
  const placeholder = document.createElement('div')
  const parent = video.parentNode

  const layer = document.createElement('div')
  layer.className = 'layer mask-dialog'
  layer.setAttribute('role', 'dialog')
  layer.setAttribute('aria-modal', 'true')
  layer.setAttribute('aria-labelledby', 'mask-dialog-title')
  layer.innerHTML = `
    <section class="paper-dialog mask-dialog-card">
      <header class="dialog-head">
        <h2 id="mask-dialog-title"></h2>
      </header>
      <div class="mask-dialog-body">
        <div class="mask-dialog-stage"></div>
      </div>
    </section>`
  const title = layer.querySelector<HTMLElement>('#mask-dialog-title')
  const stage = layer.querySelector<HTMLElement>('.mask-dialog-stage')
  if (title) title.textContent = options.title

  let result: MaskDialogResult = 'cancelled'
  let resolveResult: (result: MaskDialogResult) => void = () => {}
  const donePromise = new Promise<MaskDialogResult>((resolve) => {
    resolveResult = resolve
  })
  const notifyDone = (): void => {
    options.onDone?.(result)
    resolveResult(result)
  }
  // 把屏里的 video 暂时移入弹窗，编辑器坐标始终是“真实视频映射盒”。
  // 关闭时按原位恢复，播放器节点不重建（VID-007）。
  if (parent) {
    video.replaceWith(placeholder)
    ;(stage as HTMLElement).appendChild(video)
  } else {
    ;(stage as HTMLElement).appendChild(video)
  }
  playback.pause()
  video.controls = false // L4：编辑期间关原生 controls，退出时统一恢复

  const playbackHost = document.createElement('div')
  ;(stage as HTMLElement).after(playbackHost)
  const playbackHandle = mountMaskPlayback(playbackHost, video, playback)
  const foot = document.createElement('div')
  foot.className = 'mask-dialog-foot'
  playbackHost.after(foot)

  const seekAbort = new AbortController()
  const showNoFrameNotice = (): void => {
    if (!stage || stage.querySelector('.mask-dialog-noframe')) return
    const noFrame = document.createElement('div')
    noFrame.className = 'mask-dialog-noframe'
    noFrame.setAttribute('role', 'status')
    noFrame.textContent = video.error ? UNPLAYABLE_TEXT : NO_FRAME_TEXT
    ;(stage as HTMLElement).appendChild(noFrame)
    handle.setWritable(false)
  }
  const seekToFrame = (): void => {
    const fallbackDurationMs =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : null
    const targetMs =
      options.seekToMs ?? (fallbackDurationMs === null ? null : fallbackDurationMs / 2)
    if (targetMs === null) return
    video.currentTime = targetMs / 1000
  }
  if (video.readyState >= 1) seekToFrame()
  else
    video.addEventListener('loadedmetadata', seekToFrame, {
      once: true,
      signal: seekAbort.signal,
    })

  const handle = mountMaskEditor({
    video,
    host: stage as HTMLElement,
    initial: options.initial,
    layerMode: 'embedded',
    barHost: foot,
    onSave(rect) {
      result = 'saved'
      return Promise.resolve(options.save(rect)).then(() => {
        showUndoToast({ message: '已保存遮挡区', durationMs: 5000 })
        layerHandle.close('ok')
      })
    },
    onClear() {
      result = 'cleared'
      return Promise.resolve(options.save(null)).then(() => {
        showUndoToast({ message: '已清除遮挡区', durationMs: 5000 })
        layerHandle.close('ok')
      })
    },
    onCancel() {
      result = 'cancelled'
      layerHandle.close('cancel')
    },
  })
  if (video.readyState >= 1 && (video.videoWidth === 0 || video.error !== null)) {
    showNoFrameNotice()
  } else {
    video.addEventListener(
      'loadedmetadata',
      () => {
        if (video.videoWidth === 0 || video.error !== null) showNoFrameNotice()
      },
      { once: true, signal: seekAbort.signal },
    )
  }

  const layerHandle = openLayer(layer, {
    initialFocus: layer.querySelector<HTMLElement>('.mask-editor-bar button:not([disabled])') ?? undefined,
    onClose() {
      if (!video.paused) playback.pause()
      playbackHandle.destroy()
      seekAbort.abort()
      handle.destroy() // 幂等：编辑器按钮已销毁时不再二次触发
      if (video.parentNode === stage) video.remove()
      if (placeholder.parentNode) placeholder.replaceWith(video)
      video.controls = hadControls
      if (wasPlaying && !video.ended && video.src) {
        void Promise.resolve()
          .then(() => playback.resume())
          .catch((error: unknown) => {
            console.error('遮挡弹窗恢复播放失败', error)
            options.onError?.('视频恢复播放失败，请点播放键重试。')
          })
      }
      layer.remove()
      notifyDone()
    },
  })
  handle.relayout() // 编辑器先建后入弹窗；openLayer 插入 body 后必须按最终盒重排一次
  registerLayer(layerHandle)

  return await donePromise
}
