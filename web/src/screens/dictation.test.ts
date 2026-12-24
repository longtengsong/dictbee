/**
 * U8 听写页编排层（node 无 DOM，桩钉口径照 home.test.ts：repo / player / slots 整模块 mock）。
 * 覆盖「循环间停」两条链路（控制条 .player-controls 内 gap-seg 档位 + gap-label 文案）：
 * 1. 档位渲染：renderGapSeg 按 settings-view.LOOP_GAPS 出 4 档，on 态读 s.settings.loopGapMs；
 * 2. 点击分支：data-gap → setSetting('loopGapMs', v) + player.setLoop({times, gapMs:v}) + 局部重渲染；
 * 3. 设置面板双向同步：SETTINGS_EVENT 广播新记录 → gap-label 文案即时刷新、on 态与面板选中态一致。
 * 语义边界（player.setLoop 固有行为，单测钉调用参数即可）：正在计时的气口按旧 gapMs 走完，下一轮生效。
 * patchChrome / renderAll 的 DOM 落点用最小桩元素承接（barQuery 双落点在 node 下只查 host 桩）。
 *
 * B3 · 双模式分派与整句流程（free-text = 槽位输入 + 整句一次性评分，口径按用户澄清）：
 * - defaultMode 分派 ClozeInput（逐词即时判分，零改动）| FreeTextSlotsInput（本文件内组件）；
 * - 填空不判分（空格交词/跳过、回车直接判分，输入不自动跳词），全部槽填完自动检查或编辑态回车整句评分；
 * - 检查态空格/回车 = 下一句（屏层 doNext 落库前进）、退格 = 重写（回改首个未过槽）；
 *   拇指区不再有 检查/重写/下一句 三钮（操作全走键盘）：整句模式 .session 挂 no-thumb 收掉拇指区、
 *   高度让给作答卡；逐词（cloze）模式四钮照旧、不挂 no-thumb；
 * - shortcutHintsHtml 四态提示条随会话态换文案（cloze 模式隐藏）；
 * - 检查态 空格/回车「下一句」走既有 saveAttempt（mode='free-text'、hintLevel 恒 0）前进，末句 verdict；
 * - onSettings 切模式即时重建输入组件，当前句 index 不丢；
 * - FreeTextSlotsInput 纯模型（commit/retreat/goto/judge/finals）与组件桩单测另节覆盖。
 */
import { afterEach, beforeEach, beforeAll, describe, expect, it, vi, type Mock } from 'vitest'
import { judgeFreeTextAttempt } from '../core/free-text'
import { resolveRules } from '../core/normalize'

vi.mock('../media/player', () => {
  const instances: Array<{ setLoop: Mock; load: Mock }> = []
  class SegmentPlayer {
    playing = false
    on = vi.fn(() => () => {})
    load = vi.fn()
    setLoop = vi.fn()
    setRate = vi.fn()
    pause = vi.fn()
    play = vi.fn()
    replay = vi.fn()
    attach = vi.fn()
    destroy = vi.fn()
    constructor() {
      instances.push(this)
    }
  }
  return { SegmentPlayer, __instances: instances }
})
vi.mock('../storage/repo', () => ({
  getSettings: vi.fn(),
  getCourse: vi.fn(),
  nextSegment: vi.fn(),
  saveAttempt: vi.fn(),
  setMediaMaskRect: vi.fn(),
  setSetting: vi.fn(),
}))
vi.mock('../media/mask-editor', () => ({
  mountMaskEditor: vi.fn(() => ({ destroy: vi.fn(), setBusy: vi.fn(), setError: vi.fn(), relayout: vi.fn() })),
}))
vi.mock('./slots', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./slots')>()
  const instances: Array<Record<string, unknown>> = []
  return {
    ...actual, // 纯模型函数走真实现（ClozeInput 依赖的判定/槽位模型保持真实）
    firstUnresolved: vi.fn(() => -1),
    unresolvedCount: vi.fn(() => 0),
    visitedUnresolved: vi.fn(() => 0),
    __clozeInstances: instances,
    ClozeInput: class {
      state = { slots: [], entries: [], cur: -1 }
      hintLevel = 0
      constructor(
        public host: unknown,
        public rules: unknown,
        public cb: unknown,
      ) {
        instances.push({ host, rules, cb, load: this.load, goto: this.goto })
      }
      load = vi.fn()
      goto = vi.fn()
      h2 = vi.fn()
      h3 = vi.fn()
      focus = vi.fn()
      progress = vi.fn(() => ({ submitted: 0, skipped: 0, wordNo: 1 }))
    },
  }
})

const settingsRec = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  normRules: {},
  loopTimes: 2,
  loopGapMs: 600,
  autoSubmit: false,
  defaultMode: 'cloze',
  autoReplay: true,
  maskOn: true,
  ...over,
})
const courseRec = () => ({
  media: { fileName: 'unit4-modal.mp4', blob: new Blob() },
  set: { id: 'set-1', confirmed: true },
  segments: [{ id: 'set-1-s0', index: 0, startMs: 0, endMs: 4000, text: 'Where is the bee?' }],
})

/* ---- 桩元素：可记监听 / 可断言属性；同时承接编排层 data-ref/data-act 落点与
 *      FreeTextSlotsInput 组件的真实挂载（node 无 DOM，见 free-text-input.test.ts 同款） ---- */
type Listener = (ev: Record<string, unknown>) => void
interface StubEl {
  style: Record<string, string>
  innerHTML: string
  textContent: string
  hidden: boolean
  value: string
  readOnly: boolean
  disabled: boolean
  className: string
  attrs: Record<string, string>
  focusCalls: number
  listeners: Map<string, Listener[]>
  classList: { add(): void; remove(): void; contains(c: string): boolean }
  dataset: Record<string, string>
  addEventListener(type: string, fn: Listener): void
  removeEventListener(type: string, fn: Listener): void
  focus(): void
  setAttribute(name: string, v: string): void
  getAttribute(name: string): string | null
  after(): void
  querySelector(sel: string): unknown
  closest(sel: string): unknown
  fire(type: string, ev?: Record<string, unknown>): void
}

const mkEl = (): StubEl => {
  const el: StubEl = {
    style: {},
    innerHTML: '',
    textContent: '',
    hidden: false,
    value: '',
    readOnly: false,
    disabled: false,
    className: '',
    attrs: {},
    focusCalls: 0,
    listeners: new Map(),
    classList: { add: () => {}, remove: () => {}, contains: () => false },
    dataset: {},
    addEventListener(type, fn) {
      const arr = el.listeners.get(type) ?? []
      arr.push(fn)
      el.listeners.set(type, arr)
    },
    removeEventListener(type, fn) {
      el.listeners.set(type, (el.listeners.get(type) ?? []).filter((f) => f !== fn))
    },
    focus() {
      el.focusCalls++
    },
    setAttribute(name, v) {
      el.attrs[name] = v
    },
    getAttribute(name) {
      return el.attrs[name] ?? null
    },
    after() {},
    querySelector() {
      return mkEl() // 交卷失败条内 [data-ref="submit-err-text"] 等嵌套查询：给独立可写桩
    },
    closest() {
      return null
    },
    fire(type, ev = {}) {
      for (const fn of el.listeners.get(type) ?? []) fn({ preventDefault: () => {}, ...ev })
    },
  }
  return el
}

/** host 桩：barQuery 的屏内落点（顶栏壳槽在 node 下为 null，barQuery 直接落到 host 桩）+ 组件挂载落点。
 *  所有桩的 querySelector 共用同一解析器：FreeTextSlotsInput 等组件在桩宿主上真实挂载时，
 *  .slot-input / [data-ref="slots"] / [data-ref="ftx-diff"] 落到同一批可断言桩元素。 */
/** .session 桩的 classList：add/remove 用 spy 承接（整句模式 patchChrome add('no-thumb') 收掉拇指区
 *  第三行、逐词模式 remove；folded 折叠态经 toggle——桩无 toggle，既有折叠用例不经此桩）。 */
type SessionStub = {
  classList: { add: Mock; remove: Mock; contains: (c: string) => boolean }
}

function stubHost(): { el: HTMLElement; ref: (name: string) => StubEl; session: SessionStub } {
  const refs = new Map<string, StubEl>()
  const ref = (name: string): StubEl => {
    if (!refs.has(name)) {
      const e = mkEl()
      e.querySelector = resolve
      refs.set(name, e)
    }
    return refs.get(name)!
  }
  const resolve = (sel: string): unknown => {
    // 组件专属落点优先（避免被通用 data-ref 分支先吞掉）
    if (sel === '[data-ref="slots"]') return ref('ftx-slots') // 整句模式槽区自绘落点
    if (sel === '[data-ref="ftx-diff"]') return ref('ftx-diff') // 检查后 diff 标色落点
    if (sel === '.slot-input') return ref('ftx-input') // FreeTextSlotsInput 自持输入框
    const m = /\[data-ref="([^"]+)"\]/.exec(sel)
    if (m) return ref(m[1])
    const a = /\[data-act="([^"]+)"\]/.exec(sel)
    if (a) return ref(`act:${a[1]}`) // patchChrome 按 data-act 揭/藏拇指区按钮（B3 显隐口径）
    return sel === '.session' ? session : null
  }
  const session: SessionStub = { classList: { add: vi.fn(), remove: vi.fn(), contains: () => false } }
  const el = mkEl() as unknown as HTMLElement & { isConnected: boolean; dataset: Record<string, string>; onclick: unknown; onpointerdown: unknown }
  ;(el as unknown as Record<string, unknown>).isConnected = true
  ;(el as unknown as Record<string, unknown>).dataset = {}
  ;(el as unknown as Record<string, unknown>).onclick = null
  ;(el as unknown as Record<string, unknown>).onpointerdown = null
  ;(el as unknown as { querySelector: (sel: string) => unknown }).querySelector = resolve
  return { el, ref, session }
}

/** 解析快捷键提示条 HTML 为「键帽组 → 动作名」（行为级断言，不钉 span/class 排版细节） */
const hintPairs = (html: string): Array<[string[], string]> =>
  [...html.matchAll(/<span class="sc-item">(.*?)<\/span>/g)].map((item) => [
    [...item[1].matchAll(/<kbd>(.*?)<\/kbd>/g)].map((k) => k[1]),
    /<b>(.*?)<\/b>/.exec(item[1])?.[1] ?? '',
  ])

