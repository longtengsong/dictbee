/**
 * #/dev/free-text —— B2 FreeTextInput 验收屏（§7.2 同 #/dev/player：仅 dev build 注入，
 * 不进产品路由；B3 接线前的人工走查入口）。
 *
 * 验收项：正确句 → 检查 → 全绿；含错句 → 错词标红带「输入 → 正确词」提示、漏词标黄、多余词划线；
 * 点「重写」清空重输；Enter 提交 / Shift+Enter 无行为 / 中文输入法 composition 期间 Enter 不触发检查。
 */
import '../styles/screens/dev-player.css'
import type { View } from '../router'
import { resolveRules } from '../core/normalize'
import { getSettings } from '../storage/repo'
import type { FreeTextJudge } from '../core/free-text'
import { FreeTextInput } from './free-text-input'

const PRESETS = [
  'Where is the bee?',
  'She has already finished her homework.',
  "Don't stop, let's go!",
]

export const devFreeTextView: View = (root) => {
  let ft: FreeTextInput | null = null
  let checks = 0

  root.innerHTML = `
    <div class="dev-wrap">
      <div class="card dev-row">
        <span class="dev-label">答案句</span>
        <select id="dev-ftx-preset" class="dev-input dev-grow"></select>
        <input id="dev-ftx-answer" class="dev-input dev-grow" type="text" placeholder="或自填答案句" />
        <button id="dev-ftx-load" class="btn btn-primary">载入该句</button>
      </div>
      <div class="card dev-col">
        <span class="dev-label">FreeTextInput（整句输入 · Enter 或「检查」判定 · 检查后锁定可「重写」重输）</span>
        <div id="dev-ftx-host"></div>
      </div>
      <div class="card dev-col">
        <span class="dev-label">事件日志（onChecked / onChange · 第 n 次检查计数不清零）</span>
        <pre id="dev-ftx-log" class="dev-log"></pre>
      </div>
    </div>`

  const $ = <T extends Element>(sel: string): T => {
    const el = root.querySelector<T>(sel)
    if (!el) throw new Error(`dev/free-text 缺节点 ${sel}`)
    return el
  }
  const host = $<HTMLElement>('#dev-ftx-host')
  const answerIn = $<HTMLInputElement>('#dev-ftx-answer')
  const preset = $<HTMLSelectElement>('#dev-ftx-preset')
  const logEl = $<HTMLElement>('#dev-ftx-log')
  const lines: string[] = []
  const log = (msg: string): void => {
    lines.unshift(msg)
    if (lines.length > 40) lines.pop()
    logEl.textContent = lines.join('\n')
  }

  const load = (text: string): void => {
    if (!text.trim()) return
    ft?.load(text)
    log(`load「${text}」`)
  }

  preset.innerHTML = PRESETS.map((p, i) => `<option value="${i}">${p}</option>`).join('')
  $<HTMLButtonElement>('#dev-ftx-load').addEventListener('click', () => load(answerIn.value.trim() || PRESETS[Number(preset.value)]))
  preset.addEventListener('change', () => {
    answerIn.value = PRESETS[Number(preset.value)]
    load(answerIn.value)
  })

  // B3 接线前用默认归一化规则；接入后走 settings.normRules（此处仅 dev 走查，不落库）
  void getSettings()
    .catch(() => null)
    .then((st) => {
      ft = new FreeTextInput(host, resolveRules(st?.normRules), {
        onChange: () => log(`onChange state.checked=${String(ft?.state.checked)} value="${ft?.state.value ?? ''}"`),
        onChecked: (r: FreeTextJudge) => {
          checks++ // 只做走查展示，不持久化（attempts 归 B3 doSubmit 层）
          log(
            `onChecked 第 ${checks} 次 · ${r.passed ? 'PASSED' : 'FAIL'} · 对 ${r.correctCount} 错 ${r.wrongCount} 漏 ${r.missedCount} 多 ${r.extraCount} · wordAttempts ${r.wordAttempts.length}`,
          )
        },
      })
      answerIn.value = PRESETS[0]
      load(PRESETS[0])
    })
}
