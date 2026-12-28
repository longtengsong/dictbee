export const MEDIA_PROBE_TIMEOUT_MS = 4000

export interface MediaProbeResult {
  /** 首帧已解码：容器和编解码器都能真的放出来。 */
  playable: boolean
  /** 元数据里的画面轨信息；error / 未到元数据时为 false。 */
  hasVideo: boolean
  durationMs: number
  /** 失败原因；playable=true 时为 null。 */
  reason: 'error' | 'timeout' | null
}

/**
 * 用离屏 video 探测浏览器能否解码媒体、有无画面。
 * 不用 loadedmetadata 当 playable：容器可解、编解码器不支持的文件仍可能没有首帧。
 */
export function probeMedia(url: string, timeoutMs = MEDIA_PROBE_TIMEOUT_MS): Promise<MediaProbeResult> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true

    let durationMs = 0
    let hasVideo = false
    let settled = false
    let timerId = 0

    const onMetadata = (): void => {
      durationMs = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0
      hasVideo = video.videoWidth > 0
    }

    const onData = (): void => {
      finish({ playable: true, hasVideo, durationMs, reason: null })
    }

    const onError = (): void => {
      finish({ playable: false, hasVideo: false, durationMs: 0, reason: 'error' })
    }

    const onTimeout = (): void => {
      finish({ playable: false, hasVideo, durationMs, reason: 'timeout' })
    }

    function cleanup(): void {
      video.removeEventListener('loadedmetadata', onMetadata)
      video.removeEventListener('loadeddata', onData)
      video.removeEventListener('error', onError)
      if (timerId) window.clearTimeout(timerId)
      timerId = 0
    }

    function finish(result: MediaProbeResult): void {
      if (settled) return
      settled = true
      cleanup()
      video.removeAttribute('src')
      video.load()
      resolve(result)
    }

    video.addEventListener('loadedmetadata', onMetadata)
    video.addEventListener('loadeddata', onData)
    video.addEventListener('error', onError)
    timerId = window.setTimeout(onTimeout, timeoutMs)
    video.src = url
    video.load()
  })
}
