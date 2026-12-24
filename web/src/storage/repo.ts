/**
 * 仓储层公开 API（docs/design/mvp.md §6 U3）。
 * 句单编辑/重导/导出（U10 消费）在 ./editing.ts、设置 KV 在 ./settings.ts，
 * 均经本模块 re-export —— 上层唯一 import 面即 `storage/repo`。
 *
 * 不变量（§3.2）：Attempt 只插入不更新不删除（重练 = 新 seq）；答案编辑不回溯历史 attempt；
 * 删除课程 = 单事务级联 media→sets→segments→attempts；segments.status 仅四事件流转
 * （首次提交 unstarted→attempting、判定通过→passed、看答案/看一眼→given-up、用户跳过→skipped）。
 */
import { computeFirstTryPass } from '../core/judge'
import { normalizeMaskRect } from '../core/mask-rect'
import type { SentenceJson } from '../core/sentences'
import type { MaskRect, WordAttempt } from '../core/types'
import { STORE, allByIndex, allRows, delRow, getRow, putRow, withTransaction } from './db'
import type { AttemptMode, AttemptRow, MediaRow, SegmentRow, SegmentStatus, SetRow } from './db'
import { RepoError, assertValidSentenceJson, createSetAndSegments, deleteSegmentInTx, getMediaRow, getSegmentsOfSet, getSetByMediaId, pairingWarnings } from './common'
import type { ImportCourseResult } from './common'
import { reimportSet } from './editing'

export { RepoError } from './common'
export * from './editing'
export * from './settings'

// ---------- media 草稿与导入（U6 消费） ----------

export interface MediaDraftMeta {
  /** <video> 元数据读出的时长（ms）；未知 = 0（跳过配对时长校验） */
  durationMs?: number
  fileHash?: string
}

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/** §3.2 次级匹配容差：fileName 相同且时长差 ≤2s 视为同一 media（fileHash 缺失时） */
const MEDIA_DUP_DURATION_MS = 2000

/**
 * 与既有 media 行是否同一素材（§3.2 重导口径，saveMediaDraft 去重用）：
 * fileHash 双方都有 → 唯一裁决（不等即不同文件，即使文件名与时长都一样）；
 * hash 缺失 → 退到 fileName 相同 + 时长差 ≤2s（任一方时长未知(0) 跳过时长校验，
 * 与 pairingWarnings 的「0 = 未知」口径一致）。
 */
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

/**
 * 解析启动即落 media 草稿（U6：home 卡片即刻可显示；kind 由 mime 推导）。
 * 同一素材再次导入（fileHash 相同，或 hash 缺失时 fileName+时长差 ≤2s，§3.2）→
 * 不新建行（整份 blob 不重复落库、home 不出重复课卡），返回既有 id 并顺手补齐后读到的
 * 时长 / 哈希；上层 importCourse 用该 id 命中已有 set 时走 reimportSet（人工修正保留）。
 */
export async function saveMediaDraft(file: File, meta: MediaDraftMeta = {}): Promise<string> {
  const row: MediaRow = {
    id: newId(),
    fileName: file.name,
    kind: file.type.startsWith('audio/') ? 'audio' : 'video',
    mime: file.type,
    durationMs: meta.durationMs ?? 0,
    sizeBytes: file.size,
    blob: file,
    fileHash: meta.fileHash,
    createdAt: Date.now(),
  }
  return withTransaction([STORE.media], 'readwrite', async (tx) => {
    const existing = await allRows<MediaRow>(tx, STORE.media)
    const dup = existing.find((m) => isSameMedia(m, file.name, meta))
    if (!dup) {
      await putRow(tx, STORE.media, row)
      return row.id
    }
    // maskRect 不在 patch 范围：同素材重导沿用既有遮挡区（唯一写入口 setMediaMaskRect）
    const patched: MediaRow = { ...dup }
    if (patched.durationMs === 0 && (meta.durationMs ?? 0) > 0) patched.durationMs = meta.durationMs ?? 0
    if (patched.fileHash === undefined && meta.fileHash !== undefined) patched.fileHash = meta.fileHash
    if (patched.durationMs !== dup.durationMs || patched.fileHash !== dup.fileHash) {
      await putRow(tx, STORE.media, patched)
    }
    return dup.id
  })
}

/**
 * 设置/清除听写遮挡区（media.maskRect 的唯一写入口）。
 * null = 清除（delete 字段，听写时画面不遮挡）；非法坐标整体拒绝、不落半写状态。
 */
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

/**
 * 导入课程（§6 U3）：input = 视频文件（先落草稿再建课）或已有 mediaId（解析完成回填句单）。
 * 同一 media 已有课程 → 转入 reimportSet（人工修正保留，§3.2 不变量）。
 * 非法句单整体拒绝、不落任何行（NFR-3）；setId = mediaId（每媒体 1 个生效句单）。
 */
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
  await createSetAndSegments(media, json)
  return { mediaId, setId: media.id, created: true, warnings }
}

// ---------- 读 ----------

