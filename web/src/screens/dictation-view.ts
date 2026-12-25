/**
 * 听写页渲染层（纯模板）。只拼字符串；零 DOM、零 storage、零副作用。
 * controller 负责 app-bar、video-zone、slot-input 与状态更新。
 */

export const esc = (v: string): string =>
  v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

export interface DictationTemplateOptions {
  title: string
  /** 当前句 index（0 起，展示 +1）。 */
  segIndex: number
  partIndex?: number
  partCount?: number
  total: number
  /** 词数（归一化后槽位数由组件渲染；此处按空白分词，只作状态行初值）。 */
  words: number
  durationSec: number
  loopTimes: number
  loopGapMs: number
  rate: number
  firstPass: number
  setId: string
}

export interface DictationBarOptions {
  title: string
  setId: string
  total: number
  done: number
  badgeHidden: boolean
}

/** 同语法句段位：整句未拆 → ''；拆分句 → `(2/3)`。 */
export const partTag = (seg: { partIndex?: number; partCount?: number }): string =>
  seg.partCount !== undefined && seg.partCount > 1 && seg.partIndex !== undefined
    ? `(${seg.partIndex}/${seg.partCount})`
    : ''

export function barHtml(o: DictationBarOptions): string {
  const pct = Math.round((o.done / Math.max(1, o.total)) * 100)
  return `
    <div class="bar-crumb"><span>听写</span><span class="sep">/</span><b>${esc(o.title)}</b></div>
    <span class="bar-grow"></span>
    <div class="bar-progress" role="progressbar" aria-label="课程进度" aria-valuemin="0" aria-valuemax="${o.total}" aria-valuenow="${o.done}">
      <span>句</span><b data-ref="bar-done">${o.done}</b><span>/ ${o.total}</span>
      <span class="track"><i data-ref="prog" style="width:${pct}%"></i></span>
    </div>
    <a class="chip chip-honey" data-ref="badge" href="#/sentences/${esc(o.setId)}" ${o.badgeHidden ? 'hidden' : ''}><svg><use href="/icons.svg#i-list"/></svg>待核对 · 核对句单</a>
    <a class="chip chip-btn" href="#/review/${esc(o.setId)}"><svg><use href="/icons.svg#i-chart"/></svg>结束并复盘</a>`
}

export function template(o: DictationTemplateOptions): string {
  const segNo = o.segIndex + 1
  const tag = partTag(o)
  return `
    <main class="dict-page" data-state="typing">
      <div class="running-head" aria-label="听写会话状态">
        <div class="rh-left">
          <span class="rh-no">第 <span data-ref="seg-no">${segNo}</span> 句</span>
          <span class="rh-of">/ 共 <span data-ref="seg-total">${o.total}</span> 句${tag ? ` · ${esc(tag)}` : ''}</span>
        </div>
        <div class="rh-center">
          <span data-ref="rh-center">词数 ${o.words} · ${o.durationSec.toFixed(1)}s · 循环 ${o.loopTimes === 0 ? '∞' : o.loopTimes} · 间停 ${o.loopGapMs}ms · 速度 ${o.rate.toFixed(1)}×</span>
        </div>
        <div class="rh-right">
          <span class="seal seal-sm"><svg aria-hidden="true"><use href="/icons.svg#i-bee"/></svg>一次过 <b data-ref="first-pass">${o.firstPass}</b></span>
        </div>
      </div>

      <section class="video-host" data-ref="video-zone" aria-label="课程视频区"></section>

      <section class="answer-sheet" aria-label="听写输入区">
        <div class="media-error" data-ref="media-error" role="alert" hidden>
          <svg aria-hidden="true"><use href="/icons.svg#i-x"/></svg>
          <span data-ref="media-error-text"></span>
          <button class="btn btn-sm btn-ghost" type="button" data-act="dismiss-media-error" data-nofocus>关闭</button>
        </div>
        <div class="sheet-main">
          <div class="sheet-head">
            <span class="eyebrow">DICTATION · 第 ${segNo} 句</span>
            <span class="sheet-meta">${o.words} 词 · ${o.durationSec.toFixed(1)}s</span>
            <span class="grow"></span>
            <div class="result-banner" data-ref="result-banner" role="status" aria-live="polite" hidden>
              <span class="status-live state-typing" data-ref="result-text"><span class="dot" aria-hidden="true"></span>进行中</span>
              <button class="undo-link" type="button" data-act="undo-judge" data-ref="undo-link" data-nofocus>撤销判定</button>
            </div>
          </div>
          <div class="slots-host" data-ref="slots-host"></div>
          <div class="sheet-foot">
            <div class="legend legend--checked">
              <span><i class="ok"></i>对</span>
              <span><i class="bad"></i>错 · 点槽回改</span>
              <span><i class="skip"></i>漏</span>
              <span>当场改对不降档</span>
            </div>
            <div class="shortcuts shortcuts--typing">
              <span class="sc-item"><kbd>空格</kbd><b>交词前进</b></span>
              <span class="sc-item"><kbd>退格</kbd><b>回上一词</b></span>
              <span class="sc-item"><kbd>回车</kbd><b>判分（填满自动判分）</b></span>
            </div>
            <div class="shortcuts shortcuts--checked">
              <span class="sc-item"><kbd>空格 / 回车</kbd><b>下一句</b></span>
              <span class="sc-item"><kbd>退格</kbd><b>重写（定位首个错词）</b></span>
              <span class="sc-item"><b>点错槽 回改</b></span>
            </div>
          </div>
          <div class="submit-error" data-ref="submit-error" role="alert" hidden>
            <svg aria-hidden="true"><use href="/icons.svg#i-x"/></svg>
            <span data-ref="submit-error-text"></span>
            <button class="btn btn-sm btn-ghost" type="button" data-act="retry-submit" data-nofocus>重试交卷</button>
            <button class="btn btn-sm btn-ghost" type="button" data-act="dismiss-submit-err" data-nofocus>先不交</button>
          </div>
        </div>
      </section>
      <div class="dialog-host" data-ref="dialog-host"></div>
    </main>`
}

/** 课程不存在 / 本课已完成的兜底态。 */
export function emptyHtml(html: string): string {
  return `<div class="dict-empty">${html}</div>`
}
