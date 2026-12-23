/**
 * U10 · 句单编辑屏的渲染层（(state) → html 纯函数，零副作用）。
 * 类名与结构照抄 design/dictation/sentences-edit.html（事实源：课程信息条 +
 * 时间轴概览 + 句列表；选中行 .erow.on 展开 .erow-edit；.fixed-mark 两种角标）。
 * 顶部顶栏件（leadHtml/barHtml，写入壳 app-bar 槽位）与拆分面板 .split-panel 为实现补充（缘由见 css「实现补充」注释）。
 */
import type { WinPreset, WinRect } from './sentences-edit.fwin'
import type { Course } from '../storage/repo'

export type SegmentRow = Course['segments'][number]
export type MediaRow = Course['media']
export type SetRow = NonNullable<Course['set']>

/** 起止时间草稿（±100ms 步进与数值输入共用，双向同步） */
export interface TimeDraft {
  startMs: number
  endMs: number
}

export interface EditState {
  course: Course | null
  /** 当前选中（展开编辑区）的句 id；null = 全部收起 */
  selectedId: string | null
  /** 选中行文本草稿（input 事件写入，显式保存才落库；任何即时动作前由编排层先落库，见 state.pendingTextWrite） */
  textDraft: string
  /** 选中行时间草稿（步进/输入即时写入并渲染试听标签）；null = 尚未展开 */
  timeDraft: TimeDraft | null
  /** 展开面板那一刻的落库边界（时间即时落库，取消时把边界写回这份值；收起时清空） */
  originDraft: TimeDraft | null
  /** 展开面板那一刻的落库文本（文本可能被时间调整等即时动作顺带落库，取消时写回这份值；收起时清空） */
  originText: string | null
  /** 拆分面板打开的句 id + 选定词界（在第 wordIndex 个词前拆） */
  splitId: string | null
  splitWordIndex: number
  /** 正在试听的句 id（按钮切「停止」态） */
  playingId: string | null
  /** 视频预览浮窗展开与否（本次会话内记忆，路由重入不丢；收起时 video 节点挂回 .sr 隐藏位，播放不中断） */
  videoOpen: boolean
  /** 「循环本段」开关（试听增强：开 = SegmentPlayer ∞ 次循环 + 句尾气口，stop 可打断） */
  loopOn: boolean
  /** 「带前后衔接试听」开关（试听增强：开 = 播放区间前后各展 ~1s，听句子起止切得是否自然） */
  ctxOn: boolean
  error: string | null
  notice: string | null
}

const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)