/** window 桩：dictation 用 window.addEventListener 挂 SETTINGS_EVENT，捕获以便测试内广播；
 *  另补 hashchange 的裸全局 addEventListener（node 环境无此全局，挂载路径会调用，吞掉即可） */
const winListeners = new Map<string, Array<(ev: unknown) => void>>()
function stubWindow(): void {
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      winListeners.set(type, (winListeners.get(type) ?? []).filter((f) => f !== fn))
    },
  })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
}

type PlayerStub = { setLoop: Mock; load: Mock }
const lastPlayer = (mod: typeof import('../media/player')): PlayerStub =>
  (mod as unknown as { __instances: PlayerStub[] }).__instances.at(-1) as PlayerStub

describe('听写页 · 控制条循环间停档位（LOOP_GAPS 复用 + 设置双向同步）', () => {
  let dictationView: (root: HTMLElement, params: Record<string, string>) => void
  let repo: typeof import('../storage/repo')
  let playerMod: typeof import('../media/player')
  let settingsView: typeof import('./settings-view')

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    winListeners.clear()
    stubWindow()
    ;({ dictationView } = await import('./dictation'))
    repo = await import('../storage/repo')
    playerMod = await import('../media/player')
    settingsView = await import('./settings-view')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** 挂载到「本句已载入、renderAll 已跑过」的稳态（mock 全同步 resolve，flush 微任务即可） */
  async function mount(over?: Record<string, unknown>): Promise<ReturnType<typeof stubHost>> {
    const h = stubHost()
    ;(repo.getSettings as Mock).mockResolvedValue(settingsRec(over))
    ;(repo.getCourse as Mock).mockResolvedValue(courseRec())
    ;(repo.nextSegment as Mock).mockResolvedValue(courseRec().segments[0])
    dictationView(h.el, { setId: 'set-1' })
    for (let i = 0; i < 8; i++) await Promise.resolve()
    return h
  }

  /** 模拟遮罩面板档位按钮点击（root.onclick 委托，closest 命中带 dataset 的落点） */
  function clickSeg(h: ReturnType<typeof stubHost>, dataset: Record<string, string>): void {
    const node: Record<string, unknown> = { dataset }
    node.closest = (sel: string) => (sel === '[data-act],[data-loop],[data-gap],[data-rew]' ? node : null)
    ;(h.el.onclick as (ev: unknown) => void)({ target: node })
  }

  it('档位渲染：gap-seg 出 LOOP_GAPS 四档，当前 loopGapMs=600 为 on、其余不带 on', async () => {
    const h = await mount({ loopGapMs: 600 })
    const seg = h.ref('gap-seg').innerHTML
    const rendered = [...seg.matchAll(/data-gap="(\d+)"/g)].map((m) => Number(m[1]))
    expect(rendered).toEqual([...settingsView.LOOP_GAPS]) // 档位复用常量，勿复制字面量
    expect(seg).toContain('data-gap="600" class="on"')
    expect(seg).not.toContain('data-gap="300" class="on"')
    expect(seg).not.toContain('data-gap="1500" class="on"')
    expect(h.ref('gap-label').textContent).toBe('循环间停 600ms')
  })

  it('点击 1500ms：setSetting("loopGapMs",1500) + player.setLoop({times:2,gapMs:1500})，on 态切换且不整屏重建', async () => {
    const h = await mount({ loopGapMs: 600 })
    const htmlBefore = h.el.innerHTML
    clickSeg(h, { gap: '1500' })
    await Promise.resolve() // setSetting 为 fire-and-forget promise
    expect(repo.setSetting).toHaveBeenCalledWith('loopGapMs', 1500)
    expect(lastPlayer(playerMod).setLoop).toHaveBeenLastCalledWith({ times: 2, gapMs: 1500 })
    const seg = h.ref('gap-seg').innerHTML
    expect(seg).toContain('data-gap="1500" class="on"')
    expect(seg).not.toContain('data-gap="600" class="on"')
    expect(h.el.innerHTML).toBe(htmlBefore) // 局部补丁：遮罩内档位换 on，host 不整屏重渲染（输入区/焦点态不动）
  })

  it('设置面板改 loopGapMs → SETTINGS_EVENT 回广播：gap-label 文案即时刷新、on 态与面板选中态一致', async () => {
    const h = await mount({ loopGapMs: 600 })
    for (const fn of winListeners.get(settingsView.SETTINGS_EVENT) ?? []) fn({ detail: settingsRec({ loopGapMs: 1500 }) })
    expect(h.ref('gap-label').textContent).toBe('循环间停 1500ms') // 原为模板静态文案，现随设置即时刷新
    const seg = h.ref('gap-seg').innerHTML
    expect(seg).toContain('data-gap="1500" class="on"')
    expect(seg).not.toContain('data-gap="600" class="on"')
    expect(lastPlayer(playerMod).setLoop).toHaveBeenLastCalledWith({ times: 2, gapMs: 1500 }) // 循环计划即时重设
  })
})

// ---------------------------------------------------------------------------
// B3 · 双模式分派（settings.defaultMode → ClozeInput | FreeTextSlotsInput 到同一 slots-host）
// 与整句流程「填空不判分 → 检查整句评分 → 下一句落库前进 / 末句 verdict」（口径按用户澄清）。
// free-text 流程用真实 FreeTextSlotsInput 在桩宿主上挂载，经桩输入框事件驱动（非 mock 组件）。
// ---------------------------------------------------------------------------

const segs2 = (): Array<Record<string, unknown>> => [
  { id: 'set-1-s0', index: 0, startMs: 0, endMs: 4000, text: 'Where is the bee?', status: 'unstarted' },
  { id: 'set-1-s1', index: 1, startMs: 4000, endMs: 8000, text: 'The bee is here.', status: 'unstarted' },
]
const courseRecN = (segs: Array<Record<string, unknown>>): Record<string, unknown> => ({
  media: { fileName: 'unit4-modal.mp4', blob: new Blob() },
  set: { id: 'set-1', confirmed: true },
  segments: segs,
})

const clozeCount = (mod: typeof import('./slots')): number =>
  (mod as unknown as { __clozeInstances: unknown[] }).__clozeInstances.length

