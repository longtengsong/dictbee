import { afterEach, describe, expect, it, vi } from 'vitest'
import { dropZoneHtml, idleFootHtml, importShellHtml, probeHintHtml, statusHtml, stepsHtml, toSummary, viewStep } from './import.view'
import type { State } from './import'
import type { SentenceJson } from '../core/sentences'

const json: SentenceJson = {
  format: 'dictbee.sentences',
  version: 2,
  generator: {
    tool: 'dictbee-cli',
    toolVersion: '1',
    engine: 'x',
    model: 'small',
    language: 'en',
    device: 'cpu',
    computeType: 'int8',
  },
  media: { fileName: 'lesson.mp4', durationMs: 10_000, sizeBytes: 1024 },
  options: {
    pauseSplitMs: 900,
    padStartMs: 150,
    maxWords: 30,
    maxSec: 20,
    minWords: 3,
    dropLowConf: true,
  },
  sentences: [{ index: 0, startMs: 0, endMs: 1_000, text: 'one two', source: 'asr' }],
}

const result = { setId: 'set-1', created: true, warnings: [] }

function state(over: Partial<State> = {}): State {
  return {
    step: 'idle',
    file: null,
    fileName: '',
    mediaId: null,
    durationMs: 0,
    jobId: null,
    phase: 'upload',
    pct: 0,
    etaSec: null,
    cli: { tool: 'dictbee-cli', version: '1', model: 'small' },
    cliProbed: true,
    autoParsePending: false,
    probePending: false,
    hasVideo: false,
    unplayableReason: null,
    notice: null,
    error: null,
    summary: null,
    ...over,
  }
}

describe('import view · 可播放拦截（IMP-016）', () => {
  it('unplayable 态标题为「这个文件浏览器放不出」，提供换一个文件 / 仍然解析 / 移除', () => {
    const row = state({
      step: 'unplayable',
      file: new File([new Blob([new Uint8Array([1])])], 'lesson.mkv', { type: 'video/x-matroska' }),
      fileName: 'lesson.mkv',
      unplayableReason: 'error',
    })
    const html = statusHtml(row)
    expect(html).toContain('<h2>这个文件浏览器放不出</h2>')
    expect(html).toContain('data-act="pick"')
    expect(html).toContain('换一个文件')
    expect(html).toContain('data-act="parse-anyway"')
    expect(html).toContain('仍然解析')
    expect(html).toContain('data-act="remove"')
    expect(html).toContain('移除')
    expect(viewStep(row)).toBe('unplayable')
    expect(html).not.toContain('CLI 未就绪')
    expect(html).not.toContain('重试连接')
  })

  it('探测 pending 提示不挂视频区', () => {
    expect(probeHintHtml()).toContain('class="probe-hint" role="status"')
    expect(probeHintHtml()).toContain('正在检查这个文件能否播放…')
    expect(dropZoneHtml()).toContain('选择素材')
    expect(dropZoneHtml()).not.toContain('选择文件')
  })

  it('探测超时与解码错误使用不同文案', () => {
    const timeoutHtml = statusHtml(state({
      step: 'unplayable',
      unplayableReason: 'timeout',
    }))
    expect(timeoutHtml).toContain('浏览器没及时解出首帧')
    expect(timeoutHtml).toContain('浏览器 4 秒内没能解出这个文件的首帧')
    expect(timeoutHtml).toContain('可能是文件较大或编码较慢')
    expect(timeoutHtml).toContain('听写时若有画面会自动显示')

    const errorHtml = statusHtml(state({
      step: 'unplayable',
      unplayableReason: 'error',
    }))
    expect(errorHtml).toContain('这个文件浏览器放不出')
    expect(errorHtml).toContain('素材不可播放')
    expect(errorHtml).not.toContain('浏览器 4 秒内没能解出这个文件的首帧')
  })

  it('文案统一使用素材术语', () => {
    const html = importShellHtml(state())
    expect(html).toContain('选择素材')
    expect(html).toContain('CLI 已连接')
    expect(statusHtml(state({ step: 'ready' }))).toContain('移除素材')
  })
})

describe('import view · 自动解析状态与文案（IMP-014）', () => {
  it('ready 态使用未开始解析；parsing 态使用解析中', () => {
    expect(statusHtml(state({ step: 'ready' }))).toContain('<h2>已选素材 · 未开始解析</h2>')
    expect(statusHtml(state({ step: 'parsing' }))).toContain('<h2>正在自动解析</h2>')
    expect(statusHtml(state({ step: 'parsing' }))).toContain('等待解析开始')
  })

  it('auto 来源保持「解析完成」，并勾选「自动解析」步骤', () => {
    const summary = toSummary(json, result, 'auto')
    const done = state({ step: 'done', summary })
    expect(statusHtml(done)).toContain('<h2>解析完成</h2>')
    expect(statusHtml(done)).toContain('句单来源 x · small')
    expect(stepsHtml('done', 'auto')).toMatch(/class="step done" data-step="2"/)
  })

  it('json 来源标明手动 JSON，且不打勾「自动解析」步骤', () => {
    const summary = toSummary(json, result, 'json')
    const done = state({ step: 'done', summary })
    expect(statusHtml(done)).toContain('句单已导入（手动 JSON）')
    expect(statusHtml(done)).toContain('手动 JSON')
    expect(stepsHtml('done', 'json')).toContain('data-step="2"')
    expect(stepsHtml('done', 'json')).not.toMatch(/class="step done" data-step="2"/)
  })

  it('导入警告在 done 态摘要 warning 区可见', () => {
    const summary = toSummary(json, { ...result, warnings: ['同名文件内容不同：已新建课程，原课程保留'] }, 'auto')
    const html = statusHtml(state({ step: 'done', summary }))
    expect(html).toContain('guide guide-warn" role="status"')
    expect(html).toContain('同名文件内容不同：已新建课程，原课程保留')
  })
})

