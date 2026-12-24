/**
 * U8 · 逐词填空会话模型单测（screens/slots.ts 纯模型部分，零 DOM）。
 * 口径：§5.3 / D1–D4 / D2 / RK7 —— 槽位按归一化 token 生成、1:1 按槽判、
 * 跳过=missed、missCount 只进错词统计、H2/H3 计 hintLevel。
 */
import { describe, expect, it } from 'vitest'
import { computeFirstTryPass } from '../core/judge'
import type { AttemptOutcome, NormRules } from '../core/types'
import {
  cleanToken,
  ClozeInput,
  firstUnresolved,
  newSession,
  reachedSlotWidth,
  retreat,
  rewrite,
  scrollSlotTail,
  slotsHtml,
  submitWord,
  unresolvedCount,
  useH2,
  useH3,
  visitedUnresolved,
} from './slots'
import { resolveRules } from '../core/normalize'

const S = (text: string, rules?: Partial<NormRules>): ReturnType<typeof newSession> => {
  const s = newSession(text, rules)
  s.entries = s.slots.map(() => ({ input: null, missCount: 0, hintUsed: false, bad: '', skipped: false, revealed: false }))
  return s
}

describe('newSession / 槽位生成（D1/RK7）', () => {
  it('槽位数 = 归一化 token 数，槽宽 = 词长（H1 免费）', () => {
    const s = S('She has already finished.')
    expect(s.slots.map((w) => [w.answer, w.width])).toEqual([
      ['she', 3], ['has', 3], ['already', 7], ['finished', 8],
    ])
    expect(s.cur).toBe(0)
  })

  it('N3 开启时缩写展开成多槽（do not = 2 槽），N9 数字等价落在 key', () => {
    const s = S("I don't know. Two", { n3: true })
    expect(s.slots.map((w) => w.answer)).toEqual(['i', 'do', 'not', 'know', 'two'])
    expect(s.slots[4].key).toBe('2')
  })

  it('默认一体一槽：don\'t/let\'s 各 1 槽，逐词输入全部判对', () => {
    const s = S("Don't stop, let's go.")
    expect(s.slots.map((w) => [w.answer, w.width])).toEqual([
      ["don't", 5], ['stop', 4], ["let's", 5], ['go', 2],
    ])
    expect(submitWord(s, "don't")).toBe('correct')
    expect(submitWord(s, 'stop')).toBe('correct')
    expect(submitWord(s, "let's")).toBe('correct')
    expect(s.entries[2]).toMatchObject({ input: "let's", bad: '' })
    expect(submitWord(s, 'go')).toBe('correct')
    expect(s.cur).toBe(-1)
  })

  it('空答案 → 无槽', () => {
    expect(S('   ').slots).toEqual([])
  })
})

describe('cleanToken（答案与输入同管道；N3/N4/N5 关闭防跨槽展开）', () => {
  it('大小写/标点/全角归一', () => {
    expect(cleanToken('She,')).toBe('she')
    expect(cleanToken('ＨＥＬＯ')).toBe('helo')
    expect(cleanToken("don't")).toBe("don't") // 一体一槽：不展开为 do not（RK7：槽内不跨词）
    expect(cleanToken('co-operate')).toBe('cooperate')
    expect(cleanToken('muse\u200bum')).toBe('museum')
    expect(cleanToken(' a  b ')).toBe('a b')
  })

  it('新口径自洽：let\'s 一槽一 token，reachedSlotWidth 按归一化长度判满', () => {
    expect(cleanToken("Let's!")).toBe("let's") // 归一化 5 字符 = 槽宽 5
    expect(reachedSlotWidth("let's", 5)).toBe(true) // 打满整词 → 自动交词
    expect(reachedSlotWidth("let's", 6)).toBe(false) // 5 < 6 不提前交
    expect(reachedSlotWidth("let'", 5)).toBe(false) // 未打满不交
  })
})

