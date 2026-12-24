/**
 * U3 单测：仓储层（docs/design/mvp.md §6 U3 验收）。
 * 覆盖：导入读回一致、非法句单整体拒绝（人话 + 位置）、saveAttempt 不可变历史与
 * 状态流转/D2、nextSegment（FR-5.3）、编辑 API 落库标记、拆并句、reimportSet 保留
 * 人工修正、exportSetJson roundtrip、confirmSet 流转、级联删除、settings KV。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { closeDb, getDb, STORE } from './db'
import type { StoreName } from './db'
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
  reimportSet,
  resetSegment,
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
import { validateSentenceJson } from '../core/sentences'
import type { Sentence, SentenceJson } from '../core/sentences'
import type { AttemptRow, MediaRow, SegmentRow } from './db'

beforeEach(async () => {
  await closeDb()
  globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
})

// ---------- 测试夹具 ----------

const MEDIA_MS = 30_000

function makeJson(sentences?: Sentence[], media?: Partial<SentenceJson['media']>): SentenceJson {
  const list: Sentence[] = sentences ?? [
    { index: 0, startMs: 1_000, endMs: 4_000, text: 'This is the first one.', source: 'asr' },
    { index: 1, startMs: 5_000, endMs: 9_000, text: 'Second sentence here.', source: 'asr' },
    { index: 2, startMs: 10_000, endMs: 14_000, text: 'Third and final.', source: 'asr' },
  ]
  return {
    format: 'dictbee.sentences',
    version: 1,
    generator: {
      tool: 'dictbee-cli',
      toolVersion: '0.1.0',
      engine: 'faster-whisper',
      model: 'small',
      language: 'en',
      device: 'cpu',
      computeType: 'int8',
    },
    media: { fileName: '1.mp4', durationMs: MEDIA_MS, sizeBytes: 2048, fileHash: 'sha256:abc', ...media },
    options: { gapMs: 600, maxWords: 30, maxSec: 20, minWords: 3 },
    sentences: list,
  }
}

function makeFile(name = '1.mp4'): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'video/mp4' })
}

async function importThree(): Promise<{ mediaId: string; setId: string }> {
  return importCourse(makeFile(), makeJson())
}

/** 已知媒体时长的课程（durationMs 写入 media 行；边界编辑与导出校验依赖它） */
async function importWithKnownDuration(name = '1.mp4'): Promise<{ mediaId: string; setId: string }> {
  const mediaId = await saveMediaDraft(makeFile(name), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
  const { setId } = await importCourse(mediaId, makeJson())
  return { mediaId, setId }
}

async function segByIndex(mediaId: string, index: number): Promise<SegmentRow> {
  const course = await getCourse(mediaId)
  const seg = course?.segments.find((s) => s.index === index)
  if (!seg) throw new Error(`测试夹具错误：找不到 index=${index} 的句`)
  return seg
}

/** 直接读 store 全部行（IDBRequest 非 thenable，须手工包 promise） */
async function rows<T = unknown>(store: StoreName): Promise<T[]> {
  const db = await getDb()
  const req = db.transaction(store, 'readonly').objectStore(store).getAll()
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T[])
    req.onerror = () => reject(req.error ?? new Error('getAll 失败'))
  })
}

// ---------- 同 media 跨会话重导去重（§3.2：fileHash / fileName+时长差 ≤2s） ----------

