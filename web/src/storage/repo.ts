/**
 * 仓储层公开 API（v2）。句单编辑/重导/导出在 ./editing.ts（经本模块 re-export）；
 * 设置 KV 在 ./settings.ts。v2 听写状态事实源是 segments.outcome。
 */
import { normalizeMaskRect } from '../core/mask-rect'
import type { SentenceJson } from '../core/sentences'
import type { MaskRect, Outcome, WordAttempt } from '../core/types'
import { STORE, allByIndex, allRows, delRow, getRow, putRow, withTransaction } from './db'
import type { AttemptRow, MediaKind, MediaRow, SegmentRow, SetRow } from './db'
import {
  RepoError,
  assertValidSentenceJson,
  createSetAndSegments,
  deleteSegmentInTx,
  getMediaRow,
  getSegmentsOfSet,
  getSetByMediaId,
  pairingWarnings,
} from './common'
import type { ImportCourseResult } from './common'
import { reimportSet } from './editing'

export { RepoError } from './common'
export * from './editing'
export * from './settings'

// ---------- media 草稿与导入 ----------

export interface MediaDraftMeta {
  /** 调用方已探测出的媒体形态；未传时按 MIME 推导。 */
  kind?: MediaKind
  /** <video> 元数据读出的时长（ms）；未知 = 0。 */
  durationMs?: number
  fileHash?: string
}

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/** fileName 相同且时长差 ≤2s 视为同一 media（fileHash 缺失时的次级匹配）。 */
const MEDIA_DUP_DURATION_MS = 2000
const MEDIA_HASH_WHOLE_FILE_BYTES = 4 * 1024 * 1024
const MEDIA_HASH_SAMPLE_BYTES = 1024 * 1024
let hashUnavailableWarned = false

const bytesToHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** 大文件抽样指纹：sizeLe64 || 头 1MiB || 中间 1MiB || 尾 1MiB；小文件整文件参与摘要。 */
async function sampleFileBytes(file: File): Promise<ArrayBuffer> {
  const [head, middle, tail] = await Promise.all([
    file.slice(0, MEDIA_HASH_SAMPLE_BYTES).arrayBuffer(),
    file
      .slice(Math.floor((file.size - MEDIA_HASH_SAMPLE_BYTES) / 2), Math.floor((file.size - MEDIA_HASH_SAMPLE_BYTES) / 2) + MEDIA_HASH_SAMPLE_BYTES)
      .arrayBuffer(),
    file.slice(file.size - MEDIA_HASH_SAMPLE_BYTES).arrayBuffer(),
  ])
  const sizePrefix = new ArrayBuffer(8)
  new DataView(sizePrefix).setBigUint64(0, BigInt(file.size), true)
  const bytes = new Uint8Array(sizePrefix.byteLength + head.byteLength + middle.byteLength + tail.byteLength)
  bytes.set(new Uint8Array(sizePrefix), 0)
  bytes.set(new Uint8Array(head), sizePrefix.byteLength)
  bytes.set(new Uint8Array(middle), sizePrefix.byteLength + head.byteLength)
  bytes.set(new Uint8Array(tail), sizePrefix.byteLength + head.byteLength + middle.byteLength)
  return bytes.buffer
}

async function computeFileHash(file: File): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    if (!hashUnavailableWarned) {
      hashUnavailableWarned = true
      console.warn('[dictbee] 非安全来源无法计算内容指纹，按文件名 + 时长去重')
    }
    return undefined
  }
  const data = file.size <= MEDIA_HASH_WHOLE_FILE_BYTES
    ? await file.arrayBuffer()
    : await sampleFileBytes(file)
  const digest = await subtle.digest('SHA-256', data)
  return `sha256:${bytesToHex(digest)}`
}

function isSameMedia(
  row: Pick<MediaRow, 'fileName' | 'durationMs' | 'fileHash'>,
  fileName: string,
  meta: MediaDraftMeta,
): boolean {
  if (row.fileHash !== undefined && meta.fileHash !== undefined) return row.fileHash === meta.fileHash
  if (row.fileName !== fileName) return false
  const dur = meta.durationMs ?? 0
  if (row.durationMs > 0 && dur > 0 && Math.abs(row.durationMs - dur) > MEDIA_DUP_DURATION_MS) return false
  return true
}

