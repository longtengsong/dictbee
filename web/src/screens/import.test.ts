/**
 * U6 回归单测（import.ts 缺陷「点弱化条『手动导入句单 JSON』→ 导航回 home、视图卸载」）：
 * 兜底条链接是 <a href="#" data-act>，委托处理未拦默认事件时点击会把 location.hash 打成
 * ''（路由回 home、本屏卸载、renderCard/pollLoop 打在 null 引用上抛 TypeError）。
 * 修复锚点 = isNakedAnchor：卡内 data-act 锚点一律 preventDefault，动作全部在本屏内完成。
 * 环境 node（无 DOM 包）：委托处理器需要的 DOM 走 headless 浏览器真流程自验（见验证报告），
 * 此处单测锁守卫函数的分类口径。
 */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { importScreen, isNakedAnchor, skipPlayerRender, type State } from './import'
import { cardHtml, supportsMaskEdit } from './import.view'

// 整屏挂载（下方「清除遮挡区」链路）用：CLI 探针 / 落库 / 遮挡区编辑器全部桩掉，只测编排层
// 「点清除 → 落库 null → notice 文案 → 卡片重绘回未设置态」；纯函数用例不受影响。
vi.mock('../cli/client', () => ({
  POLL_INTERVAL_MS: 1000,
  PROBE_TIMEOUT_MS: 800,
  cancelJob: vi.fn(),
  getJob: vi.fn(),
  getJobResult: vi.fn(),
  humanizeCliError: (e: unknown) => String(e),
  humanizeJobError: (raw: string | null | undefined) => raw ?? '',
  probeServeUntil: vi.fn(() => new Promise<never>(() => {})), // 探针挂起：不干扰本用例
  serveBase: () => 'http://127.0.0.1:8765',
  startParse: vi.fn(),
}))
vi.mock('../storage/repo', () => ({
  getCourse: vi.fn(),
  importCourse: vi.fn(),
  saveMediaDraft: vi.fn(),
  setMediaMaskRect: vi.fn(),
}))
vi.mock('../media/mask-editor', () => ({
  mountMaskEditor: vi.fn(() => ({ destroy: vi.fn(), setBusy: vi.fn(), setError: vi.fn(), relayout: vi.fn() })),
}))
// dev 走查钩子（import.meta.env.DEV 下动态引入，读 location.search）：node 无 location，直接桩成「未启用」
vi.mock('./import.mock', () => ({ applyDevMock: () => null }))
afterEach(() => {
  vi.clearAllMocks() // 整屏挂载用例间的调用计数隔离（实现保留，mountPicked 内重新 mockResolvedValue）
  vi.unstubAllGlobals()
})

const tag = (name: string): Element => ({ tagName: name }) as unknown as Element

const K = (objectUrl: string): string => objectUrl || 'idle' // renderPlayer 的去重键口径

describe('U6 回归：兜底条 <a href="#" data-act> 点击必须拦下默认导航', () => {
  it('「手动导入句单 JSON」「粘贴文本」是锚点 → preventDefault；按钮类（选文件/开始解析/取消）不拦', () => {
    expect(isNakedAnchor(tag('A'))).toBe(true) // href="#" data-act="json" / data-act="paste"
    expect(isNakedAnchor(tag('BUTTON'))).toBe(false) // data-act="pick" / "parse" / "cancel"
    expect(isNakedAnchor(tag('SPAN'))).toBe(false)
    expect(isNakedAnchor(null)).toBe(false) // 委托未命中 data-act → 早退，不碰默认行为
  })
})

describe('U6 回归：renderPlayer 键去重不得吞掉重挂载首绘（重入后「选择视频文件」按钮缺失）', () => {
  it('挂载复位后（playerKey=""）必须重绘按钮区，哪怕键值同为 idle 口径', () => {
    expect(skipPlayerRender('', K(''), false)).toBe(false) // 重入首绘：复位后才可能走到这支
  })
  it('同键不重绘（轮询期不打断预览）；dev mock 持有且无真实文件不重绘', () => {
    expect(skipPlayerRender('idle', K(''), false)).toBe(true)
    expect(skipPlayerRender(K('blob:x'), K('blob:x'), true)).toBe(true)
    expect(skipPlayerRender('mock', K(''), false)).toBe(true)
  })
  it('文件变化必须重绘（含 mock 持有期间来了真实文件）', () => {
    expect(skipPlayerRender(K('blob:a'), K('blob:b'), true)).toBe(false)
    expect(skipPlayerRender('mock', K('blob:b'), true)).toBe(false)
  })
})