describe('import view · 桌面态 CLI 文案', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('CLI 未就绪时不引导终端命令，而是说明自动重连', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const html = statusHtml(state({ cliProbed: true, cli: null, step: 'idle' }))
    expect(html).toContain('听写服务未就绪')
    expect(html).toContain('自动重连')
    expect(html).toContain('重新打开 DictBee')
    expect(html).not.toContain('serve.sh')
  })

  it('桌面 cli-off 进度标题也使用听写服务文案', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const html = statusHtml(state({ cliProbed: true, cli: null, step: 'ready' }))
    expect(html).toContain('<span data-status>听写服务未就绪</span>')
  })
})

describe('import view · 空态工作台瘦身（IMP-006）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('idle 态 statusHtml 为空串', () => {
    expect(statusHtml(state())).toBe('')
  })

  it('idle 态有反馈时显示反馈，卡片不再匹配 :empty', () => {
    const noticeState = state({ notice: '先选择素材文件' })
    expect(statusHtml(noticeState)).toContain('data-notice')
    expect(statusHtml(noticeState)).toContain('先选择素材文件')
    const errorState = state({ error: '这不是合法的 JSON 文件' })
    expect(statusHtml(errorState)).toContain('data-error')
    expect(importShellHtml(noticeState)).not.toMatch(/<section class="sheet import-sheet"[^>]*><\/section>/)
  })

  it('无文件的 cli-off 同时提供选择素材与重试连接', () => {
    const html = statusHtml(state({ cliProbed: true, cli: null, step: 'idle' }))
    expect([...html.matchAll(/data-act="pick"/g)]).toHaveLength(1)
    expect([...html.matchAll(/data-act="reconnect"/g)]).toHaveLength(1)
    expect(html).toContain('选择素材')
    expect(html).toContain('重试连接')
  })

  it('空态卡片没有空白文本节点，便于 :empty 隐藏首屏卡片', () => {
    const html = importShellHtml(state())
    expect(html).toMatch(/<section class="sheet import-sheet"[^>]*><\/section>/)
  })

  it('空态保留投递区，并用页脚承载手动导入与隐私说明', () => {
    const html = importShellHtml(state())
    expect(html).toContain('data-ref="drop-foot"')
    expect(html).toContain('data-act="json"')
    expect(html).toContain('原始音频与生成文本不会上传。')
    expect(html).not.toContain('新建课程 · 先选素材')
    expect([...html.matchAll(/data-act="pick"/g)]).toHaveLength(1)
  })

  it('空态页脚为机器可读探针提供服务状态标记', () => {
    expect(idleFootHtml(state({ cliProbed: false, cli: null }))).toContain('data-service="probing"')
    expect(idleFootHtml(state())).toContain('data-service="on"')
    // cli-off 会用卡片承载 off/reconnect，空态页脚按既有口径移除。
    expect(idleFootHtml(state({ cliProbed: true, cli: null }))).toBe('')
  })

  it('桌面空态页脚与 chip 不含 CLI，并说明听写服务已就绪', () => {
    vi.stubGlobal('location', { search: '?cliPort=8766&desktop=1' })
    const html = importShellHtml(state())
    expect(html).toContain('听写服务已就绪 · small')
    expect(statusHtml(state({ step: 'ready' }))).toContain('chip chip-good')
    expect(html).not.toContain('CLI')
    expect(idleFootHtml(state())).toContain('听写服务已就绪 · small')
  })

  it('网页空态页脚说明 CLI 已连接', () => {
    const html = importShellHtml(state())
    expect(html).toContain('CLI 已连接 · small')
    expect(idleFootHtml(state())).toContain('CLI 已连接 · small')
  })

  it('cli-off 态保留工作台与两条可见路径', () => {
    const html = statusHtml(state({
      cliProbed: true,
      cli: null,
      step: 'ready',
      file: new File([new Blob([new Uint8Array([1])])], 'lesson.mp4'),
    }))
    expect(html).toContain('class="work"')
    expect(html).toContain('data-act="json"')
    expect(html).toContain('data-act="reconnect"')
    expect(html).toContain('手动导入句单 JSON')
  })

  it('已选文件时不渲染空态页脚', () => {
    const file = new File([new Blob([new Uint8Array([1])])], 'lesson.mp4')
    expect(importShellHtml(state({ file }))).not.toContain('data-ref="drop-foot"')
    expect(idleFootHtml(state({ file }))).toBe('')
  })
})
