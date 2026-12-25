/**
 * 句单编辑 / 重导 / 导出 API（v2）。
 * 段 id 一经生成永不变（attempts 外键稳定），拆并只重排 index。
 * 答案 token 序列变化 → outcome=null 并删除该句全部 attempts（C.4 不变量 4）。
 */
import { normalize, tokenize } from '../core/normalize'
import { buildSlots } from '../core/judge'
import { validateSentenceJson } from '../core/sentences'
import type { SentenceJson } from '../core/sentences'
import { STORE, allByIndex, allRows, delRow, getRow, putRow, withTransaction } from './db'
import type { AttemptRow, MediaRow, SegmentRow, SetRow } from './db'
import {
  REIMPORT_WARN_RATIO,
  RepoError,
  assertValidSentenceJson,
  bumpSetStats,
  createSetAndSegments,
  deleteSegmentInTx,
  getMediaRow,
  getSegmentsOfSet,
  getSegmentsOfSetInTx,
  getSetByMediaId,
  getSetRow,
  isManuallyFixed,
  pairingWarnings,
  recountPartMarks,
  segmentFromJson,
  uniqueSegmentId,
} from './common'
import type { ReimportResult } from './common'

const tokenSequence = (text: string): string[] => tokenize(normalize(text))
const EDGE_NON_WORD = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu

/** 错词本展示原词；聚合仍用归一化 token。首尾标点剥掉，词内 ' / - 保留。 */
function originalAnswerWord(text: string, slotIndex: number, fallback: string): string {
  const token = text.trim().split(/\s+/)[slotIndex] ?? ''
  const word = token.replace(EDGE_NON_WORD, '')
  return word || fallback
}

/** 重置单句 v2 进度；deleteAttempts=true 时同事务清空该句练习历史。 */
async function resetSegmentInTx(
  tx: IDBTransaction,
  seg: SegmentRow,
  deleteAttempts = true,
): Promise<SegmentRow> {
  if (deleteAttempts) {
    const attempts = await allByIndex<AttemptRow>(tx, STORE.attempts, 'segmentId', seg.id)
    for (const attempt of attempts) await delRow(tx, STORE.attempts, attempt.id)
  }
  const next: SegmentRow = {
    ...seg,
    outcome: null,
  }
  await putRow(tx, STORE.segments, next)
  return next
}

/** 答案文本编辑：归一化 token 序列变化 → outcome=null + 删 attempts。 */
export async function updateSegmentText(id: string, text: string): Promise<SegmentRow> {
  if (text.trim().length === 0) throw new RepoError(['句文本不能为空'])
  return withTransaction([STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, id)
    if (!seg) throw new RepoError([`找不到句子 ${id}（updateSegmentText）`])
    const tokenChanged =
      JSON.stringify(tokenSequence(seg.text)) !== JSON.stringify(tokenSequence(text))
    const next: SegmentRow = { ...seg, text, textSource: 'user' }
    if (tokenChanged) return resetSegmentInTx(tx, next, true)
    await putRow(tx, STORE.segments, next)
    return next
  })
}

export interface BoundaryPatch {
  startMs?: number
  endMs?: number
}

/**
 * 起止时间编辑（U10 ±100ms 步进 / 数值输入）。校验 0 ≤ start < end ≤ media.durationMs
 * （U3 口径：编辑严于导入的 +2000ms 导出容差）；写 boundaryAdjusted=true。
 */
export async function updateSegmentBoundary(id: string, patch: BoundaryPatch): Promise<SegmentRow> {
  return withTransaction([STORE.segments, STORE.media], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, id)
    if (!seg) throw new RepoError([`找不到句子 ${id}（updateSegmentBoundary）`])
    const media = await getRow<MediaRow>(tx, STORE.media, seg.mediaId)
    if (!media) throw new RepoError([`句子 ${id} 的源素材缺失，无法编辑时间`])
    const startMs = patch.startMs ?? seg.startMs
    const endMs = patch.endMs ?? seg.endMs
    const errors: string[] = []
    if (!Number.isInteger(startMs) || !Number.isInteger(endMs)) errors.push('startMs/endMs 必须是整数毫秒')
    if (startMs < 0) errors.push(`startMs(${startMs}) 不能为负数`)
    if (startMs >= endMs) errors.push(`startMs(${startMs}) 必须 < endMs(${endMs})`)
    if (media.durationMs > 0 && endMs > media.durationMs) errors.push(`endMs(${endMs}) 超出视频时长 ${media.durationMs}ms`)
    if (errors.length > 0) throw new RepoError(errors)
    const next: SegmentRow = { ...seg, startMs, endMs, boundaryAdjusted: true }
    await putRow(tx, STORE.segments, next)
    return next
  })
}

