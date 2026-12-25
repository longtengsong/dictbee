/**
 * 复盘页纯模板（零 DOM / 零 storage）：方向 B 批注页。
 * 所有类名与 token 来自 design/redesign/direction-b/review.html；
 * 聚合口径在 ./review-model，事件接线在 ./review.ts。
 */
import type { ReviewModel, RetryItem, WordBookEntry } from './review-model'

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
          <a class="btn btn-primary" href="#/home"><svg aria-hidden="true"><use href="/icons.svg#i-back"/></svg>回素材库</a>
        </div>
      </section>
    </div>`
}

export function barHtml(model: ReviewModel, options: ReviewTemplateOptions = {}): string {
  const continueHref = `#/dictation/${encodeURIComponent(model.setId)}`
  return `
    <div class="bar-crumb"><span>复盘</span><span class="sep">/</span><b>${esc(model.title)}</b></div>
    ${
      options.error
        ? `<span class="chip chip-bad"><svg aria-hidden="true"><use href="/icons.svg#i-trash"/></svg>${esc(options.error)}</span>`
        : ''
    }
    ${
      options.notice
        ? `<span class="chip chip-good"><svg aria-hidden="true"><use href="/icons.svg#i-check"/></svg>${esc(options.notice)}</span>`
        : ''
    }
    <span class="bar-grow"></span>
    <div class="bar-actions">
      <button type="button" class="chip" data-act="export-json"><svg aria-hidden="true"><use href="/icons.svg#i-download"/></svg>导出成绩 JSON</button>
      ${
        model.remaining > 0
          ? `<a class="btn btn-primary${options.busy ? ' is-busy' : ''}" href="${continueHref}"><svg aria-hidden="true"><use href="/icons.svg#i-arrow-r"/></svg>继续听写 · 剩 ${model.remaining} 句</a>`
          : '<span class="chip chip-good"><svg aria-hidden="true"><use href="/icons.svg#i-check"/></svg>全部句已判分</span>'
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
      <span class="src">×${word.count}<i aria-hidden="true"></i>句 ${segNo(word.segIndex)}${partLabel(word.partIndex, word.partCount)}<svg aria-hidden="true"><use href="/icons.svg#i-external"/></svg></span>
    </a>`
}