describe('saveMediaDraft 同 media 去重（重导不新建课、blob 不重复落库）', () => {
  it('同 fileHash 再次选同一视频 → 复用同一 media 行；importCourse 命中既有 set 走 reimportSet，人工修正保留', async () => {
    const file = makeFile('dup.mp4')
    const id1 = await saveMediaDraft(file, { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    await importCourse(id1, makeJson())
    await updateSegmentText(`${id1}:1`, 'Second edited.') // 人工修正一句

    // 新会话再选同一文件：saveMediaDraft 不得另建 media 行（否则 home 出重复课卡）
    const id2 = await saveMediaDraft(makeFile('dup.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    expect(id2).toBe(id1)
    const mediaRows = await rows<MediaRow>(STORE.media)
    expect(mediaRows).toHaveLength(1) // 整份 blob 不重复落库

    const r = await importCourse(id2, makeJson())
    expect(r.created).toBe(false) // 走 reimportSet（人工修正保留），不是新建课
    const course = (await getCourse(id1))!
    expect(course.segments.find((s) => s.index === 1)!.text).toBe('Second edited.')
    expect((await listMedia()).map((m) => m.fileName)).toEqual(['dup.mp4']) // home 只有一张课卡
  })

  it('hash 缺失 → 次级匹配 fileName + 时长差 ≤2s；超差或不同名不匹配（§3.2）', async () => {
    const a = await saveMediaDraft(makeFile('v.mp4'), { durationMs: 30_000 })
    const b = await saveMediaDraft(makeFile('v.mp4'), { durationMs: 31_500 }) // 差 1.5s ≤ 2s → 同一 media
    expect(b).toBe(a)
    const c = await saveMediaDraft(makeFile('v.mp4'), { durationMs: 33_000 }) // 差 3s → 不同文件
    expect(c).not.toBe(a)
    const d = await saveMediaDraft(makeFile('w.mp4'), { durationMs: 30_000 }) // 同名不同名？不同名 → 新素材
    expect(d).not.toBe(a)
    expect(await rows<MediaRow>(STORE.media)).toHaveLength(3) // a(=b)、c、d 三行
  })

  it('hash 双方都有但不等 → 不匹配（即使同名同时长）；hash/时长缺失的旧草稿命中后回填', async () => {
    const a = await saveMediaDraft(makeFile('x.mp4'), { durationMs: 30_000, fileHash: 'sha256:aaa' })
    const b = await saveMediaDraft(makeFile('x.mp4'), { durationMs: 30_000, fileHash: 'sha256:bbb' })
    expect(b).not.toBe(a) // hash 是唯一裁决：不等即不同文件

    const c = await saveMediaDraft(makeFile('y.mp4'), { durationMs: 30_000 }) // 旧草稿缺 hash
    const d = await saveMediaDraft(makeFile('y.mp4'), { durationMs: 30_100, fileHash: 'sha256:ccc' })
    expect(d).toBe(c)
    expect((await rows<MediaRow>(STORE.media)).find((m) => m.id === c)!.fileHash).toBe('sha256:ccc')

    const e = await saveMediaDraft(makeFile('z.mp4')) // 时长未知(0) 落草稿
    const f = await saveMediaDraft(makeFile('z.mp4'), { durationMs: 40_000 }) // 补读到时长 → 命中并回填
    expect(f).toBe(e)
    expect((await rows<MediaRow>(STORE.media)).find((m) => m.id === e)!.durationMs).toBe(40_000)
  })
})

// ---------- 听写遮挡区（media.maskRect 唯一写入口 setMediaMaskRect） ----------

describe('setMediaMaskRect（media.maskRect 唯一写入口）', () => {
  const RECT = { x: 0.1, y: 0.8, w: 0.8, h: 0.15 }

  async function draftId(name = 'mask.mp4'): Promise<string> {
    return saveMediaDraft(makeFile(name), { durationMs: MEDIA_MS, fileHash: `sha256:${name}` })
  }

  it('写入 → getCourse 整行带出 rect；非法域被归一化钳回', async () => {
    const id = await draftId()
    await setMediaMaskRect(id, RECT)
    expect((await getCourse(id))!.media.maskRect).toEqual(RECT)

    // 归一化：浮点毛刺级越界钳回合法域（不写半截坐标）
    await setMediaMaskRect(id, { x: 0.6, y: 0, w: 0.4000000001, h: 0.2 })
    const stored = (await getCourse(id))!.media.maskRect!
    expect(stored.x + stored.w).toBeLessThanOrEqual(1 + 1e-12)
    expect(stored.w).toBeGreaterThanOrEqual(0.02)
  })

  it('null 清除 → delete 字段（读回 undefined，老课程字段缺省口径）', async () => {
    const id = await draftId('clear.mp4')
    await setMediaMaskRect(id, RECT)
    await setMediaMaskRect(id, null)
    const media = (await getCourse(id))!.media
    expect(media.maskRect).toBeUndefined()
    expect('maskRect' in media).toBe(false) // delete 而非写 null
  })

  it('非法坐标（NaN/零边/越界/过小）→ RepoError 且原值不变（不落半写）', async () => {
    const id = await draftId('bad.mp4')
    await setMediaMaskRect(id, RECT)
    for (const bad of [
      { x: Number.NaN, y: 0, w: 0.2, h: 0.2 },
      { x: 0, y: 0, w: 0, h: 0.2 },
      { x: 0.5, y: 0, w: 0.6, h: 0.2 }, // x+w>1
      { x: 0, y: 0.5, w: 0.2, h: 0.6 }, // y+h>1
      { x: 0, y: 0, w: 0.01, h: 0.01 }, // 过小
    ]) {
      await expect(setMediaMaskRect(id, bad)).rejects.toBeInstanceOf(RepoError)
    }
    expect((await getCourse(id))!.media.maskRect).toEqual(RECT)
  })

  it('素材不存在 → RepoError', async () => {
    await expect(setMediaMaskRect('ghost', RECT)).rejects.toBeInstanceOf(RepoError)
  })

  it('saveMediaDraft 去重分支保留既有 maskRect（同素材重导沿用）', async () => {
    const id = await draftId('keep.mp4')
    await setMediaMaskRect(id, RECT)
    const again = await saveMediaDraft(makeFile('keep.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:keep.mp4' })
    expect(again).toBe(id)
    expect((await getCourse(id))!.media.maskRect).toEqual(RECT)
  })

  it('老行无 maskRect：saveMediaDraft 新行读回 undefined，getCourse 不报错', async () => {
    const id = await draftId('legacy.mp4')
    const course = await getCourse(id)
    expect(course).not.toBeNull()
    expect(course!.media.maskRect).toBeUndefined()
    expect(course!.set).toBeNull() // 草稿行（句单未建）同样可读
  })
})

// ---------- 导入与读回 ----------

describe('importCourse 导入与读回一致（U3 验收 1）', () => {
  it('合法句单 + 视频文件 → 建课；getCourse 各字段与句单一致', async () => {
    const file = makeFile()
    const { mediaId, setId, created, warnings } = await importCourse(file, makeJson())
    expect(created).toBe(true)
    expect(warnings).toEqual([])
    expect(setId).toBe(mediaId)

    const course = await getCourse(mediaId)
    expect(course).not.toBeNull()
    const { media, set, segments } = course!
    expect(media.fileName).toBe('1.mp4')
    expect(media.kind).toBe('video')
    expect(media.mime).toBe('video/mp4')
    expect(media.sizeBytes).toBe(4)
    expect(media.blob.size).toBe(4)
    expect(set!.id).toBe(setId)
    expect(set!.format).toBe('dictbee.sentences')
    expect(set!.version).toBe(1)
    expect(set!.generator.model).toBe('small')
    expect(set!.options).toEqual({ gapMs: 600, maxWords: 30, maxSec: 20, minWords: 3 })
    expect(set!.sentenceCount).toBe(3)
    expect(set!.confirmed).toBe(false) // 解析完成 = 待核对（§3.2 ★主流程更新）
    expect(segments.map((s) => [s.index, s.startMs, s.endMs, s.text, s.textSource, s.status, s.attemptsCount, s.boundaryAdjusted])).toEqual([
      [0, 1_000, 4_000, 'This is the first one.', 'asr', 'unstarted', 0, false],
      [1, 5_000, 9_000, 'Second sentence here.', 'asr', 'unstarted', 0, false],
      [2, 10_000, 14_000, 'Third and final.', 'asr', 'unstarted', 0, false],
    ])
    expect(segments.every((s) => s.id === `${setId}:${s.index}` && s.mediaId === mediaId)).toBe(true)
  })

  it('导出物 source=user 导入 → textSource=user（§3.1 如实映射）', async () => {
    const { mediaId } = await importCourse(makeFile('2.mp4'), makeJson([
      { index: 0, startMs: 1_000, endMs: 4_000, text: 'Edited by user.', source: 'user' },
    ]))
    expect((await getCourse(mediaId))!.segments[0].textSource).toBe('user')
  })

  it('saveMediaDraft 先落草稿（解析中卡片可显示）→ importCourse(mediaId, json) 完成建课', async () => {
    const draftId = await saveMediaDraft(makeFile('draft.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    const draft = await getCourse(draftId)
    expect(draft!.set).toBeNull()
    expect(draft!.segments).toEqual([])
    const { mediaId, created } = await importCourse(draftId, makeJson())
    expect(mediaId).toBe(draftId)
    expect(created).toBe(true)
    expect((await getCourse(draftId))!.set!.sentenceCount).toBe(3)
  })

  it('listMedia 最近导入在前；getCourse 不存在 → null', async () => {
    await saveMediaDraft(makeFile('a.mp4'))
    await new Promise((resolve) => setTimeout(resolve, 5))
    await saveMediaDraft(makeFile('b.mp4'))
    expect((await listMedia()).map((m) => m.fileName)).toEqual(['b.mp4', 'a.mp4'])
    expect(await getCourse('nope')).toBeNull()
  })
})

// ---------- 非法句单整体拒绝 ----------

describe('导入校验（NFR-3：人话错误 + 不部分导入）', () => {
  const cases: { name: string; json: () => unknown; match: RegExp }[] = [
    { name: 'version 不识别', json: () => ({ ...makeJson(), version: 2 }), match: /不识别的句单版本/ },
    {
      name: 'index 断号',
      json: () => makeJson([
        { index: 0, startMs: 1_000, endMs: 4_000, text: 'a', source: 'asr' },
        { index: 2, startMs: 5_000, endMs: 9_000, text: 'b', source: 'asr' },
      ]),
      match: /index 应为 1/,
    },
    {
      name: '时间倒序',
      json: () => makeJson([{ index: 0, startMs: 4_000, endMs: 4_000, text: 'a', source: 'asr' }]),
      match: /倒序或零长/,
    },
    {
      name: 'endMs 超界',
      json: () => makeJson([{ index: 0, startMs: 1_000, endMs: MEDIA_MS + 2_001, text: 'a', source: 'asr' }]),
      match: /超出媒体总长/,
    },
  ]
  for (const c of cases) {
    it(`${c.name} → RepoError 含人话与位置；media/sets/segments 均不落行`, async () => {
      const err = await importCourse(makeFile(), c.json() as SentenceJson).then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(RepoError)
      expect((err as RepoError).errors.join('')).toMatch(c.match)
      expect(await rows(STORE.media)).toEqual([])
      expect(await rows(STORE.sets)).toEqual([])
      expect(await rows(STORE.segments)).toEqual([])
    })
  }

  it('已有课程时非法重导同样拒绝且原数据不动', async () => {
    const { mediaId } = await importThree()
    await expect(importCourse(mediaId, { ...makeJson(), version: 2 } as unknown as SentenceJson)).rejects.toBeInstanceOf(RepoError)
    expect((await getCourse(mediaId))!.segments.length).toBe(3)
  })
})

// ---------- saveAttempt：不可变历史 / 状态流转 / D2 ----------

describe('saveAttempt：不可变历史与状态流转（§3.2 / D2）', () => {
  it('首次提交未过：unstarted→attempting；seq/attemptsCount/lastActiveAt 正确', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const row = await saveAttempt({
      segmentId: seg.id,
      mode: 'cloze',
      wordAttempts: [{ slotIndex: 0, input: 'this', missCount: 1, hintUsed: false, final: 'wrong' }],
      passed: false,
      hintLevel: 0,
      elapsedMs: 1_200,
    })
    expect(row.id).toBe(`${seg.id}#1`)
    expect(row.seq).toBe(1)
    const after = await segByIndex(mediaId, 0)
    expect(after.status).toBe('attempting')
    expect(after.attemptsCount).toBe(1)
    expect(after.firstTryPass).toBe(false)
    expect(after.hintsUsed).toBe(0)
    expect(after.lastActiveAt).toBe(row.at)
  })

  it('一次过：首个 attempt passed 且 hintLevel=0 → firstTryPass=true、status=passed', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: seg.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 900 })
    const after = await segByIndex(mediaId, 0)
    expect(after.status).toBe('passed')
    expect(after.firstTryPass).toBe(true)
  })

  it('D2 口径（复用 core/judge.computeFirstTryPass）：先 fail 后无提示过 = true；提示后过 = false', async () => {
    const { mediaId } = await importThree()
    const s0 = await segByIndex(mediaId, 0)
    await saveAttempt({ segmentId: s0.id, mode: 'cloze', wordAttempts: [], passed: false, hintLevel: 0, elapsedMs: 100 })
    await saveAttempt({ segmentId: s0.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 100 })
    expect((await segByIndex(mediaId, 0)).firstTryPass).toBe(true)

    const s1 = await segByIndex(mediaId, 1)
    await saveAttempt({ segmentId: s1.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 3, elapsedMs: 100 })
    expect((await segByIndex(mediaId, 1)).firstTryPass).toBe(false)
    expect((await segByIndex(mediaId, 1)).status).toBe('passed')
  })

  it('H4 看一眼：hintLevel=4 → 句转 given-up、hintsUsed 记 1', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    await saveAttempt({
      segmentId: seg.id,
      mode: 'cloze',
      wordAttempts: [],
      passed: false,
      hintLevel: 4,
      hintKind: 'video-peek',
      elapsedMs: 100,
    })
    const after = await segByIndex(mediaId, 0)
    expect(after.status).toBe('given-up')
    expect(after.hintsUsed).toBe(1)
    expect(after.firstTryPass).toBe(false)
  })

  it('H4 看一眼且槽位全对（passed=true + video-peek）→ 仍记 given-up（看一眼=放弃先于通过，§3.2）', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const row = await saveAttempt({
      segmentId: seg.id,
      mode: 'cloze',
      wordAttempts: [],
      passed: true, // 看一眼时槽位恰好全对：attempt 如实记 passed，但句状态必须给 given-up
      hintLevel: 4,
      hintKind: 'video-peek',
      elapsedMs: 100,
    })
    const after = await segByIndex(mediaId, 0)
    expect(after.status).toBe('given-up') // 不再转 passed（看一眼=看到答案=放弃）
    expect(row.passed).toBe(true) // attempt 行本身如实记录槽位结果（不回溯）
    expect(after.attemptsCount).toBe(1)
    expect(after.hintsUsed).toBe(1)
    expect(after.firstTryPass).toBe(false) // hintLevel>0 → 无一次过证据（D2 口径不变）
  })

  it('H4 文本揭示整句（hintKind=text + passed=true）同样先于通过 → given-up', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 1)
    await saveAttempt({ segmentId: seg.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 4, hintKind: 'text', elapsedMs: 100 })
    expect((await segByIndex(mediaId, 1)).status).toBe('given-up')
  })

  it('Attempt 不可变：多次练习只追加，旧行原样不动', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const first = await saveAttempt({ segmentId: seg.id, mode: 'cloze', wordAttempts: [], passed: false, hintLevel: 0, elapsedMs: 100 })
    const snapshot = { ...first }
    await saveAttempt({ segmentId: seg.id, mode: 'free-text', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 200 })
    const all = (await rows<AttemptRow>(STORE.attempts)).filter((r) => r.segmentId === seg.id)
    expect(all.length).toBe(2)
    expect(all[0]).toEqual(snapshot)
    expect(all[1].seq).toBe(2)
    expect(all[1].mode).toBe('free-text')
  })

  it('saveAttempt 找不到句子 → RepoError', async () => {
    await importThree()
    await expect(
      saveAttempt({ segmentId: 'ghost', mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 1 }),
    ).rejects.toBeInstanceOf(RepoError)
  })
})