/** 错句重练（Q5）：删除选中句全部 attempts + outcome=null。 */
export async function resetSegments(ids: readonly string[]): Promise<SegmentRow[]> {
  if (ids.length === 0) return []
  return withTransaction([STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    const out: SegmentRow[] = []
    for (const id of ids) {
      const seg = await getRow<SegmentRow>(tx, STORE.segments, id)
      if (!seg) throw new RepoError([`找不到句子 ${id}（resetSegments）`])
      out.push(await resetSegmentInTx(tx, seg, true))
    }
    return out
  })
}

/**
 * 拆句（U10）：在词界 wordIndex（第 wordIndex 个词前）与时间点 splitMs 处把一句拆成两句。
 * 前半保留原 id 与练习历史；后半新 id（`.n` 后缀）从零计数。两句均标 boundaryAdjusted=true，
 * 两句区间拼回原区间，后续句 index 自动重排。
 * 同语法句组标记（CLI v2.1）：两句继承原句 groupId 后按全课重算 partIndex/partCount
 * （拆一组中的一段 → 该组 partCount +1）；原句无组（整句语法句 / 跨组清过组）则两句仍无组
 * ——手工拆分不发明新组，组标记只表达「ASR 断句产出的同一语法句」。
 */
export async function splitSegment(id: string, wordIndex: number, splitMs: number): Promise<[SegmentRow, SegmentRow]> {
  return withTransaction([STORE.segments, STORE.sets, STORE.attempts], 'readwrite', async (tx) => {
    const seg = await getRow<SegmentRow>(tx, STORE.segments, id)
    if (!seg) throw new RepoError([`找不到句子 ${id}（splitSegment）`])
    const words = seg.text.trim().split(/\s+/).filter((w) => w.length > 0)
    if (words.length < 2) throw new RepoError(['该句不足 2 个词，无法拆分'])
    if (!Number.isInteger(wordIndex) || wordIndex < 1 || wordIndex > words.length - 1) {
      throw new RepoError([`拆分词界 wordIndex 必须在 1…${words.length - 1}（收到 ${wordIndex}）`])
    }
    if (!Number.isInteger(splitMs) || splitMs <= seg.startMs || splitMs >= seg.endMs) {
      throw new RepoError([`拆分时间点必须在 (${seg.startMs}, ${seg.endMs}) 开区间内（收到 ${splitMs}）`])
    }
    const existing = await getSegmentsOfSetInTx(tx, seg.setId)
    const takenIds = new Set(existing.map((s) => s.id))
    const halfA: SegmentRow = {
      ...seg,
      text: words.slice(0, wordIndex).join(' '),
      endMs: splitMs,
      boundaryAdjusted: true,
      outcome: null,
    }
    const halfB: SegmentRow = {
      ...seg,
      id: uniqueSegmentId(seg.setId, seg.index, takenIds),
      text: words.slice(wordIndex).join(' '),
      startMs: splitMs,
      boundaryAdjusted: true,
      outcome: null,
      lastActiveAt: 0,
      confidence: undefined,
    }
    const ordered: SegmentRow[] = []
    for (const s of existing) {
      if (s.id === seg.id) {
        ordered.push(halfA, halfB)
        continue
      }
      ordered.push(s)
    }
    ordered.forEach((row, i) => {
      row.index = i
    })
    recountPartMarks(ordered) // 组内拆一段 → 同组各段 partIndex/partCount 重算（两句经 spread 继承 groupId）
    // 前半沿用原 id，必须清掉旧答案对应的 attempts；后半还没有 attempts。
    await resetSegmentInTx(tx, halfA, true)
    for (const row of ordered) await putRow(tx, STORE.segments, row)
    await bumpSetStats(tx, seg.setId, ordered.length)
    return [halfA, halfB]
  })
}

/**
 * 并句（U10）：idB（下一句）并入 idA。文本空格连接、区间合并、boundaryAdjusted=true。
 * idB 删行、其 attempts 随句清理（句已不存在，保证课程级联删除后无孤儿行）。
 * 同语法句组标记（CLI v2.1）：两句同 groupId → 合并段保留组、partIndex/partCount 按
 * 全课重算（partCount −1，即「同组段并回」）；groupId 不同或一方无组 → 合并段清组标记
 * （跨组并句产生的行不再对应单个语法句段，宁可不标也不误标）。
 */
