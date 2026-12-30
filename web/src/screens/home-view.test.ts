// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { template } from './home-view'
import type { CardModel, HomeState } from './home-view'

const css = readFileSync(new URL('../styles/screens/home.css', import.meta.url), 'utf8')

function card(state: CardModel['state'], overrides: Partial<CardModel> = {}): CardModel {
  return {
    media: {
      id: 'm1',
      fileName: 'unit4-modal.mp4',
      kind: 'video',
      mime: 'video/mp4',
      durationMs: 192_000,
      sizeBytes: 1024,
      blob: new Blob(),
      createdAt: 1,
    },
    set: null,
    segments: [],
    state,
    doneCount: 0,
    total: 4,
    nextIndex: 0,
    failedCount: 0,
    resumeIndex: 1,
    resumeHref: '#/dictation/m1',
    lastActiveAt: 0,
    job: null,
    failure: null,
    failureDetail: null,
    ...overrides,
  }
}

const view = (cards: readonly CardModel[], over: Partial<HomeState> = {}): string =>
  template({
    cards: [...cards],
    filter: 'all',
    cliUp: true,
    loadError: null,
    storage: { ok: true, persisted: null, usage: '存储可用' },
    ...over,
  })

const metaText = (html: string): string => html.match(/<div class="meta">([\s\S]*?)<\/div>/)?.[1] ?? ''

const setFor = (id: string) => ({
  id,
  mediaId: id,
  format: 'dictbee.sentences',
  version: 2,
  generator: {
    tool: 'cli',
    toolVersion: '1',
    engine: 'x',
    model: 'small',
    language: 'en',
    device: 'cpu',
    computeType: 'int8',
  },
  options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
  sentenceCount: 4,
  confirmed: true,
  createdAt: 0,
  lastActiveAt: 0,
})