export async function saveMediaDraft(file: File, meta: MediaDraftMeta = {}): Promise<string> {
  const fileHash = meta.fileHash ?? (await computeFileHash(file))
  const row: MediaRow = {
    id: newId(),
    fileName: file.name,
    kind: meta.kind ?? (file.type.startsWith('audio/') ? 'audio' : 'video'),
    mime: file.type,
    durationMs: meta.durationMs ?? 0,
    sizeBytes: file.size,
    blob: file,
    fileHash,
    createdAt: Date.now(),
  }
  return withTransaction([STORE.media], 'readwrite', async (tx) => {
    const existing = await allRows<MediaRow>(tx, STORE.media)
    const dup = existing.find((m) => isSameMedia(m, file.name, { ...meta, fileHash }))
    if (!dup) {
      await putRow(tx, STORE.media, row)
      return row.id
    }
    const patched: MediaRow = { ...dup }
    if (patched.durationMs === 0 && (meta.durationMs ?? 0) > 0) patched.durationMs = meta.durationMs ?? 0
    if (patched.fileHash === undefined) patched.fileHash = fileHash
    if (patched.durationMs !== dup.durationMs || patched.fileHash !== dup.fileHash) {
      await putRow(tx, STORE.media, patched)
    }
    return dup.id
  })
}

export async function setMediaMaskRect(mediaId: string, maskRect: MaskRect | null): Promise<void> {
  await withTransaction([STORE.media], 'readwrite', async (tx) => {
    const row = await getRow<MediaRow>(tx, STORE.media, mediaId)
    if (!row) throw new RepoError([`找不到素材 ${mediaId}，无法保存遮挡区`])
    const next: MediaRow = { ...row }
    if (maskRect === null) {
      delete next.maskRect
    } else {
      const norm = normalizeMaskRect(maskRect)
      if (!norm) throw new RepoError(['遮挡区坐标非法：需为 0..1 内的正矩形，且不小于画面的 2%'])
      next.maskRect = norm
    }
    await putRow(tx, STORE.media, next)
  })
}

export async function importCourse(input: File | string, json: SentenceJson): Promise<ImportCourseResult> {
  assertValidSentenceJson(json)
  const mediaId = typeof input === 'string' ? input : await saveMediaDraft(input)
  const media = await getMediaRow(mediaId)
  if (!media) throw new RepoError([`找不到素材 ${mediaId}，无法导入句单`])
  const existing = await getSetByMediaId(mediaId)
  if (existing) {
    const result = await reimportSet(mediaId, json)
    return { mediaId, setId: result.setId, created: false, warnings: result.warnings }
  }
  const warnings = pairingWarnings(media, json)
  // 新建的 media 可能来自刚落盘的 File 草稿（app 内入口是 mediaId 字符串）。
  const sameName = (await listMedia()).some((row) => row.id !== media.id && row.fileName === media.fileName)
  if (sameName) warnings.push('同名文件内容不同：已新建课程，原课程保留')
  await createSetAndSegments(media, json)
  return { mediaId, setId: media.id, created: true, warnings }
}

// ---------- 读 ----------

export interface Course {
  media: MediaRow
  /** 解析中草稿（saveMediaDraft 之后、句单未建）为 null。 */
  set: SetRow | null
  segments: SegmentRow[]
}

export async function getCourse(mediaId: string): Promise<Course | null> {
  const media = await getMediaRow(mediaId)
  if (!media) return null
  const set = (await getSetByMediaId(mediaId)) ?? null
  const segments = set ? await getSegmentsOfSet(set.id) : []
  return { media, set, segments }
}

/** home 课程卡素材列表，最近导入在前（media.createdAt 索引已删，内存排序）。 */
export async function listMedia(): Promise<MediaRow[]> {
  const rows = await withTransaction([STORE.media], 'readonly', (tx) => allRows<MediaRow>(tx, STORE.media))
  return rows.sort((a, b) => b.createdAt - a.createdAt)
}