describe('听写页 · B3 双模式分派与整句流程（free-text = 槽位输入 + 整句评分）', () => {
  let dictationMod: typeof import('./dictation')
  let repo: typeof import('../storage/repo')
  let playerMod: typeof import('../media/player')
  let settingsView: typeof import('./settings-view')
  let slotsMod: typeof import('./slots')

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    winListeners.clear()
    stubWindow()
    dictationMod = await import('./dictation')
    repo = await import('../storage/repo')
    playerMod = await import('../media/player')
    settingsView = await import('./settings-view')
    slotsMod = await import('./slots')
    ;(slotsMod as unknown as { __clozeInstances: unknown[] }).__clozeInstances.length = 0 // mock 工厂结果跨 resetModules 缓存：手动清点
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function mountN(
    over?: Record<string, unknown>,
    segs: Array<Record<string, unknown>> = segs2(),
    enterSeg?: Record<string, unknown>,
  ): Promise<ReturnType<typeof stubHost>> {
    const h = stubHost()
    ;(repo.getSettings as Mock).mockResolvedValue(settingsRec(over))
    ;(repo.getCourse as Mock).mockResolvedValue(courseRecN(segs))
    ;(repo.nextSegment as Mock).mockResolvedValue(enterSeg ?? segs[0])
    ;(repo.saveAttempt as Mock).mockResolvedValue({ id: `${(enterSeg ?? segs[0]).id as string}#1` })
    dictationMod.dictationView(h.el, { setId: 'set-1' })
    for (let i = 0; i < 8; i++) await Promise.resolve()
    return h
  }

  function clickAct(h: ReturnType<typeof stubHost>, dataset: Record<string, string>): void {
    const node: Record<string, unknown> = { dataset }
    node.closest = (sel: string) => (sel === '[data-act],[data-loop],[data-gap],[data-rew]' ? node : null)
    ;(h.el.onclick as (ev: unknown) => void)({ target: node })
  }

  /** 驱动整句模式输入：写一个词 → input 只镜像缓冲，再显式空格交词前进（不判分；末词 → 自动检查） */
  function typeWord(h: ReturnType<typeof stubHost>, word: string): void {
    const input = h.ref('ftx-input')
    input.value = word
    input.fire('input')
    input.fire('keydown', { key: ' ' })
  }
  /** 空格交当前缓冲（含空 = 跳过） */
  function pressSpace(h: ReturnType<typeof stubHost>): void {
    h.ref('ftx-input').fire('keydown', { key: ' ' })
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  }

  /** .session 的 no-thumb 调用计数：整句模式 patchChrome add（拇指区收起、第三行高度让给作答卡），逐词模式 remove */
  const noThumbCalls = (h: ReturnType<typeof stubHost>): { added: number; removed: number } => ({
    added: h.session.classList.add.mock.calls.filter((c) => c[0] === 'no-thumb').length,
    removed: h.session.classList.remove.mock.calls.filter((c) => c[0] === 'no-thumb').length,
  })
  /** .session 的 no-thumb 最新态（模式切换用例看翻转） */
  const noThumb = (h: ReturnType<typeof stubHost>): 'on' | 'off' => {
    const cls = h.session.classList
    const events: Array<{ order: number; on: boolean }> = []
    cls.add.mock.calls.forEach((c, i) => c[0] === 'no-thumb' && events.push({ order: cls.add.mock.invocationCallOrder[i], on: true }))
    cls.remove.mock.calls.forEach((c, i) => c[0] === 'no-thumb' && events.push({ order: cls.remove.mock.invocationCallOrder[i], on: false }))
    events.sort((a, b) => a.order - b.order)
    return events.at(-1)?.on ? 'on' : 'off'
  }
  /** 检查态（替代旧「检查」钮 disabled + 「重写」「下一句」钮揭示三断言）：输入锁定 + aria 键位文案 + 提示条 */
  const expectChecked = (h: ReturnType<typeof stubHost>): void => {
    expect(h.ref('ftx-input').readOnly).toBe(true) // 检查锁定（原「检查」钮 disabled）
    expect(h.ref('ftx-input').attrs['aria-label']).toBe('已检查 · 空格/回车下一句，退格重写') // 原「下一句」「重写」钮揭示
    expect(hintPairs(h.ref('shortcut-bar').innerHTML)).toEqual([[['空格', '回车'], '下一句'], [['⌫'], '重写']])
  }
  /** 编辑态（替代旧「下一句」「重写」钮收起 + 「检查」可用）：输入可写 + aria 回填空文案 + 提示条仍是填空键位（无「下一句」）。
   *  aria 现在是判据：load() 重置 aria-label（旧实现下一句后 aria 停在「已检查」文案，已修）；
   *  桩宿主不解析 innerHTML，初始文案只能经 setAttribute 落到 attrs 上 */
  const expectEditing = (h: ReturnType<typeof stubHost>): void => {
    expect(h.ref('ftx-input').readOnly).toBe(false)
    expect(h.ref('ftx-input').attrs['aria-label']).toBe('逐词填空（整句评分）：空格下一词，回车判分，退格回上一词')
    const acts = hintPairs(h.ref('shortcut-bar').innerHTML).map((p) => p[1])
    expect(acts.length).toBeGreaterThan(0) // 提示条仍展示填空键位
    expect(acts).not.toContain('下一句')
  }
  /** 键盘入口（三钮已删，全部走 .slot-input keydown → 组件 onKey）：编辑态回车 = 判分（原「检查」钮） */
  const checkByKey = (h: ReturnType<typeof stubHost>): void => {
    h.ref('ftx-input').fire('keydown', { key: 'Enter' })
  }
  /** 检查态退格 = 重写（原「重写」钮 data-act=rewrite） */
  const rewriteByKey = (h: ReturnType<typeof stubHost>): void => {
    h.ref('ftx-input').fire('keydown', { key: 'Backspace' })
  }
  /** 编辑态缓冲空时退格 = 回上一词（回退编辑态：旧词进缓冲） */
  const backspaceByKey = (h: ReturnType<typeof stubHost>): void => {
    h.ref('ftx-input').fire('keydown', { key: 'Backspace' })
  }
  /** 浏览器侧编辑落框（退格删一字 / 敲字追加）：输入框 value 变化 → input 事件只镜像缓冲 */
  const editBuffer = (h: ReturnType<typeof stubHost>, value: string): void => {
    h.ref('ftx-input').value = value
    h.ref('ftx-input').fire('input')
  }
  /** 点已填槽回改：FreeTextSlotsInput 把 click 委托挂在 slots-host 上（dictation.ts 根 onclick 的 data-rew 分支只认 cloze） */
  function clickSlot(h: ReturnType<typeof stubHost>, index: number): void {
    const node: Record<string, unknown> = {
      getAttribute: (name: string) => (name === 'data-rew' ? String(index) : null),
      closest: (sel: string) => (sel === '[data-rew]' ? node : null),
    }
    h.ref('slots-host').fire('click', { target: node })
  }
  /** 检查态空格 = 下一句（原「下一句」钮 data-act=next-seg → onKey → cb.onNext → doNext，落库+前进） */
  const nextBySpace = (h: ReturnType<typeof stubHost>): void => {
    h.ref('ftx-input').fire('keydown', { key: ' ' })
  }
  /** 检查态回车 = 下一句（与空格同分派） */
  const nextByEnter = (h: ReturnType<typeof stubHost>): void => {
    h.ref('ftx-input').fire('keydown', { key: 'Enter' })
  }

  it('模式分派：defaultMode=free-text（默认档）→ FreeTextSlotsInput 入驻宿主、ClozeInput 不实例化', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    expect(clozeCount(slotsMod)).toBe(0) // 逐词组件不上场
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur') // 槽区已建（当前槽打字位）
    expect(h.ref('ftx-slots').innerHTML).not.toContain('slot-ok') // 填空中无红绿（不判分口径）
    // 拇指区无按钮（检查/重写/下一句三钮已删）→ .session 挂 no-thumb 收掉第三行；操作入口全在键盘提示条
    expect(noThumb(h)).toBe('on')
    expect(noThumbCalls(h).added).toBeGreaterThan(0) // patchChrome 显式 add('no-thumb')
    expect(noThumbCalls(h).removed).toBe(0)
    expect(h.ref('shortcut-bar').hidden).toBe(false) // 整句模式提示条展示（四态文案见专测）
    expectEditing(h)
    expect(hintPairs(h.ref('shortcut-bar').innerHTML)).toEqual([
      [['空格'], '下一词'],
      [['回车'], '判分'], // 「检查」入口 = 编辑态回车（原「检查」钮）
      [['⌫'], '回上一词'],
    ])
  })

  it('模式分派：defaultMode=cloze → ClozeInput 入驻宿主、.session 不挂 no-thumb（拇指区四钮照旧，逐词流程零改动）', async () => {
    const h = await mountN({ defaultMode: 'cloze' })
    expect(clozeCount(slotsMod)).toBe(1)
    expect(noThumb(h)).toBe('off') // 逐词模式拇指区保留：patchChrome 显式 remove('no-thumb')
    expect(noThumbCalls(h).added).toBe(0)
    expect(noThumbCalls(h).removed).toBeGreaterThan(0)
    expect(h.ref('act:submit').hidden).toBe(false) // 「交卷判定」保持
    expect(h.ref('act:h2').hidden).toBe(false)
    expect(h.ref('cloze-legend').style.display).toBe('') // 逐词图例保持
    expect(h.ref('shortcut-bar').hidden).toBe(true) // cloze 逐词模式键位不变，提示条隐藏
  })

  it('填空不判分：逐词输入后槽区中性展示（无红绿无锁定），全部槽填完自动整句检查', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where') // 显式空格交词
    typeWord(h, 'is')
    typeWord(h, 'the')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="0" role="button" style="--n:5">where</span>') // 已填词中性展示（显式交词存归一化 token，与 cloze 展示口径一致；带 --n 走同一宽度公式）
    expect(h.ref('ftx-slots').innerHTML).not.toContain('slot-ok')
    expect(h.ref('ftx-slots').innerHTML).not.toContain('slot-bad')
    expectEditing(h) // 未检查：编辑态（原「下一句」钮不出现）
    expect(hintPairs(h.ref('shortcut-bar').innerHTML)).toEqual([[['空格', '回车'], '判分'], [['⌫'], '回上一词']]) // 有内容 → 回车判分入口放开（原「检查」钮 disabled=false）
    expect(h.ref('status-chip').textContent).toBe('已填 3/4 词 · 空格跳词 · 填完自动检查')
    typeWord(h, 'bex') // 第 4 词（错拼）→ 末槽显式交词后自动整句检查
    expectChecked(h) // 检查后：锁定 + 键位切到 空格/回车=下一句、⌫=重写（原「下一句」「重写」钮揭示 + 「检查」锁定）
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-bad') // 错词标红
    expect(h.ref('ftx-slots').innerHTML).toContain('bee') // 正确拼写角标（slot.answer）
    expect(h.ref('ftx-diff').innerHTML).toContain('w-bad') // diff 行「→ 正确词」标色
    expect(h.ref('status-chip').textContent).toBe('未通过 · 1 处（错 1 · 漏 0 · 多 0）')
  })

  it('整句模式输入达槽宽也不自动跳词：只显式空格才交词前进', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    const input = h.ref('ftx-input')
    input.value = 'Where'
    input.fire('input') // 达槽宽（5）但未显式交词 → 只镜像缓冲
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur" data-cur="0"')
    expect(h.ref('ftx-slots').innerHTML).toContain('typing">Where</span>')
    expect(input.value).toBe('Where')
    input.fire('keydown', { key: ' ' }) // 显式交词 → 前进到下一槽并清空输入框
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur" data-cur="1"')
    expect(input.value).toBe('')
  })

  it('整句模式短词/错词空格也按 1 槽提交前进（freeAutoAdvanceCount=0 强制 1）', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    const input = h.ref('ftx-input')
    input.value = 'g' // 第 0 槽宽 5，未达槽宽 → n=0
    input.fire('input')
    input.fire('keydown', { key: ' ' })
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="0" role="button" style="--n:5">g</span>')
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur" data-cur="1"')
    expect(input.value).toBe('')
  })

  it('回退编辑态（整句·退格）：⌫ 回上一词 → 旧词真正进输入缓冲（inputEl.value 同步、.typing 显示）→ ⌫ 删一字 → 敲字追加 → 空格重交落 texts', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    const input = h.ref('ftx-input')
    typeWord(h, 'Whre') // 第 0 槽错拼 → 显式空格交词
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="0" role="button" style="--n:5">whre</span>') // 槽内存归一化 token
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="1"')
    expect(input.value).toBe('')
    backspaceByKey(h) // 缓冲空 + 退格 = 回上一词（编辑态，不是检查态重写）
    expect(input.value).toBe('whre') // 旧词（槽内 token）真正进缓冲（旧实现：value 仍空，再退格/敲字都作用在空缓冲上）
    expect(h.ref('ftx-slots').innerHTML).toContain('<span class="slot slot-cur" data-cur="0" style="--n:5"><span class="tw"><span class="typing">whre</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(h.ref('ftx-slots').innerHTML).not.toContain('data-rew="0"') // 第 0 槽回到当前打字位，不再是可点已填槽
    expectEditing(h)
    editBuffer(h, 'whr') // 浏览器退格删一字 → 落框 input 只镜像
    expect(h.ref('ftx-slots').innerHTML).toContain('<span class="typing">whr</span>')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="0"') // 未交词不前进
    editBuffer(h, 'where') // 敲字追加
    expect(h.ref('ftx-slots').innerHTML).toContain('<span class="typing">where</span>')
    pressSpace(h) // 空格重交 → 落 texts[0]（归一化 token），前进到第 1 槽
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="0" role="button" style="--n:5">where</span>')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="1"')
    expect(h.ref('ftx-slots').innerHTML).not.toContain('slot-cur" data-cur="0"')
    expect(input.value).toBe('')
    expect(h.ref('status-chip').textContent).toBe('已填 1/4 词 · 空格跳词 · 填完自动检查')
  })

  it('回退编辑态（整句·点槽）：点第 0 槽 → 旧词进缓冲、槽回当前位、其它已填槽保留 → ⌫ 删一字 → 追加 → 空格重交落 texts 并回到首个未填槽', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    const input = h.ref('ftx-input')
    typeWord(h, 'Where')
    typeWord(h, 'iz') // 第 1 槽错拼
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="2"')
    clickSlot(h, 0) // 点已填的第 0 槽
    expect(input.value).toBe('where') // 已填词（槽内 token）退回缓冲（旧实现：gotoFreeSlot 只改 state.typing，输入框仍空）
    expect(h.ref('ftx-slots').innerHTML).toContain('<span class="slot slot-cur" data-cur="0" style="--n:5"><span class="tw"><span class="typing">where</span><span class="caret"></span></span><i class="mark">进行中</i></span>')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="1" role="button" style="--n:2">iz</span>') // 其它已填槽原样
    expect(h.ref('ftx-slots').innerHTML).toContain('<span class="slot slot--w" style="--n:3"></span>')
    expect(h.ref('status-chip').textContent).toBe('已填 1/4 词 · 空格跳词 · 填完自动检查')
    editBuffer(h, 'wher') // 退格删一字
    editBuffer(h, 'where') // 追加
    pressSpace(h) // 空格重交 → texts[0]，跳到首个未填槽（第 1 槽已填 → 第 2 槽）
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="0" role="button" style="--n:5">where</span>')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="2"')
    expect(input.value).toBe('')
    expect(h.ref('status-chip').textContent).toBe('已填 2/4 词 · 空格跳词 · 填完自动检查')
    // 再点另一个已填槽（第 2 槽 'th'）回改：同款旧词进缓冲、槽回当前位
    editBuffer(h, 'th')
    pressSpace(h) // 第 2 槽先交 'th'
    expect(h.ref('ftx-slots').innerHTML).toContain('data-rew="2" role="button" style="--n:3">th</span>')
    clickSlot(h, 2)
    expect(input.value).toBe('th')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="2"')
  })

  it('检查态 → 下一句 → load() 重置 aria：检查后 aria=「已检查」，新句载入回填空文案（旧实现停在「已检查」）', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    expect(h.ref('ftx-input').attrs['aria-label']).toBe('逐词填空（整句评分）：空格下一词，回车判分，退格回上一词')
    typeWord(h, 'Where')
    checkByKey(h) // 中途回车 = 判分 → 检查态
    expectChecked(h) // aria=「已检查 · 空格/回车下一句，退格重写」
    nextBySpace(h) // 下一句
    await flush()
    expectEditing(h) // 新句：readOnly 解锁 + aria 回填空文案 + 提示条回填空键位
    expect(h.ref('ftx-input').value).toBe('')
    expect(h.ref('ftx-slots').innerHTML).toContain('data-cur="0"') // 新句槽区重建、光标在第 0 槽
  })

  it('检查态空格→下一句落库参数：mode=free-text、wordAttempts=整句判定契约、hintLevel 恒 0，并前进下一句', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where')
    typeWord(h, 'is')
    typeWord(h, 'the')
    typeWord(h, 'bex') // 末槽显式交词后自动检查
    nextBySpace(h) // 检查态空格 = 下一句（原「下一句」钮 → 同走 doNext）
    await flush()
    const expected = judgeFreeTextAttempt('Where is the bex', 'Where is the bee?')
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        segmentId: 'set-1-s0',
        mode: 'free-text',
        wordAttempts: expected.wordAttempts, // 与 core 判定同源（extra 不在内）
        passed: expected.passed,
        hintLevel: 0, // 整句模式无提示参与 → hintsUsed 恒 0
        elapsedMs: expect.any(Number),
      }),
    )
    expect(lastPlayer(playerMod).load).toHaveBeenLastCalledWith(expect.anything(), 4000, 8000) // 前进第 2 句
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur') // 新句槽区重建
    expectEditing(h) // 新句未检查：编辑态（原「下一句」钮收起）
  })

  it('F3：整句连句顶栏进度/「一次过 N」即时刷新（doNext 本地记账与 statusAfterAttempt/computeFirstTryPass 同口径）', async () => {
    const segs = [
      ...segs2(),
      { id: 'set-1-s2', index: 2, startMs: 8000, endMs: 12000, text: 'Buzz buzz buzz.', status: 'unstarted' },
    ]
    const h = await mountN({ defaultMode: 'free-text' }, segs)
    for (const w of ['Wherr', 'iz', 'zee', 'bee']) typeWord(h, w) // 第 1 句含错 → 自动检查未通过
    nextBySpace(h)
    await flush()
    expect(h.ref('chip-stat').textContent).toBe('句 0/3 · 一次过 0') // attempting 不计 done、fail 不计一次过
    for (const w of ['The', 'bee', 'is', 'here']) typeWord(h, w) // 第 2 句全对
    nextBySpace(h)
    await flush()
    expect(h.ref('chip-stat').textContent).toBe('句 1/3 · 一次过 1') // 本地记账后 renderAll 即时刷新
  })

  it('编辑态回车可随时整句评分：含未填/跳过槽（记 missed）也可检查；未检查时空格/回车不落库不前进', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where') // 显式空格交词
    pressSpace(h) // 第一次空格 = 明确跳过当前槽（D4 语义，检查时 missed）
    expect(h.ref('ftx-slots').innerHTML).toContain('跳过')
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-cur" data-cur="2"')
    typeWord(h, 'is')
    checkByKey(h) // 编辑态回车 = 整句判分（原「检查」钮）—— 半截句子主动检查
    expectChecked(h)
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-miss')
    expect(h.ref('ftx-slots').innerHTML).toContain('漏') // 检查后跳过/未填统一按 missed 标黄
    expect(h.ref('ftx-diff').innerHTML).toContain('w-miss')
    expect(h.ref('status-chip').textContent).toBe('未通过 · 2 处（错 0 · 漏 2 · 多 0）')
    nextBySpace(h) // 检查态空格 = 下一句
    await flush()
    const expected = judgeFreeTextAttempt('Where is', 'Where is the bee?')
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s0', mode: 'free-text', passed: false, wordAttempts: expected.wordAttempts }),
    )
    // 未检查不前进（双保险）：重挂后未检查直接按空格（=跳词）/回车（=判分，纯跳过无内容 → 早退）→ 不落库、不前进
    await mountN({ defaultMode: 'free-text' })
    const savesBefore = (repo.saveAttempt as Mock).mock.calls.length
    const loadsBefore = lastPlayer(playerMod).load.mock.calls.length
    nextBySpace(h)
    nextByEnter(h)
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledTimes(savesBefore) // 仍只是上面那一次
    expect(lastPlayer(playerMod).load).toHaveBeenCalledTimes(loadsBefore)
    expectEditing(h)
  })

  it('检查态退格=重写：回到可编辑状态，定位首个未过槽保留已填词，只改错词再检查后按新结果落库', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where')
    typeWord(h, 'is')
    typeWord(h, 'the')
    typeWord(h, 'bex') // 末槽显式交词后自动检查：末词错
    expectChecked(h)
    rewriteByKey(h) // 检查态退格 = 重写（原「重写」钮）
    expectEditing(h) // 回到编辑态：输入解锁、键位回填空态（原「下一句」钮收起 + 「检查」放开）
    expect(hintPairs(h.ref('shortcut-bar').innerHTML)).toEqual([[['空格', '回车'], '判分'], [['⌫'], '回上一词']]) // 其余槽已填：回车再判分
    expect(h.ref('ftx-input').value).toBe('bex') // 错词退回输入缓冲可改（只改错词）
    typeWord(h, 'bee') // 改对 → 末槽显式交词后自动再检查
    expect(h.ref('ftx-slots').innerHTML).toContain('slot-ok')
    expect(h.ref('status-chip').textContent).toBe('通过 · 逐词全对')
    expectChecked(h)
    nextBySpace(h)
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s0', mode: 'free-text', passed: true, hintLevel: 0 }),
    )
    expect(lastPlayer(playerMod).load).toHaveBeenLastCalledWith(expect.anything(), 4000, 8000)
  })

  it('末句（其后无非终态句）→ 走既有 verdict 跳转（整课复盘口径不变）', async () => {
    const loc = { hash: '' }
    vi.stubGlobal('location', loc)
    const segs = segs2()
    segs[0] = { ...segs[0], status: 'passed' } // 第 1 句已终态
    const h = await mountN({ defaultMode: 'free-text' }, segs, segs[1])
    for (const w of ['The', 'bee', 'is', 'here']) typeWord(h, w) // 全对 → 末槽交词后自动检查
    nextBySpace(h) // 检查态空格 = 下一句（末句）
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s1', mode: 'free-text', passed: true, hintLevel: 0 }),
    )
    expect(loc.hash).toMatch(/^#\/verdict\/set-1\/set-1-s1%231$/) // 既有 verdict 跳转（attemptId 编码同 doSubmit）
  })

  it('保存失败：回滚可重试（retry-submit 回到整句保存链路），本句不前进；成功后照常前进', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    vi.stubGlobal('document', { createElement: () => h.ref('submit-err-bar') }) // showSubmitError 动态注入错误条（桩承接）
    ;(repo.saveAttempt as Mock).mockRejectedValueOnce(new Error('IDB dead'))
    typeWord(h, 'Where')
    typeWord(h, 'is')
    typeWord(h, 'the')
    typeWord(h, 'bee')
    nextBySpace(h)
    await flush()
    expect(lastPlayer(playerMod).load).toHaveBeenCalledTimes(1) // 停在本句
    expect(h.ref('submit-err-bar').style.display).toBe('flex') // 人话错误条（复用交卷失败条）
    clickAct(h, { act: 'retry-submit' }) // 重试（saveAttempt 已恢复 resolve）
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledTimes(2)
    expect(lastPlayer(playerMod).load).toHaveBeenLastCalledWith(expect.anything(), 4000, 8000) // 重试成功后前进
  })

  it('onSettings 切模式（cloze→free-text）：整句组件即时重建、当前句 index 不丢、cloze 控件即时隐藏', async () => {
    const h = await mountN({ defaultMode: 'cloze' })
    expect(clozeCount(slotsMod)).toBe(1)
    const loadCallsBefore = lastPlayer(playerMod).load.mock.calls.length
    for (const fn of winListeners.get(settingsView.SETTINGS_EVENT) ?? []) {
      fn({ detail: settingsRec({ defaultMode: 'free-text' }) })
    }
    expect(h.ref('shortcut-bar').hidden).toBe(false) // 整句控件即时揭示：键位提示条（原「检查」钮）
    expectEditing(h)
    expect(noThumb(h)).toBe('on') // 切到整句 → .session 即时挂 no-thumb（拇指区收起）
    expect(h.ref('act:submit').hidden).toBe(true) // cloze 专属控件即时隐藏
    expect(h.ref('cloze-legend').style.display).toBe('none')
    expect(lastPlayer(playerMod).load.mock.calls.length).toBe(loadCallsBefore) // 不重载媒体（当前句不变）
    // 进度（当前句 index）不丢：在重建后的组件里填完整句 → 下一句落库仍落在本句上
    for (const w of ['Where', 'is', 'the', 'bee']) typeWord(h, w)
    nextBySpace(h)
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledWith(expect.objectContaining({ segmentId: 'set-1-s0', mode: 'free-text' }))
  })

  it('onSettings 切回 cloze：逐词流程即时回归（ClozeInput 重建并载入当前句，no-thumb 摘掉、四钮回归）', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    expect(noThumb(h)).toBe('on')
    for (const fn of winListeners.get(settingsView.SETTINGS_EVENT) ?? []) {
      fn({ detail: settingsRec({ defaultMode: 'cloze' }) })
    }
    expect(clozeCount(slotsMod)).toBe(1) // cloze 组件重建
    expect(h.ref('act:submit').hidden).toBe(false)
    expect(h.ref('act:h2').hidden).toBe(false)
    expect(noThumb(h)).toBe('off') // 切回逐词 → .session 即时摘掉 no-thumb（跟随模式翻转）
    expect(h.ref('cloze-legend').style.display).toBe('')
    const clozeInst = (slotsMod as unknown as { __clozeInstances: Array<{ load: Mock }> }).__clozeInstances.at(-1)!
    expect(clozeInst.load).toHaveBeenCalledWith('Where is the bee?') // 当前句文本重载（index 不丢）
  })

  it('cloze 回归不破坏：交卷判定仍走 doSubmit（mode=cloze、hintLevel 口径不变）→ verdict 跳转', async () => {
    const loc = { hash: '' }
    vi.stubGlobal('location', loc)
    const h = await mountN({ defaultMode: 'cloze' })
    clickAct(h, { act: 'submit' }) // unresolvedCount mock 恒 0 → 直接交卷
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s0', mode: 'cloze', hintLevel: 0, passed: true }),
    )
    expect(loc.hash).toMatch(/^#\/verdict\/set-1\/set-1-s0%231$/)
    expect(lastPlayer(playerMod).load).toHaveBeenCalledTimes(1) // cloze 无「下一句」前进（交卷即出屏）
  })

  it('free-text chrome 口径：cloze 专属控件全隐藏（hintsUsed 恒 0），检查后键位切到下一句/重写', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    expect(noThumb(h)).toBe('on')
    expect(h.ref('act:submit').hidden).toBe(true) // 交卷判定
    expect(h.ref('act:h2').hidden).toBe(true) // H2
    expect(h.ref('act:h3').hidden).toBe(true) // H3
    expect(h.ref('act:peek').hidden).toBe(true) // 看一眼 H4（提示链整体不出）
    expect(h.ref('hint-chip').hidden).toBe(true)
    expect(h.ref('fix-btn').hidden).toBe(true) // 回头改错
    expect(h.ref('confirm-bar').style.display).toBe('none') // 确认条
    expect(h.ref('cloze-legend').style.display).toBe('none') // 逐词图例（跳过/退格文案）
    for (const w of ['Where', 'is', 'the', 'bee']) typeWord(h, w) // 全对 → 末槽交词后自动检查
    expectChecked(h) // 检查后：键位切到 空格/回车=下一句、⌫=重写（原「下一句」钮揭示）
    expect(h.ref('status-chip').textContent).toBe('通过 · 逐词全对')
  })

  it('回车中途直接判分：半句回车 → 检查锁定、键位切到下一句/重写、半截缓冲入槽', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where')
    typeWord(h, 'is')
    const input = h.ref('ftx-input')
    input.value = 'the'
    input.fire('input') // 半截缓冲只镜像，不交词
    input.fire('keydown', { key: 'Enter' }) // 中途回车 = 直接判分
    expectChecked(h) // 检查锁定 + 键位切到 空格/回车=下一句、⌫=重写（原「下一句」「重写」钮揭示 + 「检查」锁定）
    expect(h.ref('status-chip').textContent).toBe('未通过 · 1 处（错 0 · 漏 1 · 多 0）')
    expect(h.ref('ftx-slots').innerHTML).toContain('slot slot-ok" style="--n:3">the</span>') // 半截缓冲 'the' 已入第 3 槽（未丢）
    expect(input.value).toBe('')
    nextBySpace(h)
    await flush()
    const expected = judgeFreeTextAttempt('Where is the', 'Where is the bee?')
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'free-text', passed: false, wordAttempts: expected.wordAttempts }),
    )
  })

  it('空内容回车 = no-op：不检查、不锁输入、仍为编辑态（无内容 → 判分入口等同禁用）', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    checkByKey(h)
    expectEditing(h) // 原「检查」钮 disabled（无内容）+ 「下一句」「重写」收起
    expect(h.ref('status-chip').textContent).toBe('已填 0/4 词 · 空格跳词 · 填完自动检查') // 未检查
  })

  it('检查态空格 = 下一句：走 doNext 落库（mode=free-text、hintLevel 恒 0）并前进下一句', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    for (const w of ['Where', 'is', 'the', 'bee']) typeWord(h, w) // 末槽空格 → 自动检查
    expectChecked(h)
    nextBySpace(h) // 检查态空格 = 下一句
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s0', mode: 'free-text', passed: true, hintLevel: 0 }),
    )
    expect(lastPlayer(playerMod).load).toHaveBeenLastCalledWith(expect.anything(), 4000, 8000) // 前进第 2 句
  })

  it('检查态连按不重复落库：落库在途期间第二次 空格/回车 被 doNext 的 submitted 守卫吞掉，只前进一次', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    for (const w of ['Where', 'is', 'the', 'bee']) typeWord(h, w) // 末槽空格 → 自动检查
    expectChecked(h)
    let resolveSave!: (row: { id: string }) => void
    ;(repo.saveAttempt as Mock).mockImplementationOnce(() => new Promise<{ id: string }>((res) => (resolveSave = res))) // IDB 在途
    nextBySpace(h) // 第一次：进 doNext，submitted=true，等落库
    nextByEnter(h) // 第二次（在途）：守卫早退
    nextBySpace(h) // 第三次（仍在途）：同上
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(lastPlayer(playerMod).load).toHaveBeenCalledTimes(1) // 仅挂载时的载入，未前进
    resolveSave({ id: 'set-1-s0#1' })
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledTimes(1)
    expect(lastPlayer(playerMod).load).toHaveBeenLastCalledWith(expect.anything(), 4000, 8000) // 落库完成后只前进一次
    expectEditing(h)
  })

  it('检查态回车 = 下一句：末句走既有 verdict 跳转', async () => {
    const loc = { hash: '' }
    vi.stubGlobal('location', loc)
    const segs = segs2()
    segs[0] = { ...segs[0], status: 'passed' } // 第 1 句已终态 → 第 2 句为末句
    const h = await mountN({ defaultMode: 'free-text' }, segs, segs[1])
    for (const w of ['The', 'bee', 'is', 'here']) typeWord(h, w) // 末槽空格 → 自动检查
    expectChecked(h)
    nextByEnter(h) // 检查态回车 = 下一句
    await flush()
    expect(repo.saveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ segmentId: 'set-1-s1', mode: 'free-text', passed: true, hintLevel: 0 }),
    )
    expect(loc.hash).toMatch(/^#\/verdict\/set-1\/set-1-s1%231$/)
  })

  it('检查态退格 = 重写：解锁回改、键位回填空态、首个未过槽词退回缓冲', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    for (const w of ['Where', 'zz', 'the', 'bex']) typeWord(h, w) // 末槽空格 → 自动检查（2 错）
    expectChecked(h)
    rewriteByKey(h) // 检查态退格 = 重写
    expectEditing(h) // 原「下一句」「重写」收起 + 「检查」放开
    expect(h.ref('ftx-input').value).toBe('zz') // 首个未过槽（第 1 槽 wrong）词退回缓冲
    expect(h.ref('status-chip').textContent).toBe('已填 3/4 词 · 空格跳词 · 填完自动检查') // 回到填空态
  })

  it('拇指区无按钮可点：合成 click(data-act=check/rewrite/next-seg) 全部 no-op（onClick 不再认三钮，入口只剩键盘）', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    typeWord(h, 'Where')
    typeWord(h, 'is')
    clickAct(h, { act: 'check' }) // 编辑态合成点击：不评分
    expectEditing(h)
    expect(h.ref('ftx-slots').innerHTML).not.toContain('slot-ok')
    checkByKey(h) // 键盘判分 → 检查态
    expectChecked(h)
    clickAct(h, { act: 'rewrite' }) // 检查态合成点击：不重写
    expectChecked(h)
    clickAct(h, { act: 'next-seg' }) // 检查态合成点击：不落库、不前进
    await flush()
    expect(repo.saveAttempt).not.toHaveBeenCalled()
    expect(lastPlayer(playerMod).load).toHaveBeenCalledTimes(1) // 仅挂载时的载入
    expectChecked(h)
  })

  it('屏层快捷键提示条：随会话态换四态文案；cloze 模式恒 hidden', async () => {
    const h = await mountN({ defaultMode: 'free-text' })
    const bar = h.ref('shortcut-bar')
    expect(bar.hidden).toBe(false)
    expect(hintPairs(bar.innerHTML)).toEqual([[['空格'], '下一词'], [['回车'], '判分'], [['⌫'], '回上一词']])
    for (const w of ['Where', 'is', 'the']) typeWord(h, w)
    expect(hintPairs(bar.innerHTML)).toEqual([[['空格', '回车'], '判分'], [['⌫'], '回上一词']]) // 末槽：这次空格会判分
    typeWord(h, 'bee') // 末槽空格 → 自动检查
    expect(hintPairs(bar.innerHTML)).toEqual([[['空格', '回车'], '下一句'], [['⌫'], '重写']])
    h.ref('ftx-input').fire('keydown', { key: 'Backspace' }) // 检查态退格 → 重写
    expect(hintPairs(bar.innerHTML)).toEqual([[['空格', '回车'], '判分'], [['⌫'], '回上一词']]) // 回编辑态（其余槽已填）
    // cloze 模式：提示条整体隐藏
    for (const fn of winListeners.get(settingsView.SETTINGS_EVENT) ?? []) {
      fn({ detail: settingsRec({ defaultMode: 'cloze' }) })
    }
    expect(h.ref('shortcut-bar').hidden).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// B3 · FreeTextSlotsInput 纯模型（填空不判分 / 跳过 / 回改 / 整句评分 / 逐槽终态映射）
// ---------------------------------------------------------------------------

describe('B3 · FreeTextSlotsInput 会话模型（填空不判分，检查整句评分）', () => {
  let m: typeof import('./dictation')
  beforeAll(async () => {
    m = await import('./dictation')
  })

  const session = (): import('./dictation').FreeSlotsState => m.newFreeSlotsSession('Where is the bee?')

  it('newFreeSlotsSession：槽位 = 归一化答案 token（RK7），初始指向第 0 槽', () => {
    const s = session()
    expect(s.slots.map((x) => x.answer)).toEqual(['where', 'is', 'the', 'bee'])
    expect(s.texts).toEqual(['', '', '', ''])
    expect(s.cur).toBe(0)
    expect(s.checked).toBe(false)
  })

  it('commitFreeSlot：只记原文前进不判分；空词直接跳过；填完 cur=-1', () => {
    const s = session()
    expect(m.commitFreeSlot(s, 'Where')).toBe('ok')
    expect(s.texts[0]).toBe('Where')
    expect(s.cur).toBe(1)
    expect(m.commitFreeSlot(s, '  ')).toBe('ok') // 空缓冲 = 直接跳过（无 justFull 吞提交）
    expect(s.skipped[1]).toBe(true)
    expect(s.cur).toBe(2)
    m.commitFreeSlot(s, 'the')
    m.commitFreeSlot(s, 'bee')
    expect(s.cur).toBe(-1)
    expect(s.checked).toBe(false) // 模型层不自动检查（自动检查是组件 submit 的职责）
  })

  it('F4 · freeAutoAdvanceCount：显式交词跨槽判据与判定同管道（全规则）——前缀吻合跨槽 / 宽度交 1 槽', () => {
    // N3 开启：don't → do not（2 槽吻合，一次跨槽）
    const s3 = m.newFreeSlotsSession("Don't stop.", { n3: true })
    expect(s3.slots.map((x) => x.answer)).toEqual(['do', 'not', 'stop'])
    s3.typing = "don't"
    expect(m.freeAutoAdvanceCount(s3, { n3: true })).toBe(2) // A：前缀吻合跨槽
    s3.typing = 'do'
    expect(m.freeAutoAdvanceCount(s3, { n3: true })).toBe(1)
    s3.typing = 'don' // 未吻合、同管道长 3 ≥ 槽宽 2 → 交 1（错词也前进，不阻断）
    expect(m.freeAutoAdvanceCount(s3, { n3: true })).toBe(1)
    s3.typing = 'd'
    expect(m.freeAutoAdvanceCount(s3, { n3: true })).toBe(0) // 未达宽不前进（不提前切槽）
    // 默认管道（N3 关）：整词长度判据与既有行为一致（回归）
    const s0 = session()
    s0.typing = 'Where'
    expect(m.freeAutoAdvanceCount(s0)).toBe(1)
    s0.typing = 'Wher'
    expect(m.freeAutoAdvanceCount(s0)).toBe(0)
    s0.typing = 'Wherr' // 错词但达槽宽 → 前进
    expect(m.freeAutoAdvanceCount(s0)).toBe(1)
  })

  it('retreat/goto：已填词退回输入缓冲可改；checked 后不可回改', () => {
    const s = session()
    m.commitFreeSlot(s, 'Where')
    m.commitFreeSlot(s, 'is')
    expect(m.retreatFreeSlot(s)).toBe(true)
    expect(s.cur).toBe(1)
    expect(s.typing).toBe('is') // 词退回缓冲
    expect(s.texts[1]).toBe('')
    expect(m.retreatFreeSlot(s)).toBe(true)
    expect(m.retreatFreeSlot(s)).toBe(false) // 第 0 槽不可退
    m.commitFreeSlot(s, 'x') // 拼错前进
    s.checked = true // 检查锁定（模型层无 check 动作，锁定态由组件 check 置位）
    expect(m.gotoFreeSlot(s, 3)).toBe(false) // 检查后锁定：点槽回改不可用（重写解锁才可改）
  })

  it('judgeFreeSlots：整句 DP 对齐（错词 wrong/跳过 missed），wordAttempts.slotIndex = 槽序', () => {
    const s = session()
    m.commitFreeSlot(s, 'Where')
    m.commitFreeSlot(s, '') // 跳过 is
    m.commitFreeSlot(s, 'the')
    m.commitFreeSlot(s, 'bex')
    const r = m.judgeFreeSlots(s)
    expect(r.passed).toBe(false)
    expect(r.wrongCount).toBe(1)
    expect(r.missedCount).toBe(1)
    expect(r.wordAttempts.map((w) => [w.slotIndex, w.final])).toEqual([
      [0, 'correct'],
      [1, 'missed'],
      [2, 'correct'],
      [3, 'wrong'],
    ])
    const ok = session()
    for (const w of ['Where', 'is', 'the', 'bee']) m.commitFreeSlot(ok, w)
    expect(m.judgeFreeSlots(ok).passed).toBe(true) // 一字不差才过（D9 口径）
  })

  it('freeSlotFinals / firstFreeUnresolved：终态映射按槽序；重写定位首个未过槽', () => {
    const s = session()
    for (const w of ['Where', 'zz', 'the', 'bex']) m.commitFreeSlot(s, w)
    const r = m.judgeFreeSlots(s)
    const finals = m.freeSlotFinals(r, s.slots.length)
    expect(finals).toEqual(['correct', 'wrong', 'correct', 'wrong'])
    expect(m.firstFreeUnresolved({ ...s, checked: true, result: r })).toBe(1) // 首个 wrong
    const allOk = session()
    for (const w of ['Where', 'is', 'the', 'bee']) m.commitFreeSlot(allOk, w)
    expect(m.firstFreeUnresolved({ ...allOk, checked: true, result: m.judgeFreeSlots(allOk) })).toBe(0) // 全对 → 第 0 槽重填
  })

  it('组件：空格跳过/退格回改/检查锁定 readOnly/重写解锁定位首个错槽（桩输入框事件驱动）', async () => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const host = mkEl()
    const input = mkEl()
    const slots = mkEl()
    const diff = mkEl()
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : null
    const checked: unknown[] = []
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, resolveRules(), {
      onChange: () => {},
      onChecked: (r) => checked.push(r),
    })
    c.load('Where is the bee?')
    input.value = ' '
    input.fire('keydown', { key: ' ' }) // 空缓冲空格 = 跳过
    expect(slots.innerHTML).toContain('跳过')
    input.value = ''
    input.fire('keydown', { key: 'Backspace' }) // 退格回改（缓冲空才生效）
    expect(slots.innerHTML).toContain('slot-cur') // 回到打字位
    for (const w of ['Where', 'is', 'the', 'bex']) {
      input.value = w
      input.fire('input') // 输入只镜像，不交词
      input.fire('keydown', { key: ' ' }) // 显式空格交词；末槽填完自动检查
    }
    expect(checked).toHaveLength(1)
    expect(input.readOnly).toBe(true) // 检查后锁定
    expect(diff.innerHTML).toContain('w-bad')
    c.rewrite()
    expect(input.readOnly).toBe(false)
    expect(input.value).toBe('bex') // 首个错槽词退回缓冲
    expect(input.attrs['aria-label']).not.toContain('已检查')
    input.value = 'bee'
    input.fire('input') // 输入只镜像
    input.fire('keydown', { key: ' ' }) // 改对 → 末槽空格交词后自动再检查
    expect(checked).toHaveLength(2)
    expect((checked[1] as { passed: boolean }).passed).toBe(true)
    c.destroy()
    expect(host.innerHTML).toBe('')
    expect(input.listeners.get('keydown')).toHaveLength(0) // 监听已解绑
  })

  it('组件：显式交词保留超出跨槽数的残段，不静默丢词', async () => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const host = mkEl()
    const input = mkEl()
    const slots = mkEl()
    const diff = mkEl()
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : null
    // 关闭 N6 保留大小写，直接断言原样 token 入槽（残段保留与大小写规则无关）
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, resolveRules({ n6: false }), {
      onChange: () => {},
      onChecked: () => {},
    })
    c.load('Where is the bee?')
    input.value = 'Where xyz'
    input.fire('input')
    input.fire('keydown', { key: ' ' }) // 显式空格交词（跨槽判据）
    expect(c.state.texts[0]).toBe('Where')
    expect(c.state.typing).toBe('xyz')
    expect(input.value).toBe('xyz')
    expect(slots.innerHTML).toContain('data-cur="1"')
    c.destroy()
  })

  it('组件：当前槽固定宽 + 打字区 .tw；输入超槽宽后 render 把 .tw 滚到尾部（scrollSlotTail），槽区 HTML 宽度口径不变', async () => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const host = mkEl()
    const input = mkEl()
    const diff = mkEl()
    const tw = { scrollWidth: 160, scrollLeft: 0 } // 桩布局：打字内容已超出槽宽
    const slots = mkEl()
    slots.querySelector = (sel: string): unknown => (sel === '.slot-cur .tw' && slots.innerHTML.includes('class="tw"') ? tw : null)
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : sel === '.slot-cur .tw' ? slots.querySelector(sel) : null
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, resolveRules(), {
      onChange: () => {},
      onChecked: () => {},
    })
    c.load('The quick brown fox jumps.') // 首词 The：槽宽 3
    expect(slots.innerHTML).toContain('<span class="slot slot-cur" data-cur="0" style="--n:3"><span class="tw">')
    input.value = 'quicker' // 7 字母打进 3 字符槽：整句模式不自动交词，缓冲全留在当前槽
    input.fire('input')
    expect(slots.innerHTML).toContain('<span class="tw"><span class="typing">quicker</span><span class="caret"></span></span>')
    expect(slots.innerHTML).toContain('data-cur="0" style="--n:3"') // --n 仍是答案词长，不随 typing 变
    expect(tw.scrollLeft).toBe(160) // render 末尾 scrollSlotTail：滚到尾部（隐藏左侧、露出正在输入的末尾）
    tw.scrollLeft = 0
    input.value = 'quicke' // 退一字仍超宽 → 再次重绘再次滚到尾部
    input.fire('input')
    expect(tw.scrollLeft).toBe(160)
    c.destroy()
  })

  it('F4：N3 开启时显式交词跨槽判据与判定同管道——缩写 don\'t 一次跨 do+not 两槽吻合前进', async () => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const rules = resolveRules({ n3: true }) // don't → do not（2 token 2 槽）
    const host = mkEl()
    const input = mkEl()
    const slots = mkEl()
    const diff = mkEl()
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : null
    const checked: Array<{ passed: boolean }> = []
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, rules, {
      onChange: () => {},
      onChecked: (r) => checked.push(r),
    })
    c.load("Don't stop.")
    input.value = "don't"
    input.fire('input') // 输入只镜像，不交词
    input.fire('keydown', { key: ' ' }) // A：归一化 tokens [do, not] 与答案前缀逐槽吻合 → 一次跨两槽
    expect(slots.innerHTML).toContain('>do</span>')
    expect(slots.innerHTML).toContain('>not</span>')
    expect(slots.innerHTML).toContain('slot-cur" data-cur="2') // 光标到第 3 槽
    input.value = 'stop'
    input.fire('input') // 输入只镜像
    input.fire('keydown', { key: ' ' }) // 填完 → 自动整句检查
    expect(checked).toHaveLength(1)
    expect(checked[0].passed).toBe(true) // join 'do not stop' 与答案同管道对齐全对
    c.destroy()
  })

  it('F5/F8：全跳过锁输入 readOnly（退格解锁）；复合期间点「检查」不触发评分', async () => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const host = mkEl()
    const input = mkEl()
    const slots = mkEl()
    const diff = mkEl()
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : null
    const checked: Array<{ passed: boolean }> = []
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, resolveRules(), {
      onChange: () => {},
      onChecked: (r) => checked.push(r),
    })
    c.load('Where is the bee?')
    for (let i = 0; i < 4; i++) {
      input.value = ''
      input.fire('keydown', { key: ' ' }) // 连续跳过 4 槽 → cur=-1、check 无内容早退
    }
    expect(input.readOnly).toBe(true) // F5：全跳过无可填内容 → 锁输入防静默堆积
    expect(checked).toHaveLength(0)
    input.fire('keydown', { key: 'Backspace' }) // 退格回改（readOnly 保焦点）
    expect(input.readOnly).toBe(false) // F5：退回可填态即解锁
    input.value = 'Where'
    input.fire('compositionstart')
    c.check() // F8：复合期间「检查」不触发
    expect(checked).toHaveLength(0)
    input.fire('compositionend') // 门禁出口交词（RK17）：缓冲有内容 → 提交并触发整句评分（半句含跳过 → 未通过）
    expect(checked).toHaveLength(1)
    expect(checked[0].passed).toBe(false)
    expect(diff.innerHTML).toContain('w-miss') // 3 个跳过槽按 missed 计入
    c.destroy()
  })
})

