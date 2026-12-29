/**
 * 复盘页纯模板（零 DOM / 零 storage）：方向 B 批注页。
 * 所有类名与 token 来自 design/redesign/direction-b/review.html；
 * 聚合口径在 ./review-model，事件接线在 ./review.ts。
 */
import type { ReviewModel, RetryItem, WordBookEntry } from './review-model'
import { iconHref } from '../components/icons'

export const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch,
  )

export interface StorageInfo {
  ok: boolean
  persisted: boolean | null
  usage: string
  quota: string
}

export interface ReviewTemplateOptions {
  error?: string | null
  notice?: string | null
  busy?: boolean
  selectedIds?: ReadonlySet<string>
}

const fmtDuration = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

const fmtSeconds = (ms: number): string => `${Math.max(1, Math.round(ms / 1000))}s`

const fmtRelative = (timestamp: number): string => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const date = new Date(timestamp)
  const midnight = new Date(date)
  midnight.setHours(0, 0, 0, 0)
  const days = Math.round((today.getTime() - midnight.getTime()) / 86_400_000)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return days <= 0 ? `今天 ${time}` : days === 1 ? `昨天 ${time}` : `${days} 天前`
}

const segNo = (index: number): string => String(index + 1).padStart(2, '0')

const pct = (count: number, denominator: number): string =>
  denominator > 0 ? `${Math.round((count / denominator) * 100)}%` : '0%'

const partLabel = (partIndex?: number, partCount?: number): string =>
  partIndex !== undefined && partCount !== undefined && partCount > 1
    ? ` · ${partIndex}/${partCount}`
    : ''

/** 课程缺失 / 未建好 / 载入中的占位。 */
export function emptyHtml(message: string, sub = ''): string {
  return `
    <div class="review-empty">
      <section class="sheet review-empty-card" aria-live="polite">
        <h2>${esc(message)}</h2>
        ${sub ? `<p>${esc(sub)}</p>` : ''}
        <div class="review-empty-actions">
          <a class="btn btn-primary" href="#/home"><svg aria-hidden="true"><use href="${iconHref('i-back')}"/></svg>回课程库</a>
        </div>
      </section>
    </div>`
}

export function barHtml(model: ReviewModel, options: ReviewTemplateOptions = {}): string {
  return `
    <div class="bar-crumb"><span>复盘</span><span class="sep">/</span><b>${esc(model.title)}</b></div>
    ${
      options.error
        ? `<span class="chip chip-bad"><svg aria-hidden="true"><use href="${iconHref('i-trash')}"/></svg>${esc(options.error)}</span>`
        : ''
    }
    ${
      options.notice
        ? `<span class="chip chip-good"><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>${esc(options.notice)}</span>`
        : ''
    }
    <span class="bar-grow"></span>
    <div class="bar-actions">
      <button type="button" class="chip" data-act="export-json"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出听写记录 JSON</button>
      ${
        model.resumeIndex !== null
          ? `<a class="btn btn-primary${options.busy ? ' is-busy' : ''}" href="${esc(model.resumeHref ?? '#')}"><svg aria-hidden="true"><use href="${iconHref('i-arrow-r')}"/></svg>继续 · 第 ${model.resumeIndex} 句</a>`
          : `<span class="chip chip-good"><svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>全部句已听写</span>`
      }
    </div>`
}

function wordRowHtml(model: ReviewModel, word: WordBookEntry): string {
  const href = `#/dictation/${encodeURIComponent(model.setId)}/${encodeURIComponent(word.segId)}`
  const forms = word.forms.map((form) => esc(form)).join(' / ')
  const formText = forms ? `写成 ${forms}` : ''
  const mixed = forms && word.missed > 0 ? '、' : ''
  const missedText = word.missed > 0 ? `漏写 ${word.missed} 次` : ''
  return `
    <a class="paper-row word-row" href="${href}" title="跳回出处句听写"
       data-seg-id="${esc(word.segId)}" data-word="${esc(word.word)}" data-segment-no="${word.segIndex + 1}">
      <span class="word">${esc(word.word)}</span>
      <span class="form">${formText}${mixed}${missedText}</span>
      <span class="src">×${word.count}<i aria-hidden="true"></i>句 ${segNo(word.segIndex)}${partLabel(word.partIndex, word.partCount)}<svg aria-hidden="true"><use href="${iconHref('i-external')}"/></svg></span>
    </a>`
}