export async function mergeSegments(idA: string, idB: string): Promise<SegmentRow> {
  return withTransaction([STORE.segments, STORE.sets, STORE.attempts], 'readwrite', async (tx) => {
    const a = await getRow<SegmentRow>(tx, STORE.segments, idA)
    const b = await getRow<SegmentRow>(tx, STORE.segments, idB)
    if (!a) throw new RepoError([`找不到句子 ${idA}（mergeSegments）`])
    if (!b) throw new RepoError([`找不到句子 ${idB}（mergeSegments）`])
    if (a.setId !== b.setId) throw new RepoError(['两个句子不属于同一课程，无法合并'])
    if (b.index !== a.index + 1) throw new RepoError([`只能合并相邻两句：序号 ${a.index} 与 ${b.index} 不相邻`])
    const sameGroup = a.groupId !== undefined && a.groupId === b.groupId
    const merged: SegmentRow = {
      ...a,
      endMs: b.endMs,
      text: a.text.trim() === '' ? b.text : `${a.text.trim()} ${b.text.trim()}`,
      textSource: a.textSource === 'user' || b.textSource === 'user' ? 'user' : a.textSource,
      boundaryAdjusted: true,
      lastActiveAt: Math.max(a.lastActiveAt, b.lastActiveAt),
      outcome: null,
    }
    if (!sameGroup) {
      delete merged.groupId // 跨组并句清组标记（part 字段由 recountPartMarks 兜底清）
    }
    const existing = await getSegmentsOfSetInTx(tx, a.setId)
    const ordered: SegmentRow[] = []
    for (const s of existing) {
      if (s.id === b.id) continue
      ordered.push(s.id === a.id ? merged : s)
    }
    ordered.forEach((row, i) => {
      row.index = i
    })
    recountPartMarks(ordered)
    // 合并文本变化：A 原有 attempts 清空；B 的 attempts 随 B 行在下一句级联删除。
    await resetSegmentInTx(tx, merged, true)
    for (const row of ordered) await putRow(tx, STORE.segments, row)
    await deleteSegmentInTx(tx, b.id) // 被并句删行，其 attempts 随句清理（保证课程级联后无孤儿）
    await bumpSetStats(tx, a.setId, ordered.length)
    return merged
  })
}

/**
 * 重导句单（重跑解析 / 手动重导，§3.2 不变量）：按 index 匹配新句单与现有 segments——
 * 凡 textSource=user 或 boundaryAdjusted=true 的句，保留其文本与 startMs/endMs
 * （attempts 历史原样保留）；未修正句按新 JSON 更新；多出的句追加、缺的句删除
 * （已人工修正的句永不删）；句数严重不一致（±30% 以上）给 UI 警告；
 * confirmed 重置 false（新解析结果需重新核对）。序号重排保持连续（导出校验依赖）。
 * 「读 segments → 计算合并 → 写回」在同一 readwrite 事务内完成：并发 saveAttempt
 * （另一标签页）的记账要么先提交被读到并保留、要么后提交增量记账，不会被过期行覆盖。
 */
