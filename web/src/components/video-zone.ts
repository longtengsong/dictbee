/**
 * 视频区共享组件（方向 B「纸页教材」）。
 *
 * 透明容器 + 原比例画面 + 画面下方水平居中控制条；不用原生 video controls。
 * `player` 由屏持有（VID-007：切句复用同一实例），组件只负责接线与状态回显。
 */
import { maskRectToPx, normalizeMaskRect, regionMaskActive } from '../core/mask-rect'
import type { MaskRect } from '../core/types'
import { UNSUPPORTED_SOURCE_ERROR_MESSAGE, type SegmentPlayer } from '../media/player'
import { LOOP_GAP_MS, LOOP_TIMES, RATES, type LoopGapMs, type LoopTimes } from '../core/settings'
import '../styles/components/video-zone.css'
import { iconHref } from './icons'

export type VideoMediaKind = 'video' | 'audio' | 'none'
export const NO_FRAME_TIMEOUT_MS = 5000
export type VideoZoneControl = 'toggle' | 'replay' | 'rate' | 'loop' | 'gap' | 'mask'
export type VideoZoneControlValue = number | 'play' | 'pause' | null

export interface VideoZoneSettings {
  /** 0.75 / 1 / 1.25；播放器内部仍会钳到合法域。 */
  playbackRate: number
  loopTimes: LoopTimes
  loopGapMs: LoopGapMs
}

export interface VideoZoneOptions {
  player: SegmentPlayer
  settings: VideoZoneSettings
  mediaKind: VideoMediaKind
  maskRect?: MaskRect | null
  /** 默认 true；未来纯播放器预览可传 false 只留画面。 */
  controls?: boolean
  /** 组件已更新播放器后的回调；屏用它持久化设置并同步状态条。 */
  onControl?: (control: VideoZoneControl, value: VideoZoneControlValue) => void
  /** 遮挡区入口；弹窗与落库由屏注入。 */
  onMaskEdit?: () => void
  /** 播放器错误的人话提示；屏显示一行可关闭提示。 */
  onError?: (message: string) => void
  /** 已从 video/audio 折叠为 none；屏用它收掉媒体错误等额外提示。 */
  onCollapse?: () => void
}

export interface VideoZoneHandle {
  video: HTMLVideoElement
  /** 课程级播放设置变化后的同源刷新。 */
  sync(settings: VideoZoneSettings): void
  /** null = 清除遮挡；组件自动响应视频尺寸变化。 */
  applyMask(rect: MaskRect | null): void
  destroy(): void
}

function mediaErrorMessage(message: string): string {
  if (message.includes('MediaError code=1')) return '素材播放被中断，请点播放键重试。'
  if (message.includes('MediaError code=2')) return '素材加载失败，请检查网络或重新导入素材。'
  if (message.includes('MediaError code=3')) return '素材解码失败，请换一个浏览器或重新导入素材。'
  if (message.includes('MediaError code=4')) return '素材格式不受支持，请重新导入可用素材。'
  return message
}