describe('submitWord（空格交词判定：对绿/错红不阻断 D4/空词跳过）', () => {
  it('正确 → 绿锁定并推进', () => {
    const s = S('she has')
    expect(submitWord(s, 'She')).toBe('correct')
    expect(s.entries[0]).toMatchObject({ input: 'she', missCount: 0, bad: '' })
    expect(s.cur).toBe(1)
  })

  it('N9：输入 two 命中答案 2', () => {
    const s = S('2 dogs')
    expect(submitWord(s, 'two')).toBe('correct')
  })

  it('错误 → 标红不阻断（D4）：记 bad、missCount++、照常推进', () => {
    const s = S('she has')
    expect(submitWord(s, 'hva')).toBe('wrong')
    expect(s.entries[0]).toMatchObject({ input: 'hva', missCount: 1, bad: 'hva' })
    expect(s.cur).toBe(1)
    expect(unresolvedCount(s)).toBe(2) // 交卷口径：错 1 + 未填 1
    expect(visitedUnresolved(s)).toBe(1) // 回头改错口径：只数已尝试的错词
  })

  it('空词空格 = 跳过（missed、不阻断）：跳过后不再停在该槽', () => {
    const s = S('she has')
    expect(submitWord(s, '')).toBe('skipped')
    expect(s.entries[0].skipped).toBe(true)
    expect(s.cur).toBe(1)
    expect(unresolvedCount(s)).toBe(2)
    expect(visitedUnresolved(s)).toBe(1)
  })

  it('全填后 cur = -1；再交词无效', () => {
    const s = S('a b')
    submitWord(s, 'a')
    submitWord(s, 'b')
    expect(s.cur).toBe(-1)
    expect(submitWord(s, 'x')).toBe('skipped')
  })
})

describe('D3 回退重写', () => {
  it('退格空槽回上一词：解锁、保留 missCount、旧词进 bad（重写删除线）；全填时退到最后一个', () => {
    const s = S('she has')
    submitWord(s, 'she')
    submitWord(s, 'hase')
    expect(s.cur).toBe(-1)
    expect(retreat(s)).toBe(true) // 全填也能退格回上一词
    expect(s.cur).toBe(1)
    expect(s.entries[1]).toMatchObject({ input: null, missCount: 1, bad: 'hase' })
    expect(submitWord(s, 'has')).toBe('correct')
    expect(s.entries[1]).toMatchObject({ input: 'has', missCount: 1, bad: '' }) // D2：当场改对，missCount 只进错词统计
    expect(unresolvedCount(s)).toBe(0)
  })

  it('首槽无路可退；rewrite 只对合法 index 生效', () => {
    const s = S('she has')
    expect(retreat(s)).toBe(false)
    submitWord(s, 'x')
    submitWord(s, 'y')
    expect(rewrite(s, 0)).toBe(true)
    expect(s.cur).toBe(0)
    expect(s.entries[0].input).toBeNull()
    expect(rewrite(s, 9)).toBe(false)
  })
})

describe('提示阶梯（H2/H3 计分）', () => {
  it('H2 预填首字母：hintLevel=2、hintUsed、可继续输入', () => {
    const s = S('already')
    expect(useH2(s)).toBe('a')
    expect(s.hintLevel).toBe(2)
    expect(s.hintUses).toBe(1)
    expect(s.entries[0].hintUsed).toBe(true)
  })

  it('H2 无当前槽 → 不计次', () => {
    const s = S('go')
    submitWord(s, 'go')
    expect(useH2(s)).toBeNull()
    expect(s.hintUses).toBe(0)
  })

  it('H3 揭开当前槽 = 填答案即绿锁定并推进；无当前槽 → 不计次', () => {
    const s = S('one two')
    expect(useH3(s)).toBe(true)
    expect(s.entries[0]).toMatchObject({ input: 'one', hintUsed: true })
    expect(s.cur).toBe(1)
    expect(s.hintLevel).toBe(3)
    expect(useH3(s)).toBe(true)
    expect(s.hintLevel).toBe(3) // 档位封顶 3，只累计次数
    expect(s.hintUses).toBe(2)
    expect(s.cur).toBe(-1)
    expect(useH3(s)).toBe(false)
    expect(s.hintUses).toBe(2)
  })
})