export async function reimportSet(mediaId: string, newJson: SentenceJson): Promise<ReimportResult> {
  assertValidSentenceJson(newJson)
  const media = await getMediaRow(mediaId)
  if (!media) throw new RepoError([`找不到素材 ${mediaId}，无法重导句单`])
  const old = await getSetByMediaId(mediaId)
  const warnings = pairingWarnings(media, newJson)
  if (!old) {
    // 素材已落草稿但课程未建（解析中途取消等）→ 按新建处理
    await createSetAndSegments(media, newJson)
    return {
      mediaId,
      setId: media.id,
      created: true,
      kept: 0,
      updated: 0,
      added: newJson.sentences.length,
      removed: 0,
      warnings,
    }
  }

  // 「读 segments → 计算合并 → 写回」放在同一 readwrite 事务内（并发安全，§3.2）：
  // 另一标签页并发 saveAttempt 与本事务按 store 重叠互斥串行——要么先提交（此处读到其
  // 记账后的行并原样保留），要么后提交（基于写后的行更新）。
  // 拆成「只读事务读 + 写事务写」会在两段之间留出窗口，并发记账被过期行覆盖。
  return withTransaction([STORE.sets, STORE.segments, STORE.attempts], 'readwrite', async (tx) => {
    // set 行事务内重读：并发 confirmSet（另一标签确认句单）不被过期 confirmed 覆盖
    const fresh = await getRow<SetRow>(tx, STORE.sets, old.id)
    if (!fresh) throw new RepoError([`课程 ${old.id} 在重导排队期间被删除，请重新导入`])
    const existing = await getSegmentsOfSetInTx(tx, fresh.id)
    const oldCount = existing.length
    if (oldCount > 0) {
      const ratio = Math.abs(newJson.sentences.length - oldCount) / oldCount
      if (ratio > REIMPORT_WARN_RATIO) {
        warnings.push(
          `新句单句数(${newJson.sentences.length}) 与现有课程(${oldCount}) 相差 ±30% 以上，建议改走「新建课程」`,
        )
      }
    }

    const byIndex = new Map(existing.map((s) => [s.index, s]))
    const takenIds = new Set(existing.map((s) => s.id))
    const finalRows: SegmentRow[] = []
    const tokenChangedRows: SegmentRow[] = []
    const toRemoveIds: string[] = []
    let kept = 0
    let updated = 0
    let added = 0
    let removed = 0

    for (const s of newJson.sentences) {
      const prev = byIndex.get(s.index)
      if (prev && isManuallyFixed(prev)) {
        finalRows.push(prev) // 人工修正句：文本与 startMs/endMs 原样保留
        kept++
        continue
      }
      if (prev) {
        const tokenChanged =
          JSON.stringify(tokenSequence(prev.text)) !== JSON.stringify(tokenSequence(s.text))
        const row: SegmentRow = {
          ...prev,
          text: s.text,
          startMs: s.startMs,
          endMs: s.endMs,
          confidence: s.confidence,
          // 组标记跟随新句单（可选附加字段；新句单未标则清，避免残留旧组）
          groupId: s.groupId,
          partIndex: s.groupId !== undefined ? s.partIndex : undefined,
          partCount: s.groupId !== undefined ? s.partCount : undefined,
        }
        if (tokenChanged) {
          row.outcome = null
          tokenChangedRows.push(row)
        }
        finalRows.push(row)
        updated++
        continue
      }
      const row = segmentFromJson(old.id, mediaId, s)
      row.id = uniqueSegmentId(old.id, s.index, takenIds)
      takenIds.add(row.id)
      finalRows.push(row)
      added++
    }
    for (const prev of existing) {
      if (prev.index < newJson.sentences.length) continue
      if (isManuallyFixed(prev)) {
        finalRows.push(prev) // 已人工修正的句永不删
        kept++
      } else {
        toRemoveIds.push(prev.id)
        removed++
      }
    }
    finalRows.forEach((row, i) => {
      row.index = i
    })

    const nextSet: SetRow = {
      ...fresh,
      format: newJson.format,
      version: newJson.version,
      generator: { ...newJson.generator },
      options: { ...newJson.options },
      sentenceCount: finalRows.length,
      confirmed: false, // 重导后需重新核对（§3.2 不变量）
      lastActiveAt: Date.now(),
    }
    await putRow(tx, STORE.sets, nextSet)
    for (const row of finalRows) await putRow(tx, STORE.segments, row)
    for (const row of tokenChangedRows) await resetSegmentInTx(tx, row, true)
    for (const id of toRemoveIds) await deleteSegmentInTx(tx, id)
    return { mediaId, setId: old.id, created: false, kept, updated, added, removed, warnings }
  })
}

/**
 * 导出句单 v2：source 按各句 textSource 如实标 asr|user；
 * generator.tool="dictbee-web"，engine 等沿用导入记录；导出前跑同一 validate。
 */