describe('U6 · 遮挡区入口可见性（supportsMaskEdit）', () => {
  it('音频无画面 → false；视频 → true', () => {
    expect(supportsMaskEdit({ type: 'audio/mpeg' })).toBe(false)
    expect(supportsMaskEdit({ type: 'audio/mp4' })).toBe(false)
    expect(supportsMaskEdit({ type: 'video/mp4' })).toBe(true)
  })

  it('mime 未知/空（按视频处理）→ true；无文件 → false', () => {
    expect(supportsMaskEdit({ type: '' })).toBe(true)
    expect(supportsMaskEdit(null)).toBe(false)
  })
})

describe('U6 · 遮挡区行文案（cardHtml ready 态）：导入页只提示「可选」，默认不遮挡', () => {
  const ready = (over: Partial<State> = {}): State => ({
    step: 'ready',
    file: { type: 'video/mp4' } as unknown as File,
    fileName: 'unit4.mp4',
    mediaId: 'media-1',
    durationMs: 0,
    jobId: null,
    phase: 'upload',
    pct: 0,
    etaSec: null,
    cli: null,
    cliProbed: true,
    notice: null,
    error: null,
    summary: null,
    maskRect: null,
    maskEditing: false,
    ...over,
  })
  // 行容器可带修饰类（未设置态 mask-row-opt）；行内无嵌套 div，首个 </div> 即行尾
  const row = (html: string): string => /<div class="mask-row[^"]*">[\s\S]*?<\/div>/.exec(html)?.[0] ?? ''

  it('视频 + 未设置 → 「可选」「不遮挡」提示 + data-act="mask-edit"；无清除钮，不再写「全屏遮罩」', () => {
    const r = row(cardHtml(ready()))
    expect(r).not.toBe('')
    expect(r).toContain('可选')
    expect(r).toContain('不遮挡')
    expect(r).toContain('data-act="mask-edit"')
    expect(r).not.toContain('data-act="mask-clear"')
    expect(r).not.toContain('全屏遮罩')
  })

  it('视频 + 已设置 → 「已设置」+ 调整（mask-edit）+ 清除（mask-clear）', () => {
    const r = row(cardHtml(ready({ maskRect: { x: 0.1, y: 0.8, w: 0.8, h: 0.15 } })))
    expect(r).toContain('已设置')
    expect(r).toContain('data-act="mask-edit"')
    expect(r).toContain('data-act="mask-clear"')
    expect(r).not.toContain('全屏遮罩')
  })

  it('编辑中 → 调整钮置灰「正在调整…」、不出清除钮', () => {
    const r = row(cardHtml(ready({ maskRect: { x: 0.1, y: 0.8, w: 0.8, h: 0.15 }, maskEditing: true })))
    expect(r).toContain('disabled')
    expect(r).toContain('正在调整')
    expect(r).not.toContain('data-act="mask-clear"')
  })

  it('音频 → 整行不渲染', () => {
    expect(cardHtml(ready({ file: { type: 'audio/mpeg' } as unknown as File }))).not.toContain('mask-row')
  })
})