/** 行内时间 0:12（设计稿 .erow-main .time 口径） */
export const fmtRow = (ms: number): string => {
  const t = Math.round(ms / 1000)
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

/** 精确时间 0:43.0（设计稿试听按钮/时间输入口径） */
export const fmtPrecise = (ms: number): string => {
  const t = ms / 1000
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
}

/** 信息条 06:12（两位分钟） */
export const fmtDur = (ms: number): string => {
  const t = Math.round(ms / 1000)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

export const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean)

export const displayTitle = (m: MediaRow): string => m.fileName.replace(/\.[^.]+$/, '') || m.fileName

// ---------- 时间轴概览（句块分布；过窄句块按设计稿合并成「n–m」区间块） ----------

export interface TlBlock {
  left: number
  width: number
  label: string
  /** 块内任一句已人工修正（textSource=user / boundaryAdjusted）→ 蜜色块 */
  fixed: boolean
  on: boolean
  /** 点击定位到该块第一句的 index */
  firstIndex: number
}

const NARROW_PCT = 3 // 宽度 <3% 的句块合并显示（设计稿「20–28」区块的做法）

export function timelineBlocks(segs: readonly SegmentRow[], totalMs: number, selectedId: string | null): TlBlock[] {
  if (segs.length === 0) return []
  const total = totalMs > 0 ? totalMs : Math.max(...segs.map((s) => s.endMs), 1)
  const raw = segs.map((s) => ({
    seg: s,
    left: (s.startMs / total) * 100,
    width: Math.max(((s.endMs - s.startMs) / total) * 100, 0.4),
    fixed: s.textSource === 'user' || s.boundaryAdjusted,
    on: s.id === selectedId,
  }))
  const blocks: TlBlock[] = []
  let run: typeof raw = []
  const flush = (): void => {
    if (run.length === 0) return
    const first = run[0]!
    const last = run[run.length - 1]!
    blocks.push({
      left: first.left,
      width: last.left + last.width - first.left,
      label: run.length === 1 ? String(first.seg.index + 1) : `${first.seg.index + 1}–${last.seg.index + 1}`,
      fixed: run.some((x) => x.fixed),
      on: run.some((x) => x.on),
      firstIndex: first.seg.index,
    })
    run = []
  }
  for (const item of raw) {
    if (item.width < NARROW_PCT) {
      run.push(item)
      continue
    }
    flush()
    blocks.push({
      left: item.left, width: item.width, label: String(item.seg.index + 1),
      fixed: item.fixed, on: item.on, firstIndex: item.seg.index,
    })
  }
  flush()
  return blocks
}

// ---------- 模板 ----------

/** 视频预览开关（顶栏；展开/收起文案与 aria-pressed 随状态切，触控目标走 .btn ≥44px） */
export function videoToggleHtml(state: EditState): string {
  return `<a class="btn btn-ghost" data-act="video" role="button" aria-pressed="${state.videoOpen}" aria-label="${state.videoOpen ? '收起视频预览' : '显示视频预览'}"><svg><use href="/icons.svg#i-film"/></svg>${state.videoOpen ? '收起视频' : '显示视频'}</a>`
}

/** 三档快捷尺寸（标题栏按钮；label + 基准尺寸进 aria-label） */
const FWIN_SIZES: ReadonlyArray<readonly [WinPreset, string, string]> = [
  ['sm', '小', '320×180'],
  ['md', '中', '480×270'],
  ['lg', '大', '720×405'],
]

/**
 * 视频预览浮窗（用户拍板改造：固定「视频坞」→ 可拖动 / 可缩放浮窗，位置尺寸会话内记忆）。
 * 结构：标题栏（data-ref=fwin-drag 拖把手 + 三档按钮 + 收起）+ 视频区（data-ref=video-box，
 * Audition 挂 video 节点的可见容器）+ 右下角缩放手柄（data-ref=fwin-resize）。
 * 位置尺寸以内联 style 落盘（编排层在入口算好 rect），render() 只重写 .edit，不触碰本节点。
 */
export function fwinHtml(open: boolean, win: { rect: WinRect; preset: WinPreset | null }): string {
  const { x, y, w, h } = win.rect
  const sizes = FWIN_SIZES.map(
    ([k, label, dim]) =>
      `<button type="button" class="fwin-size${win.preset === k ? ' on' : ''}" data-act="fwin-size" data-size="${k}" aria-label="${label}窗 ${dim}" title="${label}窗 ${dim}">${label}</button>`,
  ).join('')
  return `
    <section class="video-fwin" data-ref="video-dock" role="region" aria-label="视频预览浮窗"${open ? '' : ' hidden'} style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">
      <div class="fwin-cap" data-ref="fwin-drag" title="按住此处拖动浮窗">
        <svg aria-hidden="true"><use href="/icons.svg#i-film"/></svg>
        <span class="fwin-title">视频预览</span>
        <span class="fwin-sizes">${sizes}</span>
        <button type="button" class="fwin-close" data-act="video" aria-label="收起视频预览（播放不中断）" title="收起（顶栏「显示视频」可再展开）">收起</button>
      </div>
      <div class="video-box" data-ref="video-box"></div>
      <span class="fwin-resize" data-ref="fwin-resize" title="拖拽调整大小" aria-hidden="true"></span>
    </section>`
}

/** 返回键（收尾批次 A · 单 app-bar 统一）：写入壳 app-bar 的 lead 槽（brand 之前） */
export function leadHtml(): string {
  return `<a class="icon-btn" href="#/home" aria-label="返回素材库"><svg><use href="/icons.svg#i-back"/></svg></a>`
}

/** 顶栏内容（写入壳 app-bar 的 #bar-slot；原 .edit-bar 整条收编）：面包屑 + 视频开关 + 导出 */
export function barHtml(state: EditState): string {
  const m = state.course?.media
  const crumb = m ? `句单编辑 · ${esc(displayTitle(m))}` : '句单编辑'
  return `
    <div class="bar-crumb"><span>课的准备</span><span class="sep">/</span><b>${crumb}</b></div>
    <span class="bar-grow"></span>
    <div class="bar-actions">
      ${videoToggleHtml(state)}
      <a class="btn btn-ghost" data-act="export" role="button"><svg><use href="/icons.svg#i-download"/></svg>导出 .sentences.json</a>
    </div>`
}

function infoBandHtml(state: EditState): string {
  const { media, set, segments } = state.course!
  const fixed = segments.filter((s) => s.textSource === 'user').length
  const boundary = segments.filter((s) => s.boundaryAdjusted).length
  return `
    <div class="info-band">
      <span class="chip"><svg><use href="/icons.svg#i-film"/></svg>${esc(media.fileName)}${media.durationMs > 0 ? ` · ${fmtDur(media.durationMs)}` : ''}</span>
      ${set
        ? `<span class="chip chip-accent">句单 v${set.version} · ${segments.length} 句</span>
           <span class="chip">来源：${esc(set.generator.engine)} · ${esc(set.generator.model)} 模型</span>
           ${set.confirmed ? '<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>已核对</span>' : '<span class="chip chip-accent">待核对</span>'}`
        : '<span class="chip chip-accent">句单尚未生成</span>'}
      <span class="chip chip-honey">已修正 ${fixed}</span>
      <span class="chip chip-accent">边界已调 ${boundary}</span>
      <span class="grow"></span>
      <span class="chip"><svg><use href="/icons.svg#i-clock"/></svg>改动即存本地 · 重导入不覆盖已修正句</span>
      ${state.error ? `<span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>${esc(state.error)}</span>` : ''}
      ${state.notice ? `<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>${esc(state.notice)}</span>` : ''}
    </div>`
}

function timelineHtml(state: EditState): string {
  const { media, segments } = state.course!
  const blocks = timelineBlocks(segments, media.durationMs, state.selectedId)
  const track = blocks
    .map((b, bi) => {
      const cls = [bi % 2 === 0 ? 'odd' : '', b.fixed ? 'fixed' : '', b.on ? 'on' : ''].filter(Boolean).join(' ')
      return `<a${cls ? ` class="${cls}"` : ''} data-act="tl" data-idx="${b.firstIndex}" role="button" tabindex="0" aria-label="定位第 ${b.firstIndex + 1} 句" style="left:${b.left.toFixed(2)}%;width:${Math.min(b.width, 100 - b.left).toFixed(2)}%"><span class="no">${esc(b.label)}</span></a>`
    })
    .join('')
  return `
    <div class="card tl-overview">
      <div class="tl-head"><span>句块分布 · 点击句块定位到下方列表</span><span>${media.durationMs > 0 ? `全课 ${fmtDur(media.durationMs)}` : `共 ${segments.length} 句`}</span></div>
      <div class="tl-track">${track}</div>
    </div>`
}

function marksHtml(seg: SegmentRow): string {
  // 同语法句段徽标（CLI v2.1 组标记；同组段相邻各带「第 n/m 段」，复用 .fixed-mark 角标件）
  const part =
    seg.partCount !== undefined && seg.partCount > 1
      ? `<span class="fixed-mark part">第 ${seg.partIndex}/${seg.partCount} 段</span>`
      : ''
  return (
    (seg.textSource === 'user' ? '<span class="fixed-mark text">已修正</span>' : '') +
    (seg.boundaryAdjusted ? '<span class="fixed-mark boundary">边界已调</span>' : '') +
    part
  )
}

function splitAreaHtml(state: EditState, seg: SegmentRow): string {
  const words = wordsOf(seg.text)
  const splitMs = Math.round((seg.startMs + seg.endMs) / 2)
  const chips = words
    .map(
      (w, i) =>
        `<button type="button" class="split-word${state.splitWordIndex === i + 1 ? ' on' : ''}" data-act="split-word" data-word="${i + 1}" title="在第 ${i + 1} 个词前拆分">| ${esc(w)}</button>`,
    )
    .join('')
  const a = words.slice(0, state.splitWordIndex).join(' ')
  const b = words.slice(state.splitWordIndex).join(' ')
  return `
    <div class="row split-panel">
      <span class="lbl">拆分</span>
      <span class="split-preview">点词选拆分界（默认区间中点 ${fmtPrecise(splitMs)}）：</span>
      <div class="split-words">${chips}</div>
      <span class="split-preview">前半 <b>${esc(a)}</b> ${fmtRow(seg.startMs)} – ${fmtRow(splitMs)} · 后半 <b>${esc(b)}</b> ${fmtRow(splitMs)} – ${fmtRow(seg.endMs)}</span>
      <a class="btn btn-sm btn-primary" data-act="split-confirm" role="button"><svg><use href="/icons.svg#i-split"/></svg>确认拆分</a>
      <a class="btn btn-sm btn-ghost" data-act="split-cancel" role="button">取消</a>
    </div>`
}

function editAreaHtml(state: EditState, seg: SegmentRow): string {
  const d = state.timeDraft ?? { startMs: seg.startMs, endMs: seg.endMs }
  const playing = state.playingId === seg.id
  const stopIcon = playing ? 'i-pause' : 'i-play'
  const stepper = (field: 'start' | 'end', value: number, label: string): string => `
    <div class="stepper">
      <a data-act="step" data-field="${field}" data-dir="-1" role="button" aria-label="${label}减 100ms">−100ms</a>
      <input class="time-input" type="text" value="${value}" data-field="${field}" aria-label="${label}时间（毫秒，可直接输入）">
      <a data-act="step" data-field="${field}" data-dir="1" role="button" aria-label="${label}加 100ms">＋100ms</a>
    </div>`
  return `
    <div class="erow-edit">
      <div class="row">
        <span class="lbl">文本</span>
        <input type="text" value="${esc(state.textDraft)}" data-ref="text-in" aria-label="编辑句子文本">
        <a class="btn btn-sm btn-primary" data-act="save-text" role="button">保存</a>
        <a class="btn btn-sm btn-ghost" data-act="cancel-text" role="button">取消</a>
        <span class="chip chip-honey">保存后标「已修正」（textSource=user）· 历史不回溯重判</span>
      </div>
      <div class="row">
        <span class="lbl">起</span>
        ${stepper('start', d.startMs, '起始')}
        <span class="lbl">止</span>
        ${stepper('end', d.endMs, '结束')}
        <a class="btn btn-sm btn-soft" data-act="${playing ? 'stop' : 'audition'}" role="button"><svg><use href="/icons.svg#${stopIcon}"/></svg>${playing ? '停止试听' : `试听 ${fmtPrecise(d.startMs)} – ${fmtPrecise(d.endMs)}`}</a>
        <label class="loop-toggle"><input type="checkbox" data-ref="loop-toggle"${state.loopOn ? ' checked' : ''} aria-label="循环本段">循环本段</label>
        <label class="loop-toggle"><input type="checkbox" data-ref="ctx-toggle"${state.ctxOn ? ' checked' : ''} aria-label="带前后衔接试听">带前后衔接试听</label>
        <span class="chip">调整后标「边界已调」（boundaryAdjusted）· 重导入不覆盖</span>
      </div>
      ${state.splitId === seg.id ? splitAreaHtml(state, seg) : ''}
    </div>`
}

function rowHtml(state: EditState, seg: SegmentRow): string {
  const on = state.selectedId === seg.id
  const first = seg.index === 0
  const playing = state.playingId === seg.id
  return `
    <div class="erow${on ? ' on' : ''}" data-row="${seg.index}" data-seg="${esc(seg.id)}">
      <div class="erow-main">
        <span class="no">${String(seg.index + 1).padStart(2, '0')}</span>
        <span class="time">${fmtRow(seg.startMs)} – ${fmtRow(seg.endMs)}</span>
        <span class="tx">${esc(seg.text)}${marksHtml(seg)}</span>
        <div class="acts">
          <button type="button" class="icon-btn" data-act="${playing ? 'stop' : 'play'}" data-id="${esc(seg.id)}" aria-label="${playing ? '停止试听' : '试听该句'}"><svg><use href="/icons.svg#${playing ? 'i-pause' : 'i-play'}"/></svg></button>
          <button type="button" class="icon-btn" data-act="split" data-id="${esc(seg.id)}" aria-label="拆分此句"><svg><use href="/icons.svg#i-split"/></svg></button>
          ${first
            ? '<span class="icon-btn" style="opacity:.35" title="第一句没有上一句可合并"><svg><use href="/icons.svg#i-merge"/></svg></span>'
            : `<button type="button" class="icon-btn" data-act="merge" data-id="${esc(seg.id)}" aria-label="合并到上一句" title="合并到上一句"><svg><use href="/icons.svg#i-merge"/></svg></button>`}
          <a class="icon-btn" data-act="edit" data-id="${esc(seg.id)}" role="button" aria-label="${on ? '收起编辑' : '编辑此句'}"><svg><use href="/icons.svg#${on ? 'i-x' : 'i-pencil'}"/></svg></a>
        </div>
      </div>
      ${on ? editAreaHtml(state, seg) : ''}
    </div>`
}

function listHtml(state: EditState): string {
  const segs = state.course?.segments ?? []
  return `
    <div class="col list-card card">
      <div class="list-head">
        <b>句单 · ${segs.length} 句</b>
        <span class="stat">点行编辑 · ±100ms 步进或直接输入 · ✂ 拆 / ⇥ 并 · ▶ 试听该句范围</span>
        <span class="grow"></span>
      </div>
      <div class="list-body">
        ${segs.map((s) => rowHtml(state, s)).join('')}
        <div class="more-row"><svg style="width:14px;height:14px;flex:none"><use href="/icons.svg#i-list"/></svg>全部 ${segs.length} 句 · 点击时间轴句块定位 · 拆句/并句后序号自动重排</div>
      </div>
    </div>`
}

/** 底部确认出口（主流程必经，§6 U10） */
function confirmBarHtml(state: EditState): string {
  const set = state.course?.set
  return `
    <div class="thumb-bar">
      <div class="confirm-note">
        ${set?.confirmed
          ? '<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>句单已核对</span>'
          : '<span class="chip chip-accent">待核对 · 建议逐句检查文本与边界</span>'}
        <span>改动即存 IndexedDB；确认后进入听写（确认前 home 卡片带「待核对」徽章）。</span>
      </div>
      <span class="bar-grow" style="flex:1"></span>
      <a class="btn btn-primary btn-lg" data-act="confirm" role="button"><svg><use href="/icons.svg#i-check"/></svg>确认句单 · 开始听写</a>
    </div>`
}

/** 课程未建好（解析中草稿误入）：占位态 */
export function emptyHtml(): string {
  return `
    <div class="edit-empty card">
      <svg><use href="/icons.svg#i-clock"/></svg>
      <h2>句单还没生成</h2>
      <p>这段素材还在解析中（或解析被取消）。等解析完成、或回素材库重新发起解析后，再来核对句单。</p>
      <a class="btn btn-ghost" href="#/home"><svg><use href="/icons.svg#i-back"/></svg>回素材库</a>
    </div>`
}

/** .edit 网格内容（信息条 + 时间轴 + 句列表 + 确认栏） */
export function screenHtml(state: EditState): string {
  if (!state.course?.set) return emptyHtml()
  return infoBandHtml(state) + timelineHtml(state) + listHtml(state) + confirmBarHtml(state)
}
