/**
 * U10 试听封装：SegmentPlayer（U7）在本屏的单例生命周期。
 * attach 到屏 root（.edit 网格之外，行内重渲染不打断播放）；play = 区间播放
 * （循环计划由「循环本段」开关给出，关 = setLoop(null) 即 playRange 语义，§6 U7/U10）；
 * ended/error 回调交回编排层改状态。
 *
 * 视频停靠区：surface() 给出停靠容器时 video 节点挂进去（画面可见，attach 移动节点、
 * 播放状态保持）；没有可见容器时挂回屏 root 的 .sr 隐藏位 —— 两个挂载点都在 render()
 * 不触碰的区域，试听中切换不中断播放。
 * 另把 video 的 loadedmetadata（videoWidth×videoHeight）经 onMediaMeta 上抛，
 * 供编排层在首次加载 / 换视频时同步视频固有尺寸信息。
 */
import { SegmentPlayer } from '../media/player'
import { loopPlanOf } from './sentences-edit.state'

export class Audition {
  private playerValue: SegmentPlayer | null = null
  private loopOn = false
  /** 媒体元数据回调（loadedmetadata → videoWidth×videoHeight）：编排层据此把浮窗默认尺寸对齐视频 */
  private onMeta: ((videoW: number, videoH: number) => void) | null = null
  /** video 节点只建一次，loadedmetadata 监听也只绑一次（换源 v.load() 会重新触发同一监听） */
  private metaBound = false

  constructor(
    private readonly host: () => HTMLElement | null,
    private readonly surface: () => HTMLElement | null,
    private readonly onEnded: () => void,
    private readonly onError: (message: string) => void,
  ) {}

  /** 订阅媒体元数据（纯音频 videoWidth=0 原样上抛，由编排层决定是否消费）；传 null 取消 */
  onMediaMeta(cb: ((videoW: number, videoH: number) => void) | null): void {
    this.onMeta = cb
  }

  /** 供编排层把同一 SegmentPlayer 接进视频控制条（未初始化时为 null） */
  get player(): SegmentPlayer | null {
    return this.playerValue
  }

  /** 「循环本段」开关：记下计划供下次 play 使用；正在播则即时生效（下一轮按新计划走） */
  setLoopOn(on: boolean): void {
    this.loopOn = on
    if (this.player) this.player.setLoop(loopPlanOf(on))
  }

  /** 首次调用时建 player 并挂 video 节点（节点只建一次，复用不重挂） */
  private ensure(): SegmentPlayer | null {
    const root = this.host()
    if (!root || !root.isConnected) return null
    if (!this.playerValue) {
      this.playerValue = new SegmentPlayer()
      this.playerValue.onEnded(this.onEnded)
      this.playerValue.on('error', (e) => this.onError(e.message))
    }
    const box = this.surface()
    const inWin = Boolean(box && box.isConnected)
    const video = this.playerValue.attach(inWin ? box! : root)
    video.className = inWin ? '' : 'sr'
    if (!this.metaBound) {
      this.metaBound = true
      video.addEventListener('loadedmetadata', () => this.onMeta?.(video.videoWidth, video.videoHeight))
    }
    return this.playerValue
  }

  /** 展开/收起视频浮窗后同步挂载点（移动 video 节点，不改播放状态） */
  refreshSurface(): void {
    this.ensure()
  }

  play(blob: Blob, startMs: number, endMs: number): void {
    const p = this.ensure()
    if (!p) return
    p.load(blob, startMs, endMs)
    p.setLoop(loopPlanOf(this.loopOn))
    p.play()
  }

  stop(): void {
    this.playerValue?.stop() // → ended 事件（不在播则只归位播放头）
  }
}
