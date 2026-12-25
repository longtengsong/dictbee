import { describe, expect, it } from 'vitest'
import { statusHtml, stepsHtml, toSummary } from './import.view'
import type { SentenceJson } from '../core/sentences'

const json: SentenceJson = {
  format: 'dictbee.sentences',
  version: 2,
  generator: {
    tool: 'dictbee-cli', toolVersion: '1', engine: 'x', model: 'small',
    language: 'en', device: 'cpu', computeType: 'int8',
  },
  media: { fileName: 'lesson.mp4', durationMs: 10_000, sizeBytes: 1024 },
  options: {
    pauseSplitMs: 900, padStartMs: 150, maxWords: 30,
    maxSec: 20, minWords: 3, dropLowConf: true,
  },
  sentences: [{ index: 0, startMs: 0, endMs: 1_000, text: 'one two', source: 'asr' }],
}

const result = { setId: 'set-1', created: true, warnings: [] }

describe('import 完成态事实口径（IMP-014）', () => {
  it('auto 来源保持自动解析标题，并勾选「自动解析」步骤', () => {
    const summary = toSummary(json, result, 'auto')
    const state = { step: 'done', summary } as never
    expect(statusHtml(state)).toContain('自动解析完成')
    expect(stepsHtml('done', 'auto')).toMatch(/class="step done" data-step="2"/)
  })

  it('json 来源标明手动 JSON，且不打勾「自动解析」步骤', () => {
    const summary = toSummary(json, result, 'json')
    const state = { step: 'done', summary } as never
    expect(statusHtml(state)).toContain('句单已导入（手动 JSON）')
    expect(statusHtml(state)).toContain('手动 JSON')
    expect(stepsHtml('done', 'json')).toContain('data-step="2"')
    expect(stepsHtml('done', 'json')).not.toMatch(/class="step done" data-step="2"/)
  })
})
