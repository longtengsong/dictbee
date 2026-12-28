import { describe, expect, it } from 'vitest'
import { barHtml, emptyHtml, partTag, template } from './dictation-view'

const base = {
  title: 'Unit 4',
  setId: 'set-1',
  segIndex: 0,
  total: 8,
  words: 7,
  durationSec: 4.2,
  loopTimes: 3,
  loopGapMs: 600,
  rate: 1,
} as const

describe('dictation 模板', () => {
  it('页眉状态行显示第 n 句、词数/时长/播放参数，不渲染课程级一次过印章（DIC-016）', () => {
    const html = template({ ...base, partIndex: 2, partCount: 3 })
    expect(html).toContain('第 <span data-ref="seg-no">1</span> 句')
    expect(html).toContain('共 <span data-ref="seg-total">8</span> 句 · (2/3)')
    expect(html).toContain('词数 7 · 4.2s · 循环 3 · 间停 600ms · 速度 1.0×')
    expect(html).not.toContain('data-ref="first-pass"')
    expect(html).not.toContain('一次过')
  })

  it('视频宿主、作答卡、槽位宿主与保存错误条存在', () => {
    const html = template(base)
    expect(html).toContain('<section class="video-host" data-ref="video-zone"')
    expect(html).toContain('<section class="answer-sheet"')
    expect(html).toContain('<div class="slots-host" data-ref="slots-host">')
    expect(html).toContain('data-ref="submit-error" role="alert" hidden')
    expect(html).toContain('data-act="retry-submit"')
    expect(html).toContain('重试保存')
    expect(html).toContain('先不保存')
  })

  it('检查横幅文案与撤销入口使用新术语（DIC-007/009）', () => {
    const html = template(base)
    expect(html).toContain('data-ref="result-banner" role="status" aria-live="polite" hidden')
    expect(html).toContain('data-act="undo-judge" data-ref="undo-link"')
    expect(html).toContain('撤销检查')
    expect(html).not.toContain('撤销判定')
  })

  it('键位提示两态随检查术语更新（DIC-007/013）', () => {
    const html = template(base)
    expect(html).toContain('<kbd>空格</kbd><b>交词前进</b>')
    expect(html).toContain('<kbd>回车</kbd><b>检查（填满自动检查）</b>')
    expect(html).toContain('<kbd>空格 / 回车</kbd><b>下一句</b>')
    expect(html).toContain('<kbd>退格</kbd><b>回改（定位首个没听对的词）</b>')
    expect(html).toContain('点错槽 回改')
    expect(html).not.toContain('填满自动判分')
  })

  it('legend 展示听对 / 没听对口径（DIC-009）', () => {
    const html = template(base)
    expect(html).toContain('<span><i class="ok"></i>对</span>')
    expect(html).toContain('<span><i class="bad"></i>错 · 点槽回改</span>')
    expect(html).toContain('<span><i class="skip"></i>漏</span>')
    expect(html).not.toContain('一次过')
  })

  it('barHtml 进度、待核对 badge 与复盘链接；空态可嵌 HTML', () => {
    const bar = barHtml({ title: 'Unit 4', setId: 'set-1', total: 4, done: 1, badgeHidden: false })
    expect(bar).toContain('<span>已听</span>')
    expect(bar).not.toContain('<span>句</span>')
    expect(bar).toContain('data-ref="bar-done">1</b>')
    expect(bar).toContain('aria-valuemax="4" aria-valuenow="1"')
    expect(bar).toContain('data-ref="badge" href="#/sentences/set-1"')
    expect(bar).toContain('href="#/review/set-1"')
    expect(barHtml({ title: 'Unit 4', setId: 'set-1', total: 4, done: 1, badgeHidden: true }))
      .toContain('href="#/sentences/set-1" hidden')
    expect(emptyHtml('<h2>课程不存在</h2>')).toContain('dict-empty"><h2>课程不存在</h2>')
  })

  it('partTag 只在多段句输出；模板不提供首页返回键', () => {
    expect(partTag({})).toBe('')
    expect(partTag({ partCount: 1, partIndex: 1 })).toBe('')
    expect(partTag({ partCount: 3, partIndex: 2 })).toBe('(2/3)')
    expect(template(base)).not.toContain('href="#/home"')
  })

  it('barHtml 标题转义；进度空课程按 1 分母防 0', () => {
    const bar = barHtml({ title: 'A<b>"c"', setId: 'set-1', total: 0, done: 0, badgeHidden: true })
    expect(bar).toContain('A&lt;b&gt;&quot;c&quot;')
    expect(bar).toContain('aria-valuemax="0" aria-valuenow="0"')
    expect(bar).toContain('style="width:0%"')
  })

  it('running head 无段位时不含 (n/m)；播放参数格式化', () => {
    const html = template(base)
    expect(html).not.toContain('(1/1)')
    expect(html).toContain('循环 3')
    expect(html).toContain('间停 600ms')
    expect(html).toContain('速度 1.0×')
  })

  it('video zone / answer sheet / dialog host 各自独立宿主', () => {
    const html = template(base)
    expect(html).toContain('data-ref="video-zone"')
    expect(html).toContain('data-ref="slots-host"')
    expect(html).toContain('data-ref="dialog-host"')
  })

  it('错误条 role=alert 且两个按钮都 data-nofocus', () => {
    const html = template(base)
    expect(html).toMatch(/data-ref="submit-error" role="alert" hidden/)
    expect(html.match(/data-nofocus>重试保存/g)).toHaveLength(1)
    expect(html.match(/data-nofocus>先不保存/g)).toHaveLength(1)
  })

  it('媒体错误条 role=alert，可关闭且按钮不夺焦', () => {
    const html = template(base)
    expect(html).toMatch(/data-ref="media-error" role="alert" hidden/)
    expect(html).toContain('data-act="dismiss-media-error"')
    expect(html).toContain('data-nofocus>关闭</button>')
  })
})
