/**
 * SegmentPlayer —— 区间播放控制器（docs/design/mvp.md §6 U7，命令式）。
 *
 * 职责：给定媒体源（URL 或 Blob）与 [startMs, endMs) 区间，提供播放/暂停/重播、
 * 句内循环 N 次（含句尾气口 gapMs）、变速 0.5–2.0（preservesPitch 不变调）、
 * 位置 tick 与 loopend/allloops/ended 事件。§2.2 依赖方向：只依赖 DOM，
 * 不 import storage/screens（mediaId → Blob 的解析由调用屏完成，本层只认媒体源）。
 *
 * 精度口径：timeupdate 粒度粗（~250ms），以 requestAnimationFrame 逐帧校准出界；
 * timeupdate/ended 作为兜底事件源（后台标签 rAF 冻结时仍能推进循环）。
 * `<video>` DOM 节点只建一次、换源只改 src 不重挂（横竖屏/键盘弹起播放不中断）。
 */

export const MIN_RANGE_MS = 50
const RATE_MIN = 0.5
const RATE_MAX = 2

/** 变速合法域 0.5–2.0；NaN/非法值回退 1 */
export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1
  return Math.min(RATE_MAX, Math.max(RATE_MIN, rate))
}

/** m:ss 时钟文案（设计稿 chip 口径：0:44 / 06:12） */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 区间规整：非负、start<end、限媒体时长内、最短 MIN_RANGE_MS */
export function normalizeRange(startMs: number, endMs: number, durMs = 0): { startMs: number; endMs: number } {
  let s = Math.max(0, Math.round(startMs))
  let e = Math.round(endMs)
  if (durMs > 0) e = Math.min(e, Math.ceil(durMs))
  if (e <= s || e - s < MIN_RANGE_MS) e = s + MIN_RANGE_MS
  return { startMs: s, endMs: e }
}

/** 播放器阶段：idle=停/未起播，gap=句尾气口计时中，playing=播放中 */
export type PlayerPhase = 'idle' | 'gap' | 'playing'

/** play() 因源类问题（解码/不支持/中断）被拒时，对用户展示的统一文案。 */
export const UNSUPPORTED_SOURCE_ERROR_MESSAGE = '素材无法播放，请重新导入。'

/**
 * 外部 pause 事件是否要同步成「已暂停」态：
 * 只有「本想播、非循环推进中、非气口、媒体确实停了」才是真暂停；
 * advance()/finish() 内部主动 pause 时 advancing=true 或 phase 已离开 playing，
 * 气口期 pause 事件晚到时 phase='gap' —— 都不算用户暂停（否则气口被误判成手动暂停）。
 */
export function shouldPauseSync(st: { wantPlay: boolean; advancing: boolean; phase: PlayerPhase; paused: boolean }): boolean {
  return st.paused && st.wantPlay && !st.advancing && st.phase !== 'gap'
}

/** 播放头是否落在区间外（越界/已到句尾 → 需要回句头；1ms 容差吃浮点毛刺） */
export function needsSeek(posMs: number, startMs: number, endMs: number): boolean {
  return posMs < startMs - 1 || posMs >= endMs - 1
}

export interface LoopPlan {
  /** 循环次数（含首轮）；Infinity = ∞，可被 stop() 打断 */
  times: number
  /** 句尾气口（§4.4：CLI 侧 endMs 已含 300ms pad，此处为循环间静默） */
  gapMs: number
}

export type SegmentPlayerEventMap = {
  tick: { posMs: number }
  loopend: { done: number; total: number }
  allloops: { done: number }
  ended: { reason: 'range' | 'allloops' | 'stop' }
  state: { playing: boolean }
  error: { message: string }
}

type AnyHandler = (payload: never) => void

export class SegmentPlayer {
  private video: HTMLVideoElement | null = null
  private host: HTMLElement | null = null
  private objUrl = ''
  private handlers = new Map<keyof SegmentPlayerEventMap, Set<AnyHandler>>()

  private startMs = 0
  private endMs = MIN_RANGE_MS
  private durMs = 0
  private rate = 1
  private loop: LoopPlan | null = null
  private done = 0
  private phase: PlayerPhase = 'idle'
  private wantPlay = false
  private advancing = false
  private gapTimer = 0
  private rafId = 0