// ---------- nextSegment ----------

describe('nextSegment（FR-5.3 首个非终态句）', () => {
  it('按 index 取首个非终态；终态跳过；全部终态 → null', async () => {
    const { mediaId } = await importThree()
    const s0 = await segByIndex(mediaId, 0)
    expect((await nextSegment(s0.setId))!.index).toBe(0)
    await updateSegment(s0.id, { status: 'passed' })
    expect((await nextSegment(s0.setId))!.index).toBe(1)
    await updateSegment((await segByIndex(mediaId, 1)).id, { status: 'given-up' })
    await updateSegment((await segByIndex(mediaId, 2)).id, { status: 'skipped' })
    expect(await nextSegment(s0.setId)).toBeNull()
  })
})

// ---------- 句单编辑 API ----------

describe('句单编辑 API（U10 消费面）', () => {
  it('updateSegmentText → 落库 + textSource=user；空文本拒绝', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 1)
    const next = await updateSegmentText(seg.id, 'Edited answer.')
    expect(next.text).toBe('Edited answer.')
    expect(next.textSource).toBe('user')
    expect(next.boundaryAdjusted).toBe(false)
    await expect(updateSegmentText(seg.id, '   ')).rejects.toBeInstanceOf(RepoError)
    expect((await segByIndex(mediaId, 1)).text).toBe('Edited answer.')
  })

  it('updateSegmentBoundary 合法 → boundaryAdjusted=true；非法（倒序/负数/超视频时长）拒绝且原值不动', async () => {
    const { mediaId } = await importWithKnownDuration()
    const seg = await segByIndex(mediaId, 1)
    const next = await updateSegmentBoundary(seg.id, { endMs: 8_000 })
    expect([next.startMs, next.endMs]).toEqual([5_000, 8_000])
    expect(next.boundaryAdjusted).toBe(true)
    await expect(updateSegmentBoundary(seg.id, { startMs: 9_000 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary(seg.id, { startMs: -1 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary(seg.id, { startMs: 5_000, endMs: 5_000 })).rejects.toBeInstanceOf(RepoError)
    await expect(updateSegmentBoundary(seg.id, { endMs: MEDIA_MS + 1 })).rejects.toBeInstanceOf(RepoError) // 编辑校验严于导入容差（U3）
    expect((await segByIndex(mediaId, 1)).endMs).toBe(8_000)
  })

  it('updateSegment 白名单流转（skipped/given-up）；找不到句子拒绝', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 2)
    expect((await updateSegment(seg.id, { status: 'skipped' })).status).toBe('skipped')
    await expect(updateSegment('ghost', { status: 'passed' })).rejects.toBeInstanceOf(RepoError)
  })
})