function retryRowHtml(item: RetryItem, checked: boolean): string {
  const outcomeText = '没听对'
  const wrongText = item.wrongCount > 0 ? ` · 错 ${item.wrongCount} 词` : ''
  return `
    <label class="paper-row retry-row${checked ? ' on' : ''}">
      <input class="check" type="checkbox" data-seg-id="${esc(item.segId)}"${checked ? ' checked' : ''}>
      <span class="sentence" title="${esc(item.text)}">${esc(item.text)}</span>
      <span class="why">${outcomeText}${wrongText} · 句 ${segNo(item.index)}${partLabel(item.partIndex, item.partCount)}</span>
    </label>`
}

function hardestHtml(model: ReviewModel): string {
  if (model.hardest.length === 0) {
    return '<p class="empty-note">还没有听写记录。完成听写后，这里会列出最费力的句子。</p>'
  }
  return model.hardest
    .map((item) => {
      const href = `#/dictation/${encodeURIComponent(model.setId)}/${encodeURIComponent(item.segId)}`
      return `<a class="chip" href="${href}" data-seg-id="${esc(item.segId)}">句 ${segNo(item.index)} · ${item.attempts} 次 · ${fmtSeconds(item.elapsedMs)} ↗</a>`
    })
    .join('')
}

function storageRowsHtml(storage: StorageInfo): string {
  const persistedText =
    storage.persisted === true
      ? '持久化存储已开启'
      : storage.persisted === false
        ? '持久化存储未开启'
        : '持久化存储状态未知'
  return `
    <div class="paper-row data-row">
      <svg aria-hidden="true"><use href="${iconHref('i-lock')}"/></svg>
      <div>
        <div class="title">本地存储 · ${storage.ok ? '正常' : '不可用'}</div>
        <div class="desc">${esc(storage.ok ? `已用 ${storage.usage}${storage.quota ? ` · 配额约 ${storage.quota}` : ''}` : storage.usage)}</div>
      </div>
    </div>
    <div class="paper-row data-row">
      <svg aria-hidden="true"><use href="${iconHref('i-check')}"/></svg>
      <div>
        <div class="title">${persistedText}</div>
        <div class="desc">数据仅保存在本机浏览器，没有后端。</div>
      </div>
    </div>
    ${
      storage.persisted === false
        ? '<div class="persist-row"><button class="btn btn-ghost" type="button" data-act="persist">申请持久化存储</button></div>'
        : ''
    }`
}

