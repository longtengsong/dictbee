/**
 * Import 屏渲染层（方向 B ·「藏书入库」）。这里只做 `(state) → HTML` 纯模板；
 * 编排、生命周期与 IndexedDB / CLI 调用在 ./import.ts。
 */
import type { JobPhase, ParseStep } from '../cli/client'
import { phaseToStep } from '../cli/client'
import { isDesktop } from '../cli/desktop'
import type { SentenceJson } from '../core/sentences'
import type { State, Summary, ViewStep } from './import'
import { iconHref } from '../components/icons'

const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

const esc = (value: string): string => value.replace(/[&<>"']/g, (ch) => ESC_MAP[ch] ?? ch)

const fmtClock = (ms: number): string => {
  const sec = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

const fmtSize = (bytes: number): string => {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 词数中位值（偶数组取中间两值平均，展示层不追求离散整数）。 */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const xs = [...values].sort((a, b) => a - b)
  const mid = Math.floor(xs.length / 2)
  return xs.length % 2 === 0 ? (xs[mid - 1] + xs[mid]) / 2 : xs[mid]
}

export function viewStep(state: State): ViewStep {
  if (state.cliProbed && !state.cli && (state.step === 'idle' || state.step === 'ready')) return 'cli-off'
  return state.step
}

export function probeHintHtml(): string {
  return '<p class="probe-hint" role="status">正在检查这个文件能否播放…</p>'
}

function chip(value: string, modifier = ''): string {
  return `<span class="chip ${modifier}">${esc(value)}</span>`
}

function cliChip(state: State): string {
  if (!state.cliProbed) return chip(serviceStatusText(state))
  if (!state.cli) return chip(serviceStatusText(state), 'chip-bad')
  return chip(serviceStatusText(state), 'chip-good')
}

export function serviceStatusText(state: State): string {
  const model = state.cli?.model ?? ''
  if (!state.cliProbed) return isDesktop() ? '正在启动听写服务' : '正在连接本机 CLI'
  if (!state.cli) return isDesktop() ? '听写服务未就绪' : 'CLI 未连接'
  return isDesktop() ? `听写服务已就绪 · ${model}` : `CLI 已连接 · ${model}`
}

export function stepsHtml(step: ViewStep, source: Summary['source'] = 'auto'): string {
  const status = (no: 1 | 2 | 3 | 4): string => {
    if (no < 2) return step === 'idle' ? 'now' : 'done'
    if (no === 2) return step === 'idle' || (step === 'done' && source === 'json') ? '' : step === 'done' ? 'done' : 'now'
    if (no === 3) return step === 'done' ? 'now' : ''
    return ''
  }
  const item = (no: 1 | 2 | 3 | 4, label: string): string =>
    `<div class="step ${status(no)}" data-step="${no}"><i>${no === 1 && step !== 'idle' ? '✓' : no}</i>${esc(label)}</div>`
  return [
    item(1, '选素材文件'),
    '<span class="step-link" aria-hidden="true"></span>',
    item(2, '自动解析'),
    '<span class="step-link" aria-hidden="true"></span>',
    item(3, '句单核对'),
    '<span class="step-link" aria-hidden="true"></span>',
    item(4, '听写'),
  ].join('')
}

function mediaChips(state: State): string {
  return [
    chip(state.fileName || '未命名素材', 'chip-ink'),
    state.file ? chip(fmtSize(state.file.size)) : '',
    state.durationMs > 0 ? chip(fmtClock(state.durationMs)) : '',
    state.probePending
      ? chip('正在检查能否播放')
      : state.step === 'unplayable'
      ? chip('未保存草稿')
      : state.mediaId ? chip('草稿已建 · 课程库可见') : chip('正在保存草稿'),
  ].filter(Boolean).join('')
}

function phaseListHtml(state: State): string {
  const current: ParseStep | null = state.phase === 'upload'
    ? 'waiting'
    : phaseToStep(state.phase as JobPhase)
  const order: readonly ParseStep[] = ['waiting', 'transcribe', 'segment', 'align']
  const labels: Record<ParseStep, string> = {
    waiting: '等待解析开始',
    transcribe: '转写音频',
    segment: '自动断句',
    align: '生成句单 · 对齐时间戳',
    failed: '解析失败',
    cancelled: '已取消',
  }
  const currentAt = current ? order.indexOf(current) : -1
  return order.map((key, index) => {
    const cls = currentAt < 0 ? 'wait' : index < currentAt ? 'done' : index === currentAt ? 'run' : 'wait'
    const icon = cls === 'done' ? '✓' : cls === 'run' ? '▶' : String(index + 1)
    const pct = cls === 'run' ? `<span class="pct">${Math.max(0, Math.min(100, Math.round(state.pct)))}%</span>` : ''
    return `<div class="phase ${cls}" data-phase="${key}"><i aria-hidden="true">${icon}</i><span>${labels[key]}</span>${pct}</div>`
  }).join('')
}

function progressHtml(state: State): string {
  const step = viewStep(state)
  const cliOffTitle = isDesktop() ? '听写服务未就绪' : 'CLI 未就绪'
  const titles: Record<ViewStep, string> = {
    idle: '等待选择',
    ready: '未开始解析',
    parsing: '解析中',
    unplayable: '素材不可播放',
    done: state.summary?.source === 'json' ? '句单已导入' : '解析完成',
    error: '解析失败',
    'cli-off': cliOffTitle,
  }
  const eta = state.etaSec && state.etaSec > 0 ? `约还需 ${Math.max(1, Math.round(state.etaSec))} 秒` : '本机转写，不上传素材'
  const value = Math.max(0, Math.min(100, Math.round(state.pct)))
  const meter = step === 'parsing'
    ? `<div><div class="meter-value" data-meter>${value}%</div><div class="meter-note">${eta}</div></div>
      <div class="book-meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}" data-progress><i style="width:${value}%"></i></div>`
    : ''
  return `
    <aside class="spine-progress" aria-label="解析进度">
      <div class="meter-label"><span class="eyebrow">PROGRESS</span><span data-status>${titles[step]}</span></div>
      ${meter}
      <div class="meter-note">原始音频与生成文本不会上传。</div>
    </aside>`
}

function actionsHtml(state: State): string {
  const retry = `<button class="btn btn-primary" type="button" data-act="parse"><svg aria-hidden="true"><use href="${iconHref('i-replay')}" /></svg>重新解析</button>`
  const parse = `<button class="btn btn-primary" type="button" data-act="parse"><svg aria-hidden="true"><use href="${iconHref('i-play')}" /></svg>开始解析</button>`
  const pick = `<button class="btn btn-ghost" type="button" data-act="pick"><svg aria-hidden="true"><use href="${iconHref('i-film')}" /></svg>重选素材</button>`
  switch (viewStep(state)) {
    case 'idle':
      return ''
    case 'ready':
      return `
        <div class="action-row">
          ${state.autoParsePending ? retry : parse}
          <button class="btn btn-ghost" type="button" data-act="remove"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>移除素材</button>
          ${pick}
        </div>`
    case 'parsing':
      return `
        <div class="action-row">
          <button class="btn btn-ghost" type="button" data-act="cancel"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>取消解析</button>
          <span class="meter-note">取消会立即回到已选草稿。</span>
        </div>`
    case 'unplayable':
      return `
        <div class="action-row">
          <button class="btn btn-primary" type="button" data-act="pick"><svg aria-hidden="true"><use href="${iconHref('i-film')}" /></svg>换一个文件</button>
          <button class="btn btn-ghost" type="button" data-act="parse-anyway"><svg aria-hidden="true"><use href="${iconHref('i-play')}" /></svg>仍然解析</button>
          <button class="btn btn-ghost" type="button" data-act="remove"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>移除</button>
        </div>`
    case 'done': {
      const setId = state.summary?.setId ?? ''
      const setHref = setId ? `#/sentences/${encodeURIComponent(setId)}` : '#/home'
      return `
        <div class="action-row">
          <a class="btn btn-primary" href="${setHref}" data-act="sentences"><svg aria-hidden="true"><use href="${iconHref('i-list')}" /></svg>核对句单</a>
          <button class="btn btn-ghost" type="button" data-act="dictation" ${setId ? '' : 'disabled'}><svg aria-hidden="true"><use href="${iconHref('i-play')}" /></svg>直接听写</button>
        </div>`
    }
    case 'error':
      return `
        <div class="action-row">
          ${retry}
          <button class="btn btn-ghost" type="button" data-act="remove"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>移除素材</button>
          ${pick}
        </div>`
    case 'cli-off':
      return `
        <div class="action-row">
          ${state.step === 'idle'
            ? `<button class="btn btn-primary" type="button" data-act="pick"><svg aria-hidden="true"><use href="${iconHref('i-film')}" /></svg>选择素材</button>
          <button class="btn btn-ghost" type="button" data-act="reconnect"><svg aria-hidden="true"><use href="${iconHref('i-replay')}" /></svg>重试连接</button>`
            : `<button class="btn btn-primary" type="button" data-act="reconnect"><svg aria-hidden="true"><use href="${iconHref('i-replay')}" /></svg>重试连接</button>`}
        </div>`
  }
}

/** 桌面态读取 ?desktop=1（只读，无副作用）；浏览器直开 / 测试环境保持原文案。 */
function statusBodyHtml(state: State): string {
  const step = viewStep(state)
  if (step === 'idle') return ''
  if (step === 'ready') {
    return `
      <div class="work-head"><h2>已选素材 · 未开始解析</h2><span class="grow"></span>${cliChip(state)}</div>
      <div class="summary">${mediaChips(state)}</div>
      <p class="meter-note">${state.autoParsePending ? '本机 CLI 就绪后会自动开始解析。' : '选择后不会自动消耗转写时间；确认素材无误，再开始解析。'}</p>`
  }
  if (step === 'parsing') {
    return `
      <div class="work-head"><h2>正在自动解析</h2><span class="grow"></span><span class="chip chip-honey"><span class="dot" aria-hidden="true"></span>faster-whisper 断句 + 文本直出</span></div>
      <div class="phase-list" data-progress-list>${phaseListHtml(state)}</div>`
  }
  if (step === 'unplayable') {
    if (state.unplayableReason === 'timeout') {
      return `
        <div class="work-head"><h2>浏览器没及时解出首帧</h2><span class="grow"></span><span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>播放检查超时</span></div>
        <div class="summary">${mediaChips(state)}</div>
        <div class="guide guide-warn" role="status"><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>浏览器 4 秒内没能解出这个文件的首帧，可能是文件较大或编码较慢。可以仍然解析，听写时若有画面会自动显示。</p></div>`
    }
    return `
      <div class="work-head"><h2>这个文件浏览器放不出</h2><span class="grow"></span><span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>素材不可播放</span></div>
      <div class="summary">${mediaChips(state)}</div>
      <div class="guide guide-warn" role="status"><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>听写需要能在本机播放的素材。可先用 ffmpeg 转成 mp4 / m4a 再导入；仍然解析的话，解析能完成，但听写页放不出画面和声音。</p></div>`
  }
  if (step === 'done') {
    const summary = state.summary
    const importedByJson = summary?.source === 'json'
    return `
      <div class="work-head"><h2>${importedByJson ? '句单已导入（手动 JSON）' : '解析完成'}</h2><span class="grow"></span><span class="chip chip-good"><svg aria-hidden="true"><use href="${iconHref('i-check')}" /></svg>${importedByJson ? '手动 JSON' : '词级时间戳已对齐'}</span></div>
      ${summary ? `
        <div class="summary">
          ${chip(`${summary.count} 句`, 'chip-ink')}
          ${chip(`中位句长 ${summary.medianWords} 词 · 最长 ${summary.maxWords} 词`)}
          ${chip(`总时长 ${fmtClock(summary.totalMs)}`)}
          ${chip(`句单来源 ${summary.generator}`)}
        </div>
        ${summary.warnings.length > 0 ? `<div class="guide guide-warn" role="status"><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>${esc(summary.warnings.join('；'))}</p></div>` : ''}
        <p class="meter-note">建议先核对句单的文本与句界；核对过的课程在课程库不再显示待核对。</p>` : '<p class="meter-note">句单已导入。</p>'}`
  }
  if (step === 'error') {
    return `
      <div class="work-head"><h2>解析没有完成</h2><span class="grow"></span><span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-x')}" /></svg>转写中断</span></div>
      <p class="meter-note">原文件仍保留在草稿里；可以直接重试解析，不需要重新选择素材。</p>`
  }
  return isDesktop()
    ? `
    <div class="work-head"><h2>听写服务未就绪</h2><span class="grow"></span>${cliChip(state)}</div>
    <div class="guide guide-error" role="status"><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>听写服务暂未就绪，这里会每 5 秒自动重连；若长时间未连上，请重新打开 DictBee。</p></div>
    <p class="meter-note">手动导入句单 JSON 仍是可用兜底。</p>`
    : `
    <div class="work-head"><h2>本机 CLI 未就绪</h2><span class="grow"></span>${cliChip(state)}</div>
    <div class="guide guide-error" role="status"><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>需要在本机启动一次听写服务。执行 <code>cd cli &amp;&amp; ./serve.sh</code>，这里会每 5 秒自动重连。</p></div>
    <p class="meter-note">手动导入句单 JSON 仍是可用兜底。</p>`
}

function noticeHtml(state: State): string {
  if (!state.notice) return ''
  return `<div class="parse-notice" data-notice role="status"><p>${esc(state.notice)}</p></div>`
}

export function statusHtml(state: State): string {
  if (viewStep(state) === 'idle') return state.error || state.notice ? `${errorHtml(state)}${noticeHtml(state)}` : ''
  return `
    <div class="work">
      ${statusBodyHtml(state)}
      ${errorHtml(state)}
      ${noticeHtml(state)}
      ${actionsHtml(state)}
      <div class="foot-link"><span>无 CLI 环境的兜底：</span><button type="button" data-act="json"><svg aria-hidden="true"><use href="${iconHref('i-list')}" /></svg>手动导入句单 JSON</button></div>
    </div>
    ${progressHtml(state)}`
}

export function idleFootHtml(state: State): string {
  if (state.file || viewStep(state) !== 'idle') return ''
  const service = !state.cliProbed ? 'probing' : state.cli ? 'on' : 'off'
  return `
    <div class="drop-foot" data-ref="drop-foot">
      <span class="drop-foot-status" data-service="${service}">${esc(serviceStatusText(state))}</span>
      <span class="drop-foot-actions">
        <span class="drop-foot-privacy">原始音频与生成文本不会上传。</span>
        <button type="button" class="link" data-act="json">手动导入句单 JSON</button>
      </span>
    </div>`
}

function errorHtml(state: State): string {
  if (!state.error) return ''
  return `<div class="guide guide-error" role="status" data-error><svg aria-hidden="true"><use href="${iconHref('i-help')}" /></svg><p>${esc(state.error)}</p></div>`
}

export function dropZoneHtml(): string {
  return `
    <button class="drop-zone" type="button" data-act="pick" data-nofocus aria-label="选择素材文件">
      <span class="drop-copy">
        <svg aria-hidden="true"><use href="${iconHref('i-film')}" /></svg>
        <h2>选择素材</h2>
        <p>把 mp4 / m4a / mp3 / wav 放进这张空书页，或点击从本机选择。</p>
        <span class="kbd">点击选择</span>
      </span>
    </button>`
}

export function importShellHtml(state: State): string {
  const step = viewStep(state)
  const idleFoot = idleFootHtml(state)
  return `
    <main class="import-page" data-state="${step}" data-ref="page">
      <nav class="steps" aria-label="导入流程" data-ref="steps">${stepsHtml(step, state.summary?.source)}</nav>
      <section class="media-zone" aria-label="素材预览" data-ref="player">${state.file ? '' : dropZoneHtml()}</section>
      ${idleFoot}
      <section class="sheet import-sheet" aria-label="解析状态" data-ref="card" data-state="${step}">${statusHtml(state)}</section>
      <input type="file" data-ref="file-in" class="sr" accept="video/*,audio/*" aria-label="选择素材文件" />
      <input type="file" data-ref="json-in" class="sr" accept=".json,application/json" aria-label="选择句单 JSON 文件" />
    </main>`
}

/** CLI JSON → 完成态摘要；导出纯函数供屏层和测试锁定展示事实。 */
export function toSummary(
  json: SentenceJson,
  result: { setId: string; created: boolean; warnings: string[] },
  source: Summary['source'],
): Summary {
  const words = json.sentences.map((sentence) => sentence.text.trim().split(/\s+/).filter(Boolean).length)
  return {
    ...result,
    count: json.sentences.length,
    medianWords: Math.round(median(words)),
    maxWords: words.reduce((max, value) => Math.max(max, value), 0),
    totalMs: json.media.durationMs,
    generator: `${json.generator.engine} · ${json.generator.model}`,
    source,
  }
}
