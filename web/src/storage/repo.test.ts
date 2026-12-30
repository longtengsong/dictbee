import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import type { WordAttempt } from '../core/types'
import type { Sentence, SentenceJson } from '../core/sentences'
import { closeDb, getDb, putRow, withTransaction, STORE } from './db'
import type { AttemptRow, MediaRow, SegmentRow } from './db'
import { computeFileHash } from './fingerprint'
import { pairingWarnings } from './common'
import {
  DEFAULT_SETTINGS,
  confirmSet,
  RepoError,
  clearCursor,
  deleteSegment,
  deleteMedia,
  exportReviewJson,
  exportSetJson,
  getCourse,
  getSetting,
  getSettings,
  importCourse,
  listMedia,
  mergeSegments,
  reimportSet,
  saveAttempt,
  saveMediaDraft,
  setCursor,
  setSetting,
  setSettings,
  setMediaMaskRect,
  splitSegment,
  updateSegment,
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

function makeMediaJson(media: Partial<SentenceJson['media']>): SentenceJson {
  return { ...makeJson(), media: { ...makeJson().media, ...media } }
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

async function attemptsOf(segmentId: string): Promise<AttemptRow[]> {
  return (await rows<AttemptRow>(STORE.attempts))
    .filter((row) => row.segmentId === segmentId)
    .sort((a, b) => a.seq - b.seq)
}

async function segByIndex(mediaId: string, index: number): Promise<SegmentRow> {
  const course = await getCourse(mediaId)
  const row = course?.segments.find((segment) => segment.index === index)
  if (!row) throw new Error(`fixture missing segment ${index}`)
  return row
}

async function saveFailed(segmentId: string): Promise<void> {
  await saveAttempt({ segmentId, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
}

const wa = (index: number, input: string, final: WordAttempt['final']): WordAttempt => ({
  slotIndex: index,
  input,
  final,
})

describe('课程导入 / 读回', () => {
  it('importCourse → getCourse roundtrip；segments.outcome=null', async () => {
    const { mediaId } = await importThree()
    const course = await getCourse(mediaId)
    expect(course?.media.fileName).toBe('unit4.mp4')
    expect(course?.set?.sentenceCount).toBe(3)
    expect(course?.segments.map((segment) => segment.text)).toEqual(sentences.map((s) => s.text))
    expect(course?.segments.every((segment) => segment.outcome === null)).toBe(true)
    const json = await exportSetJson(course!.set!.id)
    expect(json.sentences.map((s) => [s.index, s.text, s.source])).toEqual(
      sentences.map((s) => [s.index, s.text, 'asr']),
    )
    await expect(getCourse('ghost')).resolves.toBeNull()
  })

  it('saveMediaDraft 用探测 kind 优先，否则按 MIME 推导', async () => {
    await saveMediaDraft(new File([new Uint8Array([1])], 'detected.mp4', { type: 'video/mp4' }), {
      kind: 'audio',
      durationMs: MEDIA_MS,
    })
    await saveMediaDraft(new File([new Uint8Array([2])], 'audio-from-mime.mp4', { type: 'audio/mpeg' }), {
      durationMs: MEDIA_MS,
    })
    const mediaRows = await listMedia()
    expect(mediaRows.find((row) => row.fileName === 'detected.mp4')?.kind).toBe('audio')
    expect(mediaRows.find((row) => row.fileName === 'audio-from-mime.mp4')?.kind).toBe('audio')
  })

  it('saveMediaDraft 按内容指纹去重：同名同内容回旧课，同名不同内容建新课', async () => {
    const firstId = await saveMediaDraft(new File([new Uint8Array([1])], 'same-name.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    const imported = await importCourse(firstId, makeJson())
    expect(imported.created).toBe(true)

    const sameContentId = await saveMediaDraft(new File([new Uint8Array([1])], 'same-name.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    expect(sameContentId).toBe(firstId)

    const changedId = await saveMediaDraft(new File([new Uint8Array([2])], 'same-name.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    expect(changedId).not.toBe(firstId)
    const reimport = await importCourse(changedId, makeJson())
    expect(reimport.created).toBe(true)
    expect(reimport.warnings).toContain('同名文件内容不同：已新建课程，原课程保留')
    expect((await listMedia()).filter((row) => row.fileName === 'same-name.mp4')).toHaveLength(2)
    const hashes = (await listMedia()).filter((row) => row.fileName === 'same-name.mp4').map((row) => row.fileHash)
    expect(hashes[0]).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(hashes[0]).not.toBe(hashes[1])
  })

  it('超过 4 MiB 的媒体走抽样指纹，同名内容去重、不同内容新建', async () => {
    const overLimitBytes = 4 * 1024 * 1024 + 1
    const makeBigFile = (tail: number): File => {
      const bytes = new Uint8Array(overLimitBytes)
      bytes[0] = 1
      bytes[overLimitBytes - 1] = tail
      return new File([bytes], `big-${tail}.mp4`, { type: 'video/mp4' })
    }
    const firstId = await saveMediaDraft(makeBigFile(7), { durationMs: MEDIA_MS })
    const sameContentId = await saveMediaDraft(makeBigFile(7), { durationMs: MEDIA_MS })
    const changedId = await saveMediaDraft(makeBigFile(8), { durationMs: MEDIA_MS })
    expect(sameContentId).toBe(firstId)
    expect(changedId).not.toBe(firstId)
    expect((await listMedia()).find((row) => row.id === firstId)?.fileHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('非安全来源无 subtle：不写 hash，恢复后同名同内容回旧 id 并补写 hash', async () => {
    const originalCrypto = globalThis.crypto
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = new File([new Uint8Array([3])], 'insecure.mp4', { type: 'video/mp4' })
    let mediaId = ''
    try {
      vi.stubGlobal('crypto', { randomUUID: () => originalCrypto.randomUUID(), subtle: undefined })
      mediaId = await saveMediaDraft(file, { durationMs: MEDIA_MS })
      const row = (await listMedia()).find((candidate) => candidate.id === mediaId)
      expect(row?.fileHash).toBeUndefined()
      const sameId = await saveMediaDraft(file, { durationMs: MEDIA_MS })
      expect(sameId).toBe(mediaId)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith('[dictbee] 非安全来源无法计算内容指纹，按文件名 + 时长去重')
    } finally {
      vi.unstubAllGlobals()
      warn.mockRestore()
    }
    const patchedId = await saveMediaDraft(file, { durationMs: MEDIA_MS })
    expect(patchedId).toBe(mediaId)
    expect((await listMedia()).find((candidate) => candidate.id === mediaId)?.fileHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('旧 media 无 fileHash：同名同内容回旧 id 并补写 hash', async () => {
    const legacy: MediaRow = {
      id: 'legacy-close',
      fileName: 'legacy.mp4',
      kind: 'video',
      mime: 'video/mp4',
      durationMs: MEDIA_MS + 1_000,
      sizeBytes: 1,
      blob: new Blob([new Uint8Array([1])]),
      fileHash: undefined,
      createdAt: Date.now(),
    }
    await withTransaction([STORE.media], 'readwrite', (tx) => putRow(tx, STORE.media, legacy))
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'legacy.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    expect(mediaId).toBe('legacy-close')
    expect((await listMedia()).find((row) => row.id === mediaId)?.fileHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('旧 media 无 fileHash：同名但时长差超过 2 秒新建 media', async () => {
    const legacy: MediaRow = {
      id: 'legacy-far',
      fileName: 'legacy-far.mp4',
      kind: 'video',
      mime: 'video/mp4',
      durationMs: MEDIA_MS + 10_000,
      sizeBytes: 1,
      blob: new Blob([new Uint8Array([1])]),
      fileHash: undefined,
      createdAt: Date.now(),
    }
    await withTransaction([STORE.media], 'readwrite', (tx) => putRow(tx, STORE.media, legacy))
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'legacy-far.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    expect(mediaId).not.toBe('legacy-far')
    const sameName = (await listMedia()).filter((row) => row.fileName === 'legacy-far.mp4')
    expect(sameName).toHaveLength(2)
    expect(sameName.find((row) => row.id === mediaId)?.fileHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })
})

describe('pairingWarnings 大文件指纹口径', () => {
  const V3_SIZE = 4 * 1024 * 1024 + 1
  const V3_SAMPLE_HASH = 'sha256:a331d7b1e981d47911e70f7b94a5b9bddea969dbb8fc69cd5510dac15ee43b7b'
  const V3_WHOLE_HASH = 'sha256:531ef95c6edca947da4eaf0d44847656d65de39c406d1cf4b2e003c112228773'
  const V3_MODIFIED_SAMPLE_HASH = 'sha256:ca5fbbf007b487e66c2dcd45ea55ef96c31c4f1b7c4d56d5cdc4688efcef83c4'
  const makeV3Bytes = (modified: boolean = false): Uint8Array<ArrayBuffer> => {
    const bytes = new Uint8Array(V3_SIZE)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256
    if (modified) bytes[10] ^= 0xff
    return bytes
  }
  const makeV3File = (fileName: string, modified: boolean = false): File =>
    new File([makeV3Bytes(modified)], fileName, { type: 'video/mp4' })

  it('同规则抽样指纹句单不警告，媒体行保存抽样指纹', async () => {
    const result = await importCourse(makeV3File('sample.mp4'), makeMediaJson({
      fileHash: V3_SAMPLE_HASH,
      sizeBytes: V3_SIZE,
    }))
    expect(result.warnings.every((warning) => !warning.includes('指纹'))).toBe(true)
    expect((await listMedia()).find((row) => row.fileName === 'sample.mp4')?.fileHash).toBe(V3_SAMPLE_HASH)
  })

  it('旧 CLI 整文件哈希句单与同文件核对一致时不警告', async () => {
    const result = await importCourse(makeV3File('legacy-match.mp4'), makeMediaJson({
      fileHash: V3_WHOLE_HASH,
      sizeBytes: V3_SIZE,
    }))
    expect(result.warnings.every((warning) => !warning.includes('指纹'))).toBe(true)
  })

  it('同 size 大文件核对失败时给指纹警告', async () => {
    const mediaId = await saveMediaDraft(makeV3File('legacy-mismatch.mp4', true), { durationMs: MEDIA_MS })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const result = await importCourse(mediaId, makeMediaJson({
        fileHash: V3_WHOLE_HASH,
        sizeBytes: V3_SIZE,
      }))
      expect(result.warnings).toContain(
        `句单指纹与当前视频不一致（句单 sha256:531ef95c6edc… ≠ 视频 sha256:ca5fbbf007b4…），句单可能来自其他视频`,
      )
      expect(warn).toHaveBeenCalledWith('[dictbee] 句单 fileHash 与媒体指纹不一致', {
        json: V3_WHOLE_HASH,
        media: V3_MODIFIED_SAMPLE_HASH,
        sizeBytes: V3_SIZE,
      })
    } finally {
      warn.mockRestore()
    }
  })

  it('指纹不同且 sizeBytes 不同时直接警告', async () => {
    const mediaId = await saveMediaDraft(makeV3File('size-mismatch.mp4'), { durationMs: MEDIA_MS })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const result = await importCourse(mediaId, makeMediaJson({
        fileHash: V3_WHOLE_HASH,
        sizeBytes: V3_SIZE + 1,
      }))
      expect(result.warnings[0]).toContain('句单指纹与当前视频不一致')
    } finally {
      warn.mockRestore()
    }
  })

  it('≤ 4 MiB 时整文件相同不警告、不同警告', async () => {
    const bytes = new Uint8Array(1024)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256
    const changedBytes = bytes.slice()
    changedBytes[10] ^= 0xff
    const changedHash = await computeFileHash(new Blob([changedBytes]))
    const json = makeMediaJson({ fileHash: changedHash, sizeBytes: bytes.length })
    const differentId = await saveMediaDraft(new File([bytes], 'small-diff.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const mismatched = await importCourse(differentId, json)
      expect(mismatched.warnings.some((warning) => warning.includes('句单指纹与当前视频不一致'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
    const sameId = await saveMediaDraft(new File([changedBytes], 'small-same.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    const matched = await importCourse(sameId, json)
    expect(matched.warnings.every((warning) => !warning.includes('指纹'))).toBe(true)
  })

  it('超过旧句单整文件核对上限时直接警告且不读 blob', async () => {
    const sizeBytes = 300 * 1024 * 1024
    const media = {
      id: 'oversized-legacy',
      fileName: 'oversized-legacy.mp4',
      kind: 'video' as const,
      mime: 'video/mp4',
      durationMs: MEDIA_MS,
      sizeBytes,
      blob: new Blob([new Uint8Array([1])]),
      fileHash: 'sha256:' + 'b'.repeat(64),
      createdAt: Date.now(),
    }
    const json = makeMediaJson({
      fileHash: 'sha256:' + 'a'.repeat(64),
      sizeBytes,
    })
    const read = vi.spyOn(Blob.prototype, 'arrayBuffer')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const warnings = await pairingWarnings(media, json)
      expect(warnings.some((warning) => warning.includes('句单指纹与当前视频不一致'))).toBe(true)
      expect(read).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith('[dictbee] 媒体超过 256 MiB，跳过旧句单整文件核对，保留指纹警告', {
        sizeBytes,
      })
    } finally {
      read.mockRestore()
      warn.mockRestore()
    }
  })

  it('读失败保留警告并 console.warn', async () => {
    const sizeBytes = 4 * 1024 * 1024 + 1
    const media = {
      id: 'legacy-read-failed',
      fileName: 'legacy-read-failed.mp4',
      kind: 'video' as const,
      mime: 'video/mp4',
      durationMs: MEDIA_MS,
      sizeBytes,
      blob: new Blob([new Uint8Array([1])]),
      fileHash: 'sha256:' + 'b'.repeat(64),
      createdAt: Date.now(),
    }
    const json = makeMediaJson({
      fileHash: 'sha256:' + 'a'.repeat(64),
      sizeBytes,
    })
    const read = vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValue(new Error('boom'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const warnings = await pairingWarnings(media, json)
      expect(warnings.some((warning) => warning.includes('句单指纹与当前视频不一致'))).toBe(true)
      expect(warn).toHaveBeenCalledWith('[dictbee] 句单 fileHash 与媒体指纹不一致', {
        json: json.media.fileHash,
        media: media.fileHash,
        sizeBytes,
      })
      expect(warn).toHaveBeenCalledWith('[dictbee] 整文件指纹核对失败，保留指纹警告', expect.any(Error))
    } finally {
      read.mockRestore()
      warn.mockRestore()
    }
  })

  it('exportSetJson 回导同一媒体不警告', async () => {
    const mediaId = await saveMediaDraft(makeV3File('roundtrip.mp4'), { durationMs: MEDIA_MS })
    const imported = await importCourse(mediaId, makeMediaJson({
      fileHash: V3_SAMPLE_HASH,
      sizeBytes: V3_SIZE,
    }))
    const json = await exportSetJson(imported.setId)
    const result = await importCourse(imported.mediaId, json)
    expect(result.created).toBe(false)
    expect(result.warnings.every((warning) => !warning.includes('指纹'))).toBe(true)
  })

  it('reimportSet 同口径：旧整文件句单不警告，不同内容警告', async () => {
    const imported = await importCourse(makeV3File('reimport.mp4'), makeMediaJson({
      fileHash: V3_WHOLE_HASH,
      sizeBytes: V3_SIZE,
    }))
    const unchanged = await reimportSet(imported.mediaId, makeMediaJson({
      fileHash: V3_WHOLE_HASH,
      sizeBytes: V3_SIZE,
    }))
    expect(unchanged.warnings.every((warning) => !warning.includes('指纹'))).toBe(true)

    const changedHash = await computeFileHash(new Blob([makeV3Bytes(true)]))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const changed = await reimportSet(imported.mediaId, makeMediaJson({
        fileHash: changedHash,
        sizeBytes: V3_SIZE,
      }))
      expect(changed.warnings.some((warning) => warning.includes('句单指纹与当前视频不一致'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('DIC-023：句子编辑不动听写记录', () => {
  it('updateSegment 只改文本：标人工、保留 outcome 与 attempts；同文本不重写', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveFailed(seg.id)
    const next = await updateSegment(seg.id, { text: 'This is an edited sentence.' })
    expect(next).toMatchObject({ text: 'This is an edited sentence.', textSource: 'user' })
    expect(next).toMatchObject({ boundaryAdjusted: false, outcome: 'failed' })
    expect(await attemptsOf(seg.id)).toHaveLength(1)

    const same = await updateSegment(seg.id, { text: 'This is an edited sentence.' })
    expect(same.textSource).toBe('user')
    expect((await segByIndex(mediaId, 0)).outcome).toBe('failed')
    await expect(updateSegment(seg.id, { text: '   ' })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegment('ghost', { text: 'ghost' })).rejects.toBeInstanceOf(RepoError)
  })

  it('updateSegment 只改边界：标 boundaryAdjusted，不碰文本记录；不改则原样返回', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveFailed(seg.id)
    const next = await updateSegment(seg.id, { startMs: 1_100, endMs: 3_900 })
    expect(next).toMatchObject({ startMs: 1_100, endMs: 3_900, boundaryAdjusted: true })
    expect(next).toMatchObject({ text: seg.text, textSource: 'asr', outcome: 'failed' })
    expect(await attemptsOf(seg.id)).toHaveLength(1)

    const unchanged = await updateSegment(seg.id, { startMs: 1_100, endMs: 3_900 })
    expect(unchanged).toMatchObject({ startMs: 1_100, endMs: 3_900, boundaryAdjusted: true, outcome: 'failed' })
    expect(await attemptsOf(seg.id)).toHaveLength(1)
  })

  it('updateSegment 非法边界拒绝且不落库', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 1)
    await expect(updateSegment(seg.id, { startMs: 8_000, endMs: 6_000 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegment(seg.id, { startMs: -1 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegment(seg.id, { endMs: MEDIA_MS + 1 })).rejects.toBeInstanceOf(RepoError)
    const after = await segByIndex(mediaId, 1)
    expect(after).toMatchObject({ startMs: 5_000, endMs: 9_000, boundaryAdjusted: false, outcome: null })
  })

  it('splitSegment：前半保留 outcome 与 attempts，后半从零开始', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({
      segmentId: seg.id,
      outcome: 'failed',
      wordAttempts: [{ slotIndex: 0, input: 'wrong', final: 'wrong' }],
      extraCount: 0,
      elapsedMs: 1,
    })
    const [a, b] = await splitSegment(seg.id, 2, 2_500)
    expect([a.text, b.text]).toEqual(['This is', 'the first one.'])
    expect([a.outcome, b.outcome]).toEqual(['failed', null])
    expect([a.lastActiveAt > 0, b.lastActiveAt]).toEqual([true, 0])
    expect(await attemptsOf(a.id)).toHaveLength(1)
    expect(await attemptsOf(b.id)).toEqual([])
    const course = await getCourse(mediaId)
    expect(course?.set?.sentenceCount).toBe(4)
    expect(course?.segments.map((row) => row.index)).toEqual([0, 1, 2, 3])
  })

  it('mergeSegments：A 行保留记录，B 行与其 attempts 级联删除', async () => {
    const { mediaId } = await importThree()
    const a = await segByIndex(mediaId, 0)
    const b = await segByIndex(mediaId, 1)
    await saveAttempt({
      segmentId: a.id,
      outcome: 'failed',
      wordAttempts: [{ slotIndex: 0, input: 'old', final: 'wrong' }],
      extraCount: 0,
      elapsedMs: 1,
    })
    await saveAttempt({ segmentId: b.id, outcome: 'first-pass', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    const merged = await mergeSegments(a.id, b.id)
    expect(merged.text).toBe('This is the first one. Second sentence here.')
    expect(merged.outcome).toBe('failed')
    const course = await getCourse(mediaId)
    expect(course?.segments).toHaveLength(2)
    expect(course?.segments.map((row) => row.index)).toEqual([0, 1])
    expect(await attemptsOf(merged.id)).toHaveLength(1)
    expect((await rows<AttemptRow>(STORE.attempts)).some((row) => row.segmentId === b.id)).toBe(false)
    await expect(mergeSegments(a.id, b.id)).rejects.toBeInstanceOf(RepoError)
  })

  it('deleteSegment：中间句删除后 index 重排、记录级联、句数与组标记同步', async () => {
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'group.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    await importCourse(mediaId, makeJson([
      {
        index: 0,
        startMs: 1_000,
        endMs: 4_000,
        text: 'First part of one long sentence.',
        source: 'asr',
        groupId: 'g1',
        partIndex: 1,
        partCount: 2,
      },
      {
        index: 1,
        startMs: 5_000,
        endMs: 9_000,
        text: 'Second part of one long sentence.',
        source: 'asr',
        groupId: 'g1',
        partIndex: 2,
        partCount: 2,
      },
      { index: 2, startMs: 10_000, endMs: 14_000, text: 'Third and final.', source: 'asr' },
    ]))
    const first = await segByIndex(mediaId, 0)
    const third = await segByIndex(mediaId, 2)
    await saveAttempt({ segmentId: first.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 })
    await saveAttempt({ segmentId: third.id, outcome: 'first-pass', wordAttempts: [], extraCount: 0, elapsedMs: 1 })

    await deleteSegment(first.id)

    const course = await getCourse(mediaId)
    expect(course?.set?.sentenceCount).toBe(2)
    expect(course?.segments.map((row) => [row.index, row.text])).toEqual([
      [0, 'Second part of one long sentence.'],
      [1, 'Third and final.'],
    ])
    expect(course?.segments.map((row) => row.groupId)).toEqual([undefined, undefined])
    expect((await rows<AttemptRow>(STORE.attempts)).some((row) => row.segmentId === first.id)).toBe(false)
    expect(await attemptsOf(third.id)).toHaveLength(1)
  })

  it('deleteSegment：只剩一句和删除不存在 id 都拒绝', async () => {
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'only.mp4', { type: 'video/mp4' }), {
      durationMs: MEDIA_MS,
    })
    await importCourse(mediaId, makeJson([sentences[0]]))
    const only = await segByIndex(mediaId, 0)
    await expect(deleteSegment(only.id)).rejects.toThrow('至少保留一句，不能删除')
    await expect(deleteSegment('ghost')).rejects.toBeInstanceOf(RepoError)
  })

  it('reimportSet：文本变化保留听写记录，人工句保留文本边界', async () => {
    const { mediaId, setId } = await importThree()
    const seg0 = await segByIndex(mediaId, 0)
    const seg1 = await segByIndex(mediaId, 1)
    await updateSegment(seg0.id, { text: 'This is the kept first sentence.' })
    await saveFailed(seg0.id)
    await saveFailed(seg1.id)
    const nextJson = makeJson([
      { index: 0, startMs: 1_500, endMs: 4_500, text: 'This is the replaced first sentence.', source: 'asr' },
      { index: 1, startMs: 5_200, endMs: 9_200, text: 'Second sentence changed.', source: 'asr' },
      ...sentences.slice(2),
    ])
    const result = await reimportSet(mediaId, nextJson)
    expect(result).toMatchObject({ created: false, kept: 1, updated: 2, added: 0, removed: 0 })
    const course = await getCourse(mediaId)
    expect(course?.segments.map((row) => [row.index, row.text, row.outcome])).toEqual([
      [0, 'This is the kept first sentence.', 'failed'],
      [1, 'Second sentence changed.', 'failed'],
      [2, sentences[2].text, null],
    ])
    expect((await segByIndex(mediaId, 0)).boundaryAdjusted).toBe(false)
    expect(await attemptsOf(seg0.id)).toHaveLength(1)
    expect(await attemptsOf(seg1.id)).toHaveLength(1)
    expect(setId).toBe(result.setId)
  })
})

describe('DIC-023：导出只取每句最近一次 attempt', () => {
  it('exportReviewJson.wrongWords 聚合最近一次，不重复旧 attempt', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({
      segmentId: seg.id,
      outcome: 'failed',
      wordAttempts: [{ slotIndex: 0, input: 'old', final: 'wrong' }],
      extraCount: 0,
      elapsedMs: 1_000,
    })
    await saveAttempt({
      segmentId: seg.id,
      outcome: 'failed',
      wordAttempts: [{ slotIndex: 0, input: 'new', final: 'wrong' }],
      extraCount: 0,
      elapsedMs: 2_000,
    })
    const review = await exportReviewJson(setId, new Date('2026-12-27T00:00:00Z'))
    expect(review.wrongWords).toHaveLength(1)
    expect(review.wrongWords[0]).toMatchObject({
      word: 'This',
      count: 1,
      wrongForms: ['new'],
      segmentNo: 1,
    })
    expect(review.hardest).toEqual([{ segmentNo: 1, attempts: 2, seconds: 3 }])
    expect(review.totals).toMatchObject({ firstPass: 0, rewrittenPass: 0, failed: 1, passRatePct: 0 })
  })
})

describe('DIC-024：续听游标', () => {
  it('setCursor 按 segId+scopeKey 写入；clearCursor 清除且不改记录', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 1)
    await saveFailed(seg.id)
    await setCursor(setId, seg.id, 'failed')
    expect((await getCourse(mediaId))?.set?.cursor).toEqual({ segId: seg.id, scopeKey: 'failed' })
    await setCursor(setId, seg.id, 'all')
    expect((await getCourse(mediaId))?.set?.cursor?.scopeKey).toBe('all')
    await clearCursor(setId)
    const after = await getCourse(mediaId)
    expect(after?.set?.cursor).toBeUndefined()
    expect(after?.segments.find((row) => row.id === seg.id)?.outcome).toBe('failed')
    await expect(setCursor('ghost', seg.id, 'all')).rejects.toBeInstanceOf(RepoError)
    await expect(clearCursor('ghost')).rejects.toBeInstanceOf(RepoError)
  })
})

describe('课程级操作', () => {
  it('deleteMedia 级联删除 media/set/segments/attempts', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveFailed(seg.id)
    await deleteMedia(mediaId)
    await expect(getCourse(mediaId)).resolves.toBeNull()
    expect((await rows<SegmentRow>(STORE.segments)).filter((row) => row.setId === setId)).toEqual([])
    expect(await attemptsOf(seg.id)).toEqual([])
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

describe('回归保护 · 听写记录与设置', () => {
  it('saveAttempt 按现有最大 seq 递增并更新 lastActiveAt', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1, at: 10 })
    await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1, at: 20 })
    expect((await segByIndex(mediaId, 0)).lastActiveAt).toBe(20)
    expect((await attemptsOf(seg.id)).map((row) => row.seq)).toEqual([1, 2])
  })

  it('saveAttempt 找不到句子 → RepoError', async () => {
    await expect(
      saveAttempt({ segmentId: 'ghost', outcome: 'failed', wordAttempts: [], extraCount: 0, elapsedMs: 1 }),
    ).rejects.toBeInstanceOf(RepoError)
  })

  it('saveAttempt 克隆 wordAttempts，不共享外部数组', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const words = [wa(0, 'one', 'correct')]
    const saved = await saveAttempt({ segmentId: seg.id, outcome: 'failed', wordAttempts: words, extraCount: 0, elapsedMs: 1 })
    words[0].input = 'changed'
    expect(saved.wordAttempts[0].input).toBe('one')
    const stored = (await attemptsOf(seg.id)).find((row) => row.id === saved.id)
    expect(stored?.wordAttempts[0].input).toBe('one')
  })

  it('confirmSet 置 confirmed 并更新 lastActiveAt', async () => {
    const { mediaId, setId } = await importThree()
    const before = Date.now()
    const set = await confirmSet(setId)
    expect(set.confirmed).toBe(true)
    expect(set.lastActiveAt).toBeGreaterThanOrEqual(before)
    await deleteMedia(mediaId)
    expect(await getCourse(mediaId)).toBeNull()
    expect(await listMedia()).toEqual([])
  })

  it('getSettings 返回深拷贝 normRules，调用方修改不影响默认', async () => {
    const settings = await getSettings()
    settings.normRules.n6 = false
    await expect(getSetting('normRules')).resolves.toMatchObject({ n6: true })
    expect(await getSettings()).toMatchObject({ normRules: { n6: true } })
  })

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

  it('importCourse 找不到 media / 非法 JSON 拒绝', async () => {
    await expect(importCourse('ghost', makeJson())).rejects.toBeInstanceOf(RepoError)
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'bad-json.mp4', { type: 'video/mp4' }), { durationMs: MEDIA_MS })
    await expect(importCourse(mediaId, { ...makeJson(), format: 'not-dictbee' as never })).rejects.toBeInstanceOf(RepoError)
  })

  it('非法句单整体拒绝；listMedia 最近导入在前', async () => {
    const mediaId = await saveMediaDraft(new File([new Uint8Array([1])], 'b.mp4', { type: 'video/mp4' }), { durationMs: MEDIA_MS })
    await expect(importCourse(mediaId, { ...makeJson(), sentences: [] })).rejects.toBeInstanceOf(RepoError)
    await importCourse(mediaId, makeJson())
    // 同一毫秒内 createdAt 无法表达「最近导入」；错开时间后验证排序契约。
    await new Promise((resolve) => setTimeout(resolve, 2))
    const second = await saveMediaDraft(new File([new Uint8Array([2])], 'a.mp4', { type: 'video/mp4' }), { durationMs: MEDIA_MS })
    await importCourse(second, makeJson())
    expect((await listMedia()).map((row: MediaRow) => row.fileName)).toEqual(['a.mp4', 'b.mp4'])
  })

  it('mergeSegments 只允许相邻句；splitSegment 词界 / 时间非法拒绝', async () => {
    const { mediaId } = await importThree()
    const seg0 = await segByIndex(mediaId, 0)
    const seg2 = await segByIndex(mediaId, 2)
    await expect(mergeSegments(seg0.id, seg2.id)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 0, 2_500)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 2, seg0.startMs)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg0.id, 2, 99_999)).rejects.toBeInstanceOf(RepoError)
  })

  it('exportSetJson 的 source 按人工修正改为 user', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await updateSegment(seg.id, { text: 'This is the manually corrected first one.' })
    const json = await exportSetJson(setId)
    expect(json.sentences[0].source).toBe('user')
    expect(json.sentences.slice(1).every((sentence) => sentence.source === 'asr')).toBe(true)
  })
})