describe('未改错词定位与交卷口径（D2/D5/D6 共用）', () => {
  it('firstUnresolved = 首个已尝试未改对槽（wrong/跳过）；全对 = -1', () => {
    const s = S('a b c')
    submitWord(s, 'a')
    expect(firstUnresolved(s)).toBe(-1) // 还没尝试错词，无目标
    submitWord(s, 'x') // b 错（词长=槽宽 → 刚自动交词）
    submitWord(s, '') // 槽满交词后的尾随空格被吞（U8 回归修复）
    submitWord(s, '') // c 跳过
    expect(firstUnresolved(s)).toBe(1)
    expect(visitedUnresolved(s)).toBe(2)
    rewrite(s, 1)
    submitWord(s, 'b')
    rewrite(s, 2)
    submitWord(s, 'c')
    expect(firstUnresolved(s)).toBe(-1)
    expect(unresolvedCount(s)).toBe(0)
    expect(visitedUnresolved(s)).toBe(0)
  })

  it('D2 一次过：错后改对不丢（首过 attempt hintLevel=0）；H2/H3 后过不记一次过', () => {
    const fixedLate: AttemptOutcome[] = [
      { passed: false, hintLevel: 0, missCount: 2 },
      { passed: true, hintLevel: 0, missCount: 0 },
    ]
    expect(computeFirstTryPass(fixedLate)).toBe(true)
    expect(computeFirstTryPass([{ passed: true, hintLevel: 2, missCount: 0 }])).toBe(false)
    expect(computeFirstTryPass([{ passed: false, hintLevel: 4, missCount: 0 }])).toBe(false)
  })
})

describe('slotsHtml（类名照抄设计稿）', () => {
  it('当前槽打字+光标、红槽可点、空槽 --n 占宽', () => {
    const s = S('she has said already')
    submitWord(s, 'she')
    submitWord(s, 'hva')
    const html = slotsHtml(s, 'sa')
    expect(html).toContain('class="slot slot-ok">she')
    expect(html).toContain('slot slot-bad" data-rew="1" role="button">hva<i class="mark">✗ 未改对</i>')
    expect(html).toContain('class="slot slot--w" style="--n:7"') // 空槽按词长占位
    // 打字区 + 光标包在 .tw 内（槽内裁切层：超宽隐藏左侧、不出滚动条）
    expect(html).toContain('<span class="tw"><span class="typing">sa</span><span class="caret"></span></span><i class="mark">进行中</i>')
  })

  it('当前槽固定宽：class 后紧跟 data-cur 与 style="--n:<槽宽>"（宽度只由词长决定，与 typing 内容无关 → 零重排）', () => {
    const s = S('she has said already')
    submitWord(s, 'she')
    submitWord(s, 'has')
    expect(s.cur).toBe(2)
    expect(s.slots[2].width).toBe(4)
    // 打字内容远超槽宽，--n 仍是答案词长 4（CSS 按 --n 定宽，槽宽不随输入变）
    expect(slotsHtml(s, 'saidxxxxxx')).toContain('<span class="slot slot-cur" data-cur="2" style="--n:4">')
    // 与空槽同一套 --n 占宽口径（当前槽 = 「正在填的空槽」，视觉宽度无跳变）
    expect(slotsHtml(s, '')).toContain('<span class="slot slot-cur" data-cur="2" style="--n:4">')
    expect(slotsHtml(s, '')).toContain('class="slot slot--w" style="--n:7"')
  })

  it('跳过槽 = 虚线 + 跳过标记；全填后无空槽无打字区', () => {
    const s = S('she has')
    submitWord(s, 'she')
    submitWord(s, '') // 槽满交词后的尾随空格被吞（U8 回归修复）
    submitWord(s, '') // 跳过 has
    const html = slotsHtml(s, '')
    expect(html).toContain('slot slot-miss" data-rew="1" role="button"><i class="mark">跳过</i>')
    expect(html).not.toContain('slot--w')
    expect(html).not.toContain('typing')
    expect(html).not.toContain('class="tw"') // 无当前槽 → 无裁切层
  })

  it('重写中的红槽：旧词删除线 + 打字区', () => {
    const s = S('she has')
    submitWord(s, 'hva')
    rewrite(s, 0)
    const html = slotsHtml(s, 's')
    expect(html).toContain('slot slot-cur slot-bad')
    expect(html).toContain('<span class="slot slot-cur slot-bad" data-cur="0" style="--n:3">')
    // 旧词删除线也在 .tw 内（与打字区同层裁切，槽宽不变）
    expect(html).toContain('<span class="tw"><s>hva</s><span class="typing">s</span><span class="caret"></span></span>')
  })

  it('H3 揭示的槽：绿锁定带 H3 标记', () => {
    const s = S('one')
    useH3(s)
    expect(slotsHtml(s, '')).toContain('slot slot-ok">one<i class="mark">H3</i>')
  })
})

