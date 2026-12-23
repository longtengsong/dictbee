/**
 * 设置面板控制器（收尾批次 A · P0）：顶栏齿轮的死链出口（原 href="#/home"）收编为真
 * 设置面板 —— 右侧滑入浮层（role=dialog），样式复用 tokens / app.css 公共件，深浅色随系统。
 * 模板纯函数在 ./settings-view（可单测）；样式在 styles/screens/settings.css。
 *
 * 数据面只走 storage 公开 API（getSettings / setSetting），改动即写 settings store；
 * 写入后广播 SETTINGS_EVENT（CustomEvent，detail=完整记录），挂载中的听写/判定屏监听生效：
 * 听写 = 循环参数即时重设 + 归一化规则重建当前句槽位；判定 = autoReplay 即时生效。
 */
import '../styles/screens/settings.css'
import { DEFAULT_NORM_RULES, resolveRules } from '../core/normalize'
import type { NormRules } from '../core/types'
import { getSettings, setSetting } from '../storage/repo'
import type { SettingsRecord } from '../storage/repo'
import { SETTINGS_EVENT, applyRulePatch, panelHtml, shellHtml } from './settings-view'

// ---------- 控制器（浮层只建一份；gear 触发） ----------

let root: HTMLDivElement | null = null
let rec: SettingsRecord | null = null
let savedTimer = 0
let lastFocus: HTMLElement | null = null

function panelEl(): HTMLElement | null {
  return root?.querySelector<HTMLElement>('.settings-panel') ?? null
}

function broadcast(): void {
  if (!rec) return
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { ...rec, normRules: { ...rec.normRules } } }))
}

/** 控件态就地同步（不整面板重渲染，避免焦点/滚动丢失） */
function syncControls(): void {
  if (!root || !rec) return
  const rules = resolveRules(rec.normRules)
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-set-key]'))) {
    const key = el.dataset.setKey ?? ''
    const on = key.startsWith('normRules.')
      ? rules[key.slice(10) as keyof NormRules] === true
      : key === 'autoSubmit'
        ? rec.autoSubmit === true
        : key === 'autoReplay'
          ? rec.autoReplay === true
          : key === 'defaultMode'
            ? rec.defaultMode === el.dataset.setVal
            : key === 'loopTimes'
              ? rec.loopTimes === Number(el.dataset.setVal)
              : key === 'loopGapMs'
                ? rec.loopGapMs === Number(el.dataset.setVal)
                : false
    el.setAttribute('aria-checked', on ? 'true' : 'false')
    el.classList.toggle('on', on)
  }
}

function flashSaved(): void {
  const el = root?.querySelector<HTMLElement>('[data-ref="set-saved"]')
  if (!el) return
  el.textContent = '已保存 ✓'
  window.clearTimeout(savedTimer)
  savedTimer = window.setTimeout(() => {
    el.textContent = ''
  }, 1400)
}

/** 单点写入：算新值 → setSetting 即存 → 内存记录同步 → 广播 → 控件同步 + 已保存角标 */
async function handleToggle(key: string, el: HTMLElement): Promise<void> {
  if (!rec) return
  if (key.startsWith('normRules.')) {
    const rk = key.slice(10) as keyof NormRules
    rec.normRules = applyRulePatch(resolveRules(rec.normRules), rk)
    await setSetting('normRules', { ...rec.normRules })
  } else if (key === 'loopTimes' || key === 'loopGapMs') {
    const v = Number(el.dataset.setVal ?? '')
    if (!Number.isFinite(v)) return
    if (key === 'loopTimes') rec.loopTimes = v
    else rec.loopGapMs = v
    await setSetting(key, v)
  } else if (key === 'defaultMode') {
    rec.defaultMode = el.dataset.setVal === 'free-text' ? 'free-text' : 'cloze'
    await setSetting('defaultMode', rec.defaultMode)
  } else if (key === 'autoSubmit' || key === 'autoReplay') {
    const v = !(rec[key] === true)
    rec[key] = v
    await setSetting(key, v)
  } else {
    return
  }
  broadcast()
  syncControls()
  flashSaved()
}

function close(): void {
  if (!root) return
  root.classList.remove('open')
  root.addEventListener(
    'transitionend',
    () => {
      if (root && !root.classList.contains('open')) root.hidden = true
    },
    { once: true },
  )
  document.getElementById('settings-btn')?.setAttribute('aria-expanded', 'false')
  lastFocus?.focus()
  lastFocus = null
}

async function open(): Promise<void> {
  if (!root) return
  lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  rec = await getSettings() // 打开即拉全量（含 normRules 补全），控件以存储为准
  panelEl()!.innerHTML = panelHtml(rec)
  root.hidden = false
  requestAnimationFrame(() => root!.classList.add('open')) // 下一帧再挂过渡类，侧滑动画成立
  document.getElementById('settings-btn')?.setAttribute('aria-expanded', 'true')
  panelEl()?.querySelector<HTMLElement>('button:not([disabled])')?.focus()
}

/** 简易焦点圈：Tab 循环在面板内（dialog 焦点陷阱） */
function trapTab(ev: KeyboardEvent): void {
  const panel = panelEl()
  if (!panel) return
  const items = Array.from(panel.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input')).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault()
    last.focus()
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault()
    first.focus()
  }
}

export function initSettingsPanel(): void {
  const gear = document.getElementById('settings-btn')
  if (!gear || root) return
  root = document.createElement('div')
  root.className = 'settings-root'
  root.hidden = true
  root.innerHTML = shellHtml()
  document.body.appendChild(root)

  gear.addEventListener('click', () => {
    if (root!.classList.contains('open')) close()
    else void open()
  })

  root.addEventListener('click', (ev) => {
    const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-set-act],[data-set-key]')
    if (!t) return
    const act = t.dataset.setAct
    if (act === 'close') return close()
    if (act === 'reset-rules') {
      if (!rec) return
      rec.normRules = { ...DEFAULT_NORM_RULES }
      void setSetting('normRules', { ...rec.normRules }).then(() => {
        broadcast()
        syncControls()
        flashSaved()
      })
      return
    }
    if (t.dataset.setKey && !t.hasAttribute('disabled')) void handleToggle(t.dataset.setKey, t)
  })

  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation()
      close()
    } else if (ev.key === 'Tab') {
      trapTab(ev)
    }
  })
}