function retryRowHtml(item: RetryItem, checked: boolean): string {
  const outcomeText = item.outcome === 'failed' ? '未通过' : '重写后过'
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
    return '<p class="empty-note">还没有练习记录。完成听写后，这里会列出最费力的句子。</p>'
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
      <svg aria-hidden="true"><use href="/icons.svg#i-lock"/></svg>
      <div>
        <div class="title">本地存储 · ${storage.ok ? '正常' : '不可用'}</div>
        <div class="desc">${esc(storage.ok ? `已用 ${storage.usage}${storage.quota ? ` · 配额约 ${storage.quota}` : ''}` : storage.usage)}</div>
      </div>
    </div>
    <div class="paper-row data-row">
      <svg aria-hidden="true"><use href="/icons.svg#i-check"/></svg>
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
  const firstRate = pct(model.outcomes.firstPass, model.judged)
  const widths = [
    pct(model.outcomes.firstPass, model.judged),
    pct(model.outcomes.rewrittenPass, model.judged),
    pct(model.outcomes.failed, model.judged),
  ]
  const stackLabel = `成绩分布：一次过 ${model.outcomes.firstPass}，重写后过 ${model.outcomes.rewrittenPass}，未通过 ${model.outcomes.failed}`

  return `
    <main class="review-page review-cols">
      <section class="sheet score-card" aria-label="成绩分布">
        <div class="score-head">
          <div>
            <h2>本课复盘</h2>
            <p class="sub">
              最近练习 ${lastActiveAt > 0 ? fmtRelative(lastActiveAt) : '—'} · 总用时 ${fmtDuration(model.totalMs)} ·
              ${model.judged} / ${model.total} 句已判分${model.remaining > 0 ? ` · 剩 ${model.remaining} 句` : ''}
            </p>
          </div>
          <div class="rate">一次过率<b>${firstRate}</b></div>
        </div>
        ${
          model.judged > 0
            ? `<div class="stack" role="img" aria-label="${esc(stackLabel)}">
                <i class="t-first" style="width:${widths[0]}"></i>
                <i class="t-rewritten" style="width:${widths[1]}"></i>
                <i class="t-failed" style="width:${widths[2]}"></i>
              </div>`
            : '<p class="empty-note">还没有判分成绩。先继续听写，复盘会随判分结果更新。</p>'
        }
        ${
          model.judged > 0
            ? `<div class="tier-row">
                <div class="tier"><span class="name"><i class="dot-first"></i>一次过</span><span class="count"><b>${model.outcomes.firstPass}</b><small>${firstRate}</small></span></div>
                <div class="tier"><span class="name"><i class="dot-rewritten"></i>重写后过</span><span class="count"><b>${model.outcomes.rewrittenPass}</b><small>${pct(model.outcomes.rewrittenPass, model.judged)}</small></span></div>
                <div class="tier"><span class="name"><i class="dot-failed"></i>未通过</span><span class="count"><b>${model.outcomes.failed}</b><small>${pct(model.outcomes.failed, model.judged)}</small></span></div>
              </div>`
            : ''
        }
        <p class="definition">
          口径：一次过 = 本轮 outcome 为 first-pass；重写后过 = rewritten-pass；未通过 = failed。
          未判分句不计入；占比按已判分句数计算。
        </p>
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
                : '<p class="empty-note">还没有错词记录。完成听写后，判定失败的词会整行跳回出处句。</p>'
            }
          </div>
          <div class="card-foot">
            <button class="btn btn-ghost" type="button" data-act="export-csv"><svg aria-hidden="true"><use href="/icons.svg#i-download"/></svg>导出错词 CSV</button>
          </div>
        </section>

        <section class="sheet card" aria-label="错句重练、数据与危险区">
          <div class="card-head">
            <h3>错句重练</h3>
            <label class="select-all">
              <input type="checkbox" data-ref="select-all"${allSelected ? ' checked' : ''}>
              <span>全选</span>
            </label>
          </div>
          <div class="retry-list">
            ${
              model.retryItems.length > 0
                ? model.retryItems.map((item) => retryRowHtml(item, selected.has(item.segId))).join('')
                : '<p class="empty-note">没有待重练错句。一次过的句子不会进入列表。</p>'
            }
          </div>
          <div class="card-foot">
            <button class="btn btn-primary" type="button" data-act="retry-selected" data-ref="retry-selected"${selectedCount === 0 || options.busy ? ' disabled' : ''}>
              <svg aria-hidden="true"><use href="/icons.svg#i-replay"/></svg>重练选中（${selectedCount}）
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
              <div class="metric"><span>练习次数</span><b>${model.attemptsTotal}</b></div>
              <div class="metric"><span>总用时</span><b>${fmtDuration(model.totalMs)}</b></div>
            </div>
            <div class="hardest">${hardestHtml(model)}</div>
            <div class="card-foot">
              <button class="btn btn-ghost" type="button" data-act="export-csv"><svg aria-hidden="true"><use href="/icons.svg#i-download"/></svg>导出错词 CSV</button>
              <button class="btn btn-ghost" type="button" data-act="export-json"><svg aria-hidden="true"><use href="/icons.svg#i-download"/></svg>导出成绩 JSON</button>
            </div>

            <div class="danger-zone" aria-label="独立危险区">
              <div class="danger-title"><svg aria-hidden="true"><use href="/icons.svg#i-trash"/></svg>独立危险区</div>
              <p class="danger-copy">清除成绩只重置本课句终态与练习历史；删除课程会连同视频与句单一并删除。此操作不进入撤销条。</p>
              <div class="danger-actions">
                <button class="btn btn-ghost confirm-btn" type="button" data-danger="clear-scores">清除全部成绩</button>
                <button class="btn btn-ghost confirm-btn" type="button" data-danger="delete-course">删除课程</button>
              </div>
            </div>
          </section>
        </section>
      </section>
    </main>`
}
