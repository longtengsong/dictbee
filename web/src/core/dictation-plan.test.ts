import { describe, expect, it } from 'vitest'
import type { Outcome } from './types'
import { inScope, resolveDictationPlan, resumeHref, scopeFromParams, scopeKey } from './dictation-plan'

type Segment = { id: string; index: number; outcome: Outcome | null }

const segments: Segment[] = [
  { id: 's3', index: 2, outcome: 'failed' },
  { id: 's1', index: 0, outcome: 'first-pass' },
  { id: 's4', index: 3, outcome: null },
  { id: 's2', index: 1, outcome: 'rewritten-pass' },
]

describe('scopeFromParams / scopeKey', () => {
  it('支持 all / failed / remaining，非法或缺参回落 remaining', () => {
    expect(scopeFromParams({ scope: 'all' })).toEqual({ kind: 'all' })
    expect(scopeFromParams({ scope: 'failed' })).toEqual({ kind: 'failed' })
    expect(scopeFromParams({ scope: 'remaining' })).toEqual({ kind: 'remaining' })
    expect(scopeFromParams({})).toEqual({ kind: 'remaining' })
    expect(scopeFromParams({ scope: 'ghost' })).toEqual({ kind: 'remaining' })
    expect(scopeFromParams({ scope: 'ids', ids: ' s2 ,s1 ,s1' })).toEqual({ kind: 'ids', ids: ['s2', 's1'] })
    expect(scopeFromParams({ ids: 'a,b' })).toEqual({ kind: 'ids', ids: ['a', 'b'] })
    expect(scopeFromParams({ scope: 'all', ids: 'a' })).toEqual({ kind: 'ids', ids: ['a'] })
    expect(scopeFromParams({ scope: 'ids', ids: ',' })).toEqual({ kind: 'remaining' })
    expect(scopeFromParams({ scope: 'ids' })).toEqual({ kind: 'remaining' })
  })

  it('ids 的范围键去重并按字典序，不改变真实听写顺序', () => {
    expect(scopeKey({ kind: 'ids', ids: ['s3', 's1', 's1'] })).toBe('ids:s1,s3')
    expect(scopeKey({ kind: 'ids', ids: ['s1', 's3'] })).toBe('ids:s1,s3')
    expect(scopeKey({ kind: 'remaining' })).toBe('remaining')
    expect(scopeKey({ kind: 'all' })).toBe('all')
    expect(scopeKey({ kind: 'failed' })).toBe('failed')
  })
})