export function mountVideoZone(host: HTMLElement, options: VideoZoneOptions): VideoZoneHandle {
  const settings: VideoZoneSettings = { ...options.settings }
  const initialMediaKind: VideoMediaKind = options.mediaKind
  let mediaKind: VideoMediaKind = options.mediaKind
  let maskRect: MaskRect | null = options.maskRect ? normalizeMaskRect(options.maskRect) : null
  let noFrameTimerId = 0
  const root = document.createElement('section')
  root.className = 'video-zone'
  root.setAttribute('aria-label', '课程播放区')
  root.dataset.media = mediaKind
  root.innerHTML = `
    <div class="video-stage" data-zone-act="stage" data-nofocus role="button" tabindex="0" aria-label="播放 / 暂停">
      <div class="mask-region" aria-hidden="true"></div>
    </div>
    <p class="video-note" role="status" hidden></p>
    <div class="player-controls" aria-label="播放控制"></div>`
  host.appendChild(root)

  const stage = root.querySelector<HTMLElement>('.video-stage') as HTMLElement
  const maskRegion = root.querySelector<HTMLElement>('.mask-region') as HTMLElement
  const controls = root.querySelector<HTMLElement>('.player-controls') as HTMLElement
  const videoNote = root.querySelector<HTMLParagraphElement>('.video-note')
  const video = options.player.attach(stage)

  function setFrame(kind: VideoMediaKind, note?: string): void {
    const previousKind = mediaKind
    mediaKind = kind
    root.dataset.media = kind

    if (kind === 'video') {
      setMaskEntry(true)
    } else {
      setMaskEntry(false)
    }

    if (kind === 'none') controls.remove()
    if (kind === 'none' && previousKind !== 'none') options.onCollapse?.()
    if (previousKind !== 'audio' || kind !== 'audio') {
      if (note === undefined || note === '') {
        if (videoNote) videoNote.hidden = true
      } else if (videoNote) {
        videoNote.textContent = note
        videoNote.hidden = false
      }
    }
  }

  function setMaskEntry(visible: boolean): void {
    if (!visible) {
      const maskButton = controls.querySelector<HTMLElement>('.pc-mask')
      if (maskButton) {
        const divider = maskButton.previousElementSibling
        if (divider?.classList.contains('pc-divider')) divider.remove()
        maskButton.remove()
      }
      return
    }
    if (!options.onMaskEdit || initialMediaKind !== 'video') return
    if (controls.querySelector<HTMLElement>('.pc-mask')) return
    controls.insertAdjacentHTML(
      'beforeend',
      `
      <span class="pc-divider" aria-hidden="true"></span>
      <button class="pc-btn pc-mask" type="button" data-control="mask" data-nofocus aria-label="设置遮挡区"><svg><use href="${iconHref('i-mask')}" /></svg><span>设置遮挡区</span></button>`,
    )
  }

  controls.innerHTML = `
    <button class="pc-btn" type="button" data-control="toggle" data-nofocus aria-label="播放 / 暂停">
      <svg data-zone-play-icon><use href="${iconHref('i-play')}" /></svg>
      <span data-zone-play-label>播放</span>
    </button>
    <button class="pc-btn" type="button" data-control="replay" data-nofocus aria-label="重播本句"><svg><use href="${iconHref('i-replay')}" /></svg><span>重播</span></button>
    <span class="pc-divider" aria-hidden="true"></span>
    <span class="pc-label" aria-hidden="true">速度</span>
    <div class="seg" role="group" aria-label="播放速度"></div>
    <span class="pc-divider" aria-hidden="true"></span>
    <span class="pc-label" aria-hidden="true">循环</span>
    <div class="seg" role="group" aria-label="循环次数"></div>
    <span class="pc-divider" aria-hidden="true"></span>
    <span class="pc-label" aria-hidden="true">间停</span>
    <div class="seg" role="group" aria-label="循环间停"></div>
    ${options.onMaskEdit && mediaKind === 'video' ? `
      <span class="pc-divider" aria-hidden="true"></span>
      <button class="pc-btn pc-mask" type="button" data-control="mask" data-nofocus aria-label="设置遮挡区"><svg><use href="${iconHref('i-mask')}" /></svg><span>设置遮挡区</span></button>
    ` : ''}`

  const rateSeg = controls.querySelector<HTMLElement>('[aria-label="播放速度"]') as HTMLElement
  const loopSeg = controls.querySelector<HTMLElement>('[aria-label="循环次数"]') as HTMLElement
  const gapSeg = controls.querySelector<HTMLElement>('[aria-label="循环间停"]') as HTMLElement
  const playUse = controls.querySelector<SVGUseElement>('[data-zone-play-icon] use')
  const playLabel = controls.querySelector<HTMLElement>('[data-zone-play-label]')
  const toggleBtn = controls.querySelector<HTMLButtonElement>('[data-control="toggle"]')
  const stageButton = stage
  let resizeObserver: ResizeObserver | null = null

  rateSeg.innerHTML = RATES.map(
    (rate) => `<button type="button" data-control="rate" data-value="${rate}" data-nofocus aria-pressed="false">${rate.toFixed(2).replace(/0$/, '')}×</button>`,
  ).join('')
  loopSeg.innerHTML = LOOP_TIMES.map(
    (times) => `<button type="button" data-control="loop" data-value="${times}" data-nofocus aria-pressed="false">${times === 0 ? '∞' : times}</button>`,
  ).join('')
  gapSeg.innerHTML = LOOP_GAP_MS.map(
    (gap) => `<button type="button" data-control="gap" data-value="${gap}" data-nofocus aria-pressed="false">${gap}</button>`,
  ).join('')

  const emit = (control: VideoZoneControl, value: VideoZoneControlValue): void => {
    options.onControl?.(control, value)
  }

  function syncPlaying(playing: boolean): void {
    root.classList.toggle('is-playing', playing)
    if (playUse) playUse.setAttribute('href', playing ? iconHref('i-pause') : iconHref('i-play'))
    if (playLabel) playLabel.textContent = playing ? '暂停' : '播放'
    if (toggleBtn) toggleBtn.setAttribute('aria-label', playing ? '暂停' : '播放')
    if (stageButton) stageButton.setAttribute('aria-label', playing ? '暂停' : '播放')
  }

  function renderMask(): void {
    if (!regionMaskActive(maskRect, video.videoWidth)) {
      maskRegion.style.display = 'none'
      return
    }
    const box = stage.getBoundingClientRect()
    const px = maskRectToPx(maskRect as MaskRect, { width: box.width, height: box.height }, { width: video.videoWidth, height: video.videoHeight })
    maskRegion.style.display = 'block'
    maskRegion.style.left = `${px.left}px`
    maskRegion.style.top = `${px.top}px`
    maskRegion.style.width = `${px.width}px`
    maskRegion.style.height = `${px.height}px`
  }

  function onToggle(): void {
    const playing = options.player.playing
    if (playing) options.player.pause()
    else options.player.play()
    emit('toggle', playing ? 'pause' : 'play')
  }

  function onControlsClick(ev: MouseEvent): void {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-control]')
    if (!target || (target instanceof HTMLButtonElement && target.disabled)) return
    ev.stopPropagation()
    const control = target.dataset.control as VideoZoneControl | undefined
    if (!control) return
    if (control === 'toggle') return onToggle()
    if (control === 'replay') {
      options.player.replay()
      emit('replay', null)
      return
    }
    if (control === 'mask') {
      options.onMaskEdit?.()
      return
    }
    if (target.dataset.value === undefined) return
    const value = Number(target.dataset.value)
    if (control === 'rate') {
      settings.playbackRate = value
      options.player.setRate(value)
      renderSettings()
      emit('rate', value)
      return
    }
    if (control === 'loop') {
      const times = LOOP_TIMES.find((candidate) => candidate === value)
      if (times === undefined) return
      settings.loopTimes = times
      options.player.setLoop({ times: times === 0 ? Number.POSITIVE_INFINITY : times, gapMs: settings.loopGapMs })
      renderSettings()
      emit('loop', value)
      return
    }
    if (control === 'gap') {
      const gapMs = LOOP_GAP_MS.find((candidate) => candidate === value)
      if (gapMs === undefined) return
      settings.loopGapMs = gapMs
      options.player.setLoop({
        times: settings.loopTimes === 0 ? Number.POSITIVE_INFINITY : settings.loopTimes,
        gapMs: settings.loopGapMs,
      })
      renderSettings()
      emit('gap', value)
    }
  }

  function onStageClick(ev: MouseEvent): void {
    if ((ev.target as HTMLElement | null)?.closest('[data-control]')) return
    onToggle()
  }

  function onStageKey(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      onToggle()
    }
  }

  function onVideoMetadata(): void {
    restoreVideoIfFrames()
    renderMask()
  }

  function onVideoData(): void {
    clearNoFrameTimer()
    if (mediaKind === 'video' && video.videoWidth === 0) {
      setFrame('audio', '这个文件没有画面，只按音频播放。')
    } else {
      restoreVideoIfFrames()
    }
    renderMask()
  }

  function onVideoResize(): void {
    restoreVideoIfFrames()
    renderMask()
  }

  function restoreVideoIfFrames(): void {
    if (initialMediaKind === 'video' && mediaKind === 'audio' && video.videoWidth > 0) {
      setFrame('video')
    }
  }

  function onVideoWaiting(): void {
    root.dataset.loading = 'true'
  }

  function onVideoReady(): void {
    root.dataset.loading = 'false'
  }

  function onPlayerError({ message }: { message: string }): void {
    root.dataset.loading = 'false'
    clearNoFrameTimer()
    if (root.dataset.media === 'none') return
    if (video.error || message === UNSUPPORTED_SOURCE_ERROR_MESSAGE) {
      setFrame('none', mediaErrorMessage(message))
      return
    }
    options.onError?.(mediaErrorMessage(message))
  }

  function clearNoFrameTimer(): void {
    if (noFrameTimerId) window.clearTimeout(noFrameTimerId)
    noFrameTimerId = 0
  }

  function startNoFrameTimer(): void {
    clearNoFrameTimer()
    noFrameTimerId = window.setTimeout(() => {
      noFrameTimerId = 0
      setFrame('audio', '浏览器没能及时解出画面，先按音频播放。')
    }, NO_FRAME_TIMEOUT_MS)
  }

  function renderSettings(): void {
    rateSeg.querySelectorAll<HTMLButtonElement>('[data-control="rate"]').forEach((btn) => {
      const value = Number(btn.dataset.value)
      const on = value === settings.playbackRate
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    })
    loopSeg.querySelectorAll<HTMLButtonElement>('[data-control="loop"]').forEach((btn) => {
      const value = Number(btn.dataset.value)
      const on = value === settings.loopTimes
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    })
    gapSeg.querySelectorAll<HTMLButtonElement>('[data-control="gap"]').forEach((btn) => {
      const value = Number(btn.dataset.value)
      const on = value === settings.loopGapMs
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    })
  }

  function applySettings(next: VideoZoneSettings): void {
    settings.playbackRate = next.playbackRate
    settings.loopTimes = next.loopTimes
    settings.loopGapMs = next.loopGapMs
    options.player.setRate(settings.playbackRate)
    options.player.setLoop({
      times: settings.loopTimes === 0 ? Number.POSITIVE_INFINITY : settings.loopTimes,
      gapMs: settings.loopGapMs,
    })
    renderSettings()
  }

  const offState = options.player.on('state', ({ playing }) => syncPlaying(playing))
  const offWaiting = options.player.on('error', onPlayerError)
  controls.addEventListener('click', onControlsClick)
  stage.addEventListener('click', onStageClick)
  stage.addEventListener('keydown', onStageKey)
  video.addEventListener('loadedmetadata', onVideoMetadata)
  video.addEventListener('loadstart', startNoFrameTimer)
  video.addEventListener('loadeddata', onVideoData)
  video.addEventListener('resize', onVideoResize)
  video.addEventListener('waiting', onVideoWaiting)
  video.addEventListener('playing', onVideoReady)
  video.addEventListener('canplay', onVideoReady)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onVideoResize)
    resizeObserver.observe(stage)
    video.addEventListener('loadedmetadata', () => resizeObserver?.observe(video), { once: true })
  }

  syncPlaying(options.player.playing)
  applySettings(settings)
  renderMask()
  if (mediaKind !== 'video') setFrame(mediaKind)
  if (options.controls === false) controls.remove()

  return {
    video,
    sync(next) {
      applySettings(next)
    },
    applyMask(rect) {
      maskRect = rect ? normalizeMaskRect(rect) : null
      renderMask()
    },
    destroy() {
      offState()
      offWaiting()
      resizeObserver?.disconnect()
      resizeObserver = null
      controls.removeEventListener('click', onControlsClick)
      stage.removeEventListener('click', onStageClick)
      stage.removeEventListener('keydown', onStageKey)
      video.removeEventListener('loadedmetadata', onVideoMetadata)
      video.removeEventListener('loadstart', startNoFrameTimer)
      video.removeEventListener('loadeddata', onVideoData)
      video.removeEventListener('resize', onVideoResize)
      video.removeEventListener('waiting', onVideoWaiting)
      video.removeEventListener('playing', onVideoReady)
      video.removeEventListener('canplay', onVideoReady)
      clearNoFrameTimer()
      root.remove()
      // SegmentPlayer 由屏持有：切屏由屏决定 destroy，组件不越权拆媒体实例。
    },
  }
}
