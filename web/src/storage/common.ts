/**
 * storage 内部共享件（非公开 API 面）：RepoError / 句单校验断言 / 行级读取辅助 /
 * 建课与段 id 生成 / 配对警告 / 结果类型。repo.ts 与 editing.ts 共用；上层只应 import repo.ts。
 */
import { validateSentenceJson } from '../core/sentences'
import type { Sentence, SentenceJson } from '../core/sentences'
import { STORE, allByIndex, delRow, getRow, putRow, withTransaction } from './db'
import type { AttemptRow, MediaRow, SegmentRow, SetRow } from './db'
import { HASH_PREFIX, HASH_WHOLE_FILE_BYTES, LEGACY_WHOLE_HASH_MAX_BYTES, wholeFileHash } from './fingerprint'

/** 仓储层业务错误：errors 为人话明细（NFR-3），message 为拼接串 */
export class RepoError extends Error {
  readonly errors: string[]
  constructor(errors: string[]) {
    super(errors.join('；'))
    this.name = 'RepoError'
    this.errors = errors
  }
}

/** 导入 / 重导 / 导出共用同一校验（§3.1：导出前同一校验生效） */
export function assertValidSentenceJson(json: SentenceJson): void {
  const result = validateSentenceJson(json)
  if (!result.ok) throw new RepoError(result.errors)
}

/** §3.1 配对容差：句单时长 vs 媒体时长 */
export const SET_TOLERANCE_MS = 2000
/** §3.2 重导句数差异警告阈值（±30% 以上建议改走新建课程） */
export const REIMPORT_WARN_RATIO = 0.3

/** §3.1 配对校验：超差给警告但允许继续（硬拒绝只在 validateSentenceJson） */
export async function pairingWarnings(
  media: Pick<MediaRow, 'durationMs' | 'fileHash' | 'sizeBytes' | 'blob'>,
  json: SentenceJson,
): Promise<string[]> {
  const warnings: string[] = []
  if (media.durationMs > 0 && Math.abs(json.media.durationMs - media.durationMs) > SET_TOLERANCE_MS) {
    warnings.push(
      `句单时长 ${json.media.durationMs}ms 与视频时长 ${media.durationMs}ms 相差超过 ${SET_TOLERANCE_MS}ms，请确认配对`,
    )
  }
  const hashWarning = await hashMismatchWarning(media, json.media)
  if (hashWarning) warnings.push(hashWarning)
  return warnings
}

const HASH_DISPLAY_HEX = 12

const shortHash = (h: string) =>
  h.length > HASH_PREFIX.length + HASH_DISPLAY_HEX
    ? `${h.slice(0, HASH_PREFIX.length + HASH_DISPLAY_HEX)}…`
    : h

async function hashMismatchWarning(
  media: Pick<MediaRow, 'fileHash' | 'sizeBytes' | 'blob'>,
  jsonMedia: SentenceJson['media'],
): Promise<string | null> {
  const jsonHash = jsonMedia.fileHash
  if (!media.fileHash || !jsonHash || media.fileHash === jsonHash) return null
  const mismatch = () => {
    console.warn('[dictbee] 句单 fileHash 与媒体指纹不一致', {
      json: jsonHash,
      media: media.fileHash,
      sizeBytes: media.sizeBytes,
    })
    return `句单指纹与当前视频不一致（句单 ${shortHash(jsonHash)} ≠ 视频 ${shortHash(media.fileHash!)}），句单可能来自其他视频`
  }
  if (jsonMedia.sizeBytes !== media.sizeBytes || media.sizeBytes <= HASH_WHOLE_FILE_BYTES) return mismatch()
  if (media.sizeBytes > LEGACY_WHOLE_HASH_MAX_BYTES) {
    console.warn('[dictbee] 媒体超过 256 MiB，跳过旧句单整文件核对，保留指纹警告', { sizeBytes: media.sizeBytes })
    return mismatch()
  }
  const whole = await wholeFileHash(media.blob).catch((e) => {
    console.warn('[dictbee] 整文件指纹核对失败，保留指纹警告', e)
    return undefined
  })
  return whole === jsonHash ? null : mismatch()
}

export async function getMediaRow(mediaId: string): Promise<MediaRow | undefined> {
  return withTransaction([STORE.media], 'readonly', (tx) => getRow<MediaRow>(tx, STORE.media, mediaId))
}

export async function getSetRow(setId: string): Promise<SetRow | undefined> {
  return withTransaction([STORE.sets], 'readonly', (tx) => getRow<SetRow>(tx, STORE.sets, setId))
}

export async function getSetByMediaId(mediaId: string): Promise<SetRow | undefined> {
  const sets = await withTransaction([STORE.sets], 'readonly', (tx) =>
    allByIndex<SetRow>(tx, STORE.sets, 'mediaId', mediaId),
  )
  return sets[0] // 每媒体 1 个生效句单（§0：不做多 Set 管理）
}

export function getSegmentsOfSetInTx(tx: IDBTransaction, setId: string): Promise<SegmentRow[]> {
  return allByIndex<SegmentRow>(tx, STORE.segments, 'setId', setId).then((rows) =>
    rows.sort((a, b) => a.index - b.index),
  )
}

export async function getSegmentsOfSet(setId: string): Promise<SegmentRow[]> {
  return withTransaction([STORE.segments], 'readonly', (tx) => getSegmentsOfSetInTx(tx, setId))
}

/** 人工修正句（重跑解析永不覆盖，§3.2 不变量）：textSource=user 或 boundaryAdjusted=true */
export function isManuallyFixed(seg: Pick<SegmentRow, 'textSource' | 'boundaryAdjusted'>): boolean {
  return seg.textSource === 'user' || seg.boundaryAdjusted
}

