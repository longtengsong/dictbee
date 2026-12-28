import { describe, expect, it } from 'vitest'
import { panelHtml, ruleRowsHtml, shellHtml } from './settings-view'
import {
  LOOP_GAP_MS as CORE_LOOP_GAP_MS,
  LOOP_TIMES,
  RATES,
  SETTINGS_EVENT,
} from '../core/settings'
import {
  DEFAULT_SETTINGS,
  LOOP_GAP_MS as STORAGE_LOOP_GAP_MS,
  LOOP_TIMES as STORAGE_LOOP_TIMES,
} from '../storage/settings'

describe('settings 模板', () => {
  it('包含播放 / 检查 / 数据三组，不保留听写模式项', () => {
    const html = panelHtml({ ...DEFAULT_SETTINGS })
    expect(html).toContain('aria-labelledby="playback-title"')
    expect(html).toContain('aria-labelledby="judge-title"')
    expect(html).toContain('aria-labelledby="data-title"')
    expect(html).toContain('<h3 id="judge-title">检查</h3>')
    expect(html).toContain('填满自动检查')
    expect(html).not.toContain('判定')
    expect(html).not.toContain('填满自动判分')
    expect(html).not.toContain('听写模式')
    expect(html).not.toContain('defaultMode')
  })

  it('严格模式开启时四个归一化开关 disabled；关闭时可用', () => {
    const strict = panelHtml({ ...DEFAULT_SETTINGS, strictNorm: true })
    const keys = ['n6', 'n7', 'n2', 'n8']
    for (const key of keys) {
      expect(strict).toMatch(new RegExp(`data-set-key="normRules.${key}"[^>]*disabled`))
    }
    const normal = panelHtml({ ...DEFAULT_SETTINGS })
    for (const key of keys) {
      expect(normal).not.toMatch(new RegExp(`data-set-key="normRules.${key}"[^>]*disabled`))
    }
  })

  it('档位选项与 storage 常量一致，循环 0 显示 ∞', () => {
    expect(LOOP_TIMES).toEqual(STORAGE_LOOP_TIMES)
    expect(CORE_LOOP_GAP_MS).toEqual(STORAGE_LOOP_GAP_MS)
    expect(RATES).toEqual([0.75, 1, 1.25])
    const html = panelHtml({ ...DEFAULT_SETTINGS, loopTimes: 0 })
    const infinite = /<button[^>]*data-set-key="loopTimes"[^>]*data-set-val="0"[^>]*>∞<\/button>/.exec(html)?.[0] ?? ''
    const slow = /<button[^>]*data-set-key="rate"[^>]*data-set-val="0\.75"[^>]*>0\.75×<\/button>/.exec(html)?.[0] ?? ''
    expect(infinite).toContain('class="tool on"')
    expect(slow).toContain('class="tool"')
  })

  it('shellHtml 提供遮罩与 role=dialog 弹层；事件名稳定', () => {
    const html = shellHtml()
    expect(html).toContain('data-set-act="close"')
    expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="settings-title"')
    expect(SETTINGS_EVENT).toBe('dictbee:settings')
  })

  it('ruleRowsHtml 只输出四个归一化开关，strict 统一禁用', () => {
    const normal = ruleRowsHtml({ n2: true, n6: false, n7: true, n8: false })
    expect(normal).toContain('data-set-key="normRules.n6"')
    expect(normal).toContain('aria-checked="true"')
    expect(normal).toContain('aria-checked="false"')
    expect(normal).not.toContain('data-set-key="normRules.n3"')
    const strict = ruleRowsHtml({ n2: true, n6: true, n7: true, n8: true }, true)
    expect(strict).toMatch(/data-set-key="normRules\.n2"[^>]*disabled/)
    expect(strict).toMatch(/data-set-key="normRules\.n8"[^>]*disabled/)
  })

  it('面板数据组只含本机存储，无云端/账号项', () => {
    const html = panelHtml({ ...DEFAULT_SETTINGS })
    expect(html).toContain('aria-labelledby="data-title"')
    expect(html).toContain('data-set-act="request-persist"')
    expect(html).not.toContain('账号')
    expect(html).not.toContain('云端')
  })

  it('panelHtml 默认档位 aria-checked；rate 渲染 1.0× 值', () => {
    const html = panelHtml({ ...DEFAULT_SETTINGS })
    expect(html).toMatch(/aria-checked="true"[\s\S]{0,120}?data-set-key="loopTimes" data-set-val="3"/)
    expect(html).toMatch(/aria-checked="true"[\s\S]{0,120}?data-set-key="loopGapMs" data-set-val="600"/)
    expect(html).toMatch(/aria-checked="true"[\s\S]{0,120}?data-set-key="rate" data-set-val="1\.00"/)
    expect(html).toContain('>1×</button>')
  })

  it('模板中每个 button 只写一个 class 属性', () => {
    const buttons = panelHtml({ ...DEFAULT_SETTINGS }).match(/<button\b[^>]*>/g) ?? []
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      expect((button.match(/ class=/g) ?? [])).toHaveLength(1)
    }
  })

  it('autoJudge / strictNorm 开关语义和数据组文案', () => {
    const html = panelHtml({ ...DEFAULT_SETTINGS, autoJudge: false, strictNorm: false })
    expect(html).toMatch(/aria-checked="false"[\s\S]{0,160}?data-set-key="autoJudge"/)
    expect(html).toMatch(/aria-checked="false"[\s\S]{0,160}?data-set-key="strictNorm"/)
    expect(html).toContain('改动即时保存并生效')
    expect(html).toContain('当前句保持原样')
    expect(html).toContain('下一句生效')
  })

  it('shellHtml hidden 由控制器控制；scrim 可关闭', () => {
    const html = shellHtml()
    expect(html).toContain('class="settings-scrim" data-set-act="close"')
    expect(html).toContain('class="settings-panel paper-dialog"')
    expect(html).toContain('tabindex="-1"')
  })
})