  /** 挂载点：video 节点只建一次，重复 attach 换宿主时移动节点、播放状态保持 */
  attach(host: HTMLElement): HTMLVideoElement {
    if (!this.video) {
      const v = document.createElement('video')
      v.preload = 'auto'
      v.playsInline = true
      v.setAttribute('playsinline', '')
      this.bindVideo(v)
      this.video = v
    }
    if (this.host !== host) {
      host.appendChild(this.video)
      this.host = host
    }
    return this.video
  }

  /** 加载媒体源（Blob 由调用屏经 storage 取得）并设定播放区间 */
  load(src: string | Blob, startMs = 0, endMs = Number.POSITIVE_INFINITY): void {
    const v = this.video
    if (!v) return
    this.halt()
    if (this.objUrl) URL.revokeObjectURL(this.objUrl)
    this.objUrl = ''
    if (typeof src === 'string') v.src = src
    else {
      this.objUrl = URL.createObjectURL(src)
      v.src = this.objUrl
    }
    const r = normalizeRange(startMs, endMs)
    this.startMs = r.startMs
    this.endMs = endMs === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : r.endMs
    v.load()
  }

  on<E extends keyof SegmentPlayerEventMap>(evt: E, cb: (p: SegmentPlayerEventMap[E]) => void): () => void {
    let set = this.handlers.get(evt)
    if (!set) {
      set = new Set()
      this.handlers.set(evt, set)
    }
    set.add(cb as unknown as AnyHandler)
    return () => set.delete(cb as unknown as AnyHandler)
  }

  onEnded(cb: (p: SegmentPlayerEventMap['ended']) => void): () => void {
    return this.on('ended', cb)
  }

  play(): void {
    void this.resume()
  }

  pause(): void {
    this.wantPlay = false
    this.advancing = false
    this.clearGap()
    if (this.phase === 'playing') this.phase = 'idle'
    this.stopTicker()
    this.video?.pause()
    this.emit('state', { playing: false })
  }

  /** 重播本句：回到句头再听；循环计划与已完成轮次不变 */
  replay(): void {
    const v = this.video
    if (!v || !v.src) return
    this.clearGap()
    this.advancing = false
    this.phase = 'idle'
    this.wantPlay = true
    // 关键：seekTo 内同步赋 currentTime，beginPlay 内同步 v.play()；都不跨 await，保住用户手势
    void this.seekTo(this.startMs)
    void this.beginPlay()
  }

  /** 定位播放头（钳在区间内）；播放中调用不打断播放（U10 试听/回退 2s 复用） */
  seekToMs(ms: number): void {
    const hi = Number.isFinite(this.endMs) ? this.endMs - 1 : ms
    void this.seekTo(Math.min(Math.max(ms, this.startMs), hi))
  }

  stop(): void {
    const active = this.wantPlay || this.phase !== 'idle' || this.done > 0
    this.halt()
    if (active) this.emit('ended', { reason: 'stop' })
    void this.seekTo(this.startMs)
  }

  /** 变速 0.5–2.0，preservesPitch=true 不变调（iPad Safari A4 实测点） */
  setRate(rate: number): void {
    this.rate = clampRate(rate)
    this.applyRate()
  }

  /** 设定循环计划；传 null = 单次区间播放（playRange 语义） */
  setLoop(plan: LoopPlan | null): void {
    this.loop = plan ? { times: Math.max(1, plan.times), gapMs: Math.max(0, Math.round(plan.gapMs)) } : null
    this.done = 0
  }

  get positionMs(): number {
    const raw = (this.video?.currentTime ?? 0) * 1000
    if (raw < this.startMs) return this.startMs
    if (raw > this.endMs) return this.endMs
    return raw
  }

  get rangeMs(): { startMs: number; endMs: number } {
    return { startMs: this.startMs, endMs: this.endMs }
  }

  get mediaMs(): number {
    return this.durMs
  }

  get playing(): boolean {
    return this.phase === 'playing' && this.wantPlay
  }

  /** 当前是否有「想继续播」的意图；循环气口期也为 true，供弹窗关闭后接续循环。 */
  get wantsPlay(): boolean {
    return this.wantPlay
  }

  get loopLeft(): number {
    return this.loop ? Math.max(0, this.loop.times - this.done) : 0
  }