describe('通道③槽满自动交词判据（回归：连字符词按归一化长度判，不再提前交词）', () => {
  it('co-operate 案例：原始长度达槽宽但归一化未满 → 不交词；归一化满 → 交词', () => {
    const s = S('We co-operate daily.') // 归一化 cooperate，槽宽 9
    expect(s.slots[1]).toMatchObject({ answer: 'cooperate', width: 9 })
    // 原始输入 9 字符（co-operat）→ 归一化只 8 字符，旧实现按原始长度在此提前交词判错
    expect('co-operat'.length).toBe(9)
    expect(reachedSlotWidth('co-operat', s.slots[1].width)).toBe(false)
    expect(reachedSlotWidth('co-operate', s.slots[1].width)).toBe(true) // 归一化 9 字符才交
    // 判据与判定同管道：归一化满宽交词 → 正确绿锁定
    expect(submitWord(s, 'We')).toBe('correct') // 先过槽 0
    expect(submitWord(s, 'co-operate')).toBe('correct')
    expect(s.entries[1]).toMatchObject({ input: 'cooperate', bad: '' })
  })

  it('连字符剥离的极端样例同理：原始长度超槽宽但归一化未满 → 不触发', () => {
    expect(reachedSlotWidth('a-b-c-d', 6)).toBe(false) // 7 个原始字符 → 归一化 abcd 只 4
    expect(reachedSlotWidth('a-b-c-defg', 6)).toBe(true) // 归一化 abcdefg 7 ≥ 6 才交
    expect(reachedSlotWidth('', 1)).toBe(false) // 空 buffer 永不自动交词
  })

  it('普通词（原始长度 = 归一化长度）判据不变：where 5/5 照常自动交词', () => {
    const s = S('where is she.')
    expect(reachedSlotWidth('where', s.slots[0].width)).toBe(true)
    expect(reachedSlotWidth('wher', s.slots[0].width)).toBe(false)
  })
})

describe('槽满自动交词后的尾随空格（U8 回归修复：句 1 输入 where␣ 不再使槽 2 变「跳过」）', () => {
  it('整词输入（词长=槽宽）后按空格：吞掉一次，不跳过下一槽；再按一次才是真跳过', () => {
    const s = S('where is she') // where 槽宽 5
    expect(submitWord(s, 'where')).toBe('correct')
    expect(s.justFull).toBe(true) // 末字符已按槽宽自动交词
    expect(submitWord(s, '')).toBe('suppressed') // 尾随空格/回车 → 吞掉
    expect(s.entries[1].skipped).toBe(false)
    expect(s.cur).toBe(1)
    expect(submitWord(s, '')).toBe('skipped') // 再按一次 = 明确跳过
    expect(s.entries[1].skipped).toBe(true)
    expect(s.cur).toBe(2)
  })

  it('没打满槽宽就按空格交词：紧随的空格仍是正常跳过（D4 不受影响）', () => {
    const s = S('she has')
    submitWord(s, 'sh') // 2 < 槽宽 3，手动交词（槽 0 标红）
    expect(s.justFull).toBe(false)
    expect(submitWord(s, '')).toBe('skipped') // 空格跳过的是下一槽（槽 1）
    expect(s.entries[0].skipped).toBe(false)
    expect(s.entries[1].skipped).toBe(true)
    expect(s.cur).toBe(-1)
  })

  it('回改（retreat/rewrite/H3）后 justFull 复位，空格恢复「跳过」语义', () => {
    const s = S('she has')
    submitWord(s, 'she')
    retreat(s)
    expect(s.justFull).toBe(false)
    expect(submitWord(s, '')).toBe('skipped')
    const s2 = S('one two')
    submitWord(s2, 'one')
    rewrite(s2, 0)
    expect(s2.justFull).toBe(false)
    const s3 = S('one two')
    submitWord(s3, 'one')
    useH3(s3)
    expect(s3.justFull).toBe(false)
  })
})