export interface Course {
  media: MediaRow
  /** 解析中草稿（saveMediaDraft 之后、句单未建）为 null */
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

/** home 课时卡素材列表，最近导入在前 */
export async function listMedia(): Promise<MediaRow[]> {
  const rows = await withTransaction([STORE.media], 'readonly', (tx) => allRows<MediaRow>(tx, STORE.media))
  return rows.sort((a, b) => b.createdAt - a.createdAt)
}

// ---------- 练习与状态（U8/U9 消费） ----------

export interface AttemptInput {
  segmentId: string
  mode: AttemptMode
  wordAttempts: WordAttempt[]
  passed: boolean
  /** 本句最高提示档 0–4（H1 免费=0；H4 看一眼=4 → 句转 given-up） */
  hintLevel: number
  hintKind?: 'text' | 'video-peek'
  elapsedMs: number
  /** 可注入时间（测试用），默认 Date.now() */
  at?: number
}

const sumMiss = (wordAttempts: readonly WordAttempt[]): number =>
  wordAttempts.reduce((n, w) => n + w.missCount, 0)

/** saveAttempt 触发的状态事件（§3.2 四事件中的三个；「用户跳过」走 updateSegment） */
function statusAfterAttempt(
  current: SegmentStatus,
  passed: boolean,
  hintLevel: number,
  hintKind?: AttemptInput['hintKind'],
): SegmentStatus {
  // 看答案/看一眼 → given-up，先于通过判定（§3.2 四事件口径：看一眼 = 看到答案 = 放弃，
  // 无论当时槽位是否全对——H4 揭示整句与视频看一眼同理，判定页徽章同此口径）
  if (hintLevel >= 4 || hintKind === 'video-peek') return 'given-up'
  if (passed) return 'passed' // 判定通过（→passed）
  return current === 'unstarted' ? 'attempting' : current // 首次提交（unstarted→attempting）
}

/**
 * 记一次练习（Attempt 不可变：只插入；重练 = 新 seq）。
 * 同事务更新 segment 记账：attemptsCount/hintsUsed/lastActiveAt、状态流转、
 * firstTryPass（D2 口径 = 首个 passed 的 attempt 且 hintLevel==0，复用 core/judge）。
 */
export async function saveAttempt(input: AttemptInput): Promise<AttemptRow> {
  return withTransaction([STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, input.segmentId)
    if (!seg) throw new RepoError([`找不到句子 ${input.segmentId}，无法记录练习`])
    const prior = await allByIndex<AttemptRow>(tx, STORE.attempts, 'segmentId', input.segmentId)
    prior.sort((x, y) => x.seq - y.seq)
    const at = input.at ?? Date.now()
    const row: AttemptRow = {
      id: `${input.segmentId}#${prior.length + 1}`,
      segmentId: input.segmentId,
      seq: prior.length + 1,
      mode: input.mode,
      wordAttempts: input.wordAttempts.map((w) => ({ ...w })),
      passed: input.passed,
      hintLevel: input.hintLevel,
      hintKind: input.hintKind,
      elapsedMs: input.elapsedMs,
      at,
    }
    await putRow(tx, STORE.attempts, row)
    const outcomes = [
      ...prior.map((a) => ({ passed: a.passed, hintLevel: a.hintLevel, missCount: sumMiss(a.wordAttempts) })),
      { passed: input.passed, hintLevel: input.hintLevel, missCount: sumMiss(input.wordAttempts) },
    ]
    const next: SegmentRow = {
      ...seg,
      status: statusAfterAttempt(seg.status, input.passed, input.hintLevel, input.hintKind),
      attemptsCount: seg.attemptsCount + 1,
      firstTryPass: seg.firstTryPass === true ? true : computeFirstTryPass(outcomes),
      hintsUsed: seg.hintsUsed + (input.hintLevel > 0 ? 1 : 0),
      lastActiveAt: at,
    }
    await putRow(tx, STORE.segments, next)
    return row
  })
}

export interface SegmentPatch {
  /** 状态流转：看答案 given-up / 跳过 skipped / 重练 attempting；通过与提交走 saveAttempt */
  status?: SegmentStatus
  confidence?: number
  lastActiveAt?: number
}

/**
 * 句级通用更新（白名单）：text/textSource 走 updateSegmentText、startMs/endMs 走
 * updateSegmentBoundary；attemptsCount/firstTryPass/hintsUsed 只由 saveAttempt 记账；
 * id/setId/mediaId/index 只由导入与拆并维护 —— 编译层挡住越权 patch。
 */
export async function updateSegment(id: string, patch: SegmentPatch): Promise<SegmentRow> {
  return withTransaction([STORE.segments], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, id)
    if (!seg) throw new RepoError([`找不到句子 ${id}（updateSegment）`])
    const next: SegmentRow = { ...seg, ...patch }
    await putRow(tx, STORE.segments, next)
    return next
  })
}

const TERMINAL: readonly SegmentStatus[] = ['passed', 'given-up', 'skipped']

/** FR-5.3：进入听写定位「首个非终态句」（index 升序）；全部终态 → null */
export async function nextSegment(setId: string): Promise<SegmentRow | null> {
  const segments = await getSegmentsOfSet(setId)
  return segments.find((s) => !TERMINAL.includes(s.status)) ?? null
}

// ---------- 课程级操作 ----------

/** 「确认句单」（U10 主流程出口）：confirmed=true；reimportSet 会重置回 false */
export async function confirmSet(setId: string): Promise<SetRow> {
  return withTransaction([STORE.sets], 'readwrite', async (tx) => {
    const set = await getRow<SetRow>(tx, STORE.sets, setId)
    if (!set) throw new RepoError([`找不到课程 ${setId}，无法确认句单`])
    const next: SetRow = { ...set, confirmed: true, lastActiveAt: Date.now() }
    await putRow(tx, STORE.sets, next)
    return next
  })
}

/** 删除课程（§3.2 不变量）：media→sets→segments→attempts 单事务级联（按设计的索引走 sets.mediaId → segments.setId → attempts.segmentId） */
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