export function screenHtml(
  model: ReviewModel,
  storage: StorageInfo,
  options: ReviewTemplateOptions = {},
): string {
  const selected = options.selectedIds ?? new Set(model.retryIds)
  const selectedCount = model.retryIds.filter((id) => selected.has(id)).length
  const allSelected = model.retryIds.length > 0 && selectedCount === model.retryIds.length
  const lastActiveAt = model.segments.reduce((latest, seg) => Math.max(latest, seg.lastActiveAt), 0)
  const passedCount = model.outcomes.firstPass + model.outcomes.rewrittenPass
  const passRate = pct(passedCount, model.judged)
  const widths = [
    passRate,
    pct(model.outcomes.failed, model.judged),
  ]
  const stackLabel = `听写分布：听对 ${passedCount}，没听对 ${model.outcomes.failed}`

  return `
    <main class="review-page review-cols">
      <section class="sheet score-card" aria-label="听写分布">
        <div class="score-head">
          <div>
            <h2>课程复盘</h2>
            <p class="sub">
              最近听写 ${lastActiveAt > 0 ? fmtRelative(lastActiveAt) : '—'} · 总用时 ${fmtDuration(model.totalMs)} ·
              ${model.judged} / ${model.total} 句已听写${model.remaining > 0 ? ` · 剩 ${model.remaining} 句` : ''}
            </p>
          </div>
          <div class="rate">听对率<b>${passRate}</b></div>
        </div>
        ${
          model.judged > 0
            ? `<div class="stack" role="img" aria-label="${esc(stackLabel)}">
                <i class="t-pass" style="width:${widths[0]}"></i>
                <i class="t-failed" style="width:${widths[1]}"></i>
              </div>`
            : '<p class="empty-note">还没有听写记录。先继续听写，复盘会随听写结果更新。</p>'
        }
        ${
          model.judged > 0
            ? `<div class="tier-row">
                <div class="tier"><span class="name"><i class="dot-pass"></i>听对</span><span class="count"><b>${passedCount}</b><small>${passRate}</small></span></div>
                <div class="tier"><span class="name"><i class="dot-failed"></i>没听对</span><span class="count"><b>${model.outcomes.failed}</b><small>${pct(model.outcomes.failed, model.judged)}</small></span></div>
              </div>`
            : ''
        }
        <p class="distribution-detail">直接听对 ${model.outcomes.firstPass} · 改后听对 ${model.outcomes.rewrittenPass}</p>
      </section>

      <section class="board">
        <section class="sheet card" aria-label="错词本">
          <div class="card-head">
            <h3>错词本</h3>
            <span class="stat">${model.wrongCount} 词次 · 按次数降序</span>
          </div>
          <div class="word-list">
            ${
              model.words.length > 0
                ? model.words.map((word) => wordRowHtml(model, word)).join('')
                : '<p class="empty-note">还没有记录。完成听写后，没听对的词会整行跳回出处句。</p>'
            }
          </div>
          <div class="card-foot">
            <button class="btn btn-ghost" type="button" data-act="export-csv"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出错词 CSV</button>
          </div>
        </section>

        <section class="sheet card" aria-label="没听对句子、数据与危险区">
          <div class="card-head">
            <h3>没听对的句子</h3>
            <label class="select-all">
              <input type="checkbox" data-ref="select-all"${allSelected ? ' checked' : ''}>
              <span>全选</span>
            </label>
          </div>
          <div class="retry-list">
            ${
              model.retryItems.length > 0
                ? model.retryItems.map((item) => retryRowHtml(item, selected.has(item.segId))).join('')
                : '<p class="empty-note">没有没听对的句子。</p>'
            }
          </div>
          <div class="card-foot">
            <button class="btn btn-primary" type="button" data-act="dictate-selected" data-ref="dictate-selected"${selectedCount === 0 || options.busy ? ' disabled' : ''}>
              <svg aria-hidden="true"><use href="${iconHref('i-replay')}"/></svg>听写选中（${selectedCount}）
            </button>
          </div>

          <hr class="rule">
          <section class="data-card" aria-label="数据与存储">
            <div class="card-head">
              <h3>数据</h3>
              <span class="stat">仅存本机 · 无后端</span>
            </div>
            <div class="data-rows">${storageRowsHtml(storage)}</div>
            <div class="data-metrics">
              <div class="metric"><span>听写次数</span><b>${model.attemptsTotal}</b></div>
              <div class="metric"><span>总用时</span><b>${fmtDuration(model.totalMs)}</b></div>
            </div>
            <div class="hardest">${hardestHtml(model)}</div>
            <div class="card-foot">
              <button class="btn btn-ghost" type="button" data-act="export-csv"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出错词 CSV</button>
              <button class="btn btn-ghost" type="button" data-act="export-json"><svg aria-hidden="true"><use href="${iconHref('i-download')}"/></svg>导出听写记录 JSON</button>
            </div>

            <div class="danger-zone" aria-label="独立危险区">
              <div class="danger-title"><svg aria-hidden="true"><use href="${iconHref('i-trash')}"/></svg>独立危险区</div>
              <p class="danger-copy">删除课程会连同视频、句单与听写记录一并删除。此操作不进入撤销条。</p>
              <div class="danger-actions">
                <button class="btn btn-ghost confirm-btn" type="button" data-danger="delete-course">删除课程</button>
              </div>
            </div>
          </section>
        </section>
      </section>
    </main>`
}
