/**
 * U10 · 句单编辑页（#/sentences/:setId · 主流程必经节点）。
 * 样式源 design/dictation/sentences-edit.html（类名照抄，css 在 styles/screens/sentences-edit.css）。
 * 编排层：状态对象 + 显式 render（§1.1）；模板纯函数在 ./sentences-edit.view，
 * 试听封装在 ./sentences-edit.audition，浮窗几何在 ./sentences-edit.fwin，导出/确认出口在 ./sentences-edit.io。
 *
 * 数据只经 storage/repo 公开 API：getCourse / updateSegmentText / updateSegmentBoundary /
 * splitSegment / mergeSegments / exportSetJson / confirmSet —— 不触碰 IndexedDB 内部（§2.2）。
 *
 * 草稿安全统一语义（对抗审计 P1–P8，回归测试 ./sentences-edit.state.test）：
 * 文本 = 显式保存草稿，时间 = 即时落库；两者混用曾互相覆盖（改文本→调时间→文本丢）。
 * 修复口径「flush-first」：切行/时间调整/拆/并/导出/确认/路由离开这些即时动作动手前，
 * 先把未落库文本经 flushTextDraft() 写掉；落库失败则中止该即时动作，任何已输入内容不静默丢弃。
 * 显式「取消」仍= 放弃：把文本（含被顺带落库的）与边界一并写回展开前锚点（originText/originDraft）。
 */
import '../styles/screens/sentences-edit.css'
import { RepoError, getCourse, mergeSegments, splitSegment, updateSegmentBoundary, updateSegmentText } from '../storage/repo'
import type { Course } from '../storage/repo'
import { Audition } from './sentences-edit.audition'
import { activePresetOf, clampRect, defaultRect, presetRect, videoRect } from './sentences-edit.fwin'
import type { WinPreset, WinRect } from './sentences-edit.fwin'
import { confirmAndGo, exportAndDownload } from './sentences-edit.io'
import { barHtml, fwinHtml, leadHtml, screenHtml, wordsOf } from './sentences-edit.view'
import { setBarActHandler, setBarContent, setBarLead } from './app-bar'
import { auditionRangeOf, cancelRevert, cancelTextRevert, collapsedPanel, contextRangeOf, pendingTextWrite, saveNotice } from './sentences-edit.state'
import type { EditState, SegmentRow, TimeDraft } from './sentences-edit.view'

const STEP_MS = 100

let state: EditState = freshState()
let host: HTMLElement | null = null
/** 视频浮窗展开态的会话内记忆（「本次会话内记住展开/收起」）：路由重入 freshState 后由入口恢复 */
let sessionVideoOpen = false
/** 「带前后衔接试听」开关的会话内记忆（同 sessionVideoOpen 惯例）：路由重入 freshState 后由入口恢复 */
let sessionCtxOn = false
/** 视频浮窗位置/尺寸/档位的会话内记忆（需求：位置与大小状态保存在内存，路由重入恢复）。
 *  rect 始终是 clampRect 后的合法值（入口按当前视口再夹一次，浏览器窗口变过也不出屏）。 */
let sessionWin: { rect: WinRect; preset: WinPreset | null } | null = null
/** 已按视频固有尺寸设定过浮窗的素材 id（需求：仅首次加载 / 换视频时设定一次；
 *  同一素材此后每次试听都会重新触发 loadedmetadata（每次 play 换新 blob URL），
 *  命中此标记即跳过 —— 用户手动改过的大小 / 档位不会被覆盖；换素材才重新对齐） */
let fwinSizedFor: string | null = null
/** 离开页面时没能落库的文本草稿（唯一来源：草稿被清空 → 非空校验拒收 → 路由已切走）。
 *  挂起待回屏还原，见 flushOnLeave / sentencesEditScreen —— 未保存内容一律不静默丢弃。 */
let orphanDraft: { setId: string; segId: string; text: string } | null = null

function freshState(): EditState {
  return {
    course: null,
    selectedId: null,
    textDraft: '',
    timeDraft: null,
    originDraft: null,
    originText: null,
    splitId: null,
    splitWordIndex: 1,
    playingId: null,
    videoOpen: false,
    loopOn: false,
    ctxOn: false,
    error: null,
    notice: null,
  }
}

const byId = (id: string): SegmentRow | undefined => state.course?.segments.find((s) => s.id === id)
const selectedSeg = (): SegmentRow | undefined => (state.selectedId ? byId(state.selectedId) : undefined)
const draftOf = (seg: SegmentRow): TimeDraft => state.timeDraft ?? { startMs: seg.startMs, endMs: seg.endMs }

/**
 * reload 后只把时间草稿对回落库值（时间即写即落，落库值即草稿）。
 * 【用户实测 P1 根因】旧 syncDrafts() 在这里连文本草稿一起重置成落库值 —— 时间步进触发
 * reload → 未保存的文本草稿被盖掉再渲染回输入框。文本草稿绝不在此重置：它只属于
 * 「选中行被切换」（selectRow）或「面板收起」（collapsedPanel）两个显式时机。
 */
