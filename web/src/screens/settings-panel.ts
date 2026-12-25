/**
 * 设置面板控制器：顶栏齿轮打开书口浮层；弹层键盘/焦点语义统一走 openLayer。
 * 数据面只走 storage 公开 API（getSettings / setSetting）；写入后广播 SETTINGS_EVENT。
 */
import '../styles/screens/settings.css'
import type { NormRules } from '../core/types'
import type { PlaybackRate } from '../storage/settings'
import { getSettings, setSetting } from '../storage/repo'
import type { SettingsRecord } from '../storage/repo'
import { SETTINGS_EVENT } from '../core/settings'
import { panelHtml, shellHtml } from './settings-view'
import { openLayer, type LayerHandle } from '../components/dialog'

// ---------- 控制器（浮层只建一份；gear 触发） ----------

let root: HTMLDivElement | null = null
let rec: SettingsRecord | null = null
let savedTimer = 0
let settingsLayer: LayerHandle | null = null

function panelEl(): HTMLElement | null {
  return root?.querySelector<HTMLElement>('.settings-panel') ?? null
}

function broadcast(): void {
  if (!rec) return
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { ...rec, normRules: { ...rec.normRules } } }))
}

/** 控件态就地同步（不整面板重渲染，避免焦点/滚动丢失）。 */
function syncControls(): void {
  if (!root || !rec) return
  const strict = rec.strictNorm === true
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-set-key]'))) {
    const key = el.dataset.setKey ?? ''
    const ruleKey = key.startsWith('normRules.') ? (key.slice(10) as keyof NormRules) : null
    let on = false
    if (ruleKey) {
      on = rec.normRules[ruleKey] === true
      el.toggleAttribute('disabled', strict)
    } else if (key === 'autoJudge') {
      on = rec.autoJudge === true
    } else if (key === 'strictNorm') {
      on = strict
    } else if (key === 'loopTimes' || key === 'loopGapMs') {
      on = rec[key] === Number(el.dataset.setVal)
    } else if (key === 'rate') {
      on = rec.rate === Number(el.dataset.setVal)
    }
    el.setAttribute('aria-checked', on ? 'true' : 'false')
    el.classList.toggle('on', on)
  }
}

function flashSaved(): void {
  showStatus('已保存 ✓')
}

function showStatus(message: string): void {
  const el = root?.querySelector<HTMLElement>('[data-ref="set-saved"]')
  if (!el) return
  window.clearTimeout(savedTimer)
  el.textContent = message
  savedTimer = window.setTimeout(() => {
    if (el.textContent === message) el.textContent = ''
  }, 1400)
}

function formatMb(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '未知'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function refreshStorage(): Promise<void> {
  const el = root?.querySelector<HTMLElement>('[data-ref="storage-status"]')
  if (!el) return
  if (typeof navigator === 'undefined' || !navigator.storage) {
    el.textContent = '本机浏览器不支持存储状态读取'
    return
  }
  try {
    const [persisted, estimate] = await Promise.all([
      navigator.storage.persisted?.() ?? Promise.resolve(false),
      navigator.storage.estimate?.() ?? Promise.resolve({}),
    ])
    el.textContent = `IndexedDB 正常 · 已用 ${formatMb(estimate.usage)} / 配额约 ${formatMb(estimate.quota)} · ${persisted ? '持久化已开启' : '未持久化'}`
  } catch (err) {
    el.textContent = `存储状态读取失败：${err instanceof Error ? err.message : String(err)}`
  }
}

/** 单点写入：算新值 → setSetting 即存 → 内存记录同步 → 广播 → 控件同步。 */
async function handleToggle(key: string, el: HTMLElement): Promise<void> {
  if (!rec) return
  const previous = { ...rec, normRules: { ...rec.normRules } }
  try {
    if (key.startsWith('normRules.')) {
      const rk = key.slice(10) as keyof NormRules
      rec.normRules = { ...rec.normRules, [rk]: !(rec.normRules[rk] === true) }
      await setSetting('normRules', { ...rec.normRules })
    } else if (key === 'autoJudge' || key === 'strictNorm') {
      rec[key] = !(rec[key] === true)
      await setSetting(key, rec[key])
    } else if (key === 'loopTimes' || key === 'loopGapMs') {
      const v = Number(el.dataset.setVal)
      if (Number.isFinite(v)) {
        if (key === 'loopTimes') {
          rec.loopTimes = v as typeof rec.loopTimes
          await setSetting('loopTimes', rec.loopTimes)
        } else {
          rec.loopGapMs = v as typeof rec.loopGapMs
          await setSetting('loopGapMs', rec.loopGapMs)
        }
      }
    } else if (key === 'rate') {
      const v = Number(el.dataset.setVal)
      if (v === 0.75 || v === 1 || v === 1.25) {
        rec.rate = v as PlaybackRate
        await setSetting('rate', rec.rate)
      }
    } else {
      return
    }
  } catch (error) {
    rec = previous
    syncControls()
    showStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  broadcast()
  syncControls()
  flashSaved()
}

async function open(): Promise<void> {
  if (!root) return
  const gear = document.getElementById('settings-btn')
  rec = await getSettings()
  panelEl()!.innerHTML = panelHtml(rec)
  syncControls()
  settingsLayer = openLayer(root, {
    initialFocus: panelEl() ?? undefined,
    returnFocusTo: gear,
    onClose: () => {
      root?.classList.remove('open')
      settingsLayer = null
      document.getElementById('settings-btn')?.setAttribute('aria-expanded', 'false')
    },
  })
  requestAnimationFrame(() => root?.classList.add('open'))
  document.getElementById('settings-btn')?.setAttribute('aria-expanded', 'true')
  void refreshStorage()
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
    if (settingsLayer) settingsLayer.close('cancel')
    else void open()
  })

  root.addEventListener('click', (ev) => {
    const t = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-set-act],[data-set-key]')
    if (!t) return
    const act = t.dataset.setAct
    if (act === 'close') return settingsLayer?.close('ok')
    if (act === 'request-persist') {
      void navigator.storage?.persist?.().then((granted) => {
        void refreshStorage()
        showStatus(granted ? '已开启持久化存储' : '浏览器暂未授予持久化（多次使用后通常会放行）')
      }).catch((error) => {
        showStatus(`持久化申请失败：${error instanceof Error ? error.message : String(error)}`)
      })
      return
    }
    if (t.dataset.setKey && !t.hasAttribute('disabled')) void handleToggle(t.dataset.setKey, t)
  })

}