/* ---- 最小 DOM 桩（node 无 DOM，照 dictation.test.ts 口径）：承接 ClozeInput 的宿主/输入框/槽区落点 ---- */
type Listener = (ev: Record<string, unknown>) => void
interface StubEl {
  value: string
  readOnly: boolean
  title: string
  innerHTML: string
  attrs: Record<string, string>
  listeners: Map<string, Listener[]>
  addEventListener(type: string, fn: Listener): void
  focus(): void
  setAttribute(name: string, v: string): void
  fire(type: string, ev?: Record<string, unknown>): void
}
const stubEl = (): StubEl => {
  const el: StubEl = {
    value: '', readOnly: false, title: '', innerHTML: '', attrs: {}, listeners: new Map(),
    addEventListener(type, fn) {
      const a = el.listeners.get(type) ?? []
      a.push(fn)
      el.listeners.set(type, a)
    },
    focus() {},
    setAttribute(name, v) { el.attrs[name] = v },
    fire(type, ev = {}) {
      for (const fn of el.listeners.get(type) ?? []) fn({ preventDefault: () => {}, ...ev })
    },
  }
  return el
}

describe('scrollSlotTail（当前槽尾部可见：槽宽固定、超宽隐藏左侧、无滚动条）', () => {
  /**
   * 桩根：'.slot-cur .tw' 只在槽区 HTML 真含 class="tw"（= 有当前槽）时命中，
   * 模拟 innerHTML 渲染后的 DOM 查询；scrollWidth 由桩给定（node 无布局算不出）。
   */
  const stubTw = (html: () => string, scrollWidth: number) => {
    const tw = { scrollWidth, scrollLeft: 0 }
    const querySelector = (sel: string): unknown => (sel === '.slot-cur .tw' && html().includes('class="tw"') ? tw : null)
    return { tw, querySelector }
  }

  it('有当前槽 .tw → scrollLeft 置为 scrollWidth（滚到尾部：隐藏左侧、露出正在输入的末尾）', () => {
    const s = S('already')
    const { tw, querySelector } = stubTw(() => slotsHtml(s, 'alread'), 180)
    scrollSlotTail({ querySelector } as unknown as HTMLElement)
    expect(tw.scrollLeft).toBe(180)
  })

  it('无当前槽（全填 / 槽区无 .tw）→ no-op，不抛', () => {
    const { tw, querySelector } = stubTw(() => '<div class="slots"></div>', 0)
    expect(() => scrollSlotTail({ querySelector } as unknown as HTMLElement)).not.toThrow()
    expect(tw.scrollLeft).toBe(0)
  })

  it('ClozeInput：load 与每次输入重绘（render 末尾）都把当前槽 .tw 滚到尾部', () => {
    const input = stubEl()
    const tw = { scrollWidth: 140, scrollLeft: 0 }
    const slots = {
      ...stubEl(),
      querySelector: (sel: string): unknown => (sel === '.slot-cur .tw' && slots.innerHTML.includes('class="tw"') ? tw : null),
    }
    const host = {
      innerHTML: '',
      querySelector: (sel: string): unknown =>
        sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '.slot-cur .tw' ? slots.querySelector(sel) : null,
    }
    const c = new ClozeInput(host as unknown as HTMLElement, resolveRules(), { onChange: () => {}, onComplete: () => {} })
    c.load('she has') // 初始渲染：槽 0 为当前槽（typing 空）
    expect(slots.innerHTML).toContain('<span class="tw">')
    expect(tw.scrollLeft).toBe(140)
    tw.scrollLeft = 0
    input.value = 'sh'
    input.fire('input') // 未达槽宽 → 只重绘槽区 → render 末尾 scrollSlotTail
    expect(slots.innerHTML).toContain('<span class="tw"><span class="typing">sh</span><span class="caret"></span></span>')
    expect(tw.scrollLeft).toBe(140)
  })
})