/* ---- 整屏编排：清除遮挡区 → notice 文案 + 遮挡区行回未设置态（node 无 DOM，最小桩） ---- */
type Listener = (ev: Record<string, unknown>) => void
interface StubEl {
  innerHTML: string
  dataset: Record<string, string>
  listeners: Map<string, Listener[]>
  addEventListener(type: string, fn: Listener): void
  fire(type: string, ev?: Record<string, unknown>): void
}
const mkEl = (): StubEl => {
  const el: StubEl = {
    innerHTML: '',
    dataset: {},
    listeners: new Map(),
    addEventListener(type, fn) {
      const a = el.listeners.get(type) ?? []
      a.push(fn)
      el.listeners.set(type, a)
    },
    fire(type, ev = {}) {
      for (const fn of el.listeners.get(type) ?? []) fn({ preventDefault: () => {}, ...ev })
    },
  }
  return el
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

describe('U6 · 听写页默认不遮挡：导入页「清除」遮挡区链路', () => {
  /** 点卡内 data-act 按钮的委托事件桩（closest('[data-act]') 命中带该 act 的节点） */
  const clickAct = (act: string): Record<string, unknown> => ({
    tagName: 'BUTTON',
    closest: (sel: string) => (sel === '[data-act]' ? { getAttribute: (n: string) => (n === 'data-act' ? act : null) } : null),
  })
  const RECT = { x: 0.1, y: 0.8, w: 0.8, h: 0.15 }

  /** 挂到「已选视频（草稿带遮挡区）」稳态：repo/编辑器全 mock，桩 <video> 供 readDuration 与编辑器挂载 */
  async function mountPicked(): Promise<{
    root: StubEl & { querySelector(sel: string): unknown }
    card: StubEl
    repo: typeof import('../storage/repo')
    maskEditor: typeof import('../media/mask-editor')
  }> {
    vi.stubGlobal('document', {
      createElement: () => {
        const v = { duration: 12000, preload: '', onloadedmetadata: null as (() => void) | null, onerror: null, _src: '' }
        Object.defineProperty(v, 'src', {
          set(url: string) {
            v._src = url
            queueMicrotask(() => v.onloadedmetadata?.())
          },
          get: () => v._src,
        })
        return v
      },
    })
    const refs = new Map<string, StubEl>()
    const root = mkEl() as StubEl & { querySelector(sel: string): unknown }
    root.querySelector = (sel: string): unknown => {
      const m = /\[data-ref="([^"]+)"\]/.exec(sel)
      if (!m) return null
      if (!refs.has(m[1])) refs.set(m[1], mkEl())
      return refs.get(m[1])
    }
    // 预览 <video>（openMaskEditor 经 el('player').querySelector('video') 取）
    const video = { paused: true, controls: true, isConnected: true, pause: vi.fn() }
    const player = root.querySelector('[data-ref="player"]') as StubEl & { querySelector(sel: string): unknown }
    player.querySelector = (sel: string): unknown => (sel === 'video' ? video : null)
    const repo = await import('../storage/repo')
    ;(repo.saveMediaDraft as Mock).mockResolvedValue('media-1')
    ;(repo.getCourse as Mock).mockResolvedValue({ media: { maskRect: RECT } })
    ;(repo.setMediaMaskRect as Mock).mockResolvedValue(undefined)

    importScreen(root as unknown as HTMLElement)
    const card = refs.get('card')!
    const fileIn = refs.get('file-in')!
    fileIn.fire('change', { target: { files: [new File(['x'], 'unit4.mp4', { type: 'video/mp4' })], value: '' } })
    await flush()
    return { root, card, repo, maskEditor: await import('../media/mask-editor') }
  }

  it('选视频（已带遮挡区）→ 点「清除」→ setMediaMaskRect(mediaId, null) + notice「已清除遮挡区：听写时画面不遮挡。」+ 行回「可选/不遮挡」', async () => {
    const { root, card, repo } = await mountPicked()
    expect(card.innerHTML).toContain('已设置')
    expect(card.innerHTML).toContain('data-act="mask-clear"')
    expect(card.innerHTML).not.toContain('全屏遮罩')

    root.fire('click', { target: clickAct('mask-clear') })
    await flush()
    expect(repo.setMediaMaskRect).toHaveBeenCalledWith('media-1', null)
    expect(card.innerHTML).toContain('已清除遮挡区：听写时画面不遮挡。')
    expect(card.innerHTML).toContain('可选')
    expect(card.innerHTML).toContain('不遮挡')
    expect(card.innerHTML).not.toContain('data-act="mask-clear"')
    expect(card.innerHTML).not.toContain('回退全屏')
  })

  it('点「调整遮挡区」→ 编辑器 onClear（同一落库与文案）：setMediaMaskRect(mediaId, null) + 同一 notice + 行回「可选/不遮挡」', async () => {
    const { root, card, repo, maskEditor } = await mountPicked()
    root.fire('click', { target: clickAct('mask-edit') })
    const mountEditor = maskEditor.mountMaskEditor as Mock
    expect(mountEditor).toHaveBeenCalledTimes(1)
    expect((mountEditor.mock.calls[0][0] as { initial: unknown }).initial).toEqual(RECT) // 编辑器以已设区域为初值
    const opts = mountEditor.mock.calls[0][0] as { onClear: () => Promise<void> }
    await opts.onClear()
    await flush()
    expect(repo.setMediaMaskRect).toHaveBeenCalledWith('media-1', null)
    expect(card.innerHTML).toContain('已清除遮挡区：听写时画面不遮挡。')
    expect(card.innerHTML).toContain('可选')
    expect(card.innerHTML).toContain('不遮挡')
    expect(card.innerHTML).not.toContain('data-act="mask-clear"')
    expect(card.innerHTML).not.toContain('回退全屏')
  })
})
