/**
 * U5 · home-view 模板单测（U8/U10 走查修复的回归面）：
 *  - 「直接听写 / 继续听写」出口必须带句单 id（#/dictation/:setId），不再死链占位屏；
 *  - 草稿无句单（解析中）→ 按钮置灰禁用 + 提示「先完成解析」；
 *  - 解析中卡：CLI 可达但任务未入队 → 「等待解析开始」；连续丢失超限（jobLost）→ 「解析失败」可删除。
 *  - 删除入口显式化（可用性修复）：四种状态卡均有图标+文字「删除」按钮；解析中卡带 data-job
 *    （home.ts 删除前凭它 cancelJob 停轮询任务）。
 *  - 「⬇ 导出」入口：已建句单的卡（待核对/进行中/已完成）出现 data-act=export-json；
 *    解析中/失败态无句单不渲染；data-base = 媒体文件名去扩展名（与句单编辑页导出同口径）。
 */
import { describe, expect, it } from 'vitest'
import { template } from './home-view'
import type { CardModel, HomeState } from './home-view'
import type { MediaRow, SegmentRow, SetRow } from '../storage/db'

const media = (id: string, fileName = `${id}.mp4`): MediaRow => ({
  id,
  fileName,
  kind: 'video',
  mime: 'video/mp4',
  durationMs: 60_000,
  sizeBytes: 1024,
  blob: new Blob(),
  createdAt: 1,
})

const set = (id: string, confirmed: boolean): SetRow => ({
  id,
  mediaId: id,
  format: 'dictbee.sentences',
  version: 1,
  generator: {
    tool: 'dictbee-prep',
    toolVersion: '0',
    engine: 'fw',
    model: 'test-model',
    language: 'en',
    device: 'cpu',
    computeType: 'int8',
  },
  options: { gapMs: 600, maxWords: 30, maxSec: 20, minWords: 3 },
  sentenceCount: 2,
  confirmed,
  createdAt: 1,
  lastActiveAt: 1,
})

const seg = (id: string, setId: string, status: SegmentRow['status']): SegmentRow => ({
  id,
  setId,
  mediaId: setId,
  index: Number(id.slice(-1)),
  startMs: 0,
  endMs: 1000,
  text: `sentence ${id}`,
  textSource: 'asr',
  boundaryAdjusted: false,
  status,
  attemptsCount: 0,
  hintsUsed: 0,
  lastActiveAt: 0,
})

const card = (over: Partial<CardModel>): CardModel => ({
  media: media('m1'),
  set: null,
  segments: [],
  state: 'parsing',
  passed: 0,
  total: 0,
  nextIndex: null,
  firstTry: 0,
  lastActiveAt: 0,
  job: null,
  jobLost: false,
  ...over,
})

const home = (
  cards: CardModel[],
  cliUp: HomeState['cliUp'] = null,
  install: HomeState['install'] = 'hidden',
  latestSetId = '',
): string =>
  template({
    cards,
    filter: 'all',
    cliUp,
    install,
    latestSetId,
    storage: { ok: true, persisted: null, usage: '' },
  })

const pendingCard = (): CardModel =>
  card({
    set: set('m1', false),
    state: 'pending',
    total: 2,
    segments: [seg('s0', 'm1', 'unstarted'), seg('s1', 'm1', 'unstarted')],
  })

describe('home 模板 · 直接听写出口（U8 死链修复）', () => {
  it('待核对卡「直接听写」指向 #/dictation/:setId', () => {
    const html = home([pendingCard()])
    expect(html).toContain('href="#/dictation/m1"')
    expect(html).not.toContain('href="#/dictation"')
  })

  it('进行中卡「继续听写」指向 #/dictation/:setId', () => {
    const html = home([
      card({
        set: set('m1', true),
        state: 'active',
        total: 2,
        segments: [seg('s0', 'm1', 'passed'), seg('s1', 'm1', 'attempting')],
        nextIndex: 1,
      }),
    ])
    expect(html).toContain('href="#/dictation/m1"')
    expect(html).not.toContain('href="#/dictation"')
  })

  it('解析中草稿（无句单）→ 直接听写置灰禁用并提示先完成解析，无裸死链', () => {
    const html = home([card({ job: { jobId: 'j1', fileName: 'm1.mp4', phase: 'transcribe', pct: 42 } })], true)
    expect(html).toContain('disabled title="先完成解析"')
    expect(html).not.toContain('href="#/dictation"')
    expect(html).not.toContain('href="#/dictation/')
  })
})

