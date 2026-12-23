/**
 * 设置面板渲染层（纯模板，零副作用）：由 screens/settings-panel.ts 调用。
 * 设计稿无对应屏（原型各页 app-bar 的 #settings 锚点），类名以 .set- / .settings-
 * 前缀标注「实现补充」；样式在 styles/screens/settings.css（tokens 复用）。
 *
 * 入口-功能对账（settings store 全字段，收尾批次 A 验收）：
 *   normRules → N2–N9 开关组 + 恢复默认（N1/N10 常开无开关位，§5.1）
 *   loopTimes / loopGapMs → 分段选择｜autoSubmit(D6) → 开关
 *   defaultMode(D9) → 分段（逐词填空 / 整句输入两档可选，默认整句输入）
 *   autoReplay → 开关（判定页读者）｜maskOn → 豁免：全仓无读取方（批次报告）。
 */
import { resolveRules } from '../core/normalize'
import type { NormRules } from '../core/types'

/** 设置变更广播事件名（settings-panel 发，dictation/verdict 收） */
export const SETTINGS_EVENT = 'dictbee:settings'

/** 循环次数档位（0 = ∞，与听写页遮罩面板 .seg 同口径） */
export const LOOP_TIMES = [1, 2, 3, 0] as const
/** 循环间停档位（ms，600 = 默认） */
export const LOOP_GAPS = [300, 600, 1000, 1500] as const

/** 归一化规则开关元数据（N1/N10 常开无开关位，§5.1；名称/示例照 mvp.md 口径） */
export const RULE_META: ReadonlyArray<{ key: keyof NormRules; name: string; example: string }> = [
  { key: 'n2', name: 'N2 弯引号 / 反引号', example: `’ ‘ \` → '；“ ” → "` },
  { key: 'n3', name: 'N3 缩写展开（默认关）', example: "开启后 don't = do not · 关 = 缩写一体一槽" },
  { key: 'n4', name: 'N4 缩写展开 · 口语', example: 'gonna = going to · wanna = want to' },
  { key: 'n5', name: 'N5 填充词剔除', example: 'um / uh / er / ah / hmm' },
  { key: 'n6', name: 'N6 大小写', example: 'The = the' },
  { key: 'n7', name: 'N7 标点剥离', example: "词内/词间标点全去，保留 ' 与 -" },
  { key: 'n8', name: 'N8 连字符', example: 'co-operate = cooperate' },
  { key: 'n9', name: 'N9 数字等价', example: '2 = two（仅单词对单词）' },
]

const esc = (v: string): string =>
  v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

/** 开关按钮（role=switch；aria-checked 驱动样式，44px 触屏点击区） */
function switchHtml(key: string, on: boolean): string {
  return `<button type="button" class="set-switch" role="switch" aria-checked="${on ? 'true' : 'false'}" data-set-key="${key}"><span class="knob" aria-hidden="true"></span></button>`
}

/** 归一化规则开关组（N2–N9，aria-checked 同 settings.normRules） */
export function ruleRowsHtml(rules: NormRules): string {
  return RULE_META.map(
    ({ key, name, example }) => `
      <div class="set-row">
        <div class="set-txt"><b>${esc(name)}</b><small>${esc(example)}</small></div>
        ${switchHtml(`normRules.${key}`, rules[key] === true)}
      </div>`,
  ).join('')
}

/** 分段选择组（循环次数 / 循环间停；loopTimes 的 0 → ∞） */
export function segGroupHtml(key: 'loopTimes' | 'loopGapMs', values: readonly number[], current: number): string {
  const aria = key === 'loopTimes' ? '循环次数' : '循环间停（毫秒）'
  return `<div class="seg set-seg" role="radiogroup" aria-label="${aria}">${values
    .map((n) => {
      const label = key === 'loopTimes' && n === 0 ? '∞' : String(n)
      return `<button type="button" role="radio" aria-checked="${n === current ? 'true' : 'false'}" data-set-key="${key}" data-set-val="${n}" data-nofocus class="${n === current ? 'on' : ''}">${label}${
        key === 'loopGapMs' ? '<small>ms</small>' : ''
      }</button>`
    })
    .join('')}</div>`
}