// ---------- 拆句 / 并句 ----------

describe('splitSegment / mergeSegments（U10 拆并 + 序号自动重排）', () => {
  it('拆句：文本按词界、两句区间拼回原区间、均标 boundaryAdjusted、后续 index 重排', async () => {
    const { mediaId, setId } = await importThree()
    const seg = await segByIndex(mediaId, 0)
    const [a, b] = await splitSegment(seg.id, 2, 2_500)
    expect(a.text).toBe('This is')
    expect(b.text).toBe('the first one.')
    expect([a.startMs, a.endMs, b.startMs, b.endMs]).toEqual([1_000, 2_500, 2_500, 4_000])
    expect(a.boundaryAdjusted).toBe(true)
    expect(b.boundaryAdjusted).toBe(true)
    expect(b.status).toBe('unstarted')
    expect(b.attemptsCount).toBe(0)
    const course = await getCourse(mediaId)
    expect(course!.set!.sentenceCount).toBe(4)
    expect(course!.segments.map((s) => [s.index, s.text])).toEqual([
      [0, 'This is'],
      [1, 'the first one.'],
      [2, 'Second sentence here.'],
      [3, 'Third and final.'],
    ])
    expect(course!.segments.every((s) => s.setId === setId)).toBe(true)
  })

  it('拆句参数非法（词界越界 / splitMs 出区间 / 不足 2 词）→ RepoError 且不落库', async () => {
    const { mediaId } = await importThree()
    const seg = await segByIndex(mediaId, 0) // 5 词 → wordIndex 限 1…4
    await expect(splitSegment(seg.id, 0, 2_500)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg.id, 5, 2_500)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg.id, 2, seg.startMs)).rejects.toBeInstanceOf(RepoError)
    await expect(splitSegment(seg.id, 2, 99_999)).rejects.toBeInstanceOf(RepoError)
    const third = await segByIndex(mediaId, 2)
    await updateSegmentText(third.id, 'Word.')
    await expect(splitSegment(third.id, 1, 11_000)).rejects.toBeInstanceOf(RepoError)
    expect((await getCourse(mediaId))!.segments.length).toBe(3)
  })

  it('并句：文本空格拼接、区间合并、boundaryAdjusted、序号重排、idB 删行', async () => {
    const { mediaId } = await importThree()
    const a = await segByIndex(mediaId, 0)
    const b = await segByIndex(mediaId, 1)
    const merged = await mergeSegments(a.id, b.id)
    expect(merged.text).toBe('This is the first one. Second sentence here.')
    expect([merged.startMs, merged.endMs]).toEqual([1_000, 9_000])
    expect(merged.boundaryAdjusted).toBe(true)
    const course = await getCourse(mediaId)
    expect(course!.set!.sentenceCount).toBe(2)
    expect(course!.segments.map((s) => s.text)).toEqual(['This is the first one. Second sentence here.', 'Third and final.'])
    expect(course!.segments.some((s) => s.id === b.id)).toBe(false)
  })

  it('并句限制：非相邻 / 跨课程 / 句不存在 → RepoError', async () => {
    const { mediaId } = await importThree()
    const s0 = await segByIndex(mediaId, 0)
    const s2 = await segByIndex(mediaId, 2)
    await expect(mergeSegments(s0.id, s2.id)).rejects.toBeInstanceOf(RepoError)
    const other = await importCourse(makeFile('other.mp4'), makeJson())
    const o0 = await segByIndex(other.mediaId, 0)
    await expect(mergeSegments(s0.id, o0.id)).rejects.toBeInstanceOf(RepoError)
    await expect(mergeSegments(s0.id, 'ghost')).rejects.toBeInstanceOf(RepoError)
  })

  it('并句：被并句（idB）的 attempts 随句清理，idA 历史保留；课程删除后 attempts 清空', async () => {
    const { mediaId } = await importThree()
    const a = await segByIndex(mediaId, 0)
    const b = await segByIndex(mediaId, 1)
    await saveAttempt({ segmentId: a.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 100 })
    await saveAttempt({ segmentId: b.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 100 })
    await mergeSegments(a.id, b.id)
    const all = await rows<AttemptRow>(STORE.attempts)
    expect(all.map((r) => r.segmentId)).toEqual([a.id]) // idB 的随句删除，idA 的保留
    await deleteMedia(mediaId)
    expect(await rows<AttemptRow>(STORE.attempts)).toEqual([]) // 级联后三 store 全空（U3 验收）
  })
})

