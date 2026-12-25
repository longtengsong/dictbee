// @ts-expect-error node:fs 无类型声明
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildReviewModel, wrongWordsCsv } from './review-model'
import { barHtml, emptyHtml, screenHtml } from './review-view'
import { DEFAULT_NORM_RULES } from '../core/normalize'
import type { Outcome, WordAttempt } from '../core/types'

const wa = (index: number, input: string, final: WordAttempt['final']): WordAttempt => ({
  slotIndex: index,
  input,
  final,
})

function makeModel() {
  const segments = [
    { id: 's0', index: 0, text: 'The First word.', outcome: 'first-pass' as Outcome, lastActiveAt: 10 },
    { id: 's1', index: 1, text: 'Second Answer here.', outcome: 'rewritten-pass' as Outcome, lastActiveAt: 20 },
    { id: 's2', index: 2, text: 'Third Failed.', outcome: 'failed' as Outcome, lastActiveAt: 30 },
    { id: 's3', index: 3, text: 'Unfinished.', outcome: null, lastActiveAt: 0 },
  ]
  const attempts = [
    { segmentId: 's1', seq: 1, outcome: 'failed' as Outcome, wordAttempts: [wa(0, 'secund', 'wrong')], elapsedMs: 5_000, at: 10 },
    { segmentId: 's1', seq: 2, outcome: 'rewritten-pass' as Outcome, wordAttempts: [wa(0, 'second', 'correct')], elapsedMs: 3_000, at: 20 },
    { segmentId: 's2', seq: 1, outcome: 'failed' as Outcome, wordAttempts: [wa(0, '', 'missed'), wa(1, 'failed extra', 'wrong')], elapsedMs: 8_000, at: 30 },
    { segmentId: 's0', seq: 1, outcome: 'first-pass' as Outcome, wordAttempts: [wa(0, 'the', 'correct')], elapsedMs: 4_000, at: 40 },
  ]
  return buildReviewModel({ setId: 'set-1', title: 'Unit 4', segments, attempts, rules: { ...DEFAULT_NORM_RULES } })
}

