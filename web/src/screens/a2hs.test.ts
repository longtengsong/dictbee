/**
 * A2HS 纯判定单测（批次 B）：侧栏安装入口三形态的判定口径。
 * 事件捕获 / prompt 副作用属 DOM 集成面，由无头浏览器走查（Chromium 派发合成
 * beforeinstallprompt），此处只钉纯函数防回归。
 */
import { describe, expect, it } from 'vitest'
import { currentInstallEntry, installEntryOf, isIos } from './a2hs'

describe('A2HS 侧栏入口形态（installEntryOf / isIos）', () => {
  it('node 单测环境（无 window / 无事件）→ currentInstallEntry 降级 hidden，不抛错', () => {
    expect(currentInstallEntry()).toBe('hidden')
  })
  it('iOS Safari：无 beforeinstallprompt → manual（分享 → 添加到主屏幕 引导）', () => {
    expect(installEntryOf({ standalone: false, promptable: false, ios: true })).toBe('manual')
    expect(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15')).toBe(true)
    expect(isIos('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15')).toBe(true)
  })

  it('iPadOS 13+ 桌面 UA 靠触摸点数识别；桌面 Chrome / Firefox / Windows 不误判', () => {
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/16.0 Safari', 5)).toBe(
      true,
    )
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0')).toBe(false)
    expect(isIos('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0', 2)).toBe(false)
  })

  it('standalone（已安装运行）→ 不出入口，两个事件源都齐也不出', () => {
    expect(installEntryOf({ standalone: true, promptable: true, ios: true })).toBe('hidden')
    expect(installEntryOf({ standalone: true, promptable: false, ios: false })).toBe('hidden')
  })

  it('Chromium 捕获到事件 → prompt 一键安装；非 iOS 且无事件 → hidden（不给装不了的假按钮）', () => {
    expect(installEntryOf({ standalone: false, promptable: true, ios: false })).toBe('prompt')
    expect(installEntryOf({ standalone: false, promptable: false, ios: false })).toBe('hidden')
  })
})