// ---------- 同语法句组标记（CLI v2.1 可选附加字段：透传 + 拆并继承重算） ----------

/** 5 句夹具：g1 拆 2 段、g2 拆 2 段、中间 1 句整句未拆（无组字段） */
const GROUPED: Sentence[] = [
  { index: 0, startMs: 1_000, endMs: 3_000, text: 'Alpha one.', source: 'asr', groupId: 'g1', partIndex: 1, partCount: 2 },
  { index: 1, startMs: 4_000, endMs: 6_000, text: 'Alpha two.', source: 'asr', groupId: 'g1', partIndex: 2, partCount: 2 },
  { index: 2, startMs: 7_000, endMs: 9_000, text: 'Beta whole.', source: 'asr' },
  { index: 3, startMs: 10_000, endMs: 12_000, text: 'Gamma one.', source: 'asr', groupId: 'g2', partIndex: 1, partCount: 2 },
  { index: 4, startMs: 13_000, endMs: 15_000, text: 'Gamma two.', source: 'asr', groupId: 'g2', partIndex: 2, partCount: 2 },
]

const marksOf = (segs: readonly SegmentRow[]): string[] =>
  segs.map((s) => `${s.groupId ?? '-'}:${s.partIndex ?? '-'}/${s.partCount ?? '-'}`)