// ---------------------------------------------------------------------------
// B3 · 整句模式键位契约（空格交词/跳过前进、回车直接判分、检查态空格/回车=下一句、退格=重写）
// 组件级用真实 FreeTextSlotsInput + 桩输入框事件驱动；onNext 桩钉检查态导航分派。
// ---------------------------------------------------------------------------

describe('B3 · 整句模式键位（空格交词 / 回车判分 / 检查态导航）', () => {
  type FtxKit = {
    c: import('./dictation').FreeTextSlotsInput
    input: StubEl
    diff: StubEl
    events: { checked: Array<{ passed: boolean }>; changes: number; next: number }
  }

  const mkFtx = async (): Promise<FtxKit> => {
    const { FreeTextSlotsInput } = await import('./dictation')
    const host = mkEl()
    const input = mkEl()
    const slots = mkEl()
    const diff = mkEl()
    host.querySelector = (sel: string): unknown =>
      sel === '.slot-input' ? input : sel === '[data-ref="slots"]' ? slots : sel === '[data-ref="ftx-diff"]' ? diff : null
    const events = { checked: [] as Array<{ passed: boolean }>, changes: 0, next: 0 }
    const c = new FreeTextSlotsInput(host as unknown as HTMLElement, resolveRules(), {
      onChange: () => {
        events.changes++
      },
      onChecked: (r) => events.checked.push(r as { passed: boolean }),
      onNext: () => {
        events.next++
      },
    })
    c.load('Where is the bee?')
    return { c, input, diff, events }
  }

  /** 空格 = 交当前词/跳过前进（末词或剩余槽全跳过 → 自动整句检查） */
  const space = (t: FtxKit, word: string): void => {
    t.input.value = word
    t.input.fire('input') // 输入只镜像缓冲
    t.input.fire('keydown', { key: ' ' })
  }
  /** 回车 = 直接判分（半截缓冲一并提交） */
  const enter = (t: FtxKit, word: string): void => {
    t.input.value = word
    t.input.fire('input')
    t.input.fire('keydown', { key: 'Enter' })
  }

  it('回车 = 直接判分：半句缓冲一并入槽、检查锁定、onChecked 恰好一次', async () => {
    const t = await mkFtx()
    space(t, 'Where')
    enter(t, 'is') // 中途回车 → 半句直接判分
    expect(t.c.state.checked).toBe(true)
    expect(t.c.state.texts.slice(0, 2)).toEqual(['where', 'is']) // 半截缓冲已入槽（归一化 token）
    expect(t.c.state.result?.missedCount).toBe(2) // the/bee 未填 → missed
    expect(t.events.checked).toHaveLength(1)
    expect(t.input.readOnly).toBe(true)
    expect(t.input.attrs['aria-label']).toBe('已检查 · 空格/回车下一句，退格重写')
    expect(t.diff.innerHTML).toContain('w-miss')
    t.c.destroy()
  })

  it('空内容回车 = no-op：不检查、不 onChecked、不锁输入（全跳过 cur<0 同样早退）', async () => {
    const t = await mkFtx()
    t.input.fire('keydown', { key: 'Enter' })
    expect(t.c.state.checked).toBe(false)
    expect(t.events.checked).toHaveLength(0)
    expect(t.input.readOnly).toBe(false)
    for (let i = 0; i < 4; i++) t.input.fire('keydown', { key: ' ' }) // 连续空格跳过 → cur=-1 锁输入
    expect(t.c.state.cur).toBe(-1)
    t.input.fire('keydown', { key: 'Enter' }) // 无任何内容 → check 早退
    expect(t.events.checked).toHaveLength(0)
    expect(t.c.state.checked).toBe(false)
    t.c.destroy()
  })

  it('检查态空格/回车 = 下一句（onNext 各一次），不重复评分', async () => {
    const t = await mkFtx()
    for (const w of ['Where', 'is', 'the', 'bee']) space(t, w) // 末槽空格 → 自动检查
    expect(t.c.state.checked).toBe(true)
    expect(t.events.checked).toHaveLength(1)
    t.input.fire('keydown', { key: ' ' })
    t.input.fire('keydown', { key: 'Enter' })
    expect(t.events.next).toBe(2) // 检查态导航键全走 onNext（屏层接 doNext）
    expect(t.events.checked).toHaveLength(1) // 检查态不重复评分
    expect(t.c.state.checked).toBe(true) // 组件不自行解锁（下一句/重写由屏层/退格驱动）
    t.c.destroy()
  })

  it('检查态退格 = 重写：checked/result 清空、解锁、首个未过槽词退回缓冲', async () => {
    const t = await mkFtx()
    for (const w of ['Where', 'zz', 'the', 'bex']) space(t, w) // 自动检查（2 错）
    expect(t.c.state.checked).toBe(true)
    t.input.fire('keydown', { key: 'Backspace' })
    expect(t.c.state.checked).toBe(false)
    expect(t.c.state.result).toBe(null)
    expect(t.c.state.cur).toBe(1) // 定位首个未过槽（第 1 槽 wrong）
    expect(t.input.readOnly).toBe(false)
    expect(t.input.value).toBe('zz') // 错词退回输入缓冲可改
    expect(t.input.attrs['aria-label']).toBe('逐词填空（整句评分）：空格下一词，回车判分，退格回上一词')
    expect(t.events.checked).toHaveLength(1) // 退格重写不触发评分
    t.c.destroy()
  })

  it('load() 重置 aria：检查后 aria=「已检查」，载入下一句 → aria 回填空文案、readOnly 解锁、缓冲清空（旧实现 aria 停在「已检查」）', async () => {
    const t = await mkFtx()
    space(t, 'Where')
    enter(t, 'is') // 中途回车 → 检查态
    expect(t.input.readOnly).toBe(true)
    expect(t.input.attrs['aria-label']).toBe('已检查 · 空格/回车下一句，退格重写')
    t.c.load('The bee is here.') // 下一句载入
    expect(t.input.attrs['aria-label']).toBe('逐词填空（整句评分）：空格下一词，回车判分，退格回上一词')
    expect(t.input.readOnly).toBe(false)
    expect(t.input.value).toBe('')
    expect(t.c.state.cur).toBe(0)
    t.c.destroy()
  })

  it('检查态其它键忽略：不前进、不重写、不重复评分', async () => {
    const t = await mkFtx()
    for (const w of ['Where', 'is', 'the', 'bee']) space(t, w)
    t.input.fire('keydown', { key: 'a' })
    t.input.fire('keydown', { key: 'Tab' })
    expect(t.events.next).toBe(0)
    expect(t.c.state.checked).toBe(true)
    expect(t.c.state.result?.passed).toBe(true)
    t.c.destroy()
  })
})