function syncTimeDraft(): void {
  const seg = selectedSeg()
  if (!seg) return
  state.timeDraft = { startMs: seg.startMs, endMs: seg.endMs }
}

/**
 * 文本草稿统一落库出口（flush-first 核心，对抗审计 P1–P6）：
 * 时间调整/拆/并/切行/导出/确认/路由离开全部是即时动作，动手前先经这里把未落库文本写掉。
 * 返回 false = 落库失败（草稿原样保留、人话错误上信息条），调用方必须中止即时动作，现场不丢。
 */
async function flushTextDraft(): Promise<boolean> {
  const seg = selectedSeg()
  const write = seg ? pendingTextWrite(seg, state.textDraft) : null
  if (!write) return true
  try {
    const saved = await updateSegmentText(write.id, write.text)
    const row = byId(write.id)
    if (row) {
      row.text = saved.text // 缓存就地同步：行文本/角标/「已修正」计数即时正确，dirty 判定归零
      row.textSource = saved.textSource
    }
    return true
  } catch (err) {
    showError(err)
    render() // 错误立刻上信息条（调用方此时中止即时动作、不再另行渲染）
    return false
  }
}

function showError(err: unknown): void {
  state.error = err instanceof RepoError ? err.errors.join('；') : err instanceof Error ? err.message : String(err)
}

// ---------- 渲染 ----------

/**
 * 用户实测 bug：时间调整（±100ms 步进/输入数值）走 updateSegmentBoundary → reload() → render()，
 * 重写 [data-ref="edit"] innerHTML 会连带重建滚动容器 .list-body 与行内输入框 ——
 * 容器 scrollTop 打回顶部、时间输入焦点丢到 body，连续调整多句无法进行。
 * 处理：替换前抓「滚动位置 + 正聚焦元素/光标」快照，替换后同步恢复（同一任务内完成，
 * 不产生中间绘制帧，无闪烁）；selectRow/openSplit 的 scrollIntoView 在恢复之后照常定位。
 * 试听不受影响：player 挂在 .edit 网格之外（见 ./sentences-edit.audition），重渲染不触碰。
 */

/** 正聚焦元素的恢复定位键（屏内每个可聚焦输入/按钮都可由 data 属性唯一定位） */
interface FocusSnap {
  /** 定位键：act = 按钮（拆分词界 chip 等，按 data-act + data-* 唯一定位）；其余为输入框，恢复后回写光标 */
  key: 'text' | 'time:start' | 'time:end' | 'act'
  caretStart?: number
  caretEnd?: number
  /** key = 'act' 时的 data-act 值与其后缀选择器 */
  act?: string
  attrs?: string
}

interface RenderSnapshot {
  viewTop: number
  listTop: number
  focus: FocusSnap | null
}

function focusSnapOf(el: Element | null): FocusSnap | null {
  if (!(el instanceof HTMLElement) || !el.isConnected) return null
  if (el instanceof HTMLInputElement) {
    if (el.dataset.ref === 'text-in') return { key: 'text' }
    if (el.classList.contains('time-input')) {
      return { key: el.dataset.field === 'end' ? 'time:end' : 'time:start' }
    }
    return null
  }
  const act = el.dataset.act
  if (!act) return null
  // 定位属性只取「按钮身份」相关的 data-*（id/field/dir/word/idx），拼成唯一选择器
  const parts = ['id', 'field', 'dir', 'word', 'idx']
    .filter((k) => el.dataset[k] !== undefined)
    .map((k) => `[data-${k}="${CSS.escape(el.dataset[k]!)}"]`)
    .join('')
  return { key: 'act', act, attrs: parts }
}

function caretOf(input: HTMLInputElement, snap: FocusSnap): FocusSnap {
  return {
    ...snap,
    caretStart: input.selectionStart ?? input.value.length,
    caretEnd: input.selectionEnd ?? input.value.length,
  }
}

function captureRenderSnapshot(): RenderSnapshot {
  const active = document.activeElement
  const snap = focusSnapOf(active)
  return {
    viewTop: host?.scrollTop ?? 0,
    listTop: host?.querySelector<HTMLElement>('.list-body')?.scrollTop ?? 0,
    focus: snap && active instanceof HTMLInputElement ? caretOf(active, snap) : snap,
  }
}