describe('resolveDictationPlan', () => {
  it('inScope 公开范围谓词，供游标写入前复用', () => {
    expect(inScope({ id: 's4', outcome: null }, { kind: 'remaining' })).toBe(true)
    expect(inScope({ id: 's1', outcome: 'first-pass' }, { kind: 'remaining' })).toBe(false)
    expect(inScope({ id: 's3', outcome: 'failed' }, { kind: 'failed' })).toBe(true)
    expect(inScope({ id: 's4', outcome: null }, { kind: 'ids', ids: ['s1'] })).toBe(false)
    expect(inScope({ id: 's4', outcome: null }, { kind: 'all' })).toBe(true)
  })

  it('基础范围按 index 升序过滤', () => {
    expect(resolveDictationPlan(segments, { kind: 'all' }, {})).toEqual({
      scope: { kind: 'all' },
      ids: ['s1', 's2', 's3', 's4'],
      startIndex: 0,
    })
    expect(resolveDictationPlan(segments, { kind: 'remaining' }, {})).toEqual({
      scope: { kind: 'remaining' },
      ids: ['s4'],
      startIndex: 0,
    })
    expect(resolveDictationPlan(segments, { kind: 'failed' }, {})).toEqual({
      scope: { kind: 'failed' },
      ids: ['s3'],
      startIndex: 0,
    })
    expect(resolveDictationPlan(segments, { kind: 'ids', ids: ['s1', 's2', 's3', 's4'] }, {})).toEqual({
      scope: { kind: 'ids', ids: ['s1', 's2', 's3', 's4'] },
      ids: ['s1', 's2', 's3', 's4'],
      startIndex: 0,
    })
  })

  it('ids 范围只保留显式 id，并忽略未知 id', () => {
      expect(resolveDictationPlan(segments, { kind: 'ids', ids: ['s4', 's1', 's2'] }, {})).toEqual({
        scope: { kind: 'ids', ids: ['s4', 's1', 's2'] },
        ids: ['s1', 's2', 's4'],
        startIndex: 0,
      })
      expect(resolveDictationPlan(segments, { kind: 'ids', ids: ['ghost', 's3'] }, {})).toEqual({
        scope: { kind: 'ids', ids: ['ghost', 's3'] },
        ids: ['s3'],
        startIndex: 0,
      })
  })

  it('深链在范围内从该句开始；不在范围内前置加入', () => {
    expect(resolveDictationPlan(segments, { kind: 'all' }, { deepLinkSegId: 's3' })).toMatchObject({
      ids: ['s1', 's2', 's3', 's4'],
      startIndex: 2,
    })
    expect(resolveDictationPlan(segments, { kind: 'remaining' }, { deepLinkSegId: 's1' })).toEqual({
      scope: { kind: 'remaining' },
      ids: ['s1', 's4'],
      startIndex: 0,
    })
  })

  it('游标仅在 scopeKey 匹配且目标句在 ids 内时生效；深链优先', () => {
    const cursor = { segId: 's3', scopeKey: 'all' }
    expect(resolveDictationPlan(segments, { kind: 'all' }, { cursor })).toMatchObject({ ids: ['s1', 's2', 's3', 's4'], startIndex: 2 })
    expect(resolveDictationPlan(segments, { kind: 'failed' }, { cursor })).toMatchObject({ startIndex: 0 })
    expect(resolveDictationPlan(segments, { kind: 'all' }, { cursor: { segId: 's4', scopeKey: 'all' } })).toMatchObject({ startIndex: 3 })

    const deepLink = { deepLinkSegId: 's1', cursor }
    expect(resolveDictationPlan(segments, { kind: 'all' }, deepLink)).toMatchObject({ startIndex: 0 })
  })

  it('深链句不存在则忽略，改用匹配游标；空范围返回 null', () => {
    const cursor = { segId: 's3', scopeKey: 'all' }
    expect(resolveDictationPlan(segments, { kind: 'all' }, { deepLinkSegId: 'ghost', cursor })).toMatchObject({ startIndex: 2 })
    expect(resolveDictationPlan(segments.filter((s) => s.id !== 's4'), { kind: 'remaining' }, {})).toBeNull()
    expect(resolveDictationPlan([], { kind: 'all' }, {})).toBeNull()
  })
})

describe('resumeHref', () => {
  it('all / failed 游标带回对应 scope', () => {
    expect(resumeHref('set-1', { segId: 'set-1:2', scopeKey: 'all' })).toBe('#/dictation/set-1?scope=all')
    expect(resumeHref('set-1', { segId: 'set-1:2', scopeKey: 'failed' })).toBe('#/dictation/set-1?scope=failed')
  })

  it('ids 游标逐个 encodeURIComponent', () => {
    expect(resumeHref('set-1', { segId: 'id one', scopeKey: 'ids:id one&x,c/d' }))
      .toBe(`#/dictation/set-1?ids=${encodeURIComponent('id one&x')},${encodeURIComponent('c/d')}`)
  })

  it('remaining / 缺失游标走默认入口', () => {
    expect(resumeHref('set-1', { segId: 'set-1:0', scopeKey: 'remaining' })).toBe('#/dictation/set-1')
    expect(resumeHref('set-1', null)).toBe('#/dictation/set-1')
    expect(resumeHref('set-1', undefined)).toBe('#/dictation/set-1')
  })
})