describe('review-view', () => {
  const model = makeModel()

  it('三档堆叠条与占比文案按已判分分母计算', () => {
    const html = screenHtml(model, { ok: true, persisted: false, usage: '1 MB', quota: '100 MB' })
    expect(html).toContain('一次过 1，重写后过 1，未通过 1')
    expect(html).toContain('class="t-first" style="width:33%"')
    expect(html).toContain('class="t-rewritten" style="width:33%"')
    expect(html).toContain('class="t-failed" style="width:33%"')
    expect(html).toContain('重写后过</span><span class="count"><b>1</b><small>33%</small>')
    expect(html).toContain('未通过</span><span class="count"><b>1</b><small>33%</small>')
  })

  it('导出成绩 JSON 是可聚焦按钮；模板引用图标都在雪碧图内', () => {
    const html = barHtml(model)
    expect(html).toContain('<button type="button" class="chip" data-act="export-json">')
    const viewSource = readFileSync(new URL('./review-view.ts', import.meta.url), 'utf8')
    const icons = readFileSync(new URL('../../public/icons.svg', import.meta.url), 'utf8')
    const used = [...viewSource.matchAll(/\/icons\.svg#([\w-]+)/g)].map((match) => match[1])
    expect(used).toContain('i-external')
    for (const id of [...new Set(used)]) {
      expect(icons).toContain(`id="${id}"`)
    }
  })

  it('错词行是 data-seg-id 整行链接，原词保留大小写', () => {
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('href="#/dictation/set-1/s2"')
    expect(html).toMatch(/<a class="paper-row word-row"[^>]*data-seg-id="s2"[^>]*>/)
    expect(html).toContain('<span class="word">Third</span>')
    expect(html).toContain('漏写 1 次')
  })

  it('错句重练默认选中所有非一次过项，按钮数量正确', () => {
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })
    const retryList = /<div class="retry-list">([\s\S]*?)<\/div>\s*<div class="card-foot">/.exec(html)?.[1] ?? ''
    expect(retryList).toContain('data-seg-id="s1"')
    expect(retryList).toContain('data-seg-id="s2"')
    expect(retryList).not.toContain('data-seg-id="s0"')
    expect(html).toContain('重练选中（2）')
    expect(retryList).toMatch(/<input class="check" type="checkbox" data-seg-id="s1" checked>/)
  })

  it('继续听写剩余 n 句；危险区两个独立动作', () => {
    const html = `${barHtml(model)}${screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })}`
    expect(html).toContain('继续听写 · 剩 1 句')
    expect(html).toContain('data-danger="clear-scores"')
    expect(html).toContain('data-danger="delete-course"')
    expect(html).toContain('练习次数</span><b>4</b>')
    expect(html).toContain('总用时</span><b>00:20</b>')
  })

  it('wrongWordsCsv 使用 BOM、标题行与转义', () => {
    const csv = wrongWordsCsv([
      { word: 'say "hi"', forms: ['secund'], missed: 1, count: 2, segId: 's2', segIndex: 1 },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"word","count","wrong_forms","missed","segment_no"')
    expect(csv).toContain('"say ""hi""","2","secund","1","2"')
  })

  it('emptyHtml 渲染回素材库按钮与副标题', () => {
    const html = emptyHtml('课程不存在', '重新进入素材库')
    expect(html).toContain('课程不存在')
    expect(html).toContain('重新进入素材库')
    expect(html).toContain('href="#/home"')
  })

  it('全部判分时 barHtml 不再显示继续听写', () => {
    const done = buildReviewModel({
      setId: 'set-1',
      title: 'Unit 4',
      segments: model.segments.map((seg) => ({ ...seg, outcome: seg.outcome === null ? 'first-pass' : seg.outcome })),
      attempts: [],
      rules: { ...DEFAULT_NORM_RULES },
    })
    expect(barHtml(done)).toContain('全部句已判分')
    expect(barHtml(done)).not.toContain('继续听写')
  })

  it('存储行区分正常/不可用，持久化 false 才给申请入口', () => {
    const ok = screenHtml(model, { ok: true, persisted: false, usage: '10 MB', quota: '1 GB' })
    expect(ok).toContain('本地存储 · 正常')
    expect(ok).toContain('已用 10 MB · 配额约 1 GB')
    expect(ok).toContain('持久化存储未开启')
    expect(ok).toContain('data-act="persist"')
    const bad = screenHtml(model, { ok: false, persisted: null, usage: '本地存储不可用', quota: '' })
    expect(bad).toContain('本地存储 · 不可用')
    expect(bad).not.toContain('data-act="persist"')
  })

  it('最难题 chip 是整句跳回链接', () => {
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('href="#/dictation/set-1/s1" data-seg-id="s1"')
    expect(html).toMatch(/句 02 · 2 次 · 8s ↗/)
  })

  it('busy 时重练按钮 disabled', () => {
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' }, { busy: true })
    expect(html).toMatch(/data-act="retry-selected"[\s\S]{0,200}? disabled>/)
  })

  it('score card 无成绩时显示空提示，不渲染堆叠条/占比行', () => {
    const empty = buildReviewModel({ setId: 'set-empty', title: 'Empty', segments: [{ id: 'e0', index: 0, text: 'No attempt.', outcome: null, lastActiveAt: 0 }], attempts: [], rules: { ...DEFAULT_NORM_RULES } })
    const html = screenHtml(empty, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('还没有判分成绩')
    expect(html).not.toContain('class="stack"')
    expect(html).not.toContain('class="tier-row"')
    expect(html).toContain('0 / 1 句已判分 · 剩 1 句')
  })

  it('错词本空态与 CSV/JSON 导出按钮', () => {
    const empty = buildReviewModel({ setId: 'set-empty', title: 'Empty', segments: [{ id: 'e0', index: 0, text: 'No attempt.', outcome: null, lastActiveAt: 0 }], attempts: [], rules: { ...DEFAULT_NORM_RULES } })
    const html = screenHtml(empty, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('还没有错词记录')
    expect(html.match(/data-act="export-csv"/g)).toHaveLength(2)
    expect(html.match(/data-act="export-json"/g)).toHaveLength(1)
  })

  it('进度条宽度四舍五入；占比文字包含三档', () => {
    const model = buildReviewModel({
      setId: 'set-rate',
      title: 'Rate',
      segments: [
        { id: 'r0', index: 0, text: 'A.', outcome: 'first-pass', lastActiveAt: 1 },
        { id: 'r1', index: 1, text: 'B.', outcome: 'rewritten-pass', lastActiveAt: 2 },
        { id: 'r2', index: 2, text: 'C.', outcome: 'failed', lastActiveAt: 3 },
        { id: 'r3', index: 3, text: 'D.', outcome: 'failed', lastActiveAt: 4 },
      ],
      attempts: [],
      rules: { ...DEFAULT_NORM_RULES },
    })
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('style="width:25%"')
    expect(html).toContain('一次过 1，重写后过 1，未通过 2')
    expect(html).toContain('25%')
  })

  it('总用时取整到分钟秒；最近练习显示 fallback —', () => {
    const html = screenHtml(model, { ok: true, persisted: null, usage: '', quota: '' })
    expect(html).toContain('总用时 00:20')
    expect(html).toMatch(/最近练习 (今天|昨天|\d+ 天前)/)
  })
})
