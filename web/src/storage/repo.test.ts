import { beforeEach, describe, expect, it } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import type { Outcome, WordAttempt } from '../core/types'
import type { Sentence, SentenceJson } from '../core/sentences'
import { closeDb, getDb, STORE } from './db'
import type { AttemptRow, MediaRow, SegmentRow } from './db'
import {
  DEFAULT_SETTINGS,
  RepoError,
  confirmSet,
  deleteMedia,
  exportSetJson,
  getCourse,
  getSetting,
  getSettings,
  importCourse,
  listMedia,
  mergeSegments,
  nextSegment,
  resetSegments,
  reimportSet,
  saveAttempt,
  saveMediaDraft,
  setMediaMaskRect,
  setSetting,
  setSettings,
  splitSegment,
  updateSegment,
  updateSegmentBoundary,
  updateSegmentText,
} from './repo'

beforeEach(async () => {
  await closeDb()
  globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
})

const MEDIA_MS = 30_000
const sentences: Sentence[] = [
  { index: 0, startMs: 1_000, endMs: 4_000, text: 'This is the first one.', source: 'asr' },
  { index: 1, startMs: 5_000, endMs: 9_000, text: 'Second sentence here.', source: 'asr' },
  { index: 2, startMs: 10_000, endMs: 14_000, text: 'Third and final.', source: 'asr' },
]

function makeJson(list: Sentence[] = sentences): SentenceJson {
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
    media: { fileName: 'unit4.mp4', durationMs: MEDIA_MS, sizeBytes: 2048 },
    options: { pauseSplitMs: 900, padStartMs: 100, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: true },
    sentences: list,
  }
}

async function importThree(): Promise<{ mediaId: string; setId: string }> {
  const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'unit4.mp4', { type: 'video/mp4' }), {
    durationMs: MEDIA_MS,
  })
  const result = await importCourse(mediaId, makeJson())
  return { mediaId, setId: result.setId }
}

async function rows<T>(store: typeof STORE[keyof typeof STORE]): Promise<T[]> {
  const db = await getDb()
  return new Promise<T[]>((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll()
    req.onsuccess = () => resolve(req.result as T[])
    req.onerror = () => reject(req.error)
  })
}

async function segByIndex(mediaId: string, index: number): Promise<SegmentRow> {
  const course = await getCourse(mediaId)
  const row = course?.segments.find((seg) => seg.index === index)
  if (!row) throw new Error(`fixture missing segment ${index}`)
  return row
}

const wa = (index: number, input: string, final: WordAttempt['final']): WordAttempt => ({
  slotIndex: index,
  input,
  final,
})