describe('home 模板 · 解析中卡状态（U8 轮询生命周期修复）', () => {
  it('CLI 可达但任务尚未入队 → 「等待解析开始」，不误报解析失败', () => {
    const html = home([card({})], true)
    expect(html).toContain('等待解析开始')
    expect(html).toContain('等待任务进入解析队列')
    expect(html).not.toContain('解析失败')
  })

  it('连续丢失超限（jobLost）→ 「解析失败」+ 重试/删除，不再等待', () => {
    const html = home([card({ jobLost: true })], true)
    expect(html).toContain('解析失败')
    expect(html).toContain('可重试解析')
    expect(html).toContain('href="#/import"')
    expect(html).toContain('data-del="m1"')
    expect(html).not.toContain('等待解析开始')
  })

  it('CLI 不可达 → 「解析失败」', () => {
    const html = home([card({})], false)
    expect(html).toContain('解析失败')
    expect(html).not.toContain('等待解析开始')
  })

  it('任务在队列 → 「解析中 N%」', () => {
    const html = home([card({ job: { jobId: 'j1', fileName: 'm1.mp4', phase: 'transcribe', pct: 37.4 } })], true)
    expect(html).toContain('解析中 37%')
    expect(html).not.toContain('解析失败')
  })
})

describe('home 模板 · 删除入口显式化（可用性修复：28px 弱化图标 → 图标+文字按钮）', () => {
  const activeCard = (): CardModel =>
    card({
      set: set('m1', true),
      state: 'active',
      total: 2,
      segments: [seg('s0', 'm1', 'passed'), seg('s1', 'm1', 'attempting')],
      nextIndex: 1,
    })
  const doneCard = (): CardModel =>
    card({
      set: set('m1', true),
      state: 'done',
      total: 2,
      passed: 2,
      segments: [seg('s0', 'm1', 'passed'), seg('s1', 'm1', 'passed')],
    })

  it('四种状态（解析中/待核对/进行中/已完成）都有带文字的删除按钮（data-del + 「删除」+ aria-label）', () => {
    const states: CardModel[] = [
      card({ job: { jobId: 'j1', fileName: 'm1.mp4', phase: 'transcribe', pct: 42 } }),
      pendingCard(),
      activeCard(),
      doneCard(),
    ]
    for (const c of states) {
      const html = home([c])
      expect(html).toContain('class="del-btn"')
      expect(html).toContain('data-del="m1"')
      expect(html).toContain('aria-label="删除课程：')
      // 入口带可见文字「删除」（不是纯图标）：<svg/><span>删除</span>
      expect(html).toContain('<span>删除</span>')
    }
  })

  it('解析中卡（有 job）删除按钮带 data-job → home.ts 删除前先 cancelJob', () => {
    const html = home([card({ job: { jobId: 'j7', fileName: 'm1.mp4', phase: 'transcribe', pct: 42 } })], true)
    expect(html).toContain('data-job="j7"')
  })

  it('无 job（等待入队 / 任务判丢）→ 不带 data-job，删除按钮仍在', () => {
    for (const c of [card({}), card({ jobLost: true })]) {
      const html = home([c], true)
      expect(html).not.toContain('data-job=')
      expect(html).toContain('data-del="m1"')
    }
  })
})