function restoreRenderSnapshot(before: RenderSnapshot): void {
  if (!host?.isConnected) return
  // 先外层（#view 壳）后列表：外层滚动决定列表几何，反序恢复会被高度钳制
  host.scrollTop = before.viewTop
  const listBody = host.querySelector<HTMLElement>('.list-body')
  if (listBody) listBody.scrollTop = before.listTop
  const f = before.focus
  if (!f) return
  const el =
    f.key === 'act' && f.act != null
      ? (() => {
          const matches = host.querySelectorAll<HTMLElement>(`[data-act="${CSS.escape(f.act!)}"]${f.attrs ?? ''}`)
          return matches.length === 1 ? matches[0] : null // 唯一命中才恢复，避免焦点落错行
        })()
      : host.querySelector<HTMLInputElement>(f.key === 'text' ? 'input[data-ref="text-in"]' : `.time-input[data-field="${f.key.slice(5)}"]`)
  if (!el) return
  el.focus({ preventScroll: true }) // 滚动位置已恢复，别让 focus 再把容器拉走
  if (el instanceof HTMLInputElement && f.caretStart !== undefined) {
    try {
      el.setSelectionRange(Math.min(f.caretStart, el.value.length), Math.min(f.caretEnd ?? f.caretStart, el.value.length))
    } catch {
      /* setSelectionRange 仅文本输入有效；失败不致命 */
    }
  }
}

function render(): void {
  if (!host || !host.isConnected) return
  const edit = host.querySelector<HTMLElement>('[data-ref="edit"]')
  if (!edit) return
  const before = captureRenderSnapshot()
  edit.innerHTML = screenHtml(state)
  restoreRenderSnapshot(before)
}

/** 渲染后把选中行滚进可视区（时间轴点击定位用；行内编辑触发的重渲染不打断输入） */
function scrollSelected(): void {
  if (!host || !state.selectedId) return
  const row = host.querySelector<HTMLElement>(`[data-seg="${CSS.escape(state.selectedId)}"]`)
  row?.scrollIntoView({ block: 'nearest' })
}

async function reload(): Promise<void> {
  if (!state.course) return
  const course: Course | null = await getCourse(state.course.media.id)
  if (!host?.isConnected || !course) return
  state.course = course
  if (state.selectedId && !byId(state.selectedId)) {
    // 并句删行等情形：选中目标已不存在 → 收起（文本草稿此前已在拆/并前的 flush 落库，无挂载点才清空）
    state.selectedId = null
    state.textDraft = ''
    state.timeDraft = null
    state.originDraft = null
    state.originText = null
    state.splitId = null
  }
  syncTimeDraft()
  render()
}

// ---------- 试听（U7 SegmentPlayer 封装，见 ./sentences-edit.audition） ----------

const audition = new Audition(
  () => host,
  // 视频浮窗展开 → video 节点挂进可见容器（画面可见）；收起 → 挂回屏 root 的 .sr 隐藏位
  () => {
    const win = host?.querySelector<HTMLElement>('[data-ref="video-dock"]')
    return win && !win.hidden ? win.querySelector<HTMLElement>('[data-ref="video-box"]') : null
  },
  () => {
    if (state.playingId !== null) {
      state.playingId = null
      render()
    }
  },
  (message) => {
    state.playingId = null
    state.error = `无法试听：${message}`
    render()
  },
)

/**
 * 媒体元数据到齐 → 首次加载 / 换视频时把浮窗尺寸对齐视频固有尺寸（等比适配视口，
 * 几何见 fwin.ts videoRect）。每次试听都会重新触发 loadedmetadata（play 换新 blob URL），
 * 以素材 id 记账跳过同素材的后续触发：用户手动改过大小 / 档位后不再覆盖（会话内记忆不变）。
 * 纯音频（videoWidth=0）不消费也不记账；浮窗未挂出（sessionWin 为空）只记账不动 DOM。
 */
audition.onMediaMeta((videoW, videoH) => {
  const mediaId = state.course?.media.id
  if (!mediaId || mediaId === fwinSizedFor) return
  if (!Number.isInteger(videoW) || videoW <= 0 || !Number.isInteger(videoH) || videoH <= 0) return
  fwinSizedFor = mediaId
  if (!sessionWin) return
  sessionWin.rect = videoRect(window.innerWidth, window.innerHeight, videoW, videoH)
  const win = winEl()
  if (win) applyWinRect(win, sessionWin.rect)
  markWinPreset()
})

function stopPlayback(): void {
  if (state.playingId !== null) {
    state.playingId = null
    render()
  }
  audition.stop()
}

/** playRange(startMs, endMs)：区间播放该句（循环计划由「循环本段」开关决定） */
function playRange(startMs: number, endMs: number, id: string): void {
  const course = state.course
  if (!course) return
  state.playingId = id
  render()
  audition.play(course.media.blob, startMs, endMs)
}

/**
 * 行内 ▶ 与面板试听共用的目标区间（两段决策拼起来）：
 * auditionRangeOf = 选中行按时间草稿（改完立刻听新边界）、其余行按落库值；
 * contextRangeOf = 「带前后衔接试听」开 → 前后各展 ~1s（钳 0 / 钳媒体总长）。关 → 原样。
 * 只展延播放区间：循环计划、浮窗视频同步走同一条 audition.play 通路，行为与普通试听一致。
 */
