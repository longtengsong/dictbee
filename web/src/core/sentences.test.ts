import { describe, expect, it } from 'vitest'
import { validateSentenceJson } from './sentences'
import type { Sentence, SentenceJson } from './sentences'

const sentence = (index = 0): Sentence => ({
  index,
  startMs: 1_000,
  endMs: 4_000,
  text: 'First sentence.',
  source: 'asr',
})

function makeJson(list: Sentence[] = [sentence()]): SentenceJson {
  return {
    format: 'dictbee.sentences',
    version: 2,
    generator: {
      tool: 'dictbee-cli',
      toolVersion: '0.1.0',
      engine: 'faster-whisper',
      model: 'small',
      language: 'en',
      device: 'cpu',
      computeType: 'int8',
    },
    media: { fileName: 'unit4.mp4', durationMs: 30_000, sizeBytes: 2048, fileHash: 'sha256:abc' },
    options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
    sentences: list,
  }
}

function expectErrors(input: unknown, expected: string[]): void {
  const result = validateSentenceJson(input)
  expect(result.ok).toBe(false)
  if (result.ok) return
  for (const text of expected) expect(result.errors).toContain(text)
}

describe('validateSentenceJson v2 契约', () => {
  it('合法句单通过并返回同一份 v2 数据', () => {
    const json = makeJson()
    const result = validateSentenceJson(json)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data).toBe(json)
  })

  it('根节点和 format/version 有错时拒绝', () => {
    expectErrors('not-a-dict', ['这不是 DictBee 句单：根节点应为 JSON 对象'])
    const wrongFormat = { ...makeJson(), format: 'not-dictbee' }
    const wrongVersion = { ...makeJson(), version: 1 }
    expectErrors(wrongFormat, ['这不是 DictBee 句单：format 应为 "dictbee.sentences"（收到 "not-dictbee"）'])
    expectErrors(wrongVersion, [
      '不识别的句单版本：version = 1。当前仅支持 version 2，请更新应用或用配套版本的 CLI 重新生成',
    ])
  })

  it('generator 七个字段都要求字符串', () => {
    const input = { ...makeJson(), generator: {} }
    expectErrors(input, [
      'generator：tool 缺失或不是字符串',
      'generator：toolVersion 缺失或不是字符串',
      'generator：engine 缺失或不是字符串',
      'generator：model 缺失或不是字符串',
      'generator：language 缺失或不是字符串',
      'generator：device 缺失或不是字符串',
      'generator：computeType 缺失或不是字符串',
    ])
  })

  it('media 字段类型与可选 fileHash 校验', () => {
    const missing = { ...makeJson(), media: {} }
    expectErrors(missing, [
      'media：fileName 缺失或不是字符串',
      'media.durationMs（媒体总时长，毫秒）：durationMs 缺失或不是 ≥0 的整数（收到 undefined）',
      'media：sizeBytes 缺失或不是 ≥0 的整数（收到 undefined）',
    ])
    const badHash = {
      ...makeJson(),
      media: { ...makeJson().media, fileHash: 123 },
    }
    expectErrors(badHash, ['media：fileHash 应为字符串（如 "sha256:..."）'])
  })

  it('options 六个字段都必填且有下限', () => {
    const input = {
      ...makeJson(),
      options: {
        pauseSplitMs: 0,
        padStartMs: -1,
        maxWords: 0,
        maxSec: 0,
        minWords: 0,
        dropLowConf: 'yes',
      },
    }
    expectErrors(input, [
      'options.pauseSplitMs：pauseSplitMs 缺失或不是 ≥1 的整数（收到 0）',
      'options.padStartMs：padStartMs 缺失或不是 ≥0 的整数（收到 -1）',
      'options.maxWords：maxWords 缺失或不是 ≥1 的整数（收到 0）',
      'options.maxSec：maxSec 缺失或不是 ≥1 的整数（收到 0）',
      'options.minWords：minWords 缺失或不是 ≥1 的整数（收到 0）',
      'options：dropLowConf 缺失或不是布尔值',
    ])
  })

  it('sentences 必须是非空数组', () => {
    const missing = { ...makeJson(), sentences: undefined }
    const empty = { ...makeJson(), sentences: [] }
    expectErrors(missing, ['sentences 缺失或不是数组'])
    expectErrors(empty, ['句单里没有任何句子：至少要有 1 句'])
  })

  it('每个 sentence 必须是对象且 index 从 0 连续', () => {
    const notDict = makeJson(['not-a-sentence'] as unknown as Sentence[])
    const discontinuous = makeJson([sentence(0), { ...sentence(), index: 2 }])
    const duplicate = makeJson([sentence(0), sentence(0)])
    expectErrors(notDict, ['第 1 句（sentences[0]）：应为对象'])
    expectErrors(discontinuous, ['第 2 句（sentences[1]）：index 应为 1（从 0 连续递增，收到 2）'])
    expectErrors(duplicate, ['第 2 句（sentences[1]）：index 应为 1（从 0 连续递增，收到 0）'])
  })

  it('sentence 基础字段与 confidence/source 类型校验', () => {
    const missing = { ...makeJson([{}] as unknown as Sentence[]) }
    expectErrors(missing, [
      '第 1 句（sentences[0]）：startMs 缺失或不是 ≥0 的整数（收到 undefined）',
      '第 1 句（sentences[0]）：endMs 缺失或不是 ≥0 的整数（收到 undefined）',
      '第 1 句（sentences[0]）：text 缺失或不是字符串',
      '第 1 句（sentences[0]）：source 应为 "asr" 或 "user"（收到 undefined）',
    ])
    const badConfidence = makeJson([{ ...sentence(), confidence: Number.NaN }])
    const badSource = makeJson([{ ...sentence(), source: 'manual' as unknown as Sentence['source'] }])
    expectErrors(badConfidence, ['第 1 句（sentences[0]）：confidence 应为数字（句内词概率均值）'])
    expectErrors(badSource, ['第 1 句（sentences[0]）：source 应为 "asr" 或 "user"（收到 "manual"）'])
  })

  it('拒绝负时间、倒序 / 零长时间', () => {
    const negative = makeJson([{ ...sentence(), startMs: -1 }])
    const reversed = makeJson([{ ...sentence(), startMs: 4_000, endMs: 4_000 }])
    expectErrors(negative, ['第 1 句（sentences[0]）：startMs 不能为负数'])
    expectErrors(reversed, ['第 1 句（sentences[0]）：startMs(4000) ≥ endMs(4000)，时间戳倒序或零长'])
  })

  it('endMs 允许 2 秒容差，超出媒体时长则拒绝', () => {
    const atTolerance = makeJson([{ ...sentence(), startMs: 31_000, endMs: 32_000 }])
    const beyondTolerance = makeJson([{ ...sentence(), startMs: 31_000, endMs: 32_001 }])
    expect(validateSentenceJson(atTolerance).ok).toBe(true)
    expectErrors(beyondTolerance, ['第 1 句（sentences[0]）：endMs(32001) 超出媒体总长 30000ms + 2000ms 容差'])
  })
})