export async function exportSetJson(setId: string): Promise<SentenceJson> {
  const set = await getSetRow(setId)
  if (!set) throw new RepoError([`找不到课程 ${setId}，无法导出句单`])
  const media = await getMediaRow(set.mediaId)
  if (!media) throw new RepoError([`课程 ${setId} 的源素材缺失，无法导出句单`])
  const segments = await getSegmentsOfSet(set.id)
  const json: SentenceJson = {
    format: 'dictbee.sentences',
    version: 2,
    generator: { ...set.generator, tool: 'dictbee-web' },
    media: {
      fileName: media.fileName,
      durationMs: media.durationMs,
      sizeBytes: media.sizeBytes,
      ...(media.fileHash !== undefined ? { fileHash: media.fileHash } : {}),
    },
    options: { ...set.options },
    sentences: segments.map((s) => ({
      index: s.index,
      startMs: s.startMs,
      endMs: s.endMs,
      text: s.text,
      ...(s.confidence !== undefined ? { confidence: s.confidence } : {}),
      // 同语法句组标记（v2 可选附加字段）原样导出
      ...(s.groupId !== undefined
        ? { groupId: s.groupId, partIndex: s.partIndex, partCount: s.partCount }
        : {}),
      source: s.textSource,
    })),
  }
  const result = validateSentenceJson(json)
  if (!result.ok) throw new RepoError(result.errors) // 编辑出负时长/倒序在导出前被拦（§3.1）
  return result.data
}

export interface CourseReviewExport {
  format: 'dictbee.review'
  version: 2
  exportedAt: string
  setId: string
  course: string
  totals: {
    firstPass: number
    rewrittenPass: number
    failed: number
    passRatePct: number
  }
  wrongWords: {
    word: string
    count: number
    wrongForms: string[]
    missed: number
    segmentNo: number
  }[]
  hardest: { segmentNo: number; attempts: number; seconds: number }[]
}

/** 复盘导出 v2：三档来自 segments.outcome，错词/最难题来自 attempts。 */
export async function exportReviewJson(
  setId: string,
  exportedAt: Date = new Date(),
): Promise<CourseReviewExport> {
  const set = await getSetRow(setId)
  if (!set) throw new RepoError([`找不到课程 ${setId}，无法导出成绩`])
  const media = await getMediaRow(set.mediaId)
  const segments = await getSegmentsOfSet(set.id)
  const attempts = await withTransaction([STORE.attempts], 'readonly', (tx) => allRows<AttemptRow>(tx, STORE.attempts))
  const bySeg = new Map(segments.map((s) => [s.id, s]))
  const segAttempts = new Map<string, AttemptRow[]>()
  for (const a of attempts) {
    if (!bySeg.has(a.segmentId)) continue
    const list = segAttempts.get(a.segmentId) ?? []
    list.push(a)
    segAttempts.set(a.segmentId, list)
  }
  const firstPass = segments.filter((s) => s.outcome === 'first-pass').length
  const rewrittenPass = segments.filter((s) => s.outcome === 'rewritten-pass').length
  const failed = segments.filter((s) => s.outcome === 'failed').length
  const judged = firstPass + rewrittenPass + failed

  const words = new Map<string, { word: string; count: number; wrongForms: string[]; missed: number; segmentNo: number }>()
  for (const seg of segments) {
    const list = segAttempts.get(seg.id) ?? []
    if (list.length === 0) continue
    const slots = buildSlots(seg.text)
    for (const a of list) {
      for (const w of a.wordAttempts) {
        const slot = slots[w.slotIndex]
        if (!slot || w.final === 'correct') continue
        const answerWord = originalAnswerWord(seg.text, w.slotIndex, slot.answer)
        const entry = words.get(slot.answer) ?? {
          word: answerWord,
          count: 0,
          wrongForms: [],
          missed: 0,
          segmentNo: seg.index + 1,
        }
        entry.count++
        if (w.final === 'missed') entry.missed++
        else if (w.input && !entry.wrongForms.includes(w.input)) entry.wrongForms.push(w.input)
        words.set(slot.answer, entry)
      }
    }
  }

  const hardest = segments
    .map((seg) => {
      const list = segAttempts.get(seg.id) ?? []
      return { seg, list }
    })
    .filter(({ list }) => list.length > 0)
    .sort((a, b) => (b.list.length - a.list.length) || (a.seg.index - b.seg.index))
    .slice(0, 3)
    .map(({ seg, list }) => ({
      segmentNo: seg.index + 1,
      attempts: list.length,
      seconds: Math.round(list.reduce((n, a) => n + a.elapsedMs, 0) / 1000),
    }))

  return {
    format: 'dictbee.review',
    version: 2,
    exportedAt: exportedAt.toISOString(),
    setId,
    course: media?.fileName ?? set.id,
    totals: {
      firstPass,
      rewrittenPass,
      failed,
      passRatePct: judged === 0 ? 0 : Math.round(((firstPass + rewrittenPass) / judged) * 100),
    },
    wrongWords: [...words.values()].sort((a, b) => b.count - a.count || a.word.localeCompare(b.word)),
    hardest,
  }
}
