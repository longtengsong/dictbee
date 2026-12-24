/**
 * U6 · Import 屏的渲染层（(state) → html 纯函数）。
 * 类名与两态结构照抄 design/dictation/import.html（事实源：parsing/done + .fallback 弱化条），
 * 设计稿切在 <html data-state>，实现收敛到 .parse-card 的 data-state；
 * idle/ready 两态为流程必需的扩展（css 在补充段，不改动照抄规则）。
 */
import type { State } from './import'
import { cliPort } from '../cli/client'

const PHASE_LABELS = ['读取视频元信息与音轨', '提取音频（16kHz mono）', 'faster-whisper 转写 + 断句', '生成句单（词级时间戳对齐）']

const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c)
export const fmtClock = (ms: number): string => {
  const t = Math.round(ms / 1000)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}
export const fmtSize = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`

/** 是否可设置遮挡区：音频无画面，不出入口（视频 / mime 未知均可） */
export function supportsMaskEdit(file: { type: string } | null): boolean {
  return !!file && !file.type.startsWith('audio/')
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0
  const a = [...xs].sort((x, y) => x - y)
  return a.length % 2 === 1 ? a[(a.length - 1) / 2] : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2)
}

export function stepsHtml(state: State): string {
  const setId = state.summary?.setId
  const to = (n: number, label: string): string =>
    setId
      ? `<a class="step" href="#/${n === 3 ? 'sentences' : 'dictation'}/${esc(setId)}"><i>${n}</i>${label}</a>`
      : `<div class="step"><i>${n}</i>${label}</div>`
  return `
    <div class="step ${state.file ? 'done' : ''}"><i>${state.file ? '✓' : '1'}</i>选视频文件</div>
    <span class="link"><svg><use href="/icons.svg#i-fwd"/></svg></span>
    <div class="step now"><i>2</i>自动解析（whisper 断句+文本直出）</div>
    <span class="link"><svg><use href="/icons.svg#i-fwd"/></svg></span>
    ${to(3, '句单确认')}
    <span class="link"><svg><use href="/icons.svg#i-fwd"/></svg></span>
    ${to(4, '听写')}`
}

/** 视频预览：真实 <video>（设计稿此区位是页面 mock 画面；轮询重渲染不打断播放） */
export function playerHtml(state: State, objectUrl: string): string {
  if (!state.file) {
    return `<div class="screen">
      <p>选择要解析的视频或音频文件</p>
      <p class="hint">mp4 / m4a / mp3 / wav 直接支持；mkv / mov / avi 请先转 mp4（ffmpeg -c copy）</p>
      <div class="pick-row">
        <button class="btn btn-primary" data-act="pick"><svg><use href="/icons.svg#i-film"/></svg>选择视频文件</button>
        <span class="chip"><svg><use href="/icons.svg#i-lock"/></svg>本地解析 · 音频与文本不出设备</span>
      </div>
    </div>`
  }
  return `<div class="screen">
    <video controls playsinline preload="metadata" src="${esc(objectUrl)}"></video>
    <p class="hint">▸ 已选 ${esc(state.fileName)} · ${fmtSize(state.file.size)} · 解析将以本视频音频为准</p>
  </div>`
}

function cliChip(state: State): string {
  if (!state.cliProbed) return '<span class="chip">正在探测本机 CLI…</span>'
  return state.cli
    ? `<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>CLI 已连接 · ${esc(state.cli.model)} 模型 · :${cliPort()} 就绪</span>`
    : '<span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>CLI 未运行 · 每 5s 自动重试中</span>'
}

function phasesHtml(state: State): string {
  const p = state.phase
  const runIdx = p === 'upload' || p === 'queued' ? 0 : p === 'decode' ? 1 : p === 'transcribe' ? 2 : 3
  const pctLabel =
    p === 'upload' ? '<span class="pct">上传中…</span>' : `<span class="pct">${Math.round(state.pct)}%</span>`
  return PHASE_LABELS.map((label, i) => {
    const cls = i < runIdx ? 'done' : i === runIdx ? 'run' : 'wait'
    const mark = cls === 'done' ? '✓' : cls === 'run' ? '▶' : String(i + 1)
    const pct = cls === 'run' && (p === 'upload' || p === 'transcribe' || p === 'build') ? pctLabel : ''
    return `<div class="phase ${cls}"><span class="st">${mark}</span>${label}${pct}</div>`
  }).join('')
}

function parsingHtml(state: State): string {
  return `<div class="st-parsing">
    <div class="parse-head"><b>正在自动解析</b><span class="chip chip-accent">faster-whisper 断句 + 文本直出 · 本机 CLI</span></div>
    <div class="phase-list">${phasesHtml(state)}</div>
    <div class="big-progress"><i style="width:${Math.round(state.pct)}%"></i></div>
    <div class="run-meta">
      <span>${state.etaSec !== null ? `预计还需 ~${Math.max(1, Math.round(state.etaSec))}s` : '预计时间估算中…'}</span>
      <span>期间可最小化，完成后回本页</span>
      <button class="chip" data-act="cancel">取消解析</button>
    </div>
  </div>`
}

/**
 * ready 态遮挡区行（可选提示，不强制）：视频文件才渲染（音频返回 ''）。
 * 未设置 → 醒目「可选」提示块（一句说明 + 设置按钮；不设置 = 听写时画面不遮挡）；
 * 已设置 → 状态 chip + 调整 + 清除。遮挡区只遮字幕，听写页也会渲染用户已设区域并允许调整。
 */
function maskRowHtml(state: State): string {
  if (!supportsMaskEdit(state.file)) return ''
  const set = state.maskRect !== null
  const editing = state.maskEditing
  if (!set) {
    return `<div class="mask-row mask-row-opt">
    <span class="chip chip-honey"><svg><use href="/icons.svg#i-eye-off"/></svg>遮挡区 · 可选</span>
    <p>框住字幕区，听写时只遮字幕、画面可见；不设置则画面不遮挡。</p>
    <button class="btn btn-sm btn-ghost" type="button" data-act="mask-edit" data-nofocus ${editing ? 'disabled' : ''}>${editing ? '正在调整…' : '设置遮挡区'}</button>
  </div>`
  }
  return `<div class="mask-row">
    <span class="chip">遮挡区 · 已设置（只遮字幕）</span>
    <button class="btn btn-sm btn-ghost" type="button" data-act="mask-edit" data-nofocus ${editing ? 'disabled' : ''}>${editing ? '正在调整…' : '调整遮挡区'}</button>
    ${!editing ? '<button class="btn btn-sm btn-ghost" type="button" data-act="mask-clear" data-nofocus>清除</button>' : ''}
  </div>`
}

/** done 态：摘要 chips + 双出口（核对句单 = 推荐；直接听写；两者都保持 confirmed=false 待核对） */
function doneHtml(state: State): string {
  const s = state.summary!
  return `<div class="st-done">
    <div class="parse-head">
      <span class="ok-ic"><svg><use href="/icons.svg#i-check"/></svg></span>
      <b>自动解析完成</b>
      <span class="chip chip-good">faster-whisper 断句 + 文本直出</span>
      <span class="chip">在本机 CLI 运行 · 音频与文本不出设备</span>
    </div>
    <div class="summary">
      <span class="chip">${s.count} 句</span>
      <span class="chip">中位句长 ${s.medianWords} 词 · 最长 ${s.maxWords} 词</span>
      <span class="chip">总时长 ${fmtClock(s.totalMs)}</span>
      <span class="chip">词级时间戳已对齐</span>
      <span class="chip">答案来源：whisper 直出 · 逐句可修正</span>
    </div>
    ${s.warnings.length ? `<div class="pair-warn">${s.warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div>` : ''}
    <div class="out-row">
      <a class="out rec" href="#/sentences/${esc(s.setId)}">
        <b><svg><use href="/icons.svg#i-list"/></svg>核对句单<span class="rec-tag">推荐</span></b>
        <p>逐句检查断句与文本：行内改写、±100ms 微调边界、拆句/并句、试听该句范围。</p>
        <span class="btn btn-primary">去核对句单<svg><use href="/icons.svg#i-arrow-r"/></svg></span>
      </a>
      <a class="out" href="#/dictation/${esc(s.setId)}">
        <b><svg><use href="/icons.svg#i-play"/></svg>直接开始听写</b>
        <p>跳过核对，按解析结果直接进入逐词听写；随时可回句单编辑修正。</p>
        <span class="btn btn-ghost" style="margin-top:auto">开始听写<svg><use href="/icons.svg#i-arrow-r"/></svg></span>
      </a>
    </div>
  </div>`
}

function readyHtml(state: State): string {
  const cliDown =
    state.cliProbed && !state.cli
      ? `<div class="cli-down"><p><b>CLI 未运行（cli/README.md 有启动方法与排查对照）</b>：在本机执行 <code>cd cli && ./serve.sh</code>（127.0.0.1:8765）；serve 正在启动时本页每 5s 自动重连，chip 翻为「CLI 已连接」即可点「开始解析」，无需刷新。也可先用下方弱化入口「手动导入句单 JSON」兜底。</p></div>`
      : ''
  return `<div class="st-ready">
    <div class="parse-head"><b>已选文件，可以开始解析</b>${cliChip(state)}</div>
    <div class="summary">
      <span class="chip"><svg><use href="/icons.svg#i-film"/></svg>${esc(state.fileName)}${state.durationMs ? ` · ${fmtClock(state.durationMs)}` : ''}</span>
    </div>
    ${maskRowHtml(state)}
    ${cliDown}
    <div><button class="btn btn-primary btn-lg" data-act="parse"><svg><use href="/icons.svg#i-play"/></svg>开始解析</button></div>
  </div>`
}

const fallbackHtml = (): string => `
  <div class="fallback">
    <svg style="width:14px;height:14px;flex:none"><use href="/icons.svg#i-help"/></svg>
    无 CLI 环境的降级兜底（入口已弱化）：<a href="#" data-act="paste">粘贴教材文本 → 手动听音标句</a> ·
    <a href="#" data-act="json">手动导入句单 JSON</a>
  </div>`

export function cardHtml(state: State): string {
  let body: string
  if (state.step === 'idle') {
    body = `<div class="st-ready">
      <div class="parse-head"><b>新建课程 · 先选视频</b>${cliChip(state)}</div>
      <p class="ready-note">选好文件先在本机存一份草稿（素材库立即可见），再交由本机 CLI 转写并断句出句单。</p>
    </div>`
  } else if (state.step === 'ready') body = readyHtml(state)
  else if (state.step === 'parsing') body = parsingHtml(state)
  else body = doneHtml(state)
  const error = state.error
    ? `<div class="parse-error"><span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>出错</span><p>${esc(state.error)}</p></div>`
    : ''
  const notice = state.notice ? `<div class="parse-notice"><p>${esc(state.notice)}</p></div>` : ''
  return body + error + notice + fallbackHtml()
}
