/**
 * U8 听写页渲染层用例：同语法句段位展示（CLI v2.1 组标记）。
 * 拆分段 chip / 揭开帧显示「第 n 句(p/c)」；整句未拆保持原文案。纯字符串模板，无 DOM。
 */
import { describe, expect, it } from 'vitest'
import { barHtml, freeSlotsHtml, leadHtml, partTag, template } from './dictation-view'
import type { Slot, SlotFinal } from '../core/types'

const slots: Slot[] = [
  { index: 0, answer: 'where', key: 'where', width: 5 },
  { index: 1, answer: 'is', key: 'is', width: 2 },
  { index: 2, answer: 'the', key: 'the', width: 3 },
]
const fillView = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  slots,
  texts: ['', '', ''],
  skipped: [false, false, false],
  cur: 0,
  typing: '',
  finals: null,
  ...over,
})

const base = {
  title: 'Seed Lesson',
  segIndex: 2, // 展示为「第 3 句」
  segText: 'Hello world.',
  loopGapMs: 400,
  rateLabel: '变速 1.0x',
  setId: 'set-1',
}

describe('听写页 · 同语法句段位', () => {
  it('partTag：整句未拆 → 空串；partCount=1 不标；拆分段 → (n/m)', () => {
    expect(partTag({})).toBe('')
    expect(partTag({ partIndex: 1, partCount: 1 })).toBe('')
    expect(partTag({ partIndex: 2, partCount: 3 })).toBe('(2/3)')
  })

  it('拆分段：chip 与揭开帧都带段位「第 3 句(2/3)」', () => {
    const html = template({ ...base, partIndex: 2, partCount: 3 })
    expect(html).toContain('第 3 句(2/3) · 听写中')
    expect(html).toContain('<span>第 3 句(2/3)</span>') // 揭开帧 pg-head
  })

  it('未拆句保持原文案「第 3 句 · 听写中」', () => {
    expect(template(base)).toContain('第 3 句 · 听写中')
  })
})

describe('听写页 · 控制条循环间停（gap-label 文案 + gap-seg 档位容器）', () => {
  it('.player-controls：间停文案带 data-ref="gap-label"（patchChrome 局部刷新的落点），初始值来自 loopGapMs', () => {
    const html = template(base)
    expect(html).toContain('<span class="pc-label" data-ref="gap-label">循环间停 400ms</span>')
  })

  it('.player-controls：loop-seg（循环次数）与 gap-seg（间停档位）两只容器并排，按钮由编排层注入', () => {
    const html = template(base)
    expect(html).toContain('<div class="seg" data-ref="loop-seg"></div>')
    expect(html).toContain('<div class="seg" data-ref="gap-seg"></div>')
    expect(html).not.toContain('data-gap') // 档位按钮不静态写死，与循环次数同款由 render 注入
  })
})

