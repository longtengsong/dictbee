/**
 * 设置面板渲染层（纯模板）：播放 / 检查 / 数据三组；由 settings-panel.ts 调用。
 * 改动即存；听写中改口径由听写页在下一句生效（不在本层打断）。
 */
import { resolveRules } from '../core/normalize'
import { LOOP_GAP_MS, LOOP_TIMES, RATES } from '../core/settings'
import type { NormRules } from '../core/types'
import type { SettingsRecord } from '../storage/settings'
import { iconHref } from '../components/icons'

/** 检查四开关元数据：UI 标签按设计稿；N2 是撇号/引号等价。 */
export const RULE_META: ReadonlyArray<{ key: keyof NormRules; name: string; example: string }> = [
  { key: 'n6', name: '大小写等价', example: 'The = the' },
  { key: 'n7', name: '标点剥离', example: 'judge my vow. = judge my vow' },
  { key: 'n2', name: '撇号等价', example: "don’t = don't · ‘ ’ ` → '" },
  { key: 'n8', name: '连字符等价', example: 'co-operate = cooperate' },
]

const esc = (v: string): string =>
  v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

function switchHtml(key: string, on: boolean, disabled = false, label?: string): string {
  const aria = label ? ` aria-label="${esc(label)}"` : ''
  const dis = disabled ? ' disabled' : ''
  return `<button type="button" class="set-switch${on ? ' on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}"${aria} data-set-key="${key}"${dis}><span class="knob" aria-hidden="true"></span></button>`
}

export function ruleRowsHtml(rules: NormRules, strict = false): string {
  return RULE_META.map(
    ({ key, name, example }) => `
      <div class="set-row">
        <div class="set-txt"><b>${esc(name)}</b><small>${esc(example)}</small></div>
        ${switchHtml(`normRules.${key}`, rules[key] === true, strict, name)}
      </div>`,
  ).join('')
}

function segGroupHtml(
  key: 'loopTimes' | 'loopGapMs' | 'rate',
  values: readonly number[],
  current: number,
): string {
  const aria =
    key === 'loopTimes' ? '循环档位' : key === 'loopGapMs' ? '循环间停（毫秒）' : '默认速度'
  return `<div class="seg set-seg" role="radiogroup" aria-label="${aria}">${values
    .map((n) => {
      const label = key === 'loopTimes' && n === 0 ? '∞' : key === 'rate' ? `${n}×` : String(n)
      const val = key === 'rate' ? n.toFixed(2) : String(n)
      return `<button type="button" class="tool${n === current ? ' on' : ''}" role="radio" aria-checked="${n === current ? 'true' : 'false'}" data-set-key="${key}" data-set-val="${val}" data-nofocus>${label}</button>`
    })
    .join('')}</div>`
}

export function shellHtml(): string {
  return '<div class="settings-scrim" data-set-act="close" aria-hidden="true"></div><section class="settings-panel paper-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabindex="-1"></section>'
}

/** 面板模板（open() 时按当前记录拼装；纯函数）。 */
export function panelHtml(rec: SettingsRecord): string {
  const rules = resolveRules(rec.normRules)
  return `
    <header class="set-head">
      <h2 id="settings-title"><svg><use href="${iconHref('i-gear')}"/></svg>设置</h2>
      <button type="button" class="icon-btn" data-set-act="close" aria-label="关闭设置"><svg><use href="${iconHref('i-x')}"/></svg></button>
    </header>
    <p class="dialog-subhead"><b>改动即时保存并生效。</b>听写中调整口径与播放参数时，当前句保持原样，<b>下一句生效</b>。</p>
    <div class="set-body">
      <section class="set-sec" aria-labelledby="playback-title">
        <h3 id="playback-title">播放</h3>
        <div class="set-row">
          <div class="set-txt"><b>循环档位</b><small>与屏内控制条同一集合；∞ 表示不自动停止。</small></div>
          ${segGroupHtml('loopTimes', LOOP_TIMES, rec.loopTimes)}
        </div>
        <div class="set-row">
          <div class="set-txt"><b>循环间停</b><small>两次重播之间的静默气口。</small></div>
          ${segGroupHtml('loopGapMs', LOOP_GAP_MS, rec.loopGapMs)}
        </div>
        <div class="set-row">
          <div class="set-txt"><b>默认速度</b><small>新进入课程时使用；屏内可临时调整。</small></div>
          ${segGroupHtml('rate', RATES, rec.rate)}
        </div>
      </section>
      <section class="set-sec" aria-labelledby="judge-title">
        <h3 id="judge-title">检查</h3>
        <div class="set-row">
          <div class="set-txt"><b>填满自动检查</b><small>整句填满且全对时自动检查；关闭后手动回车检查。</small></div>
          ${switchHtml('autoJudge', rec.autoJudge === true, false, '填满自动检查')}
        </div>
        ${ruleRowsHtml(rules, rec.strictNorm === true)}
        <div class="set-row">
          <div class="set-txt"><b>严格模式</b><small>关闭全部容错等价；大小写、标点、撇号与连字符都必须逐字一致。</small></div>
          ${switchHtml('strictNorm', rec.strictNorm === true, false, '严格模式')}
        </div>
        <p class="effect-note"><svg><use href="${iconHref('i-clock')}"/></svg>规则变更下一句生效 · 答案与输入走同一口径</p>
      </section>
      <section class="set-sec" aria-labelledby="data-title">
        <h3 id="data-title">数据</h3>
        <div class="set-row storage-row">
          <div class="set-txt">
            <b>存储状态</b>
            <small id="storage-status" data-ref="storage-status">正在读取本机存储…</small>
          </div>
          <button type="button" class="btn btn-ghost" data-set-act="request-persist" data-nofocus>申请持久化</button>
        </div>
      </section>
    </div>
    <footer class="dialog-foot">
      <span class="note"><span data-ref="set-saved" role="status" aria-live="polite"></span>改动即存本机浏览器 · 刷新后仍生效</span>
      <button type="button" class="btn btn-primary" data-set-act="close" data-nofocus>完成</button>
    </footer>`
}
