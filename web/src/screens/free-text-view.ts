/**
 * B2 · 整句自由模式渲染层（纯模板，零副作用，照 dictation-view 风格）。
 * alignOpsHtml：AlignOp[] → diff 行 html，四类 op 复用 app.css 既有判定色
 * （.w-ok/.w-bad/.w-miss/.w-extra，app.css 词级 diff 段）：
 *  - match  → 原文绿章；
 *  - wrong  → 用户词红章 + 拼写提示「输入 → 正确词」（.w-fix 不吃 .w-bad 的删除线）；
 *  - miss   → 缺失词（答案词）高亮 + 「漏」角标；
 *  - extra  → 多余词划线 + 「多余」角标。
 * AlignOp 只带索引，token 文案由调用方回查（OpTokens），故渲染签名带第二参。
 */
import type { AlignOp } from '../core/types'
import type { FreeTextJudge } from '../core/free-text'

export const esc = (v: string): string =>
  v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)

/** diff 行渲染的 token 文案回查表（归一化 token，与 ops 的 idx 配套） */
export interface OpTokens {
  answer: readonly string[]
  input: readonly string[]
}

/** diff 行（.diff-line 一行流式排布，四态章各一 span.w） */
export function alignOpsHtml(ops: readonly AlignOp[], t: OpTokens): string {
  return ops
    .map((op): string => {
      switch (op.kind) {
        case 'match':
          return `<span class="w w-ok">${esc(t.answer[op.answerIdx] ?? '')}</span>`
        case 'wrong': {
          const bad = t.input[op.inputIdx] ?? ''
          const fix = t.answer[op.answerIdx] ?? ''
          return `<span class="w w-bad" aria-label="错词 ${esc(bad)}，应为 ${esc(fix)}">${esc(bad)}<i class="w-fix">${esc(bad)} → ${esc(fix)}</i></span>`
        }
        case 'miss':
          return `<span class="w w-miss" aria-label="漏词 ${esc(t.answer[op.answerIdx] ?? '')}">${esc(t.answer[op.answerIdx] ?? '')}<i class="mark">漏</i></span>`
        case 'extra':
          return `<span class="w w-extra" aria-label="多余词 ${esc(t.input[op.inputIdx] ?? '')}">${esc(t.input[op.inputIdx] ?? '')}<i class="mark">多余</i></span>`
      }
    })
    .join('')
}

/** 检查按钮禁用判据（纯函数）：未输入（纯空白也算未输入）或已检查锁定 → 禁用 */
export const checkDisabled = (value: string, checked: boolean): boolean =>
  checked || value.trim().length === 0

/** 输入区下脚（检查/重写两钮）：检查钮未输入禁用；重写钮仅检查后出现 */
export function footHtml(value: string, checked: boolean): string {
  return `
    <button class="btn btn-sm btn-primary" type="button" data-act="check" data-nofocus data-ref="check-btn"${checkDisabled(value, checked) ? ' disabled' : ''}>检查</button>
    <button class="btn btn-sm btn-ghost" type="button" data-act="rewrite" data-nofocus data-ref="rewrite-btn"${checked ? '' : ' hidden'}>重写</button>`
}

/** 状态 chip：未检查给输入引导，检查后给结论（passed / n 处） */
export function statusChipHtml(checked: boolean, r: FreeTextJudge | null): string {
  if (!checked || r === null) return '整句输入，回车或点「检查」判定'
  if (r.passed) return '通过 · 逐词全对'
  const n = r.wrongCount + r.missedCount + r.extraCount
  return `未通过 · ${n} 处（错 ${r.wrongCount} · 漏 ${r.missedCount} · 多 ${r.extraCount}）`
}

/** 计数图例（对/错/漏/多 chips，判定色圆点照 verdict diff 卡口径） */
export function legendChipsHtml(r: FreeTextJudge): string {
  const chip = (color: string, label: string): string =>
    `<span class="chip"><span class="dot" style="background:${color}"></span>${label}</span>`
  return [
    chip(r.correctCount > 0 ? 'var(--good)' : 'var(--line)', `对 ${r.correctCount}`),
    chip(r.wrongCount > 0 ? 'var(--bad)' : 'var(--line)', `错 ${r.wrongCount}`),
    chip(r.missedCount > 0 ? 'var(--miss)' : 'var(--line)', `漏 ${r.missedCount}`),
    chip(r.extraCount > 0 ? 'var(--muted)' : 'var(--line)', `多 ${r.extraCount}`),
    r.passed ? '<span class="chip chip-good">一字不差 · 过</span>' : '<span class="chip chip-honey">点「重写」清空重输</span>',
  ].join('')
}