describe('听写页 · 播放器卡与控制条（遮挡区 + 播放控件迁移）', () => {
  it('.player-card：.video-hit 点按层 + .mask-region 区域遮挡层（仅遮用户设置的遮挡区）', () => {
    const html = template(base)
    expect(html).toContain('<div class="video-hit" data-act="toggle" data-nofocus role="button" aria-label="播放/暂停"></div>')
    expect(html).toContain('<div class="mask-region" data-ref="mask-region" aria-hidden="true"></div>')
  })

  it('全屏遮罩面板已删除（默认不遮挡：没设置遮挡区就整幅画面可见），.mask/.wave/mask-title 不再出现', () => {
    const html = template(base)
    expect(html).not.toMatch(/<div class="mask["\s]/) // 全屏遮罩面板（.mask）不再存在；.mask-region 是独立类名不误伤
    expect(html).not.toContain('mask-title')
    expect(html).not.toContain('class="wave"')
    expect(html).not.toContain('画面已遮罩') // 旧面板文案
    expect(html).not.toContain('练习时默认遮住') // 旧「默认遮住」口径（现为默认不遮挡）
  })

  it('.player-controls：播放/暂停 + 重播 + 减速 + 变速 + 状态 + 循环/间停 + 遮挡区入口', () => {
    const html = template(base)
    expect(html).toContain('<div class="player-controls" data-nofocus>')
    for (const ref of ['pp-use', 'rate-label', 'player-status', 'loop-seg', 'gap-seg', 'gap-label', 'mask-edit-btn']) {
      expect(html).toContain(`data-ref="${ref}"`)
    }
    expect(html).toContain('data-act="replay"')
    expect(html).toContain('data-act="slow"')
    expect(html).toContain('data-act="speed"')
    expect(html).toContain('data-act="mask-edit"')
    expect(html).toContain('data-act="mask-edit" data-nofocus data-ref="mask-edit-btn"') // 入口与 ref 同一节点（patchChrome 揭/藏）
  })

  it('重播/减速/变速在模板中各只出现一次（已从拇指区移走）', () => {
    const html = template(base)
    for (const act of ['replay', 'slow', 'speed']) {
      expect(html.split(`data-act="${act}"`).length - 1).toBe(1)
    }
  })

  it('toggle 出现两次：.video-hit 点按层 + 控制条播放钮', () => {
    const html = template(base)
    expect(html.split('data-act="toggle"').length - 1).toBe(2)
  })

  it('H4 文案：拇指钮 small「看原文 = 记放弃」；揭开帧 banner「原文即答案。看一眼 = 最高档提示 H4，本句将记为「已放弃」。」', () => {
    const html = template(base)
    const thumb = html.slice(html.indexOf('<div class="thumb-zone">'))
    expect(thumb).toContain('<b>看一眼 H4</b><small>看原文 = 记放弃</small>')
    expect(html).toContain('<span>原文即答案。看一眼 = 最高档提示 H4，本句将记为「已放弃」。</span>')
    expect(html).not.toContain('画面即原文 = 整句答案') // 旧 banner 文案
  })

  it('拇指区只保留逐词四钮 H2/H3/看一眼/交卷；整句三钮（检查/重写/下一句）已删，不再有播放控件', () => {
    const html = template(base)
    const thumb = html.slice(html.indexOf('<div class="thumb-zone">'))
    expect(thumb).toContain('data-act="h2"')
    expect(thumb).toContain('data-act="h3"')
    expect(thumb).toContain('data-act="peek"')
    expect(thumb).toContain('data-act="submit"')
    // 整句模式操作全走键盘（回车=判分、检查态 空格/回车=下一句、退格=重写）：拇指区不再有任何整句按钮
    expect(thumb).not.toContain('data-act="check"')
    expect(thumb).not.toContain('data-act="rewrite"')
    expect(thumb).not.toContain('data-act="next-seg"')
    expect(thumb).not.toContain('check-btn')
    expect(thumb).not.toContain('rewrite-btn')
    expect(thumb).not.toContain('next-btn')
    expect(thumb).not.toContain('data-act="replay"')
    expect(thumb).not.toContain('data-act="slow"')
    expect(thumb).not.toContain('data-act="speed"')
    // 四钮仍逐字保留（逐词 cloze 模式零改动）
    expect(thumb.match(/<button class="tbtn/g)).toHaveLength(4)
  })
})

describe('听写页 · 顶栏件收编壳 app-bar（收尾批次 A 单顶栏统一）', () => {
  it('template 不再自绘第二条顶栏（.dict-bar 移入壳槽位）', () => {
    expect(template(base)).not.toContain('dict-bar')
    expect(template(base)).not.toContain('返回素材库') // 返回键归 leadHtml（壳 #bar-lead）
  })

  it('leadHtml：返回键带返回素材库 aria-label', () => {
    expect(leadHtml()).toContain('aria-label="返回素材库"')
    expect(leadHtml()).toContain('i-back')
  })

  it('barHtml：crumb + 进度 + 统计/待核对徽章/复盘出口，ref 与 patchChrome 对齐', () => {
    const html = barHtml(base)
    expect(html).toContain('听写')
    expect(html).toContain('Seed Lesson')
    expect(html).toContain('data-ref="prog"')
    expect(html).toContain('data-ref="chip-stat"')
    expect(html).toContain('data-ref="badge"')
    expect(html).toContain('href="#/sentences/set-1"') // 待核对徽章出口
    expect(html).toContain('href="#/review/set-1"') // 结束并复盘出口
    expect(html).toContain('data-ref="unfold-btn"')
  })

  it('template 不再含整句模式三钮（检查/重写/下一句）及其 data-ref（B3 修订：整句操作全走键盘）', () => {
    const html = template(base)
    for (const act of ['check', 'rewrite', 'next-seg']) expect(html).not.toContain(`data-act="${act}"`)
    for (const ref of ['check-btn', 'rewrite-btn', 'next-btn']) expect(html).not.toContain(`data-ref="${ref}"`)
    expect(html).toContain('data-ref="cloze-legend"') // 逐词图例挂 ref（整句模式下 patchChrome 藏）
    expect(html).toContain('data-ref="shortcut-bar"') // 整句模式键位提示条（替代三钮的操作说明）
  })
})

describe('听写页 · freeSlotsHtml（B3 整句评分模式槽区：填空无红绿 / 检查后按槽标色；所有槽态带 --n 同一宽度公式）', () => {
  it('填空中：当前槽打字位、已填词中性展示（无色彩类、可点回改 data-rew；属性顺序 class → data-rew → role → style）', () => {
    const html = freeSlotsHtml(fillView({ texts: ['Where', '', ''], cur: 1, typing: 'i' }) as never) as string
    expect(html).toContain('slot-cur')
    expect(html).toContain('typing">i</span>')
    expect(html).toContain('<span class="slot" data-rew="0" role="button" style="--n:5">Where</span>') // 中性已填槽带 --n（min-width 同公式 → 交词前后宽度不变）
    expect(html).not.toContain('slot-ok')
    expect(html).not.toContain('slot-bad')
  })

  it('当前槽固定宽：与 cloze 同形（class → data-cur → style="--n:<槽宽>"，打字区 + 光标包在 .tw 内；无 <s>）', () => {
    const html = freeSlotsHtml(fillView({ texts: ['Where', '', ''], cur: 1, typing: 'is-the-long-typing' }) as never) as string
    expect(html).toContain('<span class="slot slot-cur" data-cur="1" style="--n:2"><span class="tw"><span class="typing">is-the-long-typing</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(html).not.toContain('<s>') // 整句模式无重写删除线
    // 宽度只取答案词长（is → 2），与 typing 长度无关
    const html2 = freeSlotsHtml(fillView({ texts: ['Where', '', ''], cur: 2, typing: '' }) as never) as string
    expect(html2).toContain('<span class="slot slot-cur" data-cur="2" style="--n:3">')
  })

  it('填空中：跳过槽虚线（slot-miss + 跳过角标，带 --n）、未到槽按词长占宽（slot--w --n）', () => {
    const html = freeSlotsHtml(fillView({ texts: ['Where', '', ''], skipped: [false, true, false], cur: -1 }) as never) as string
    expect(html).toContain('<span class="slot slot-miss" data-rew="1" role="button" style="--n:2"><i class="mark">跳过</i></span>')
    expect(html).toContain('<span class="slot slot--w" style="--n:3"></span>')
  })

  it('检查后：对绿 slot-ok / 错红 slot-bad 带正确拼写角标（slot.answer）/ 漏黄 slot-miss（都带 --n）', () => {
    const finals: Array<SlotFinal | null> = ['correct', 'wrong', 'missed']
    const html = freeSlotsHtml(fillView({ texts: ['Whre', 'iz', ''], cur: -1, finals }) as never) as string
    expect(html).toContain('<span class="slot slot-ok" style="--n:5">Whre</span>')
    expect(html).toContain('<span class="slot slot-bad" data-rew="1" role="button" style="--n:2">iz<i class="mark">is</i></span>') // 错词 + 正确拼写
    expect(html).toContain('<span class="slot slot-miss" data-rew="2" role="button" style="--n:3"><i class="mark">漏</i></span>')
  })

  it('所有槽态都带 --n（CSS min-width 公式全靠它；缺一个 = 该槽塌回 app.css 的 30px 基类宽）', () => {
    const fill = freeSlotsHtml(fillView({ texts: ['Where', 'is', ''], skipped: [false, false, true], cur: -1 }) as never) as string
    const checked = freeSlotsHtml(fillView({ texts: ['Where', 'iz', ''], cur: -1, finals: ['correct', 'wrong', 'missed'] }) as never) as string
    const typing = freeSlotsHtml(fillView({ texts: ['Where', '', ''], cur: 1, typing: 'i' }) as never) as string
    for (const html of [fill, checked, typing]) {
      const tags = [...html.matchAll(/<span class="slot[^"]*"[^>]*>/g)].map((m) => m[0])
      expect(tags.length).toBeGreaterThanOrEqual(3) // 每句 3 槽
      for (const tag of tags) expect(tag, `槽缺 --n：${tag}`).toMatch(/ style="--n:\d+">$/)
    }
  })
})