describe('课程导入 / 读回', () => {
  it('importCourse → getCourse v2 roundtrip；segments.outcome=null', async () => {
    const { mediaId } = await importThree()
    const course = await getCourse(mediaId)
    expect(course?.media.fileName).toBe('unit4.mp4')
    expect(course?.set?.sentenceCount).toBe(3)
    expect(course?.segments.map((s) => s.text)).toEqual(sentences.map((s) => s.text))
    expect(course?.segments.every((s) => s.outcome === null)).toBe(true)
    const json = await exportSetJson(course!.set!.id)
    expect(json.sentences.map((s) => [s.index, s.text, s.source])).toEqual(
      sentences.map((s) => [s.index, s.text, 'asr']),
    )
  })

  it('非法句单整体拒绝；listMedia 最近导入在前', async () => {
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'b.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    await expect(importCourse(mediaId, { ...makeJson(), sentences: [] })).rejects.toBeInstanceOf(RepoError)
    await importCourse(mediaId, makeJson())
    const second = await saveMediaDraft(new File([new Uint8Array([2])], 'a.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    await importCourse(second, makeJson())
    expect((await listMedia()).map((m: MediaRow) => m.fileName)).toEqual(['a.mp4', 'b.mp4'])
  })
})

describe('saveAttempt / nextSegment / 进度', () => {
  it('三档 outcome 落库并更新 segment；nextSegment 取首个 null', async () => {
    const { mediaId } = await importThree()
    const seg0 = await segByIndex(mediaId, 0)
    const outcomes: Outcome[] = ['first-pass', 'rewritten-pass', 'failed']
    for (let i = 0; i < 3; i++) {
      const row = await saveAttempt({
        segmentId: seg0.id,
        outcome: outcomes[i],
        wordAttempts: [wa(0, 'one', 'correct')],
        extraCount: i,
        elapsedMs: 100 + i,
        at: 1_000 + i,
      })
      expect(row).toMatchObject({ id: `${seg0.id}#${i + 1}`, seq: i + 1, outcome: outcomes[i] })
      expect((await segByIndex(mediaId, 0)).outcome).toBe(outcomes[i])
    }
    await expect(nextSegment(seg0.setId)).resolves.toMatchObject({ index: 1 })
    const seg1 = await segByIndex(mediaId, 1)
    const seg2 = await segByIndex(mediaId, 2)
    await saveAttempt({ segmentId: seg1.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await saveAttempt({ segmentId: seg2.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await expect(nextSegment(seg0.setId)).resolves.toBeNull()
    const attempts = (await rows<AttemptRow>(STORE.attempts)).filter((row) => row.segmentId === seg0.id)
    expect(attempts).toHaveLength(3)
  })

  it('saveAttempt 找不到句子 → RepoError', async () => {
    await expect(
      saveAttempt({ segmentId: 'ghost', outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 }),
    ).rejects.toBeInstanceOf(RepoError)
  })

  it('updateSegment 仅补 lastActiveAt/confidence，不提供 status', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await expect(updateSegment(seg.id, { lastActiveAt: 42, confidence: 0.9 })).resolves.toMatchObject({
      lastActiveAt: 42,
      confidence: 0.9,
    })
    await expect(updateSegment('ghost', {})).rejects.toBeInstanceOf(RepoError)
  })
})

describe('错句重练 / 文本与拆并句重置', () => {
  it('resetSegments：outcome=null 且该句 attempts 清空（Q5）', async () => {
    const { mediaId } = await importThree()
    const seg0 = await segByIndex(mediaId, 0)
    const seg1 = await segByIndex(mediaId, 1)
    await saveAttempt({ segmentId: seg0.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await saveAttempt({ segmentId: seg1.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await resetSegments([seg0.id])
    expect((await segByIndex(mediaId, 0)).outcome).toBeNull()
    expect((await segByIndex(mediaId, 1)).outcome).toBe('failed')
    const attempts = (await rows<AttemptRow>(STORE.attempts)).filter((row) => row.segmentId === seg0.id)
    expect(attempts).toEqual([])
    await expect(resetSegments([seg0.id, 'ghost'])).rejects.toBeInstanceOf(RepoError)
    await expect(resetSegments([])).resolves.toEqual([])
  })

  it('updateSegmentText：归一化 token 变化 → 重置；只有大小写/标点变化不重置', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await updateSegmentText(seg.id, 'This is the First one.')
    expect((await segByIndex(mediaId, 0)).outcome).toBe('failed')
    const reset = await updateSegmentText(seg.id, 'This is a different sentence.')
    expect(reset.textSource).toBe('user')
    expect(reset.outcome).toBeNull()
    expect((await rows<AttemptRow>(STORE.attempts)).filter((row) => row.segmentId === seg.id)).toEqual([])
    await expect(updateSegmentText(seg.id, '   ')).rejects.toBeInstanceOf(RepoError)
  })

  it('splitSegment 两半 outcome=null；mergeSegments 合并并重置', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    const [a, b] = await splitSegment(seg.id, 2, 2_500)
    expect([a.text, b.text]).toEqual(['This is', 'the first one.'])
    expect([a.outcome, b.outcome]).toEqual([null, null])
    const course = await getCourse(mediaId)
    expect(course?.set?.sentenceCount).toBe(4)
    expect(course?.segments.map((row) => row.index)).toEqual([0, 1, 2, 3])
    const merged = await mergeSegments(a.id, b.id)
    expect(merged.text).toBe('This is the first one.')
    expect(merged.outcome).toBeNull()
    expect((await getCourse(mediaId))!.segments).toHaveLength(3)
    expect((await rows<AttemptRow>(STORE.attempts)).every((row) => row.segmentId !== b.id)).toBe(true)
    expect(setId).toBe(a.setId)
  })
})

describe('课程级操作', () => {
  it('confirmSet 置 confirmed；deleteMedia 级联删除 media/set/segments/attempts', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await expect(confirmSet(setId)).resolves.toMatchObject({ confirmed: true })
    await expect(deleteMedia(mediaId)).resolves.toBeUndefined()
    await expect(getCourse(mediaId)).resolves.toBeNull()
    await expect((await rows<SegmentRow>(STORE.segments)).filter((row) => row.setId === setId)).toEqual([])
    await expect((await rows<AttemptRow>(STORE.attempts)).filter((row) => row.segmentId === seg.id)).toEqual([])
    await expect(deleteMedia('ghost')).rejects.toBeInstanceOf(RepoError)
  })

  it('setMediaMaskRect 保存归一化矩形、null 清除、非法拒绝', async () => {
    const { mediaId } = await importThree()
    await setMediaMaskRect(mediaId, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    expect((await getCourse(mediaId))?.media.maskRect).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    await setMediaMaskRect(mediaId, null)
    expect((await getCourse(mediaId))?.media.maskRect).toBeUndefined()
    await expect(setMediaMaskRect(mediaId, { x: 0, y: 0, w: 0, h: 0.2 })).rejects.toBeInstanceOf(RepoError)
  })
})

describe('边界编辑与素材草稿', () => {
  it('updateSegmentBoundary 合法写 boundaryAdjusted；非法值不落库', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 1)
    const next = await updateSegmentBoundary(seg.id, { endMs: 8_000 })
    expect(next).toMatchObject({ startMs: 5_000, endMs: 8_000, boundaryAdjusted: true })
    await expect(updateSegmentBoundary(seg.id, { startMs: 8_000 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary(seg.id, { startMs: -1 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary(seg.id, { endMs: MEDIA_MS + 1 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary('ghost', {})).rejects.toBeInstanceOf(RepoError)
  })

  it('saveMediaDraft 以 fileName + duration 去重，listMedia 返回现有素材', async () => {
    const file = () => new File([new Uint8Array([1])], 'same.mp4', { type: 'video/mp4' })
    const first = await saveMediaDraft(file(), { durationMs: 30_000 })
    const second = await saveMediaDraft(file(), { durationMs: 31_000 })
    expect(second).toBe(first)
    expect(await listMedia()).toHaveLength(1)
  })

  it('getCourse 不存在返回 null；nextSegment 跳过已判分句', async () => {
    const { mediaId, setId } = await importThree()
    await expect(getCourse('ghost')).resolves.toBeNull()
    const seg0 = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg0.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await expect(nextSegment(setId)).resolves.toMatchObject({ index: 1 })
  })

  it('saveAttempt seq 按现有 attempt 最大值递增；segment.lastActiveAt 更新', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1, at: 10 })
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1, at: 20 })
    expect((await segByIndex(mediaId, 0)).lastActiveAt).toBe(20)
    const attempts = (await rows<AttemptRow>(STORE.attempts)).filter((row) => row.segmentId === seg.id)
    expect(attempts.map((row) => row.seq)).toEqual([1, 2])
  })

  it('exportSetJson 的 source 按人工修正改为 user', async () => {
    const { mediaId } = await importThree()
    const course = await getCourse(mediaId)
    const seg = await segByIndex(mediaId, 0)
    await updateSegmentText(seg.id, 'This is the first one.')
    const json = await exportSetJson(course!.set!.id)
    expect(json.sentences[0].source).toBe('user')
    expect(json.sentences.slice(1).every((sentence) => sentence.source === 'asr')).toBe(true)
  })

  it('mergeSegments 只允许相邻句；splitSegment 词界/时间非法拒绝', async () => {
    const { mediaId } = await importThree()
    const seg0 = await segByIndex(mediaId, 0)
    const seg2 = await segByIndex(mediaId, 2)
    await expect(mergeSegments(seg0.id, seg2.id)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 0, 2_500)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 2, seg0.startMs)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 2, 99_999)).rejects.toBeInstanceOf(RepoError)
  })

  it('reimportSet 保留人工修正句并重置句单确认态', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await updateSegmentText(seg.id, 'Manually fixed first.')
    const newJson = makeJson([
      { ...sentences[0], text: 'Generated first sentence.' },
      { ...sentences[1], text: 'Generated second sentence.' },
      { ...sentences[2], text: 'Generated third sentence.' },
    ])
    const result = await reimportSet(mediaId, newJson)
    expect(result).toMatchObject({ mediaId, setId, created: false, kept: 1, updated: 2, added: 0, removed: 0 })
    const course = await getCourse(mediaId)
    expect(course?.segments[0].text).toBe('Manually fixed first.')
    expect(course?.segments[0].textSource).toBe('user')
    expect(course?.segments[1].text).toBe('Generated second sentence.')
    expect(course?.set?.confirmed).toBe(false)
  })

  it('importCourse 找不到 media / 非法 JSON 拒绝', async () => {
    await expect(importCourse('ghost', makeJson())).rejects.toBeInstanceOf(RepoError)
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'bad-json.mp4', { type: 'video/mp4' }), { durationMs: MEDIA_MS })
    await expect(importCourse(mediaId, { ...makeJson(), format: 'not-dictbee' as never })).rejects.toBeInstanceOf(RepoError)
  })

  it('saveAttempt 克隆 wordAttempts，不共享外部数组', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const words = [wa(0, 'one', 'correct')]
    const saved = await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: words, extraCount: 0, elapsedMs: 1 })
    words[0].input = 'changed'
    expect(saved.wordAttempts[0].input).toBe('one')
    const stored = (await rows<AttemptRow>(STORE.attempts)).find((row) => row.id === saved.id)
    expect(stored?.wordAttempts[0].input).toBe('one')
  })

  it('confirmSet 更新 lastActiveAt；deleteMedia 后相关 course 全空', async () => {
    const { mediaId, setId } = await importThree()
    const before = Date.now()
    const set = await confirmSet(setId)
    expect(set.confirmed).toBe(true)
    expect(set.lastActiveAt).toBeGreaterThanOrEqual(before)
    await deleteMedia(mediaId)
    expect(await getCourse(mediaId)).toBeNull()
    expect(await listMedia()).toEqual([])
  })

  it('settings getSettings 深拷贝 normRules，调用方修改不影响默认', async () => {
    const settings = await getSettings()
    settings.normRules.n6 = false
    expect(DEFAULT_SETTINGS.normRules.n6).toBe(true)
    expect(await getSettings()).toMatchObject({ normRules: { n6: true } })
  })
})

describe('settings KV', () => {
  it('默认六键齐全；getSetting/setSetting/setSettings 读写', async () => {
    await expect(getSettings()).resolves.toEqual(DEFAULT_SETTINGS)
    await setSetting('autoJudge', false)
    await setSetting('normRules', { ...DEFAULT_SETTINGS.normRules, n6: false })
    await setSettings({ loopTimes: 0, loopGapMs: 300, rate: 0.75, strictNorm: true })
    await expect(getSetting('autoJudge')).resolves.toBe(false)
    await expect(getSettings()).resolves.toMatchObject({
      normRules: { n2: true, n6: false, n7: true, n8: true },
      loopTimes: 0,
      loopGapMs: 300,
      rate: 0.75,
      autoJudge: false,
      strictNorm: true,
    })
  })
})