function auditionTarget(seg: SegmentRow): TimeDraft {
  return contextRangeOf(
    auditionRangeOf(seg, state.timeDraft, state.selectedId),
    state.course?.media.durationMs ?? 0,
    state.ctxOn,
  )
}

const playSegment = (id: string): void => {
  const seg = byId(id)
  if (!seg) return
  const r = auditionTarget(seg)
  playRange(r.startMs, r.endMs, id)
}

// ---------- 视频预览浮窗（可拖动 / 可缩放；展开、位置、尺寸、档位均本次会话内记忆） ----------

const winEl = (): HTMLElement | null => host?.querySelector<HTMLElement>('[data-ref="video-dock"]') ?? null

/** 把会话记忆的矩形落到浮窗内联样式（浮窗在 .edit 网格外，render 不触碰 → 播放/位置不被重渲染打断） */
function applyWinRect(win: HTMLElement, rect: WinRect): void {
  win.style.left = `${rect.x}px`
  win.style.top = `${rect.y}px`
  win.style.width = `${rect.w}px`
  win.style.height = `${rect.h}px`
}

/** 标题栏档位按钮选中态：尺寸精确命中档位才亮（自由缩放后三档都不亮，档位记忆同步清空） */
function markWinPreset(): void {
  const win = winEl()
  if (!win || !sessionWin) return
  const active = activePresetOf(sessionWin.rect)
  sessionWin.preset = active // 未命中任何档（自由尺寸）→ 清空，与按钮选中态同口径
  win.querySelectorAll<HTMLElement>('[data-act="fwin-size"]').forEach((b) => {
    b.classList.toggle('on', b.dataset.size === active)
  })
}

/** 把浮窗展开态落到 DOM 并同步 video 节点挂载点（浮窗 position:fixed，render 不触碰、播放不中断） */
function applyVideoDock(): void {
  const win = winEl()
  if (!win) return
  win.hidden = !state.videoOpen
  audition.refreshSurface()
}

/** 顶栏开关 / 浮窗「收起」共用：切状态 → 记会话 → 落浮窗 → 重渲染顶栏（文案/aria-pressed 随动）。
 *  收起只移动 video 节点到 .sr 隐藏位，播放不中断；焦点还给顶栏按钮。 */
function toggleVideo(): void {
  state.videoOpen = !state.videoOpen
  sessionVideoOpen = state.videoOpen
  applyVideoDock()
  setBarContent(barHtml(state)) // 顶栏件在壳 app-bar 槽位（单顶栏统一），重写文案/aria-pressed
  document.querySelector<HTMLElement>('#bar-slot [data-act="video"]')?.focus() // 焦点还给顶栏按钮（浮窗内也有同 act 按钮，不能经 host 查）
}

/** 换档：尺寸取档位基准（视口内 clamp），位置尽量保留；浮窗节点与档位标记即时更新 */
function applyFwinPreset(preset: WinPreset): void {
  if (!sessionWin) return
  const rect = presetRect(preset, window.innerWidth, window.innerHeight, sessionWin.rect)
  sessionWin.rect = rect
  sessionWin.preset = preset
  const win = winEl()
  if (win) applyWinRect(win, rect)
  markWinPreset()
}

/**
 * 浮窗拖动 / 缩放：pointerdown 起手（标题栏=移动、右下角手柄=缩放，触屏走同一 pointer 事件），
 * document 级 pointermove 跟随（拖出窗口外也跟手），pointerup/cancel 释放即停并摘掉监听 ——
 * 不残留任何全局监听或捕获态，「确认句单」等主操作不会被拖拽过程卡住。
 * 每步过 clampRect（位置不出视口、尺寸 240×135 ~ 视口-40），结果即时写会话记忆。
 */
function startFwinDrag(ev: PointerEvent, mode: 'move' | 'resize'): void {
  const win = winEl()
  const session = sessionWin
  if (!win || !session || (ev.pointerType === 'mouse' && ev.button !== 0)) return
  const start = session.rect
  const sx = ev.clientX
  const sy = ev.clientY
  const vw = window.innerWidth
  const vh = window.innerHeight
  const onMove = (e: PointerEvent): void => {
    const dx = e.clientX - sx
    const dy = e.clientY - sy
    const rect =
      mode === 'move'
        ? clampRect({ ...start, x: start.x + dx, y: start.y + dy }, vw, vh)
        : clampRect({ ...start, w: start.w + dx, h: start.h + dy }, vw, vh)
    session.rect = rect
    applyWinRect(win, rect)
  }
  const stop = (): void => {
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', stop)
    document.removeEventListener('pointercancel', stop)
    win.classList.remove('dragging')
    markWinPreset() // 缩放结束后档位命中可能变化，收一次标记
  }
  document.addEventListener('pointermove', onMove)
  document.addEventListener('pointerup', stop)
  document.addEventListener('pointercancel', stop)
  win.classList.add('dragging')
  ev.preventDefault() // 起手即阻 native 选择/图片拖拽；标题栏按钮不受影响（见 onPointerDown 放行）
}