describe('同语法句组标记（CLI v2.1 附加字段）', () => {
  it('validateSentenceJson 对附加组字段透传放行（校验器不改严）', () => {
    const r = validateSentenceJson(makeJson(GROUPED))
    if (!r.ok) throw new Error(`应通过校验：${r.errors.join('；')}`)
    expect(r.data.sentences[0]?.groupId).toBe('g1')
    expect(r.data.sentences[0]?.partIndex).toBe(1)
    expect(r.data.sentences[2]?.groupId).toBeUndefined()
  })

  it('导入读回透传组标记；导出原样带回且过契约', async () => {
    const mediaId = await saveMediaDraft(makeFile('g.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    const { setId } = await importCourse(mediaId, makeJson(GROUPED))
    const course = await getCourse(mediaId)
    expect(course && marksOf(course.segments)).toEqual([
      'g1:1/2', 'g1:2/2', '-:-/-', 'g2:1/2', 'g2:2/2',
    ])
    const json = await exportSetJson(setId) // 导出内含 validate，组字段随行带出
    expect(json.sentences.map((s) => `${s.groupId ?? '-'}:${s.partIndex ?? '-'}/${s.partCount ?? '-'}`)).toEqual([
      'g1:1/2', 'g1:2/2', '-:-/-', 'g2:1/2', 'g2:2/2',
    ])
  })

  it('同组拆句：两句继承 groupId，partIndex/partCount 全课重算（partCount 2→3）', async () => {
    const { mediaId } = await importCourse(makeFile('s.mp4'), makeJson(GROUPED))
    const first = await segByIndex(mediaId, 0)
    const [a, b] = await splitSegment(first.id, 1, 2_000) // Alpha|one.
    expect(a.groupId).toBe('g1') // 两半同继承
    expect(b.groupId).toBe('g1')
    const course = await getCourse(mediaId)
    expect(course && marksOf(course.segments)).toEqual([
      'g1:1/3', 'g1:2/3', 'g1:3/3', '-:-/-', 'g2:1/2', 'g2:2/2',
    ])
  })

  it('同组并句：合并段保留组但组剩一段 → 整组标记清空（对齐 CLI「整段未拆不设」）；他组不动', async () => {
    const { mediaId } = await importCourse(makeFile('m.mp4'), makeJson(GROUPED))
    const s0 = await segByIndex(mediaId, 0)
    const s1 = await segByIndex(mediaId, 1)
    const merged = await mergeSegments(s0.id, s1.id)
    expect(merged.groupId).toBeUndefined()
    const course = await getCourse(mediaId)
    expect(course && marksOf(course.segments)).toEqual([
      '-:-/-', '-:-/-', 'g2:1/2', 'g2:2/2',
    ])
  })

  it('跨组并句：合并段清组标记；余下同组段重算（3 段组变 1/2、2/2）', async () => {
    const { mediaId } = await importCourse(makeFile('x.mp4'), makeJson(GROUPED))
    // 先拆 g2 首段 → g2 变 3 段；再把「Beta whole.」（无组）与 g2 第一半合并（跨组）
    const gamma = await segByIndex(mediaId, 3)
    await splitSegment(gamma.id, 1, 11_000)
    const beta = await segByIndex(mediaId, 2)
    const gammaHalf = await segByIndex(mediaId, 3)
    const merged = await mergeSegments(beta.id, gammaHalf.id)
    expect(merged.groupId).toBeUndefined()
    const course = await getCourse(mediaId)
    expect(course && marksOf(course.segments)).toEqual([
      'g1:1/2', 'g1:2/2', '-:-/-', 'g2:1/2', 'g2:2/2',
    ])
  })

  it('重导跟随新句单：新 JSON 无组字段 → 旧组标记清空（人工修正句原样保留除外）', async () => {
    const mediaId = await saveMediaDraft(makeFile('r.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    await importCourse(mediaId, makeJson(GROUPED))
    const r = await reimportSet(mediaId, makeJson()) // 3 句无组字段
    expect(r.updated).toBe(3)
    const course = await getCourse(mediaId)
    expect(course && marksOf(course.segments.slice(0, 3))).toEqual(['-:-/-', '-:-/-', '-:-/-'])
  })
})

// ---------- reimportSet ----------

describe('reimportSet（重跑解析不覆盖人工修正，§3.2 不变量）', () => {
  it('改 2 句（1 文本 1 边界）后重导：人工句保留、其余更新、attempts 不变、confirmed 重置', async () => {
    const { mediaId } = await importThree()
    const s0 = await segByIndex(mediaId, 0)
    const s1 = await segByIndex(mediaId, 1)
    const s2 = await segByIndex(mediaId, 2)
    await saveAttempt({ segmentId: s0.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 100 })
    await updateSegmentText(s1.id, 'Second sentence edited.')
    await updateSegmentBoundary(s2.id, { endMs: 14_500 })
    await confirmSet(mediaId)
    expect((await getCourse(mediaId))!.set!.confirmed).toBe(true)

    const fresh = makeJson([
      { index: 0, startMs: 1_100, endMs: 4_100, text: 'This is the first one v2.', source: 'asr' },
      { index: 1, startMs: 5_000, endMs: 9_000, text: 'Brand new second text.', source: 'asr' },
      { index: 2, startMs: 10_000, endMs: 14_000, text: 'Third v2.', source: 'asr' },
      { index: 3, startMs: 15_000, endMs: 18_000, text: 'A fourth new line.', source: 'asr' },
    ])
    const result = await reimportSet(mediaId, fresh)
    expect(result).toMatchObject({ created: false, kept: 2, updated: 1, added: 1, removed: 0 })

    const course = await getCourse(mediaId)
    const segs = course!.segments
    expect(segs.length).toBe(4)
    expect(segs.map((s) => s.index)).toEqual([0, 1, 2, 3])
    expect(segs.find((s) => s.index === 1)!.text).toBe('Second sentence edited.') // 文本修正保留
    expect(segs.find((s) => s.index === 1)!.textSource).toBe('user')
    const s2After = segs.find((s) => s.index === 2)!
    expect([s2After.startMs, s2After.endMs]).toEqual([10_000, 14_500]) // 边界修正保留
    expect(s2After.boundaryAdjusted).toBe(true)
    expect(segs.find((s) => s.index === 0)!.text).toBe('This is the first one v2.') // 未修正句按新 JSON 更新
    expect(segs.find((s) => s.index === 3)!.text).toBe('A fourth new line.') // 多出的句追加
    expect(segs.find((s) => s.index === 3)!.id).toBe(`${mediaId}:3`)
    expect(course!.set!.confirmed).toBe(false) // 重导 → 重新核对
    expect(course!.set!.sentenceCount).toBe(4)

    const attempts = (await rows<AttemptRow>(STORE.attempts)).filter((r) => r.segmentId === s0.id)
    expect(attempts.length).toBe(1) // attempts 历史原样保留
    expect(attempts[0].passed).toBe(true)
  })

  it('缺句删除，但已人工修正的句永不删；重排后序号保持连续', async () => {
    const { mediaId } = await importThree()
    await updateSegmentText((await segByIndex(mediaId, 2)).id, 'Third edited by user.')
    const shrink = makeJson([
      { index: 0, startMs: 1_000, endMs: 4_000, text: 'First v2.', source: 'asr' },
      { index: 1, startMs: 5_000, endMs: 9_000, text: 'Second v2.', source: 'asr' },
    ])
    const result = await reimportSet(mediaId, shrink)
    expect(result).toMatchObject({ kept: 1, updated: 2, added: 0, removed: 0 }) // index0/1 未修正 → 更新；index2 人工句保留
    expect((await getCourse(mediaId))!.segments.map((s) => [s.index, s.text])).toEqual([
      [0, 'First v2.'],
      [1, 'Second v2.'], // index1 未修正 → 按新 JSON 更新
      [2, 'Third edited by user.'], // 人工句保留（永不删），重排落尾部
    ])
  })

  it('句数 ±30% 以上 / 时长超差 / fileHash 不匹配 → 警告但可继续', async () => {
    const draftId = await saveMediaDraft(makeFile('pair.mp4'), { durationMs: MEDIA_MS, fileHash: 'sha256:abc' })
    await importCourse(draftId, makeJson())
    const many = makeJson(
      Array.from({ length: 5 }, (_, i): Sentence => ({
        index: i,
        startMs: 1_000 + i * 2_000,
        endMs: 3_000 + i * 2_000,
        text: `Line ${i}.`,
        source: 'asr',
      })),
    )
    const r1 = await reimportSet(draftId, many)
    expect(r1.warnings.some((w) => w.includes('新建课程'))).toBe(true)
    expect(r1.added).toBe(2)

    const far = makeJson([{ index: 0, startMs: 1_000, endMs: 4_000, text: 'One line.', source: 'asr' }], {
      durationMs: MEDIA_MS + 5_000,
      fileHash: 'sha256:other',
    })
    const r2 = await reimportSet(draftId, far)
    expect(r2.warnings.some((w) => w.includes('相差超过 2000ms'))).toBe(true)
    expect(r2.warnings.some((w) => w.includes('fileHash 不匹配'))).toBe(true)
  })

  it('原课程不存在 → 按新建处理（created=true）；素材不存在 → RepoError', async () => {
    const draftId = await saveMediaDraft(makeFile('no-set.mp4'))
    const result = await reimportSet(draftId, makeJson())
    expect(result.created).toBe(true)
    expect((await getCourse(draftId))!.segments.length).toBe(3)
    await expect(reimportSet('ghost', makeJson())).rejects.toBeInstanceOf(RepoError)
  })

  it('并发交错（两标签时序）：saveAttempt 落在「读 segments → 写回」窗口内 → 记账不被过期行覆盖', async () => {
    const { mediaId } = await importThree()
    const s0 = await segByIndex(mediaId, 0)
    const s1 = await segByIndex(mediaId, 1)
    await updateSegmentText(s1.id, 'Second edited.')

    // 两标签时序注入：劫持 db.transaction，在 reimportSet 首次对 segments 发起 getAll 的当口
    // 放行另一标签的 saveAttempt。fake-indexeddb 对重叠 store 按事务创建序串行执行（setImmediate
    // 宏任务驱动，本测试的微任务门必落在其前）——「只读事务读 + 写事务写」的旧实现里该
    // saveAttempt 必然排在读之后、写回之前，其记账被过期行覆盖；单事务实现读写在同一事务内，
    // 无论谁先提交记账都保留。
    const db = await getDb()
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const origTransaction = db.transaction.bind(db)
    let hooked = false
    ;(db as unknown as { transaction: unknown }).transaction = (names: string[], mode: IDBTransactionMode) => {
      const tx = origTransaction(names as StoreName[], mode)
      if (!hooked && names.includes(STORE.segments)) {
        hooked = true
        const origObjectStore = tx.objectStore.bind(tx)
        ;(tx as unknown as { objectStore: IDBTransaction['objectStore'] }).objectStore = (name: StoreName) => {
          const store = origObjectStore(name)
          if (name !== STORE.segments) return store
          const origIndex = store.index.bind(store)
          ;(store as unknown as { index: IDBObjectStore['index'] }).index = (indexName: string) => {
            const idx = origIndex(indexName)
            const origGetAll = idx.getAll.bind(idx)
            ;(idx as unknown as { getAll: IDBIndex['getAll'] }).getAll = (...args: Parameters<IDBIndex['getAll']>) => {
              release?.()
              release = null
              return origGetAll(...args)
            }
            return idx
          }
          return store
        }
      }
      return tx
    }

    const fresh = makeJson([
      { index: 0, startMs: 1_100, endMs: 4_100, text: 'This is the first one v2.', source: 'asr' },
      { index: 1, startMs: 5_000, endMs: 9_000, text: 'Second v2.', source: 'asr' },
      { index: 2, startMs: 10_000, endMs: 14_000, text: 'Third v2.', source: 'asr' },
    ])
    const reimportP = reimportSet(mediaId, fresh)
    await gate // 窗口打开：reimport 已对 segments 发起首次读取
    const attemptP = saveAttempt({
      segmentId: s0.id,
      mode: 'cloze',
      wordAttempts: [],
      passed: false,
      hintLevel: 0,
      elapsedMs: 100,
    })
    await Promise.all([reimportP, attemptP])

    const seg = await segByIndex(mediaId, 0)
    expect(seg.attemptsCount).toBe(1) // 并发 saveAttempt 的记账不被过期行覆盖回 0
    expect(seg.status).toBe('attempting') // 状态流转同样不被覆盖回 unstarted
    const attempts = (await rows<AttemptRow>(STORE.attempts)).filter((r) => r.segmentId === s0.id)
    expect(attempts).toHaveLength(1)
    expect(seg.text).toBe('This is the first one v2.') // 重导照常生效
    expect((await segByIndex(mediaId, 1)).text).toBe('Second edited.') // 人工修正保留
  })
})

// ---------- exportSetJson roundtrip ----------

describe('exportSetJson（U10 验收 3：导出 roundtrip）', () => {
  it('导出通过 validate；tool=dictbee-web、engine 沿用导入记录、source 如实标 textSource', async () => {
    const { mediaId, setId } = await importWithKnownDuration()
    await updateSegmentText((await segByIndex(mediaId, 1)).id, 'Second edited.')
    await updateSegmentBoundary((await segByIndex(mediaId, 2)).id, { endMs: 14_500 })
    const json = await exportSetJson(setId)
    expect(validateSentenceJson(json).ok).toBe(true)
    expect(json.generator.tool).toBe('dictbee-web')
    expect(json.generator.toolVersion).toBe('0.1.0')
    expect(json.generator.engine).toBe('faster-whisper')
    expect(json.media).toEqual({ fileName: '1.mp4', durationMs: MEDIA_MS, sizeBytes: 4, fileHash: 'sha256:abc' }) // media 块取素材行实值（测试文件 4 字节）
    expect(json.options).toEqual({ gapMs: 600, maxWords: 30, maxSec: 20, minWords: 3 })
    expect(json.sentences.map((s) => [s.index, s.source, s.text, s.endMs])).toEqual([
      [0, 'asr', 'This is the first one.', 4_000],
      [1, 'user', 'Second edited.', 9_000],
      [2, 'asr', 'Third and final.', 14_500], // 只调过边界的句导出 source 仍 asr（如实标 textSource）
    ])
  })

  it('roundtrip：导出 → 导入新课程 → 逐句文本/时间一致', async () => {
    const { mediaId, setId } = await importWithKnownDuration()
    await updateSegmentText((await segByIndex(mediaId, 0)).id, 'First edited.')
    const exported = await exportSetJson(setId)
    const { mediaId: id2 } = await importCourse(makeFile('copy.mp4'), exported)
    const c1 = await getCourse(mediaId)
    const c2 = await getCourse(id2)
    expect(c2!.segments.map((s) => [s.index, s.startMs, s.endMs, s.text])).toEqual(
      c1!.segments.map((s) => [s.index, s.startMs, s.endMs, s.text]),
    )
    expect(c2!.segments[0].textSource).toBe('user')
  })

  it('课程不存在 → RepoError', async () => {
    await expect(exportSetJson('ghost')).rejects.toBeInstanceOf(RepoError)
  })
})

// ---------- confirmSet / 级联删除 ----------

describe('confirmSet 与级联删除', () => {
  it('confirmSet 置位；未知 setId 拒绝', async () => {
    const { mediaId } = await importThree()
    expect((await getCourse(mediaId))!.set!.confirmed).toBe(false)
    expect((await confirmSet(mediaId)).confirmed).toBe(true)
    expect((await getCourse(mediaId))!.set!.confirmed).toBe(true)
    await expect(confirmSet('ghost')).rejects.toBeInstanceOf(RepoError)
  })

  it('删除课程：单事务级联，media/sets/segments/attempts 全空，settings 不受影响', async () => {
    const { mediaId } = await importThree()
    await saveAttempt({ segmentId: (await segByIndex(mediaId, 0)).id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 10 })
    await setSetting('maskOn', false)
    await deleteMedia(mediaId)
    expect(await rows(STORE.media)).toEqual([])
    expect(await rows(STORE.sets)).toEqual([])
    expect(await rows(STORE.segments)).toEqual([])
    expect(await rows(STORE.attempts)).toEqual([])
    expect(await getSetting('maskOn')).toBe(false)
    expect(await getCourse(mediaId)).toBeNull()
  })

  it('删除不存在的素材 → RepoError', async () => {
    await expect(deleteMedia('ghost')).rejects.toBeInstanceOf(RepoError)
  })
})

// ---------- resetSegment（U11 错句重练） ----------

describe('resetSegment（U11 错句重练）', () => {
  it('given-up 句重置 → attempting、lastActiveAt 更新；attempts 历史与记账不动；nextSegment 重新命中', async () => {
    const { setId } = await importThree()
    const seg0 = await segByIndex(setId, 0)
    const seg1 = await segByIndex(setId, 1)
    await saveAttempt({ segmentId: seg0.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 10 })
    await saveAttempt({ segmentId: seg1.id, mode: 'cloze', wordAttempts: [], passed: false, hintLevel: 4, elapsedMs: 20 })
    // 句 0 终态（passed）、句 1 终态（given-up）→ 落点只剩句 2
    expect(await nextSegment(setId)).toMatchObject({ index: 2 })
    const before = (await segByIndex(setId, 1)).attemptsCount
    const reset = await resetSegment(seg1.id)
    expect(reset.status).toBe('attempting')
    expect(reset.lastActiveAt).toBeGreaterThan(0)
    expect(reset.attemptsCount).toBe(before) // 记账是历史口径，不回溯
    expect(reset.firstTryPass).toBe(false) // H4 失败历史保留 → 无一次过证据
    const afterRows = (await rows<AttemptRow>(STORE.attempts)).filter((a) => a.segmentId === seg1.id)
    expect(afterRows).toHaveLength(1) // 历史不删除
    expect(await nextSegment(setId)).toMatchObject({ index: 1 }) // 重置回非终态 → 落点命中
  })

  it('passed 句重置 → attempting（可重练）；再练一次 = 追加新 seq', async () => {
    const { setId } = await importThree()
    const seg = await segByIndex(setId, 0)
    await saveAttempt({ segmentId: seg.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 10 })
    await resetSegment(seg.id)
    expect((await segByIndex(setId, 0)).status).toBe('attempting')
    await saveAttempt({ segmentId: seg.id, mode: 'cloze', wordAttempts: [], passed: true, hintLevel: 0, elapsedMs: 10 })
    const seqs = (await rows<AttemptRow>(STORE.attempts))
      .filter((a) => a.segmentId === seg.id)
      .map((a) => a.seq)
    expect(seqs).toEqual([1, 2]) // 重练 = 新 seq，历史原样
  })

  it('句子不存在 → RepoError', async () => {
    await expect(resetSegment('ghost')).rejects.toBeInstanceOf(RepoError)
  })
})

// ---------- settings ----------

describe('settings get/set（§3.2 KV）', () => {
  it('默认值 + 单键/批量写入往返', async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS)
    expect(DEFAULT_SETTINGS.normRules.n3).toBe(false) // 一体一槽口径：N3 缩写展开默认关
    expect(DEFAULT_SETTINGS.defaultMode).toBe('free-text') // D9 整句默认（B1 批次翻转）
    await setSetting('loopTimes', 5)
    expect(await getSetting('loopTimes')).toBe(5)
    expect((await getSettings()).loopTimes).toBe(5)
    expect((await getSettings()).normRules).toEqual(DEFAULT_SETTINGS.normRules) // 未写的键保持默认
    await setSettings({ autoSubmit: false, defaultMode: 'cloze' }) // 批量写非默认值
    const after = await getSettings()
    expect(after.autoSubmit).toBe(false)
    expect(after.defaultMode).toBe('cloze')
  })

  it('默认记录 defaultMode = free-text（老记录缺键时 getSettings 合并补新默认）', async () => {
    expect(DEFAULT_SETTINGS.defaultMode).toBe('free-text')
    expect(await getSetting('defaultMode')).toBe('free-text')
    expect((await getSettings()).defaultMode).toBe('free-text')
  })

  it('单键写入 defaultMode = free-text 后 getSettings 回读一致', async () => {
    await setSetting('defaultMode', 'free-text')
    expect(await getSetting('defaultMode')).toBe('free-text')
    const all = await getSettings()
    expect(all.defaultMode).toBe('free-text')
    expect(all.loopTimes).toBe(DEFAULT_SETTINGS.loopTimes) // 未写的键不受影响
  })

  it('读出的 settings 与默认值互不污染（深浅拷贝）', async () => {
    const mine = await getSettings()
    mine.normRules.n6 = false
    expect((await getSettings()).normRules.n6).toBe(true)
    expect(DEFAULT_SETTINGS.normRules.n6).toBe(true)
  })
})
