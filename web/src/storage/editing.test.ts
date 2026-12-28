import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { buildSlots, judgeSentence } from '../core/judge'
import { resolveRules } from '../core/normalize'
import { buildReviewModel } from '../screens/review-model'
import type { Sentence, SentenceJson } from '../core/sentences'
import { closeDb } from './db'
import { exportReviewJson } from './editing'
import { getCourse, importCourse, saveAttempt, saveMediaDraft } from './repo'
import type { AttemptRow, SegmentRow } from './db'

beforeEach(async () => {
  await closeDb()
  globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
})

const TEXT = 'Alpha, beta?'
const STRICT_RULES = resolveRules(undefined, true)
const DEFAULT_RULES = resolveRules()

function makeJson(text: string): SentenceJson {
  const sentence: Sentence = { index: 0, startMs: 1_000, endMs: 4_000, text, source: 'asr' }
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
    media: { fileName: 'unit4.mp4', durationMs: 30_000, sizeBytes: 2048 },
    options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
    sentences: [sentence],
  }
}

async function importOne(text = TEXT): Promise<{ setId: string; segment: SegmentRow }> {
  const mediaId = await saveMediaDraft(
    new File([new Uint8Array([1])], 'unit4.mp4', { type: 'video/mp4' }),
    { durationMs: 30_000 },
  )
  await importCourse(mediaId, makeJson(text))
  const course = await getCourse(mediaId)
  const segment = course?.segments[0]
  if (!course?.set || !segment) throw new Error('fixture missing imported segment')
  return { setId: course.set.id, segment }
}

async function saveStrictAttempt(segmentId: string): Promise<AttemptRow> {
  const slots = buildSlots(TEXT, STRICT_RULES)
  const judged = judgeSentence(slots, ['wrong', 'bad', 'beta?', 'Alpha,'], STRICT_RULES)
  return saveAttempt({
    segmentId,
    outcome: 'failed',
    wordAttempts: judged.wordAttempts,
    extraCount: judged.extraCount,
    elapsedMs: 1_000,
    at: 1_000,
  })
}

function reviewWords(review: Awaited<ReturnType<typeof exportReviewJson>>) {
  return review.wrongWords.map((word) => ({
    word: word.word,
    forms: word.wrongForms,
    missed: word.missed,
    count: word.count,
    segmentNo: word.segmentNo,
  }))
}

function modelWords(model: ReturnType<typeof buildReviewModel>) {
  return model.words.map((word) => ({
    word: word.word,
    forms: word.forms,
    missed: word.missed,
    count: word.count,
    segmentNo: word.segIndex + 1,
  }))
}

describe('exportReviewJson 归一化口径', () => {
  it('传入规则时错词槽位与复盘模型一致', async () => {
    const { setId, segment } = await importOne()
    const attempt = await saveStrictAttempt(segment.id)
    const model = buildReviewModel({
      setId,
      title: 'rules',
      segments: [segment],
      attempts: [attempt],
      rules: STRICT_RULES,
    })
    const review = await exportReviewJson(setId, new Date('2026-12-27T00:00:00Z'), STRICT_RULES)

    expect(buildSlots(TEXT, STRICT_RULES).map((slot) => slot.answer)).toEqual(['Alpha,', 'beta?'])
    expect(reviewWords(review)).toEqual(modelWords(model))
    expect(reviewWords(review).map((word) => word.word)).toEqual(['Alpha', 'beta'])
  })

  it('显式传默认规则时保持默认归一化行为', async () => {
    const { setId, segment } = await importOne()
    const attempt = await saveStrictAttempt(segment.id)
    const model = buildReviewModel({
      setId,
      title: 'default',
      segments: [segment],
      attempts: [attempt],
      rules: DEFAULT_RULES,
    })
    const review = await exportReviewJson(setId, new Date('2026-12-27T00:00:00Z'), DEFAULT_RULES)

    expect(buildSlots(TEXT, DEFAULT_RULES).map((slot) => slot.answer)).toEqual(['alpha', 'beta'])
    expect(reviewWords(review)).toEqual(modelWords(model))
    expect(reviewWords(review).map((word) => word.word)).toEqual(['Alpha', 'beta'])
  })

  it('未传规则时只警告一次并保持默认口径', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { setId, segment } = await importOne()
    await saveStrictAttempt(segment.id)

    const first = await exportReviewJson(setId, new Date('2026-12-27T00:00:00Z'))
    const second = await exportReviewJson(setId, new Date('2026-12-27T00:00:00Z'))

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('[dictbee] exportReviewJson 未传归一化规则，按默认口径导出')
    expect(reviewWords(first)).toEqual(reviewWords(second))
    warn.mockRestore()
  })
})