describe('home 模板 · 卡片「⬇ 导出」入口（素材库直接导出句单）', () => {
  const builtCard = (over: Partial<CardModel>): CardModel =>
    card({
      set: set('m1', true),
      state: 'done',
      passed: 2,
      total: 2,
      segments: [seg('s0', 'm1', 'passed'), seg('s1', 'm1', 'passed')],
      ...over,
    })

  it('已建句单的三态（待核对/进行中/已完成）都有导出按钮：data-act=export-json + data-set-id', () => {
    for (const c of [builtCard({ state: 'pending', set: set('m1', false) }), builtCard({ state: 'active' }), builtCard({ state: 'done', passed: 2 })]) {
      const html = home([c])
      expect(html).toContain('data-act="export-json"')
      expect(html).toContain('data-set-id="m1"')
      expect(html).toContain('aria-label="导出课程')
    }
  })

  it('data-base 与句单编辑页同口径：媒体文件名去扩展名（unit4-modal.mp4 → unit4-modal）', () => {
    const html = home([builtCard({ media: media('m1', 'unit4-modal.mp4') })])
    expect(html).toContain('data-base="unit4-modal"')
    // 多点扩展名只去最后一段
    expect(home([builtCard({ media: media('m1', 'My.Lesson.2.mp4') })])).toContain('data-base="My.Lesson.2"')
    // 无扩展名原样保留；空名（如 ".mp4"）兜底 sentences（= doExport 的 `|| 'sentences'`）
    expect(home([builtCard({ media: media('m1', 'audio') })])).toContain('data-base="audio"')
    expect(home([builtCard({ media: media('m1', '.mp4') })])).toContain('data-base="sentences"')
  })

  it('解析中各态（转写中/等待入队/任务判丢/CLI 不可达）无句单 → 不渲染导出按钮', () => {
    for (const [c, cliUp] of [
      [card({ job: { jobId: 'j1', fileName: 'm1.mp4', phase: 'transcribe' as const, pct: 42 } }), true],
      [card({}), true],
      [card({ jobLost: true }), true],
      [card({}), false],
    ] as [CardModel, HomeState['cliUp']][]) {
      const html = home([c], cliUp)
      expect(html).toContain('data-del="m1"') // 删除入口仍在
      expect(html).not.toContain('data-act="export-json"')
    }
  })
})

describe('home 侧栏 · 批次 B 收尾（存储警示 / A2HS / 死项清理）', () => {
  const navOf = (html: string): string => html.slice(html.indexOf('<nav'), html.indexOf('</nav>'))

  it('存储探针失败 → 警示态「本地存储不可用，进度无法保存」（role=alert，红字头部）', () => {
    const html = template({
      cards: [],
      filter: 'all',
      cliUp: null,
      install: 'hidden',
      latestSetId: '',
      storage: { ok: false, persisted: null, usage: '本地存储不可用，进度无法保存' },
    })
    expect(html).toContain('本地存储 · 不可用')
    expect(html).toContain('本地存储不可用，进度无法保存')
    expect(html).toContain('role="alert"')
    expect(html).not.toContain('本地存储 · 正常')
  })

  it('探针通过 → 存储卡保持正常态', () => {
    expect(home([])).toContain('本地存储 · 正常')
    expect(home([])).not.toContain('进度无法保存')
  })

  it('三死项不再渲染：错词本占位/统计/备份导出（含「实现后开放」提示）全部清掉', () => {
    const nav = navOf(home([pendingCard(), card({})]))
    expect(nav).not.toContain('实现后开放')
    expect(nav).not.toContain('备份 / 导出')
    expect(nav).not.toContain('i-chart')
    // 占位用的弱化 span.nav-item 也不应再出现（可点项一律是 a/button）
    expect(nav).not.toContain('<span class="nav-item"')
  })

  it('错词本接线：有已建课程 → 跳最近一次练习课程的复盘页（#/review/:setId）', () => {
    const html = home([card({ set: set('set-a', true) }), card({ set: set('set-b', true), lastActiveAt: 99 })], null, 'hidden', 'set-b')
    expect(navOf(html)).toContain('href="#/review/set-b"')
    expect(navOf(html)).toContain('错词本')
    expect(navOf(html)).not.toContain('href="#/review/set-a"')
  })

  it('无已建课程 → 错词本入口不渲染（避免落点为空的死链）', () => {
    expect(navOf(home([card({})]))).not.toContain('错词本')
  })

  it('A2HS prompt 态 → 「安装到主屏幕」按钮（data-act=install）；manual 态 → iOS「分享 → 添加到主屏幕」引导', () => {
    const prompt = navOf(home([], null, 'prompt'))
    expect(prompt).toContain('data-act="install"')
    expect(prompt).toContain('安装到主屏幕')
    const manual = navOf(home([], null, 'manual'))
    expect(manual).toContain('安装到主屏幕')
    expect(manual).toContain('分享 → 添加到主屏幕')
    expect(manual).not.toContain('data-act="install"')
  })

  it('A2HS hidden 态（已安装/环境不支持）→ 不渲染入口，不给假按钮', () => {
    expect(navOf(home([], null, 'hidden'))).not.toContain('安装到主屏幕')
  })
})