  destroy(): void {
    this.halt()
    this.handlers.clear()
    const v = this.video
    if (!v) return
    v.removeEventListener('loadedmetadata', this.onMeta)
    v.removeEventListener('timeupdate', this.onTime)
    v.removeEventListener('ended', this.onEnded_)
    v.removeEventListener('play', this.onPlayEvt)
    v.removeEventListener('pause', this.onPause)
    v.removeEventListener('error', this.onError)
    v.remove()
    this.video = null
    this.host = null
    if (this.objUrl) URL.revokeObjectURL(this.objUrl)
    this.objUrl = ''
  }

  // ---------- 内部 ----------

  private halt(): void {
    this.wantPlay = false
    this.advancing = false
    this.done = 0
    this.phase = 'idle'
    this.clearGap()
    this.stopTicker()
    this.video?.pause()
    this.emit('state', { playing: false })
  }

  private async resume(): Promise<void> {
    const v = this.video
    if (!v || !v.src) return
    this.wantPlay = true
    if (this.phase === 'gap') { this.clearGap(); return this.startIteration() }
    if (needsSeek(v.currentTime * 1000, this.startMs, this.endMs)) void this.seekTo(this.startMs)
    return this.beginPlay()
  }

  private async startIteration(): Promise<void> {
    const v = this.video
    if (!v) return
    this.advancing = false
    this.phase = 'idle'
    void this.seekTo(this.startMs)
    await this.beginPlay()
  }

  /** 起播：play() 成功才进 playing；失败按拒绝原因统一收口到 failPlay */
  private beginPlay(): Promise<void> {
    return this.playNow().then(() => {
      if (!this.wantPlay) return
      this.phase = 'playing'
      this.emit('state', { playing: true })
      this.startTicker()
      this.check()
    }).catch((err) => this.failPlay(err))
  }

  /** 同步调 v.play()（不跨 await，保住用户手势）；同步抛错也转 Promise reject */
  private playNow(): Promise<void> {
    const v = this.video
    if (!v) return Promise.reject(new Error('no video'))
    try { return v.play() } catch (err) { return Promise.reject(err) }
  }

  /** play() 被拒：按错误类型分流出人话文案，并回到空闲（不留 wantPlay=true 假播放态） */
  private failPlay(err: unknown): void {
    // Chrome 会在 pause() / 换 src 中断未完成的 play() 时拒绝 AbortError；
    // 这是播放编排的正常打断，不是素材不可播。wantPlay=false 表示确实由 pause/halt 打断，
    // 复位是幂等的；wantPlay=true 表示已有更新的播放意图，交给新的 play promise。
    if ((err as { name?: string } | null | undefined)?.name === 'AbortError') {
      if (!this.wantPlay) this.pause()
      return
    }
    // 不可解码素材常表现为 MediaError 先置位、play() 再以自动播放拒绝；
    // 此时 MediaError 是真实原因，不能被 NotAllowedError 的通用文案覆盖。
    if (this.video?.error) return this.finishFailedPlay(UNSUPPORTED_SOURCE_ERROR_MESSAGE)
    const name = (err as { name?: string } | null | undefined)?.name
    const message = name === 'NotAllowedError'
      ? '浏览器拦住了自动播放，请点「播放」开始。'
      : UNSUPPORTED_SOURCE_ERROR_MESSAGE
    this.finishFailedPlay(message)
  }

  private finishFailedPlay(message: string): void {
    this.wantPlay = false
    this.phase = 'idle'
    this.stopTicker()
    this.emit('error', { message })
    this.emit('state', { playing: false })
  }

  /** rAF 逐帧：发 tick + 出界校准（timeupdate 兜底同一入口） */
  private check(): void {
    if (this.phase !== 'playing' || !this.wantPlay || this.advancing) return
    if (this.positionMs >= this.endMs) this.advance()
  }

  /** 句尾出界：停帧 → loopend → 气口计时 → 下一轮 / allloops+ended */
  private advance(): void {
    if (this.advancing) return
    this.advancing = true
    this.video?.pause()
    this.stopTicker()
    this.phase = 'idle'
    this.done += 1
    const plan = this.loop
    if (plan) this.emit('loopend', { done: this.done, total: plan.times })
    if (!plan) {
      this.finish('range')
      return
    }
    if (this.done >= plan.times) {
      this.finish('allloops')
      return
    }
    this.phase = 'gap'
    this.gapTimer = window.setTimeout(() => {
      this.gapTimer = 0
      this.advancing = false
      if (this.phase === 'gap' && this.wantPlay) void this.startIteration()
      else if (this.phase === 'gap') this.phase = 'idle'
    }, plan.gapMs)
  }