/** 屏 root 的 onpointerdown（属性赋值，路由重入不叠加）：命中缩放手柄或标题栏才起手拖拽 */
function onPointerDown(ev: PointerEvent): void {
  const target = ev.target as HTMLElement | null
  const grip = target?.closest<HTMLElement>('[data-ref="fwin-drag"],[data-ref="fwin-resize"]')
  if (!grip) return
  if (grip.dataset.ref === 'fwin-resize') return startFwinDrag(ev, 'resize')
  // 标题栏内的档位/收起按钮（data-act）放行点击，不当作拖拽起手
  if (!target?.closest('[data-act]')) startFwinDrag(ev, 'move')
}

// ---------- 编辑动作 ----------

let selectSeq = 0

/**
 * 选中/收起一行（铅笔 = 再点收起；时间轴定位 = 强制选中）；换行时草稿重置为落库值。
 * 【对抗审计 P2 修复】切行前先把旧行未保存文本落库（切行曾直接 syncDrafts 覆盖草稿 → 静默丢）；
 * 落库失败则留在原行并报错，内容不丢。selectSeq 记账：等待落库期间用户又点了别的行时，
 * 过期的续篇直接放弃，不把选择抢回去。
 */
async function selectRow(id: string | null, force = false): Promise<void> {
  const seq = ++selectSeq
  if (!(await flushTextDraft())) return
  if (seq !== selectSeq) return
  stopPlayback()
  state.selectedId = force ? id : state.selectedId === id ? null : id
  state.splitId = null
  state.error = null
  state.notice = null
  const seg = selectedSeg()
  state.textDraft = seg?.text ?? ''
  state.timeDraft = seg ? { startMs: seg.startMs, endMs: seg.endMs } : null
  state.originDraft = seg ? { startMs: seg.startMs, endMs: seg.endMs } : null // 展开前落库值：取消回滚锚点
  state.originText = seg?.text ?? null // 展开前落库文本：取消回滚锚点（时间调整会顺带落库文本）
  render()
  scrollSelected()
}

/** 起止时间统一入口（±100ms 步进与数值输入都汇到这里）：非法值由 repo 校验并回显人话错误。
 *  写库串行记账（boundaryOp/opSeq）：保存/取消先等在途写结算再决策，过期结果不回写状态。
 *  【用户实测 P1 修复】时间调整是即时落库动作，动手前先把未保存文本落库（flush-first），
 *  否则随后的 reload 会把草稿盖回落库值 —— 文本和时间两个即时通道不再互相覆盖。 */
async function commitBoundary(patch: TimeDraft): Promise<void> {
  const seg = selectedSeg()
  if (!seg) return
  if (!(await flushTextDraft())) return // 草稿落库失败（如清空文本）：中止时间写，现场与错误信息都保留
  const seq = ++opSeq
  state.timeDraft = patch // 先乐观更新草稿（试听标签即时反映）
  try {
    await updateSegmentBoundary(seg.id, { startMs: patch.startMs, endMs: patch.endMs })
    if (seq !== opSeq) return // 已有更新的操作接管（如取消回滚）：过期结果不重渲染，防旧值盖掉回滚
    if (state.selectedId !== seg.id) return await reload() // 等待期间行已切：只刷新数据，不清新行的信息条
    state.error = null
    state.notice = null
    await reload()
  } catch (err) {
    if (seq !== opSeq) return
    if (state.selectedId !== seg.id) return // 行已切：被拒补丁不得污染新行的时间草稿（跨行竞态）
    showError(err)
    state.timeDraft = { startMs: seg.startMs, endMs: seg.endMs } // 被拒的补丁回滚为落库值（错误说明在信息条）
    render()
  }
}

let boundaryOp: Promise<void> | null = null
let opSeq = 0

function applyBoundary(patch: TimeDraft): Promise<void> {
  boundaryOp = commitBoundary(patch)
  return boundaryOp
}

function stepBoundary(field: 'start' | 'end', dir: number): void {
  const seg = selectedSeg()
  if (!seg) return
  const d = draftOf(seg)
  const delta = dir * STEP_MS
  const patch: TimeDraft =
    field === 'end'
      ? { startMs: d.startMs, endMs: d.endMs + delta }
      : { startMs: d.startMs + delta, endMs: d.endMs }
  void applyBoundary(patch)
}

function onTimeInput(input: HTMLInputElement): void {
  const field = input.dataset.field === 'end' ? 'end' : 'start'
  const raw = input.value.trim()
  const v = Number(raw)
  if (!Number.isInteger(v) || v < 0) {
    state.error = `${field === 'start' ? '起始' : '结束'}时间必须是 ≥0 的整数毫秒（收到「${raw}」）`
    render()
    return
  }
  const seg = selectedSeg()
  if (!seg) return
  const d = draftOf(seg)
  const patch: TimeDraft = field === 'end' ? { startMs: d.startMs, endMs: v } : { startMs: v, endMs: d.endMs }
  void applyBoundary(patch)
}