/**
 * 段 id = `${setId}:${index}`（§3.1）；拆并插入的新段用 `.n` 后缀保唯一。
 * id 一经生成永不变（attempts.segmentId 外键稳定，Attempt 历史不悬空），拆并只重排 index。
 */
export function uniqueSegmentId(setId: string, index: number, taken: ReadonlySet<string>): string {
  const base = `${setId}:${index}`
  if (!taken.has(base)) return base
  let n = 1
  while (taken.has(`${base}.${n}`)) n++
  return `${base}.${n}`
}

/** JSON 句 → SegmentRow（v2）：outcome=null。 */
export function segmentFromJson(setId: string, mediaId: string, s: Sentence): SegmentRow {
  const row: SegmentRow = {
    id: `${setId}:${s.index}`,
    setId,
    mediaId,
    index: s.index,
    startMs: s.startMs,
    endMs: s.endMs,
    text: s.text,
    textSource: s.source,
    boundaryAdjusted: false,
    confidence: s.confidence,
    outcome: null,
    lastActiveAt: 0, // 0 = 尚未练习；home「最近练习」按此排序
  }
  if (s.groupId !== undefined) {
    row.groupId = s.groupId
    row.partIndex = s.partIndex
    row.partCount = s.partCount
  }
  return row
}

/**
 * 同语法句组标记重算（拆并/重导后调用，rows 需 index 升序）：按 groupId 两遍扫描——
 * 一遍数同组段数（partCount），一遍按出现顺序赋 partIndex。同组段在导入产物里相邻，
 * 本函数不依赖相邻性，拆并插行/删行后依然成立。
 * 组内只剩一段（同组段并回 / 跨组并句带走同组其余段）→ 整组标记清空，与 CLI
 * 「整段未拆的语法句不设」对齐（取舍：不保留 groupId 作来源痕迹，保证导出物与
 * CLI 产物同构；UI 各处都只在 partCount>1 时消费组标记，清空无信息损失）。
 */
export function recountPartMarks(rows: SegmentRow[]): void {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.groupId !== undefined) counts.set(r.groupId, (counts.get(r.groupId) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  for (const r of rows) {
    const total = r.groupId !== undefined ? counts.get(r.groupId) ?? 0 : 0
    if (r.groupId === undefined || total <= 1) {
      delete r.groupId
      delete r.partIndex
      delete r.partCount
      continue
    }
    const n = (seen.get(r.groupId) ?? 0) + 1
    seen.set(r.groupId, n)
    r.partIndex = n
    r.partCount = total
  }
}

/** 建课：set + segments 同一事务写入；setId = mediaId（每媒体 1 个生效句单） */
export async function createSetAndSegments(media: MediaRow, json: SentenceJson): Promise<SetRow> {
  const now = Date.now()
  const set: SetRow = {
    id: media.id,
    mediaId: media.id,
    format: json.format,
    version: json.version,
    generator: { ...json.generator },
    // validateSentenceJson 已保证 v2 options。
    options: { ...json.options },
    sentenceCount: json.sentences.length,
    confirmed: false, // 解析完成 = 待核对（§3.2 ★主流程更新）
    createdAt: now,
    lastActiveAt: now,
  }
  const segments = json.sentences.map((s) => segmentFromJson(set.id, media.id, s))
  await withTransaction([STORE.sets, STORE.segments], 'readwrite', async (tx) => {
    await putRow(tx, STORE.sets, set)
    for (const seg of segments) await putRow(tx, STORE.segments, seg)
  })
  return set
}

/** 拆并/重导后同步 set 句数与活跃时间（tx 内调用） */
export async function bumpSetStats(tx: IDBTransaction, setId: string, sentenceCount: number): Promise<void> {
  const set = await getRow<SetRow>(tx, STORE.sets, setId)
  if (!set) return
  await putRow(tx, STORE.sets, { ...set, sentenceCount, lastActiveAt: Date.now() })
}

/**
 * 删除单句及其全部听写记录（同一事务）。适用：并句中被并的句、重导被移除的句、课程级联删除。
 * 听写记录不可变约束的是「句仍存在时的历史」（不重写输入、不回溯重判）；句本身被结构性删除时，
 * 其 attempts 随句清理 —— 否则课程级联删除后 attempts store 残留孤儿，违反 U3「级联删除后全空」验收。
 */
export async function deleteSegmentInTx(tx: IDBTransaction, segmentId: string): Promise<void> {
  const attempts = await allByIndex<AttemptRow>(tx, STORE.attempts, 'segmentId', segmentId)
  for (const attempt of attempts) await delRow(tx, STORE.attempts, attempt.id)
  await delRow(tx, STORE.segments, segmentId)
}

// ---------- 结果类型（repo / editing 共用契约） ----------

export interface ImportCourseResult {
  mediaId: string
  setId: string
  /** true = 新建课程；false = 命中已有 set（走 reimportSet 保留人工修正） */
  created: boolean
  /** §3.1 配对警告（时长超差 / fileHash 不匹配）：可继续，UI 负责呈现 */
  warnings: string[]
}

export interface ReimportResult extends ImportCourseResult {
  /** 保留人工修正（文本或边界）的句数 */
  kept: number
  /** 按新 JSON 更新的未修正句数 */
  updated: number
  /** 新 JSON 多出而追加的句数 */
  added: number
  /** 新 JSON 缺失而删除的未修正句数（已人工修正的句永不删） */
  removed: number
}
