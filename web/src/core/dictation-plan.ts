/**
 * 听写范围与选句计划（architecture-plan §F：路由与选句）。
 * 本模块是纯函数层：零 DOM、零 storage 依赖、零副作用。
 */

import type { Outcome } from './types'

/**
 * 听写范围。
 * - `remaining`：尚未听写过的句子（最近一次记录的 outcome 为 null）
 * - `all`：课程内全部句子
 * - `failed`：最近一次没听对的句子
 * - `ids`：用户显式指定的句子集合
 */
export type DictationScope =
  | { kind: 'remaining' }
  | { kind: 'all' }
  | { kind: 'failed' }
  | { kind: 'ids'; ids: readonly string[] }

/** 解析后的听写计划；ids 按 segments 的 index 升序。 */
export interface DictationPlan {
  scope: DictationScope
  ids: string[]
  startIndex: number
}

/**
 * 从路由 query 生成听写范围：
 * - `?ids=` 非空时优先表示显式选句，无论 `scope` 是否存在；
 * - 无有效 ids 时，`scope=all|failed` 表示整课重练或只练 failed；
 * - 其它情况（含非法 scope 与空 ids）回落到 remaining。
 */
export function scopeFromParams(p: { scope?: string; ids?: string }): DictationScope {
  const ids: string[] = []
  for (const rawId of (p.ids ?? '').split(',')) {
    const id = rawId.trim()
    if (id !== '' && !ids.includes(id)) ids.push(id)
  }
  if (ids.length > 0) return { kind: 'ids', ids }
  return p.scope === 'all' || p.scope === 'failed' ? { kind: p.scope } : { kind: 'remaining' }
}

/**
 * 生成跨次进入可比较的范围键。
 * `ids` 用去重后的字典序做规范化；实际听写顺序仍由 `resolveDictationPlan`
 * 按 segments 的 index 重排。
 */
export function scopeKey(scope: DictationScope): string {
  if (scope.kind === 'ids') {
    const ids = [...new Set(scope.ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return `ids:${ids.join(',')}`
  }
  return scope.kind
}

/** 续听入口：游标范围 all / failed / ids 带回范围参数；其余走默认（remaining）。 */
export function resumeHref(
  setId: string,
  cursor: { segId: string; scopeKey: string } | null | undefined,
): string {
  const scopeKey = cursor?.scopeKey
  if (scopeKey === 'all' || scopeKey === 'failed') {
    return `#/dictation/${setId}?scope=${scopeKey}`
  }
  if (scopeKey?.startsWith('ids:')) {
    const ids = scopeKey.slice('ids:'.length).split(',').filter((id) => id !== '')
    return `#/dictation/${setId}?ids=${ids.map((id) => encodeURIComponent(id)).join(',')}`
  }
  return `#/dictation/${setId}`
}

/** 范围过滤谓词；`ids` 只保留显式指定的句子，未知 id 自动忽略。 */
export function inScope(
  seg: { id: string; outcome: Outcome | null },
  scope: DictationScope,
): boolean {
  if (scope.kind === 'remaining') return seg.outcome === null
  if (scope.kind === 'failed') return seg.outcome === 'failed'
  if (scope.kind === 'ids') return scope.ids.includes(seg.id)
  return true
}

/**
 * 把范围、深链与续听游标解析为一份听写计划。
 *
 * - `segments` 是课程当前句序；ids 会按其 index 升序排列。
 * - `deepLinkSegId` 在范围内时作为起始句；不在范围内但存在时前置加入 ids，
 *   使历史深链仍能定位到该句。
 * - `cursor` 只在 scopeKey 相同且目标句仍属于 ids 时生效；深链优先于游标。
 * - 基础范围为空时，只有存在可定位深链才保留单句计划，否则返回 null。
 */
export function resolveDictationPlan(
  segments: readonly { id: string; index: number; outcome: Outcome | null }[],
  scope: DictationScope,
  o: { deepLinkSegId?: string | null; cursor?: { segId: string; scopeKey: string } | null },
): DictationPlan | null {
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]))
  const ids: string[] = [...segments]
    .sort((a, b) => a.index - b.index)
    .filter((segment) => inScope(segment, scope))
    .map((segment) => segment.id)

  let startIndex = 0
  const deepLinkSegId = o.deepLinkSegId ?? null
  if (deepLinkSegId && segmentsById.has(deepLinkSegId)) {
    const scopedIndex = ids.indexOf(deepLinkSegId)
    if (scopedIndex === -1) ids.unshift(deepLinkSegId)
    else startIndex = scopedIndex
  } else {
    const cursor = o.cursor
    if (cursor && cursor.scopeKey === scopeKey(scope)) {
      const cursorIndex = ids.indexOf(cursor.segId)
      if (cursorIndex !== -1) startIndex = cursorIndex
    }
  }

  return ids.length > 0 ? { scope, ids, startIndex } : null
}