/** 收起编辑面板回行态（保存/取消共用出口；notice 写信息条，null = 清掉） */
function collapsePanel(notice: string | null): void {
  Object.assign(state, collapsedPanel())
  state.notice = notice
  state.error = null
  render()
}

/**
 * 保存（面板主出口）：文本改动落库标「已修正」（含已被时间调整顺带落库的文本，按展开前锚点如实报）；
 * 时间动过已在步进/输入时即时落库，这里只确认。无论改的是文本还是时间，成功后面板都必须收起回行态
 * （用户实测 bug：原先只报「文本未改动」、从不清 selectedId，面板收不回去）。
 * 以点击时的选中行为准（target）：等待在途写期间用户切了行，也不把新选中的行误存/误收。
 */
async function savePanel(): Promise<void> {
  stopPlayback()
  const target = selectedSeg()
  if (!target) return
  if (boundaryOp) await boundaryOp // 在途时间写库先结算（失焦触发的 change 可能晚于点击到齐）
  const seg = byId(target.id)
  if (!seg) return
  if (state.textDraft !== seg.text) {
    try {
      await updateSegmentText(seg.id, state.textDraft)
      await reload() // 先拉回新 course（行文本/「已修正」角标/信息条计数要即时正确）再收起
    } catch (err) {
      showError(err) // 写库失败：面板保持展开可继续改，错误在信息条
      return render()
    }
  }
  const notice = saveNotice(seg, state.textDraft, state.originText, state.originDraft, state.timeDraft)
  if (state.selectedId === seg.id) {
    collapsePanel(notice)
  } else {
    state.notice = notice // 等待期间已切行：新面板保持不动，改动结果只上信息条
    state.error = null
    render()
  }
}

/**
 * 取消（显式放弃草稿）：文本草稿丢弃；文本已被时间调整等即时动作顺带落库（≠展开前锚点）→ 写回锚点文本；
 * 时间动过 → 写回展开前落库边界。两种回滚写库失败也照常收起，错误留在信息条说明。
 */
async function cancelPanel(): Promise<void> {
  stopPlayback()
  const target = selectedSeg()
  if (!target) return
  if (boundaryOp) await boundaryOp
  const seg = byId(target.id)
  if (!seg) return collapsePanel(null)
  const stillSelected = state.selectedId === seg.id
  const revert = cancelRevert(state.originDraft, seg)
  const revertText = cancelTextRevert(state.originText, seg.text)
  if (stillSelected) collapsePanel(null)
  else {
    state.notice = null // 等待期间已切行：不动新面板，只做旧行的回滚写库
    render()
  }
  let wrote = false
  if (revertText !== null) {
    try {
      await updateSegmentText(seg.id, revertText)
      wrote = true
    } catch (err) {
      showError(err)
    }
  }
  if (revert) {
    try {
      await updateSegmentBoundary(seg.id, { startMs: revert.startMs, endMs: revert.endMs })
      wrote = true
    } catch (err) {
      showError(err)
    }
  }
  if (wrote) await reload() // 重拉回滚后的落库值再渲染（行态）
  else if (state.error !== null) render()
}

/** 打开拆分面板：先把选中行未保存文本落库（P3 修复：拆分词界/词块预览按落库文本算，草稿曾整个丢在旧文本上） */
async function openSplit(id: string): Promise<void> {
  if (!(await flushTextDraft())) return
  if (!byId(id)) return
  if (state.selectedId !== id) await selectRow(id, true)
  const seg = byId(id)
  if (!seg || state.selectedId !== id) return // 等待落库/选中期间用户已改选：不强开拆分面板
  state.splitId = id
  state.splitWordIndex = Math.max(1, Math.floor(wordsOf(seg.text).length / 2))
  state.error = null
  render()
  host?.querySelector('.split-panel')?.scrollIntoView({ block: 'nearest' })
}

async function doSplit(): Promise<void> {
  const seg = state.splitId ? byId(state.splitId) : undefined
  if (!seg) return
  if (!(await flushTextDraft())) return // 面板开着时文本输入框还在：拆前再落一次库，拆分永远按最新文本算
  const cur = byId(seg.id)
  if (!cur) return
  // 落库可能改变词数（开面板后又改了文本）：把词界夹回新文本合法区间，而不是拿旧索引硬拆
  const wordIndex = Math.min(Math.max(1, state.splitWordIndex), Math.max(1, wordsOf(cur.text).length - 1))
  const splitMs = Math.round((cur.startMs + cur.endMs) / 2) // 拆分点默认区间中点（§6 U10）
  try {
    const [first] = await splitSegment(cur.id, wordIndex, splitMs)
    state.error = null
    state.notice = `已拆为两句 · 拆分点 ${splitMs}ms（序号已重排）`
    state.splitId = null
    // 前半保留原 id：选中行的边界/文本已变，重置取消回滚锚点为拆分后的落库值
    if (state.selectedId === first.id) {
      state.originDraft = { startMs: first.startMs, endMs: first.endMs }
      state.originText = first.text
    }
    await reload()
  } catch (err) {
    showError(err)
    render()
  }
}