// ---------------------------------------------------------------------------
// B3 · shortcutHintsHtml 四态（纯函数：随会话态换键位文案）
// ---------------------------------------------------------------------------

describe('B3 · shortcutHintsHtml 四态（纯函数）', () => {
  let m: typeof import('./dictation')
  beforeAll(async () => {
    m = await import('./dictation')
  })

  const session = (): import('./dictation').FreeSlotsState => m.newFreeSlotsSession('Where is the bee?')

  it('已检查 → 空格/回车 = 下一句，⌫ = 重写', () => {
    const s = session()
    for (const w of ['Where', 'is', 'the', 'bee']) m.commitFreeSlot(s, w)
    s.checked = true
    expect(hintPairs(m.shortcutHintsHtml(s))).toEqual([[['空格', '回车'], '下一句'], [['⌫'], '重写']])
  })

  it('填空中且当前槽之后无其它未填未跳过槽（这次空格会判分）→ 空格/回车 = 判分', () => {
    const s = session()
    for (const w of ['Where', 'is', 'the']) m.commitFreeSlot(s, w) // cur=3，之后无槽
    expect(hintPairs(m.shortcutHintsHtml(s))).toEqual([[['空格', '回车'], '判分'], [['⌫'], '回上一词']])
  })

  it('填空中且后面还有槽 → 空格 = 下一词、回车 = 判分、⌫ = 回上一词', () => {
    const s = session() // cur=0
    expect(hintPairs(m.shortcutHintsHtml(s))).toEqual([
      [['空格'], '下一词'],
      [['回车'], '判分'],
      [['⌫'], '回上一词'],
    ])
  })

  it('全跳过锁输入（cur<0 未检查）→ 仅 ⌫ = 回上一词', () => {
    const s = session()
    for (let i = 0; i < 4; i++) m.commitFreeSlot(s, '')
    expect(s.cur).toBe(-1)
    expect(hintPairs(m.shortcutHintsHtml(s))).toEqual([[['⌫'], '回上一词']])
  })
})