describe('home 模板六态书架', () => {
  it('六个状态都渲染 data-state 卡片与对应 chip', () => {
    const states = ['waiting', 'parsing', 'failed', 'pending', 'active', 'done'] as const
    const html = view(states.map((state) => card(state)))
    for (const state of states) {
      expect(html).toContain(`data-state="${state}"`)
    }
    expect(html).toContain('等待解析')
    expect(html).toContain('解析中 0%')
    expect(html).toContain('解析失败')
    expect(html).toContain('待核对')
    expect(html).toContain('进行中')
    expect(html).toContain('已完成')
  })

  it('课程库标题、课程数与素材文案使用新术语（HOME-003）', () => {
    const html = view([card('pending', { set: setFor('set') as never })])
    expect(html).toContain('<h1>课程库</h1>')
    expect(html).toContain('1 门课程')
    expect(html).toContain('解析完成')
    expect(html).toContain('句子预览')
    expect(html).toContain('选素材新建课程')
    expect(html).not.toContain('素材库')
    expect(html).not.toContain('一次过')
  })

  it('续读带使用 resumeIndex / resumeHref，只选择最近活跃课程', () => {
    const a = card('active', {
      set: setFor('a') as never,
      resumeIndex: 2,
      resumeHref: '#/dictation/a?scope=failed',
      total: 5,
      lastActiveAt: 100,
      doneCount: 2,
    })
    const b = card('active', {
      set: setFor('b') as never,
      resumeIndex: 3,
      resumeHref: '#/dictation/b',
      total: 5,
      lastActiveAt: 300,
      doneCount: 1,
    })
    const html = view([a, b])
    expect(html).toContain('class="resume"')
    expect(html).toContain('第 3 句 / 共 5 句')
    expect(html).toContain('href="#/dictation/b"')
    expect(html).toContain('继续 · 第 3 句')
    expect(html).not.toContain('第 2 句 / 共 5 句')
  })

  it('已完成但仍有游标的课进入续读带；已完成且无游标不进', () => {
    const doneWithoutCursor = card('done', {
      media: { ...card('done').media, id: 'm-done', fileName: 'old-lesson.mp4' } as never,
      set: setFor('m-done') as never,
      resumeIndex: 2,
      lastActiveAt: 300,
      doneCount: 4,
    })
    const doneWithCursor = card('done', {
      media: { ...card('done').media, id: 'm-resume', fileName: 'recent-lesson.mp4' } as never,
      set: { ...setFor('m-resume'), cursor: { segId: 'm-resume:2', scopeKey: 'failed' } } as never,
      resumeIndex: 3,
      lastActiveAt: 200,
      doneCount: 4,
    })
    const html = view([doneWithoutCursor, doneWithCursor])
    const resumeHtml = /<section class="resume"[\s\S]*?<\/section>/.exec(html)?.[0] ?? ''
    expect(resumeHtml).toContain('recent-lesson')
    expect(resumeHtml).toContain('第 3 句 / 共 4 句')
    expect(resumeHtml).not.toContain('old-lesson')
  })

  it('已完成卡主操作查看复盘，次级重新听写；active/final 操作行三 href 齐全（HOME-003/009）', () => {
    const done = card('done', {
      set: setFor('done') as never,
      resumeHref: '#/dictation/done?scope=all',
      failedCount: 1,
    })
    const html = view([done])
    expect(html).toContain('href="#/review/done"')
    expect(html).toContain('href="#/dictation/done?scope=all"')
    expect(html).toContain('查看复盘')
    expect(html).toContain('重新听写')
    expect(html).toContain('href="#/dictation/done?scope=failed"')
    expect(html).toContain('只听写没听对的')
    expect(html).toContain('href="#/sentences/done"')
    expect(html).toContain('修改句单')
  })

  it('done 卡重新听写固定 scope=all；续读带仍用 resumeHref（HOME-003/009）', () => {
    const done = card('done', {
      set: setFor('done') as never,
      resumeHref: '#/dictation/done?scope=failed',
      failedCount: 1,
    })
    const active = card('active', {
      set: setFor('done') as never,
      resumeIndex: 2,
      resumeHref: '#/dictation/done?scope=failed',
      total: 4,
      doneCount: 1,
      lastActiveAt: 10,
    })
    const html = view([done, active])
    expect(html).toContain('href="#/dictation/done?scope=all"')
    expect(html).toContain('重新听写')
    expect(html).toContain('href="#/dictation/done?scope=failed"')
    expect(html).toContain('继续 · 第 2 句')
  })

  it('failedCount=0 不渲染只听写没听对的（HOME-009）', () => {
    const html = view([card('active', { set: setFor('set') as never, failedCount: 0 })])
    expect(html).not.toContain('只听写没听对的')
    expect(html).toContain('修改句单')
  })

  it('pending 核对/听写；active 续读；parsing 取消；failed 重试', () => {
    const built = (state: CardModel['state'], id: string, over: Partial<CardModel> = {}) =>
      card(state, {
        media: { ...card('active').media, id } as never,
        set: setFor(id) as never,
        ...over,
      })
    const html = view([
      built('pending', 'pending'),
      built('active', 'active', { resumeIndex: 3, resumeHref: '#/dictation/active' }),
      built('parsing', 'parsing', { job: { jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 42 } }),
      built('failed', 'failed'),
    ])
    expect(html).toContain('href="#/sentences/pending"')
    expect(html).toContain('href="#/dictation/pending"')
    expect(html).toContain('核对句单')
    expect(html).toContain('href="#/dictation/active"')
    expect(html).toContain('继续 · 第 3 句')
    expect(html).toContain('data-act="cancel" data-media-id="parsing" data-job-id="j1"')
    expect(html).toContain('data-act="retry" data-media-id="failed"')
  })

  it('遮挡入口暴露已设状态；工具行包含导出/遮挡/删除', () => {
    const unset = view([card('active')])
    expect(unset).toContain('data-act="mask" data-media-id="m1" data-title="unit4-modal" data-mask="false"')
    expect(unset).toContain('data-act="delete" data-media-id="m1"')
    expect(unset).not.toContain('data-act="export"')
    const setCard = card('active', {
      media: { ...card('active').media, maskRect: { x: 0, y: 0, w: 0.2, h: 0.2 } } as never,
      set: setFor('set') as never,
    })
    const setHtml = view([setCard])
    expect(setHtml).toContain('data-mask="true"')
    expect(setHtml).toContain('data-act="export" data-set-id="set"')
  })

  it('侧栏未开放项置灰并显示「即将开放」；空态含 CLI 启动命令', () => {
    const html = view([])
    expect(html).toMatch(/class="nav-item is-disabled">[\s\S]*?错词本<span class="nav-soon">即将开放<\/span>/)
    expect(html).toMatch(/class="nav-item is-disabled">[\s\S]*?统计<span class="nav-soon">即将开放<\/span>/)
    expect(html).toContain('<code>cd cli && ./serve.sh</code>')
  })

  it('书架网格在 1180 三列 / 1920 四列', () => {
    expect(css).toMatch(/\.grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/)
    expect(css).toMatch(/@media \(min-width: 1920px\)\s*\{[\s\S]{0,180}?\.grid\s*\{[\s\S]{0,80}?repeat\(4, minmax\(0, 1fr\)\)/)
  })

  it('筛选按钮统计与 data-filter 对应；新建课程入口常驻', () => {
    const html = view([
      card('active', { set: setFor('a') as never }),
      card('pending', { set: setFor('b') as never }),
      card('done', { set: setFor('c') as never }),
    ])
    expect(html).toContain('data-filter="all">全部 <span class="chip-count">3</span>')
    expect(html).toContain('data-filter="ongoing">进行中 <span class="chip-count">1</span>')
    expect(html).toContain('data-filter="done">已完成 <span class="chip-count">1</span>')
    expect(html).toContain('data-filter="todo">待核对 <span class="chip-count">1</span>')
    expect(html).toContain('class="new-card" href="#/import"')
  })

  it('解析/失败/等待态无导出；进度按 state 渲染', () => {
    const html = view([
      card('parsing', { job: { jobId: 'j1', fileName: 'unit4-modal.mp4', phase: 'transcribe', pct: 37.4 } }),
      card('failed'),
      card('waiting'),
    ])
    expect(html).not.toContain('data-act="export"')
    expect(html).toContain('解析中 37%')
    expect(html).toContain('style="width:37%"')
    expect(html).toContain('style="width:0%"')
  })

  it('无续读候选不渲染续读带；课程标题去扩展名', () => {
    const html = view([
      card('pending', { set: setFor('set') as never }),
      card('done', { set: setFor('set2') as never }),
    ])
    expect(html).not.toContain('class="resume"')
    expect(html).toContain('<h2 title="unit4-modal">unit4-modal</h2>')
  })

  it('空态显示新建课程与 CLI 启动命令', () => {
    const html = view([])
    expect(html).toContain('还没有课程')
    expect(html).toContain('href="#/import"')
    expect(html).toContain('cd cli && ./serve.sh')
    expect(html).toContain('0 门课程 · 0 门进行中')
  })

  it('空素材库只保留一个实底主按钮', () => {
    const html = view([])
    expect((html.match(/class="btn btn-primary"/g) ?? [])).toHaveLength(1)
    expect(html).toContain('class="btn btn-ghost" href="#/import"')
  })

  it('文件名扩展名进入 meta 前完成 HTML 转义', () => {
    const html = view([
      card('active', {
        media: { ...card('active').media, fileName: 'evil.<img src=x onerror=alert(1)>.mp4', mime: '' } as never,
      }),
    ])
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img src=x')
  })

  it('resumeHref 渲染前完成 HTML 转义', () => {
    const html = view([
      card('active', {
        set: setFor('m1') as never,
        resumeHref: '#/dictation/m1?ids=a",x',
      }),
    ])
    expect(html).toContain('href="#/dictation/m1?ids=a&quot;,x"')
    expect(html).not.toContain('href="#/dictation/m1?ids=a",x"')
  })

  it('加载失败渲染错误态与重试入口，而非空态', () => {
    const html = view([], { loadError: '读取课程库失败：IDB closed' })
    expect(html).toContain('class="load-error" role="alert"')
    expect(html).toContain('读取课程库失败：IDB closed')
    expect(html).toContain('data-act="retry-load"')
    expect(html).not.toContain('还没有课程')
  })

  it('storage ok=false 时侧栏是 alert 并显示诊断', () => {
    const html = view([card('waiting')], { storage: { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' } })
    expect(html).toContain('role="alert"')
    expect(html).toContain('本地存储不可用，进度无法保存')
    expect(html).toContain('可退出无痕模式后刷新')
  })

  it('侧栏导航当前页与四个项目；未开放项禁用', () => {
    const html = view([])
    expect(html).toContain('aria-current="page"')
    expect(html.match(/class="nav-item is-disabled"/g)).toHaveLength(3)
    expect(html.match(/nav-soon/g)).toHaveLength(3)
  })
})

describe('home view · 桌面态 CLI 文案', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('CLI 失败卡引导重新打开应用，不承诺自动重连', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const html = view([card('failed', { failure: 'cli' })])
    expect(html).toContain('听写服务未连接')
    expect(html).toContain('请重新打开 DictBee')
    expect(html).not.toContain('自动重连')
    expect(html).not.toContain('serve.sh')
  })

  it('空态说明听写服务已内置并引导新建课程', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const html = view([])
    expect(html).toContain('已内置')
    expect(html).toContain('新建课程导入')
    expect(html).not.toContain('正在启动')
    expect(html).not.toContain('serve.sh')
  })

  it('丢失任务在桌面态不提及 CLI，浏览器态保留 CLI 兜底', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const desktopHtml = view([card('failed', { failure: 'lost' })])
    expect(metaText(desktopHtml)).toContain('任务丢失')
    expect(metaText(desktopHtml)).not.toContain('CLI')
    vi.unstubAllGlobals()
    const browserHtml = view([card('failed', { failure: 'lost' })])
    expect(metaText(browserHtml)).toContain('本机 CLI 未连接或任务丢失')
  })
})