async function doMerge(id: string): Promise<void> {
  if (!(await flushTextDraft())) return // P6 修复：选中行（无论并入句还是被并句）未保存文本先落库再拼接
  const seg = byId(id)
  if (!seg) return
  const prev = state.course?.segments.find((s) => s.index === seg.index - 1)
  if (!prev) {
    state.notice = '第一句没有上一句可合并'
    render()
    return
  }
  try {
    const merged = await mergeSegments(prev.id, seg.id)
    state.selectedId = merged.id
    // 并句行是拼接后的新边界/新文本：重置取消回滚锚点
    state.originDraft = { startMs: merged.startMs, endMs: merged.endMs }
    state.originText = merged.text
    state.textDraft = merged.text
    state.error = null
    state.notice = '已并入上一句 · 文本已拼接（序号已重排）'
    await reload()
  } catch (err) {
    showError(err)
    render()
  }
}

// ---------- 导出 / 确认出口（见 ./sentences-edit.io） ----------

async function doExport(): Promise<void> {
  const course = state.course
  if (!course?.set) return
  if (!(await flushTextDraft())) return // P5 修复：导出内容必须带上未保存草稿；落库失败不导出，错误已上屏
  const base = course.media.fileName.replace(/\.[^.]+$/, '') || 'sentences'
  try {
    const json = await exportAndDownload(course.set.id, base)
    state.error = null
    state.notice = `已导出 ${base}.sentences.json（${json.sentences.length} 句 · v1 契约校验通过）`
  } catch (err) {
    showError(err)
  }
  render()
}

async function doConfirm(): Promise<void> {
  const setId = state.course?.set?.id
  if (!setId) return
  if (!(await flushTextDraft())) return // P8 修复：带草稿跳听写曾静默丢；落库失败不跳转，错误已上屏
  try {
    await confirmAndGo(setId)
  } catch (err) {
    showError(err)
    render()
  }
}

// ---------- 事件（onclick/onchange/oninput 属性赋值：路由重入不叠加监听器） ----------

function onClick(ev: MouseEvent): void {
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!t) return
  switch (t.dataset.act) {
    case 'export': return void doExport()
    case 'confirm': return void doConfirm()
    case 'tl':
      void selectRow(byIndexId(Number(t.dataset.idx)), true)
      return
    case 'edit':
      void selectRow(t.dataset.id ?? null)
      return
    case 'play': return playSegment(t.dataset.id ?? '')
    case 'stop': return stopPlayback()
    case 'video': return toggleVideo()
    case 'fwin-size':
      if (t.dataset.size === 'sm' || t.dataset.size === 'md' || t.dataset.size === 'lg') applyFwinPreset(t.dataset.size)
      return
    case 'split':
      void openSplit(t.dataset.id ?? '')
      return
    case 'split-word':
      state.splitWordIndex = Number(t.dataset.word)
      return render()
    case 'split-confirm': return void doSplit()
    case 'split-cancel':
      state.splitId = null
      return render()
    case 'merge': return void doMerge(t.dataset.id ?? '')
    case 'save-text': return void savePanel()
    case 'cancel-text': return void cancelPanel()
    case 'step': return stepBoundary(t.dataset.field === 'end' ? 'end' : 'start', Number(t.dataset.dir))
    case 'audition': {
      const seg = selectedSeg()
      if (seg) {
        const r = auditionTarget(seg)
        playRange(r.startMs, r.endMs, seg.id)
      }
      return
    }
  }
}

function byIndexId(index: number): string | null {
  return state.course?.segments.find((s) => s.index === index)?.id ?? null
}

function onChange(ev: Event): void {
  const t = ev.target as HTMLElement
  if (t.matches('input.time-input')) onTimeInput(t as HTMLInputElement)
  if (t.matches('input[data-ref="loop-toggle"]')) {
    state.loopOn = (t as HTMLInputElement).checked
    audition.setLoopOn(state.loopOn) // 正在播则即时改循环计划；不在播只记偏好（checkbox 自身已呈现，不重渲染保焦点）
  }
  if (t.matches('input[data-ref="ctx-toggle"]')) {
    state.ctxOn = (t as HTMLInputElement).checked
    sessionCtxOn = state.ctxOn // 会话内记忆（路由重入恢复）；正在播不打断，下次试听按新区间走（checkbox 自身已呈现，不重渲染保焦点）
  }
}

function onInput(ev: Event): void {
  const t = ev.target as HTMLInputElement
  if (t.dataset.ref === 'text-in') state.textDraft = t.value // 草稿即时记，不重渲染（保光标）
}

