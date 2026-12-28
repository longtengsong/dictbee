import { fmtClock } from './player'

export interface MaskPlaybackAdapter {
  play(): void | Promise<void>
  pause(): void
  isPlaying(): boolean
}

export interface MaskPlaybackHandle {
  destroy(): void
}

/**
 * 遮挡弹窗底部的自由预览控件。
 * 播放行放在画面下方，避免遮挡区编辑手势与控件手势互相抢事件（L4）。
 */
export function mountMaskPlayback(
  host: HTMLElement,
  video: HTMLVideoElement,
  adapter: MaskPlaybackAdapter,
): MaskPlaybackHandle {
  const root = document.createElement('div')
  root.className = 'mask-playback'

  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'mp-btn'
  toggle.dataset.mp = 'toggle'
  toggle.setAttribute('aria-label', '播放')
  toggle.textContent = '▶ 播放'

  const seek = document.createElement('input')
  seek.type = 'range'
  seek.dataset.mp = 'seek'
  seek.min = '0'
  seek.max = '0'
  seek.step = '100'
  seek.setAttribute('aria-label', '播放进度')

  const time = document.createElement('span')
  time.className = 'mp-time tab-num'

  root.append(toggle, seek, time)
  host.appendChild(root)

  const refresh = (): void => {
    const playing = adapter.isPlaying()
    toggle.setAttribute('aria-label', playing ? '暂停' : '播放')
    toggle.textContent = playing ? '⏸ 暂停' : '▶ 播放'

    const positionMs = video.currentTime * 1000
    const durationMs = video.duration * 1000
    if (Number.isFinite(durationMs)) {
      seek.max = String(Math.round(durationMs))
      seek.disabled = false
      time.textContent = `${fmtClock(positionMs)} / ${fmtClock(durationMs)}`
    } else {
      seek.disabled = true
      time.textContent = fmtClock(positionMs)
    }
  }

  const onToggle = (): void => {
    if (adapter.isPlaying()) adapter.pause()
    else void Promise.resolve(adapter.play()).catch((error: unknown) => {
      console.error('遮挡弹窗播放失败', error)
    })
  }

  const onSeekInput = (): void => {
    video.currentTime = Number(seek.value) / 1000
  }

  toggle.addEventListener('click', onToggle)
  seek.addEventListener('input', onSeekInput)
  const eventNames = [
    'timeupdate',
    'seeked',
    'play',
    'pause',
    'loadedmetadata',
    'durationchange',
    'ended',
  ] as const
  eventNames.forEach((eventName) => video.addEventListener(eventName, refresh))

  refresh()

  return {
    destroy() {
      toggle.removeEventListener('click', onToggle)
      seek.removeEventListener('input', onSeekInput)
      eventNames.forEach((eventName) => video.removeEventListener(eventName, refresh))
      root.remove()
    },
  }
}
