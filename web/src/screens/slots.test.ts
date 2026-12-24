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

describe('D3 回退重写（回退编辑态：旧词退回输入缓冲，不再删除线）', () => {
  it('退格空槽回上一词：返回旧词（装进缓冲）、解锁、保留 missCount、bad 清空；全填时退到最后一个', () => {
    const s = S('she has')
    submitWord(s, 'she')
    submitWord(s, 'hase')
    expect(s.cur).toBe(-1)
    expect(retreat(s)).toBe('hase') // 全填也能退格回上一词；返回值 = 旧词（组件装进 inputEl.value）
    expect(s.cur).toBe(1)
    // 旧词在缓冲里可改，不再是「未改对」删除线态：input 解锁、bad 清空、missCount 只进错词统计（D2）
    expect(s.entries[1]).toMatchObject({ input: null, skipped: false, missCount: 1, bad: '' })
    expect(visitedUnresolved(s)).toBe(0) // 回退中不算「已尝试未改对」（它就是当前打字位）
    expect(submitWord(s, 'has')).toBe('correct')
    expect(s.entries[1]).toMatchObject({ input: 'has', missCount: 1, bad: '' }) // D2：当场改对，missCount 只进错词统计
    expect(unresolvedCount(s)).toBe(0)
  })

  it('对词槽退回：返回对词、bad 保持空（旧实现会把对词记成 bad 删除线）；跳过槽退回 → 空缓冲', () => {
    const s = S('she has gone')
    submitWord(s, 'she') // 对
    submitWord(s, '') // 整词交词后的首个空提交被吞（justFull，U8 回归修复）
    submitWord(s, '') // 跳过 has
    expect(s.cur).toBe(2)
    expect(retreat(s)).toBe('') // 退到跳过槽：没有旧词 → 空缓冲（跳过标记撤掉，槽回到打字位）
    expect(s.cur).toBe(1)
    expect(s.entries[1]).toMatchObject({ input: null, skipped: false, bad: '' })
    expect(retreat(s)).toBe('she') // 再退一格：对词整个退回缓冲
    expect(s.cur).toBe(0)
    expect(s.entries[0]).toMatchObject({ input: null, skipped: false, bad: '' }) // 对词退回不记 bad
    expect(retreat(s)).toBeNull() // 到第 0 槽：无路可退
  })

  it('首槽无路可退 → null；rewrite 只对合法 index 生效（返回旧词 / 非法 index → null）', () => {
    const s = S('she has')
    expect(retreat(s)).toBeNull()
    submitWord(s, 'x')
    submitWord(s, 'y')
    expect(rewrite(s, 0)).toBe('x') // 点红槽回改：旧词 'x' 退回缓冲
    expect(s.cur).toBe(0)
    expect(s.entries[0]).toMatchObject({ input: null, skipped: false, missCount: 1, bad: '' }) // missCount 保留、删除线态清掉
    expect(rewrite(s, 9)).toBeNull()
    expect(rewrite(s, -1)).toBeNull()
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

describe('slotsHtml（类名照抄设计稿；所有槽态带 --n 走同一宽度公式）', () => {
  it('当前槽打字+光标、对槽/红槽/空槽各带 --n；属性顺序 当前槽 class→data-cur→style，其它 class→data-rew→role→style', () => {
    const s = S('she has said already')
    submitWord(s, 'she')
    submitWord(s, 'hva')
    const html = slotsHtml(s, 'sa')
    // 对槽：class → style（--n = 槽宽，已填槽靠 css min-width 兜同一公式）
    expect(html).toContain('<span class="slot slot-ok" style="--n:3">she</span>')
    // 红槽：class → data-rew → role → style
    expect(html).toContain('<span class="slot slot-bad" data-rew="1" role="button" style="--n:3">hva<i class="mark">✗ 未改对</i></span>')
    // 当前槽：class → data-cur → style；打字区 + 光标包在 .tw 内（槽内裁切层：超宽隐藏左侧、不出滚动条）
    expect(html).toContain('<span class="slot slot-cur" data-cur="2" style="--n:4"><span class="tw"><span class="typing">sa</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    // 空槽：class → style（按词长占位）
    expect(html).toContain('<span class="slot slot--w" style="--n:7"></span>')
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
    expect(slotsHtml(s, '')).toContain('<span class="slot slot--w" style="--n:7"></span>')
  })

  it('跳过槽 = 虚线 + 跳过标记（class → data-rew → role → style，带 --n）；全填后无空槽无打字区', () => {
    const s = S('she has')
    submitWord(s, 'she')
    submitWord(s, '') // 槽满交词后的尾随空格被吞（U8 回归修复）
    submitWord(s, '') // 跳过 has
    const html = slotsHtml(s, '')
    expect(html).toContain('<span class="slot slot-ok" style="--n:3">she</span>')
    expect(html).toContain('<span class="slot slot-miss" data-rew="1" role="button" style="--n:3"><i class="mark">跳过</i></span>')
    expect(html).not.toContain('slot--w')
    expect(html).not.toContain('typing')
    expect(html).not.toContain('class="tw"') // 无当前槽 → 无裁切层
  })

  it('回改中的槽（rewrite / retreat 后）：当前槽恒 slot slot-cur，无 <s> 删除线、无 slot-bad；旧词在 .typing 缓冲里', () => {
    const s = S('she has')
    submitWord(s, 'hva')
    const prev = rewrite(s, 0) // 点红槽回改：返回旧词（组件把它装进 inputEl.value 再 render）
    expect(prev).toBe('hva')
    const html = slotsHtml(s, prev ?? '') // render 以 inputEl.value 为 typing
    expect(html).toContain('<span class="slot slot-cur" data-cur="0" style="--n:3">')
    expect(html).not.toContain('<s>') // 旧词删除线取消
    expect(html).not.toContain('slot-bad') // 当前槽不再叠红
    expect(html).not.toContain('data-rew="0"') // 回到打字位，不再是可点红槽
    expect(html).toContain('<span class="tw"><span class="typing">hva</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    // 退格回改（retreat）同口径：当前槽只有 .typing 缓冲，无删除线
    const s2 = S('she has')
    submitWord(s2, 'she')
    submitWord(s2, 'hase')
    const prev2 = retreat(s2)
    expect(prev2).toBe('hase')
    const html2 = slotsHtml(s2, prev2 ?? '')
    expect(html2).toContain('<span class="slot slot-cur" data-cur="1" style="--n:3"><span class="tw"><span class="typing">hase</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(html2).not.toContain('<s>')
    expect(html2).not.toContain('slot-bad')
  })

  it('所有槽态都带 --n（CSS min-width 公式全靠它；缺一个 = 该槽塌回 app.css 的 30px 基类宽）', () => {
    const s = S('she has gone') // 槽宽 3 / 3 / 4
    submitWord(s, 'she') // 对
    submitWord(s, 'hva') // 错
    submitWord(s, '') // 整词交词后的首个空提交被吞（justFull）
    submitWord(s, '') // 跳过
    const full = slotsHtml(s, '')
    expect(full).toContain('<span class="slot slot-ok" style="--n:3">')
    expect(full).toContain('<span class="slot slot-bad" data-rew="1" role="button" style="--n:3">')
    expect(full).toContain('<span class="slot slot-miss" data-rew="2" role="button" style="--n:4">')
    const cur = slotsHtml(S('she has gone'), '')
    expect(cur).toContain('<span class="slot slot-cur" data-cur="0" style="--n:3">')
    expect(cur).toContain('<span class="slot slot--w" style="--n:3"></span>')
    expect(cur).toContain('<span class="slot slot--w" style="--n:4"></span>')
    for (const html of [full, cur]) {
      const tags = [...html.matchAll(/<span class="slot[^"]*"[^>]*>/g)].map((m) => m[0])
      expect(tags.length).toBeGreaterThanOrEqual(3)
      for (const tag of tags) expect(tag, `槽缺 --n：${tag}`).toMatch(/ style="--n:\d+">$/)
    }
  })

  it('H3 揭示的槽：绿锁定带 H3 标记', () => {
    const s = S('one')
    useH3(s)
    expect(slotsHtml(s, '')).toContain('<span class="slot slot-ok" style="--n:3">one<i class="mark">H3</i></span>')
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

/* ---- ClozeInput · 回退编辑态（退格回上一词 / 点槽回改 → 旧词真正进输入缓冲）----
   桩口径同上：输入框 value 即组件的 typing 缓冲；浏览器侧「退格删一字 / 敲字追加」= value 变化 → input 事件镜像 */
describe('ClozeInput · 回退编辑态（退格回上一词 / 点槽回改：旧词进 inputEl.value，退格删一字、追加、空格重交）', () => {
  const mkCloze = (answer: string) => {
    const input = stubEl()
    const slots = { ...stubEl(), querySelector: (): unknown => null }
    const host = {
      innerHTML: '',
      querySelector: (sel: string): unknown => (sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : null),
    }
    const c = new ClozeInput(host as unknown as HTMLElement, resolveRules(), { onChange: () => {}, onComplete: () => {} })
    c.load(answer)
    /** 浏览器侧编辑落框（删一字 / 追加）：value 变化 → input 事件镜像进槽区 */
    const edit = (value: string): void => {
      input.value = value
      input.fire('input')
    }
    const space = (): void => input.fire('keydown', { key: ' ' })
    const backspace = (): void => input.fire('keydown', { key: 'Backspace' })
    return { c, input, slots, edit, space, backspace }
  }

  it('退格回上一词（缓冲空）→ 旧词进 inputEl.value 并在 .typing 显示、无 <s>/slot-bad；退格删一字 / 追加只镜像；空格重交落 entries', () => {
    const k = mkCloze('she finished') // 槽宽 3 / 8
    k.edit('she')
    k.space() // 槽 0 对
    k.edit('finsh')
    k.space() // 槽 1 错（5 < 8，显式交词）→ 全填 cur=-1
    expect(k.c.state.cur).toBe(-1)
    expect(k.c.state.entries[1]).toMatchObject({ input: 'finsh', bad: 'finsh', missCount: 1 })
    k.backspace() // 缓冲空 → retreat（全填退到最后一个）
    expect(k.input.value).toBe('finsh') // 旧词真正进缓冲（旧实现：value 仍空）
    expect(k.input.readOnly).toBe(false)
    expect(k.c.state.cur).toBe(1)
    expect(k.c.state.entries[1]).toMatchObject({ input: null, skipped: false, missCount: 1, bad: '' })
    expect(k.slots.innerHTML).toContain('<span class="slot slot-cur" data-cur="1" style="--n:8"><span class="tw"><span class="typing">finsh</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(k.slots.innerHTML).not.toContain('<s>')
    expect(k.slots.innerHTML).not.toContain('slot-bad')
    k.edit('fins') // 浏览器退格删一字 → input：只镜像缓冲（不交词）
    expect(k.slots.innerHTML).toContain('<span class="typing">fins</span>')
    expect(k.c.state.entries[1].input).toBeNull()
    k.edit('finshe') // 敲字追加（6 < 8：不触发槽满自动交词）
    expect(k.slots.innerHTML).toContain('<span class="typing">finshe</span>')
    k.space() // 空格重交 → 落 entries[1]（仍错：missCount 再 +1，D2 只进错词统计）
    expect(k.c.state.entries[1]).toMatchObject({ input: 'finshe', bad: 'finshe', missCount: 2 })
    expect(k.c.state.cur).toBe(-1)
    expect(k.input.value).toBe('')
    expect(k.slots.innerHTML).toContain('<span class="slot slot-bad" data-rew="1" role="button" style="--n:8">finshe<i class="mark">✗ 未改对</i></span>')
    expect(k.slots.innerHTML).not.toContain('slot-cur') // 全填 → 无打字位
  })

  it('回退后补到整词 = 槽宽 → 通道③自动交词判对（D2：改对 bad 清、missCount 只进统计）', () => {
    const k = mkCloze('she finished')
    k.edit('she')
    k.space()
    k.edit('finsh')
    k.space() // 错
    k.backspace() // 退回 'finsh'
    expect(k.input.value).toBe('finsh')
    k.edit('fins') // 退格删一字
    k.edit('finished') // 追加到整词 = 槽宽 8 → 自动交词
    expect(k.c.state.entries[1]).toMatchObject({ input: 'finished', bad: '', missCount: 1 })
    expect(k.c.state.cur).toBe(-1)
    expect(k.slots.innerHTML).toContain('<span class="slot slot-ok" style="--n:8">finished</span>')
  })

  it('点已填槽回改（goto）：旧词进 inputEl.value、槽回当前位无删除线、其它已填槽保留；非法 index no-op', () => {
    const k = mkCloze('she has gone') // 槽宽 3 / 3 / 4
    k.edit('she')
    k.space() // 槽 0 对
    k.edit('hva')
    k.space() // 槽 1 错
    expect(k.c.state.cur).toBe(2)
    k.c.goto(0) // 点对词槽：对词退回缓冲（旧实现：清空缓冲 + 把对词记成删除线）
    expect(k.input.value).toBe('she')
    expect(k.c.state.cur).toBe(0)
    expect(k.c.state.entries[0]).toMatchObject({ input: null, skipped: false, bad: '' })
    expect(k.slots.innerHTML).toContain('<span class="slot slot-cur" data-cur="0" style="--n:3"><span class="tw"><span class="typing">she</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(k.slots.innerHTML).not.toContain('<s>')
    expect(k.slots.innerHTML).not.toContain('slot-cur slot-bad')
    expect(k.slots.innerHTML).toContain('<span class="slot slot-bad" data-rew="1" role="button" style="--n:3">hva<i class="mark">✗ 未改对</i></span>') // 其它已填槽原样
    expect(k.slots.innerHTML).toContain('<span class="slot slot--w" style="--n:4"></span>')
    k.edit('sh') // 退格删一字
    k.edit('she') // 补回整词 = 槽宽 → 自动交词判对 → 跳到首个未填槽（槽 2）
    expect(k.c.state.entries[0]).toMatchObject({ input: 'she', bad: '' })
    expect(k.c.state.cur).toBe(2)
    expect(k.input.value).toBe('')
    k.c.goto(9) // 非法 index：no-op
    expect(k.c.state.cur).toBe(2)
    expect(k.input.value).toBe('')
    k.c.goto(1) // 点错词槽：错词退回缓冲可改
    expect(k.input.value).toBe('hva')
    expect(k.c.state.cur).toBe(1)
  })

  it('回退装入超宽旧词后先 disarm：删字仍可编辑，缩回槽宽以下才重新自动交词', () => {
    const k = mkCloze('has gone') // 槽宽 3 / 4
    k.input.value = 'hassel'
    k.input.fire('compositionend') // 显式复合结束交词 → 槽 0 错
    expect(k.c.state.entries[0]).toMatchObject({ input: 'hassel', bad: 'hassel', missCount: 1 })
    k.backspace() // 旧词 'hassel'（clean 后 6 ≥ 3）进缓冲 → 禁用通道③
    expect(k.input.value).toBe('hassel')
    expect(k.c.state.cur).toBe(0)
    k.edit('hasse') // 删一字仍 ≥ 槽宽，但不得立刻自动交掉
    expect(k.c.state.entries[0].input).toBeNull()
    expect(k.c.state.cur).toBe(0)
    expect(k.c.state.entries[0].missCount).toBe(1)
    expect(k.slots.innerHTML).toContain('<span class="typing">hasse</span>')
    k.edit('ha') // 缩回槽宽以下 → 重新武装通道③
    expect(k.c.state.entries[0].input).toBeNull()
    k.edit('has') // 增长到槽宽 → 正常自动交对
    expect(k.c.state.entries[0]).toMatchObject({ input: 'has', bad: '', missCount: 1 })
    expect(k.c.state.cur).toBe(1)
    expect(k.input.value).toBe('')
  })

  it('回退到正确整词后先 disarm：追加超宽不误交，缩回再补满才自动交对', () => {
    const k = mkCloze('quick has gone') // 槽宽 4 / 3 / 4
    k.edit('quick') // 正确整词先交对
    k.edit('has')
    k.edit('gone') // 全句交对
    expect(k.c.state.cur).toBe(-1)
    k.backspace() // 退回 gone
    k.edit('') // 浏览器逐字删除后缓冲为空，下一次 ⌫ 才继续回退
    k.backspace() // 退回 has
    k.edit('')
    k.backspace() // 正确整词 quick 回缓冲 → 禁用通道③
    expect(k.input.value).toBe('quick')
    expect(k.c.state.cur).toBe(0)
    k.edit('quickx') // 回退缓冲上追加仍 ≥ 槽宽，不得当作新错词自动交
    expect(k.c.state.entries[0].input).toBeNull()
    expect(k.c.state.cur).toBe(0)
    k.edit('quic') // 缩回槽宽以下
    expect(k.c.state.entries[0].input).toBeNull()
    k.edit('quick') // 补回整词 → 正常自动交对
    expect(k.c.state.entries[0]).toMatchObject({ input: 'quick', bad: '', missCount: 0 })
    expect(k.c.state.cur).toBe(1)
  })
})