function onKeyDown(ev: KeyboardEvent): void {
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')
  if (!t || t.tagName === 'BUTTON' || t.tagName === 'INPUT' || t.tagName === 'A') return
  ev.preventDefault()
  t.click()
}

// ---------- 路由离开 / 页面隐藏的草稿兜底（对抗审计 P4） ----------

/**
 * hashchange 触发时先把脏草稿落库（fire-and-forget：IndexedDB 写不依赖 DOM，屏已被路由拆掉也写得进）。
 * 注册时机是本模块 import（main.ts 先 import 屏模块、后 startRouter），所以本处理器先于路由
 * apply 执行 —— 在 freshState() 重置屏状态之前还读得到脏草稿。写成功后把缓存行就地同步，
 * dirty 判定归零（后续离开不重复写）；写失败（唯一常见原因：草稿被清空、非空校验拒收）挂起
 * orphanDraft 待回屏还原，未保存内容不静默丢弃。
 */
function flushOnLeave(): void {
  const seg = selectedSeg()
  const write = seg ? pendingTextWrite(seg, state.textDraft) : null
  if (!write) return
  const setId = state.course?.media.id
  void updateSegmentText(write.id, write.text)
    .then(() => {
      const row = state.course?.segments.find((s) => s.id === write.id)
      if (row) {
        row.text = write.text
        row.textSource = 'user'
      }
    })
    .catch(() => {
      if (setId) orphanDraft = { setId, segId: write.id, text: write.text }
    })
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', flushOnLeave)
  window.addEventListener('pagehide', flushOnLeave) // 关页兜底：unload 前发起 IDB 写，尽力而为
}

// ---------- 入口 ----------

export function sentencesEditScreen(root: HTMLElement, params: { setId?: string } & Record<string, string>): void {
  stopPlayback()
  host = root
  state = freshState()
  state.videoOpen = sessionVideoOpen // 展开状态本次会话内记忆（收起时 video 节点归 .sr，逻辑不变）
  state.ctxOn = sessionCtxOn // 「带前后衔接试听」偏好本次会话内记忆（同 sessionVideoOpen 惯例）
  // 浮窗位置/尺寸/档位会话内记忆：入口按当前视口再夹一次（窗口尺寸变过也不出屏）；
  // 无记忆取默认右上落点（中档兜底，媒体元数据到齐后由 onMediaMeta 按 videoRect 对齐视频尺寸）
  sessionWin = sessionWin
    ? { ...sessionWin, rect: clampRect(sessionWin.rect, window.innerWidth, window.innerHeight) }
    : { preset: 'md', rect: defaultRect(window.innerWidth, window.innerHeight) }
  const mediaId = params.setId ?? ''
  // 顶栏件收编进壳 app-bar（收尾批次 A · 单顶栏统一）：返回键 + crumb/视频开关/导出
  setBarLead(leadHtml())
  setBarContent(barHtml(state)) // 无 course 的载入态：面包屑只有「句单编辑」
  // 顶栏在 #view 外（header.app-bar 是兄弟节点），data-act 点击冒泡不进 root.onclick：
  // 壳槽委托接通本屏 onClick（顶栏「显示视频」/「导出」）；路由离开经 resetBar 统一清理，重入覆盖注册不累积
  setBarActHandler(onClick)
  root.innerHTML = `
    <div class="edit-host">
      <div class="edit" data-ref="edit"></div>
    </div>
    ${fwinHtml(state.videoOpen, sessionWin)}`
  root.onclick = onClick
  root.onchange = onChange
  root.oninput = onInput
  root.onkeydown = onKeyDown
  root.onpointerdown = onPointerDown
  applyVideoDock() // 会话内已展开：入口即挂出可见容器（video 节点在首次试听时创建）
  markWinPreset() // 记忆 rect 与档位基准不一致（上次自由缩放过）时修正档位标记
  void getCourse(mediaId).then(async (course) => {
    if (!host?.isConnected) return
    state.course = course
    if (!course) {
      state.error = `找不到素材 ${mediaId}：回素材库重新进入。`
      return render()
    }
    // 顶栏入口时还没有 course（面包屑只有「句单编辑」）：拉到数据后补一次，标题/视频开关文案对齐
    setBarContent(barHtml(state))
    render()
    // 离开时没能落库的草稿（清空文本被拒存）：回到同一课程时还原到原句输入框，交用户保存或取消
    const orphan = orphanDraft && orphanDraft.setId === mediaId ? orphanDraft : null
    orphanDraft = null
    if (!orphan) return
    const row = course.segments.find((s) => s.id === orphan.segId)
    if (!row) return // 目标句已不存在（跨标签并/拆等）：内容无处挂载，只能放弃（flushOnLeave 处已尽力）
    await selectRow(row.id, true)
    if (state.selectedId !== row.id) return
    state.textDraft = orphan.text
    state.notice = '上次离开时有一份未保存文本（内容为空无法落库），已还原到本句输入框——请保存或取消'
    render()
  })
}