/** 规则开关补丁（纯函数）：翻转副本里的指定位，其余不动 */
export function applyRulePatch(rules: NormRules, key: keyof NormRules): NormRules {
  return { ...rules, [key]: !(rules[key] === true) }
}

/** 浮层壳（controller 建浮层时用；panelHtml 填进 .settings-panel）：dialog 语义 + scrim */
export function shellHtml(): string {
  return '<div class="settings-scrim" data-set-act="close" aria-hidden="true"></div><section class="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-title"></section>'
}

/** 整屏面板模板（open() 时按当前记录拼装；纯函数） */
export function panelHtml(rec: {
  normRules: Partial<NormRules>
  loopTimes: number
  loopGapMs: number
  autoSubmit: boolean
  defaultMode: string
  autoReplay: boolean
}): string {
  const rules = resolveRules(rec.normRules)
  return `
    <header class="set-head">
      <h2 id="settings-title"><svg><use href="/icons.svg#i-gear"/></svg>设置</h2>
      <button type="button" class="icon-btn" data-set-act="close" aria-label="关闭设置"><svg><use href="/icons.svg#i-x"/></svg></button>
    </header>
    <div class="set-body">
      <section class="set-sec" aria-labelledby="set-h-listen">
        <h3 id="set-h-listen">听写</h3>
        <div class="set-row">
          <div class="set-txt"><b>自动交卷</b><small>填满且全对时自动交卷并进入判定（D6）。关掉后需手动点「交卷判定」。</small></div>
          ${switchHtml('autoSubmit', rec.autoSubmit === true)}
        </div>
        <div class="set-row">
          <div class="set-txt"><b>听写模式</b><small>听写默认模式（D9）。默认整句输入，可切换逐词填空。</small></div>
          <div class="seg set-seg" role="radiogroup" aria-label="听写模式（D9）">
            <button type="button" role="radio" aria-checked="${rec.defaultMode === 'cloze' ? 'true' : 'false'}" data-set-key="defaultMode" data-set-val="cloze" data-nofocus class="${rec.defaultMode === 'cloze' ? 'on' : ''}">逐词填空</button>
            <button type="button" role="radio" aria-checked="${rec.defaultMode === 'free-text' ? 'true' : 'false'}" data-set-key="defaultMode" data-set-val="free-text" data-nofocus class="${rec.defaultMode === 'free-text' ? 'on' : ''}">整句输入</button>
          </div>
        </div>
        <div class="set-row">
          <div class="set-txt"><b>循环次数</b><small>每句自动重播次数（∞ = 不自动停，遮罩面板可临时改）。</small></div>
          ${segGroupHtml('loopTimes', LOOP_TIMES, rec.loopTimes)}
        </div>
        <div class="set-row">
          <div class="set-txt"><b>循环间停</b><small>两次重播之间的静默间隔。</small></div>
          ${segGroupHtml('loopGapMs', LOOP_GAPS, rec.loopGapMs)}
        </div>
        <div class="set-row">
          <div class="set-txt"><b>判定失败自动重播</b><small>判定页判失败后自动重播本句，方便对照改错（可关）。</small></div>
          ${switchHtml('autoReplay', rec.autoReplay === true)}
        </div>
      </section>
      <section class="set-sec" aria-labelledby="set-h-rules">
        <h3 id="set-h-rules">判定口径 · 归一化规则</h3>
        <p class="set-note">答案与你的输入走同一管道：关掉的规则对两侧同时失效，不影响公平判定。N3 缩写展开默认关：缩写按一个词计槽（don't/let's 各 1 槽）；开启后按展开后的词数计（do not = 2 槽）。改动即存并即时生效；听写进行中改规则会按新口径重建当前句槽位。</p>
        ${ruleRowsHtml(rules)}
        <div class="set-foot">
          <button type="button" class="btn btn-sm btn-ghost" data-set-act="reset-rules" data-nofocus>恢复默认规则</button>
          <span class="set-saved" data-ref="set-saved" role="status" aria-live="polite"></span>
        </div>
      </section>
      <p class="set-footnote">改动即存本机浏览器（IndexedDB · settings），刷新与重开浏览器后仍生效。</p>
    </div>`
}