// ---------- 练习与进度 ----------

export interface AttemptInput {
  segmentId: string
  wordAttempts: WordAttempt[]
  elapsedMs: number
  at?: number
}

/** 检查态「下一句」落库（v2 唯一接口）。 */
export interface AttemptInputV2 extends AttemptInput {
  outcome: Outcome
  extraCount: number
}

/**
 * 记一次听写检查：插 1 行 attempt + 更新 segment.outcome（单事务）。
 * 检查结果不重复落库：调用方必须在检查态「下一句」时才调用。
 */
export async function saveAttempt(input: AttemptInputV2): Promise<AttemptRow> {
  return withTransaction([STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, input.segmentId)
    if (!seg) throw new RepoError([`找不到句子 ${input.segmentId}，无法记录练习`])
    const prior = await allByIndex<AttemptRow>(tx, STORE.attempts, 'segmentId', input.segmentId)
    prior.sort((x, y) => x.seq - y.seq)
    const seq = (prior[prior.length - 1]?.seq ?? 0) + 1
    const at = input.at ?? Date.now()
    const row: AttemptRow = {
      id: `${input.segmentId}#${seq}`,
      segmentId: input.segmentId,
      seq,
      outcome: input.outcome,
      wordAttempts: input.wordAttempts.map((w) => ({ ...w })),
      extraCount: input.extraCount,
      elapsedMs: input.elapsedMs,
      at,
    }
    await putRow(tx, STORE.attempts, row)
    const next: SegmentRow = {
      ...seg,
      outcome: input.outcome,
      lastActiveAt: at,
    }
    await putRow(tx, STORE.segments, next)
    return row
  })
}

/** 续听游标：单游标 = 最近一次中断，记 scopeKey；同范围才续听。不改变听写记录。 */
export async function setCursor(setId: string, segId: string, scopeKey: string): Promise<void> {
  await withTransaction([STORE.sets], 'readwrite', async (tx) => {
    const set = await getRow<SetRow>(tx, STORE.sets, setId)
    if (!set) throw new RepoError([`找不到课程 ${setId}，无法保存续听游标`])
    const next: SetRow = {
      ...set,
      cursor: { segId, scopeKey },
      lastActiveAt: Date.now(),
    }
    await putRow(tx, STORE.sets, next)
  })
}

/** 清除续听游标；不改变听写记录。 */
export async function clearCursor(setId: string): Promise<void> {
  await withTransaction([STORE.sets], 'readwrite', async (tx) => {
    const set = await getRow<SetRow>(tx, STORE.sets, setId)
    if (!set) throw new RepoError([`找不到课程 ${setId}，无法清除续听游标`])
    const next: SetRow = { ...set, lastActiveAt: Date.now() }
    delete next.cursor
    await putRow(tx, STORE.sets, next)
  })
}

// ---------- 课程级操作 ----------

export async function confirmSet(setId: string): Promise<SetRow> {
  return withTransaction([STORE.sets], 'readwrite', async (tx) => {
    const set = await getRow<SetRow>(tx, STORE.sets, setId)
    if (!set) throw new RepoError([`找不到课程 ${setId}，无法确认句单`])
    const next: SetRow = { ...set, confirmed: true, lastActiveAt: Date.now() }
    await putRow(tx, STORE.sets, next)
    return next
  })
}

/** 删除课程：media→sets→segments→attempts 单事务级联。 */
export async function deleteMedia(mediaId: string): Promise<void> {
  await withTransaction([STORE.media, STORE.sets, STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    const media = await getRow<MediaRow>(tx, STORE.media, mediaId)
    if (!media) throw new RepoError([`找不到素材 ${mediaId}，无法删除`])
    const sets = await allByIndex<SetRow>(tx, STORE.sets, 'mediaId', mediaId)
    for (const set of sets) {
      const segments = await allByIndex<SegmentRow>(tx, STORE.segments, 'setId', set.id)
      for (const seg of segments) await deleteSegmentInTx(tx, seg.id)
      await delRow(tx, STORE.sets, set.id)
    }
    await delRow(tx, STORE.media, mediaId)
  })
}
