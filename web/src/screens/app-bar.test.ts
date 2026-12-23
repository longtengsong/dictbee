/**
 * 壳顶栏 data-act 点击委托的单测（node 无 DOM，按 repo 约定只用最小桩钉纯函数口径）：
 * - 结算规则：#bar-slot 槽内最近的 [data-act] 落点才接通屏 onClick；槽外（brand /
 *   #bar-lead 返回键 / 壳齿轮 .bar-actions）一律不接；
 * - 点击落在按钮子元素（svg use / span 文本）也要能落到 [data-act] 祖先。
 * 真实冒泡接线（挂载注册 / resetBar 清理 / 路由重入不累积）属 DOM 集成面，由无头浏览器走查。
 */
import { describe, expect, it } from 'vitest'
import { barActTarget, DEFAULT_BAR_CONTENT } from './app-bar'

/** 桩：closest('[data-act]') 命中自身（真实 DOM 点在按钮本体上） */
function selfAct(act: string): Record<string, unknown> {
  const node: Record<string, unknown> = { dataset: { act } }
  node.closest = () => node
  return node
}

/** 桩：点击落在子元素（svg/span）上，closest 命中给定祖先 */
function childOf(ancestor: unknown): Record<string, unknown> {
  return { closest: () => ancestor, dataset: {} }
}

/** 桩：#bar-slot，contains 按成员身份判定 */
function slotOf(...members: unknown[]): Record<string, unknown> {
  return { contains: (x: unknown) => members.includes(x) }
}

describe('barActTarget（#bar-slot data-act 点击结算）', () => {
  it('点击落在槽内按钮本体（data-act=video）→ 接通并带出 act', () => {
    const btn = selfAct('video')
    expect(barActTarget(btn, slotOf(btn))).toEqual({ el: btn, act: 'video' })
  })

  it('点击落在按钮子元素（svg/span）→ 落到最近 [data-act] 祖先', () => {
    const btn = selfAct('export')
    const span = childOf(btn)
    expect(barActTarget(span, slotOf(btn))).toEqual({ el: btn, act: 'export' })
  })

  it('槽外点击（brand / lead / 壳齿轮）→ 不接，返回 null', () => {
    const gear = selfAct('gear')
    expect(barActTarget(gear, slotOf())).toBeNull()
  })

  it('无 [data-act] 祖先（普通文本/链接）→ null；data-act 空串 → null', () => {
    const btn = selfAct('video')
    expect(barActTarget(childOf(null), slotOf(btn))).toBeNull()
    expect(barActTarget(selfAct(''), slotOf())).toBeNull()
  })

  it('槽缺失（node 环境 / 壳未就绪）→ null，不抛错', () => {
    const btn = selfAct('video')
    expect(barActTarget(btn, null)).toBeNull()
    expect(barActTarget(btn, undefined)).toBeNull()
    expect(barActTarget(btn, 'not-an-element')).toBeNull()
  })

  it('默认壳槽内容（brand + grow + 齿轮）不含任何 data-act → 未注册屏的顶栏点击保持原样', () => {
    expect(DEFAULT_BAR_CONTENT).not.toContain('data-act')
  })
})

describe('dictation / review 顶栏 act（真实屏模板口径钉版）', () => {
  it('dictation 顶栏「展开视频区」chip（data-act=fold）→ 接通屏 onClick 的 fold 分支', () => {
    const btn = selfAct('fold')
    expect(barActTarget(btn, slotOf(btn))).toEqual({ el: btn, act: 'fold' })
  })

  it('review 顶栏「导出成绩 JSON」/「错句重练」（export-json / retry）→ 各自接通；点在 svg 子元素落到 [data-act] 祖先', () => {
    const exp = selfAct('export-json')
    expect(barActTarget(exp, slotOf(exp))).toEqual({ el: exp, act: 'export-json' })
    const retry = selfAct('retry')
    expect(barActTarget(childOf(retry), slotOf(retry))).toEqual({ el: retry, act: 'retry' })
  })
})
