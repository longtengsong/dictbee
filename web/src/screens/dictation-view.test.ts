import { describe, expect, it } from 'vitest'
import { barHtml, emptyHtml, partTag, template } from './dictation-view'

describe('dictation 模板', () => {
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
    firstPass: 2,
  } as const

  it('页眉状态行显示第 n 句、词数/时长/播放参数与一次过数', () => {
    const html = template({ ...base, partIndex: 2, partCount: 3 })
    expect(html).toContain('第 <span data-ref="seg-no">1</span> 句')
    expect(html).toContain('共 <span data-ref="seg-total">8</span> 句 · (2/3)')
    expect(html).toContain('词数 7 · 4.2s · 循环 3 · 间停 600ms · 速度 1.0×')
    expect(html).toContain('data-ref="first-pass">2</b>')
  })

  it('视频宿主与作答卡、槽位宿主存在', () => {
    const html = template(base)
    expect(html).toContain('<section class="video-host" data-ref="video-zone"')
    expect(html).toContain('<section class="answer-sheet"')
    expect(html).toContain('<div class="slots-host" data-ref="slots-host">')
  })

  it('横幅宿主初始隐藏，包含结果文案与撤销入口', () => {
    const html = template(base)
    expect(html).toContain('data-ref="result-banner" role="status" aria-live="polite" hidden')
    expect(html).toContain('data-act="undo-judge" data-ref="undo-link"')
    expect(html).toContain('撤销判定')
  })

  it('键位提示两态：typing 交词/退格/判分，checked 下一句/重写/点槽', () => {
    const html = template(base)
    expect(html).toContain('<kbd>空格</kbd><b>交词前进</b>')
    expect(html).toContain('<kbd>回车</kbd><b>判分（填满自动判分）</b>')
    expect(html).toContain('<kbd>空格 / 回车</kbd><b>下一句</b>')
    expect(html).toContain('<kbd>退格</kbd><b>重写（定位首个错词）</b>')
    expect(html).toContain('点错槽 回改')
  })

  it('保存错误条为 alert 结构，带重试/关闭按钮', () => {
    const html = template(base)
    expect(html).toContain('data-ref="submit-error" role="alert" hidden')
    expect(html).toContain('data-act="retry-submit"')
    expect(html).toContain('重试交卷')
    expect(html).toContain('data-act="dismiss-submit-err"')
    expect(html).toContain('先不交')
  })

  it('barHtml 进度与待核对 badge；空态兜底可嵌 HTML', () => {
    const bar = barHtml({ title: 'Unit 4', setId: 'set-1', total: 4, done: 1, badgeHidden: false })
    expect(bar).toContain('data-ref="bar-done">1</b>')
    expect(bar).toContain('aria-valuemax="4" aria-valuenow="1"')
    expect(bar).toContain('data-ref="badge" href="#/sentences/set-1"')
    expect(barHtml({ title: 'Unit 4', setId: 'set-1', total: 4, done: 1, badgeHidden: true })).toContain('href="#/sentences/set-1" hidden')
    expect(emptyHtml('<h2>课程不存在</h2>')).toContain('dict-empty"><h2>课程不存在</h2>')
  })

  it('partTag 只在多段句输出；不再输出硬编码首页返回键', () => {
    expect(partTag({})).toBe('')
    expect(partTag({ partCount: 1, partIndex: 1 })).toBe('')
    expect(partTag({ partCount: 3, partIndex: 2 })).toBe('(2/3)')
    const html = template(base)
    expect(html).not.toContain('href="#/home"')
  })

  it('barHtml 标题转义；进度空课程按 1 分母防 0', () => {
    const bar = barHtml({ title: 'A<b>"c"', setId: 'set-1', total: 0, done: 0, badgeHidden: true })
    expect(bar).toContain('A&lt;b&gt;&quot;c&quot;')
    expect(bar).toContain('aria-valuemax="0" aria-valuenow="0"')
    expect(bar).toContain('style="width:0%"')
  })

  it('template 的 legend 与 checked 快捷条齐全，键盘语义不被按钮替代', () => {
    const html = template(base)
    expect(html).toContain('对</span>')
    expect(html).toContain('错 · 点槽回改')
    expect(html).toContain('漏</span>')
    expect(html).toContain('当场改对不降档')
    expect(html).not.toContain('thumb-zone')
    expect(html).not.toContain('no-thumb')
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

  it('badge 语义链接到句单编辑页；结束并复盘链接到 review', () => {
    const bar = barHtml({ title: 'Unit 4', setId: 'set-1', total: 4, done: 2, badgeHidden: false })
    expect(bar).toContain('href="#/sentences/set-1"')
    expect(bar).toContain('href="#/review/set-1"')
    expect(bar).toContain('结束并复盘')
  })

  it('result banner aria-live，撤销按钮 data-nofocus', () => {
    const html = template(base)
    expect(html).toContain('role="status" aria-live="polite"')
    expect(html).toContain('data-act="undo-judge"')
    expect(html).toContain('data-nofocus')
  })

  it('错误条 role=alert 且两个按钮都 data-nofocus', () => {
    const html = template(base)
    expect(html).toMatch(/data-ref="submit-error" role="alert" hidden/)
    expect(html.match(/data-nofocus>重试交卷/g)).toHaveLength(1)
    expect(html.match(/data-nofocus>先不交/g)).toHaveLength(1)
  })

  it('媒体错误条 role=alert，可关闭且按钮不夺焦', () => {
    const html = template(base)
    expect(html).toMatch(/data-ref="media-error" role="alert" hidden/)
    expect(html).toContain('data-act="dismiss-media-error"')
    expect(html).toContain('data-nofocus>关闭</button>')
  })
})