// ---------------------------------------------------------------------------
// 播放器控制条 + 区域遮挡编排（patchChrome / applyRegionMask / mask-edit）
// node 无 DOM：player.attach 桩返回带 videoWidth/videoHeight/getBoundingClientRect 的最小
// video 桩；mask-editor 整模块 mock（只断言编排层落库参数，不测拖拽 DOM 细节）。
// ---------------------------------------------------------------------------

describe('听写页 · 播放器控制条与区域遮挡编排', () => {
  let dictationView: (root: HTMLElement, params: Record<string, string>) => void
  let repo: typeof import('../storage/repo')
  let playerMod: typeof import('../media/player')
  let maskEditorMod: typeof import('../media/mask-editor')

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    winListeners.clear()
    stubWindow()
    ;({ dictationView } = await import('./dictation'))
    repo = await import('../storage/repo')
    playerMod = await import('../media/player')
    maskEditorMod = await import('../media/mask-editor')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** 最小 <video> 桩：applyRegionMask 只读 videoWidth/videoHeight/getBoundingClientRect */
  function videoStub(over: Record<string, unknown> = {}): HTMLVideoElement & { fire: (type: string) => void } {
    const el = mkEl() as StubEl & Record<string, unknown>
    el.videoWidth = 1600
    el.videoHeight = 900
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) })
    Object.assign(el, over)
    return el as unknown as HTMLVideoElement & { fire: (type: string) => void }
  }

  const mediaRec = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'media-1',
    kind: 'video',
    fileName: 'unit4-modal.mp4',
    blob: new Blob(),
    ...over,
  })

  /** 挂载到稳态；video=null 表示 player.attach 返回 undefined（mock 默认） */
  async function mountVideo(
    opts: { settings?: Record<string, unknown>; media?: Record<string, unknown>; video?: Record<string, unknown> | null } = {},
  ): Promise<{ h: ReturnType<typeof stubHost>; vid: ReturnType<typeof videoStub> | undefined }> {
    const h = stubHost()
    ;(repo.getSettings as Mock).mockResolvedValue(settingsRec(opts.settings))
    ;(repo.getCourse as Mock).mockResolvedValue({ ...courseRec(), media: mediaRec(opts.media) })
    ;(repo.nextSegment as Mock).mockResolvedValue(courseRec().segments[0])
    ;(repo.setMediaMaskRect as Mock).mockResolvedValue(undefined)
    let vid: ReturnType<typeof videoStub> | undefined
    if (opts.video !== null) {
      vid = videoStub(opts.video)
      ;(lastPlayer(playerMod) as unknown as { attach: Mock }).attach.mockReturnValue(vid)
    }
    dictationView(h.el, { setId: 'set-1' })
    for (let i = 0; i < 8; i++) await Promise.resolve()
    return { h, vid }
  }

  function clickAct(h: ReturnType<typeof stubHost>, dataset: Record<string, string>): void {
    const node: Record<string, unknown> = { dataset }
    node.closest = (sel: string) => (sel === '[data-act],[data-loop],[data-gap],[data-rew]' ? node : null)
    ;(h.el.onclick as (ev: unknown) => void)({ target: node })
  }

  /** 换掉 .session.classList 为可断言 spy（applyRegionMask 只用 add/remove） */
  function spySession(h: ReturnType<typeof stubHost>): { add: Mock; remove: Mock } {
    const session = h.el.querySelector('.session') as unknown as { classList: { add: Mock; remove: Mock; contains: () => boolean } }
    const add = vi.fn()
    const remove = vi.fn()
    session.classList = { add, remove, contains: () => false }
    return { add, remove }
  }

  it('player-status 三态：已暂停 / 播放中 / 播放被拦（s.err）', async () => {
    const { h } = await mountVideo()
    expect(h.ref('player-status').textContent).toBe('已暂停')
    const p = lastPlayer(playerMod) as unknown as { on: Mock }
    const stateCb = p.on.mock.calls.find((c) => c[0] === 'state')![1] as (payload: { playing: boolean }) => void
    stateCb({ playing: true })
    expect(h.ref('player-status').textContent).toBe('播放中')
    const errCb = p.on.mock.calls.find((c) => c[0] === 'error')![1] as (payload: { message: string }) => void
    errCb({ message: 'play() 被拒绝' })
    expect(h.ref('player-status').textContent).toBe('播放被拦 · 点按画面开始')
  })

  it('全屏遮罩面板已删（默认不遮挡）：挂载模板不含 .mask 面板 / mask-title / .wave，状态只落 player-status', async () => {
    const { h } = await mountVideo()
    expect(h.el.innerHTML).not.toMatch(/<div class="mask["\s]/)
    expect(h.el.innerHTML).not.toContain('mask-title')
    expect(h.el.innerHTML).not.toContain('class="wave"')
    // patchChrome 不再写 mask-title（无此 ref）；播放态/错误态文案只进 player-status
    const p = lastPlayer(playerMod) as unknown as { on: Mock }
    const errCb = p.on.mock.calls.find((c) => c[0] === 'error')![1] as (payload: { message: string }) => void
    expect(() => errCb({ message: 'play() 被拒绝' })).not.toThrow()
  })

  it('pp-use 随 playing 切图标：播放中 → i-pause，暂停 → i-play', async () => {
    const { h } = await mountVideo()
    expect(h.ref('pp-use').attrs.href).toBe('/icons.svg#i-play')
    const p = lastPlayer(playerMod) as unknown as { on: Mock }
    const stateCb = p.on.mock.calls.find((c) => c[0] === 'state')![1] as (payload: { playing: boolean }) => void
    stateCb({ playing: true })
    expect(h.ref('pp-use').attrs.href).toBe('/icons.svg#i-pause')
    stateCb({ playing: false })
    expect(h.ref('pp-use').attrs.href).toBe('/icons.svg#i-play')
  })

  it('mask-edit-btn.hidden：视频且 videoWidth>0 → 显示', async () => {
    const { h } = await mountVideo()
    expect(h.ref('mask-edit-btn').hidden).toBe(false)
  })

  it('mask-edit-btn.hidden：音频 → 隐藏', async () => {
    const { h } = await mountVideo({ media: { kind: 'audio' } })
    expect(h.ref('mask-edit-btn').hidden).toBe(true)
  })

  it('mask-edit-btn.hidden：videoEl 为 null（attach 未返回节点）→ 隐藏，挂载安全', async () => {
    const { h } = await mountVideo({ video: null })
    expect(h.ref('mask-edit-btn').hidden).toBe(true)
    expect(h.ref('mask-region').style.display).toBe('none')
  })

  it('applyRegionMask：合法 maskRect + videoWidth>0 → contain 映射 inline 落位（display:block + px）；.session 不挂 has-region', async () => {
    const { h, vid } = await mountVideo({ media: { maskRect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } } })
    const sp = spySession(h)
    vid!.fire('resize') // 重触发 applyRegionMask（挂载时已跑过一次）
    expect(sp.add).not.toHaveBeenCalledWith('has-region') // 遮挡态只由 inline 落位表达，不再挂状态类
    const region = h.ref('mask-region')
    expect(region.style.display).toBe('block')
    expect(region.style.left).toBe('100px')
    expect(region.style.top).toBe('93.75px')
    expect(region.style.width).toBe('200px')
    expect(region.style.height).toBe('112.5px')
  })

  it('applyRegionMask：无 maskRect → 不遮挡（region display:none），.session 不含 has-region', async () => {
    const { h, vid } = await mountVideo()
    const sp = spySession(h)
    vid!.fire('resize')
    expect(h.ref('mask-region').style.display).toBe('none')
    expect(sp.add).not.toHaveBeenCalledWith('has-region')
  })

  it('applyRegionMask：videoWidth=0（元数据未就绪）→ 不生效、display:none，.session 不含 has-region', async () => {
    const { h, vid } = await mountVideo({ video: { videoWidth: 0, videoHeight: 0 } })
    const sp = spySession(h)
    vid!.fire('resize')
    expect(h.ref('mask-region').style.display).toBe('none')
    expect(sp.add).not.toHaveBeenCalledWith('has-region')
  })

  it('点「遮挡区」→ mountMaskEditor；onSave 落库 setMediaMaskRect(mediaId, rect)', async () => {
    const { h, vid } = await mountVideo()
    vi.stubGlobal('document', { activeElement: null }) // openMaskEditor 收起软键盘用 document.activeElement（挂载后再桩，避免影响 app-bar）
    clickAct(h, { act: 'mask-edit' })
    const mountEditor = maskEditorMod.mountMaskEditor as Mock
    expect(mountEditor).toHaveBeenCalledTimes(1)
    const opts = mountEditor.mock.calls[0][0] as {
      video: unknown
      host: unknown
      initial: unknown
      onSave: (rect: { x: number; y: number; w: number; h: number }) => Promise<void>
    }
    expect(opts.video).toBe(vid)
    expect(opts.host).toBe(h.ref('card'))
    expect(opts.initial).toBeNull() // 未设置过遮挡区
    const rect = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }
    await opts.onSave(rect)
    expect(repo.setMediaMaskRect).toHaveBeenCalledWith('media-1', rect)
    expect(h.ref('mask-region').style.display).toBe('block') // 保存后即时落位
    expect(h.ref('mask-region').style.left).toBe('100px')
  })

  it('点「遮挡区」onClear → setMediaMaskRect(mediaId, null)，区域收起（听写时不遮挡）', async () => {
    const { h } = await mountVideo({ media: { maskRect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } } })
    vi.stubGlobal('document', { activeElement: null })
    expect(h.ref('mask-region').style.display).toBe('block')
    const sp = spySession(h) // 换上可断言 classList（清除前后都不挂状态类）
    clickAct(h, { act: 'mask-edit' })
    const mountEditor = maskEditorMod.mountMaskEditor as Mock
    const opts = mountEditor.mock.calls[0][0] as { onClear: () => Promise<void> }
    await opts.onClear()
    expect(repo.setMediaMaskRect).toHaveBeenCalledWith('media-1', null)
    expect(h.ref('mask-region').style.display).toBe('none')
    expect(sp.add).not.toHaveBeenCalledWith('has-region')
  })
})