  private finish(reason: 'range' | 'allloops'): void {
    this.advancing = false
    this.wantPlay = false
    this.phase = 'idle'
    if (reason === 'allloops') this.emit('allloops', { done: this.done })
    this.done = 0 // 计划已耗尽：重播 = 新一轮循环组，不再溢出 done ≥ times
    this.emit('ended', { reason })
    this.emit('state', { playing: false })
  }

  private seekTo(ms: number): Promise<void> {
    const v = this.video
    if (!v) return Promise.resolve()
    const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Number.POSITIVE_INFINITY
    const t = Math.min(Math.max(ms, 0) / 1000, max)
    if (Math.abs(v.currentTime - t) < 0.005) return Promise.resolve()
    return new Promise((res) => {
      const done = (): void => {
        v.removeEventListener('seeked', done)
        this.advancing = false
        res()
      }
      v.addEventListener('seeked', done)
      v.currentTime = t
    })
  }

  private startTicker(): void {
    if (this.rafId) return
    const step = (): void => {
      this.rafId = 0
      if (!this.wantPlay) return
      this.emit('tick', { posMs: this.positionMs })
      this.check()
      if (this.wantPlay && this.phase === 'playing') this.rafId = requestAnimationFrame(step)
    }
    this.rafId = requestAnimationFrame(step)
  }

  private stopTicker(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
  }

  private clearGap(): void {
    if (this.gapTimer) window.clearTimeout(this.gapTimer)
    this.gapTimer = 0
  }

  private applyRate(): void {
    const v = this.video
    if (!v) return
    v.playbackRate = this.rate
    v.preservesPitch = true
    const wv = v as HTMLVideoElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean }
    if ('webkitPreservesPitch' in wv) wv.webkitPreservesPitch = true
    if ('mozPreservesPitch' in wv) wv.mozPreservesPitch = true
  }

  private bindVideo(v: HTMLVideoElement): void {
    v.addEventListener('loadedmetadata', this.onMeta)
    v.addEventListener('timeupdate', this.onTime)
    v.addEventListener('ended', this.onEnded_)
    v.addEventListener('play', this.onPlayEvt)
    v.addEventListener('pause', this.onPause)
    v.addEventListener('error', this.onError)
  }

  private onMeta = (): void => {
    const v = this.video
    if (!v) return
    this.durMs = Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0
    this.applyRate()
    const r = normalizeRange(this.startMs, this.endMs === Number.POSITIVE_INFINITY ? this.durMs : this.endMs, this.durMs)
    this.startMs = r.startMs
    this.endMs = r.endMs
    void this.seekTo(this.startMs)
  }

  private onTime = (): void => this.check()
  private onEnded_ = (): void => {
    if (this.phase === 'playing') this.advance()
  }
  private onPlayEvt = (): void => this.applyRate()
  /** 外部 pause（系统/耳机/别的控件）→ 同步状态，别让 UI 停留在「播放中」 */
  private onPause = (): void => {
    const v = this.video
    if (!v) return
    if (v.ended) return // 自然播完 Chrome 会先发 pause 再发 ended：交给 ended 推进循环，不算手动暂停
    if (!shouldPauseSync({ wantPlay: this.wantPlay, advancing: this.advancing, phase: this.phase, paused: v.paused })) return
    this.wantPlay = false
    this.phase = 'idle'
    this.stopTicker()
    this.emit('state', { playing: false })
  }
  private onError = (): void => {
    const code = this.video?.error?.code ?? 0
    this.wantPlay = false
    this.phase = 'idle'
    this.stopTicker()
    this.emit('state', { playing: false })
    this.emit('error', { message: `媒体加载失败（MediaError code=${code}）` })
  }

  private emit<E extends keyof SegmentPlayerEventMap>(evt: E, payload: SegmentPlayerEventMap[E]): void {
    for (const cb of [...(this.handlers.get(evt) ?? [])]) (cb as unknown as (p: SegmentPlayerEventMap[E]) => void)(payload)
  }
}
