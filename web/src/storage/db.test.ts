/**
 * U3 单测：IndexedDB 薄封装（§3.2 schema 五 store、§3.3 启动探针）。
 * fake-indexeddb（dev 依赖）+ node 环境（§1.1：不引 jsdom）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { DB_NAME, DB_VERSION, STORE, closeDb, getDb, probeStorage } from './db'
import type { StoreName } from './db'

beforeEach(async () => {
  await closeDb()
  globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
})

/** 直接读 store 全部行（IDBRequest 非 thenable，须手工包 promise） */
async function rows(store: StoreName): Promise<unknown[]> {
  const db = await getDb()
  const req = db.transaction(store, 'readonly').objectStore(store).getAll()
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as unknown[])
    req.onerror = () => reject(req.error ?? new Error('getAll 失败'))
  })
}

describe('schema（§3.2 五 store）', () => {
  it('打开即建 5 store，keyPath 与 index 按设计', async () => {
    const db = await getDb()
    expect(db.name).toBe(DB_NAME)
    expect(db.version).toBe(DB_VERSION)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(
      [STORE.media, STORE.sets, STORE.segments, STORE.attempts, STORE.settings].map(String).sort(),
    )
    expect(Array.from(db.transaction(STORE.media).objectStore(STORE.media).indexNames).sort()).toEqual(['createdAt'])
    expect(Array.from(db.transaction(STORE.sets).objectStore(STORE.sets).indexNames).sort()).toEqual(['mediaId'])
    expect(Array.from(db.transaction(STORE.segments).objectStore(STORE.segments).indexNames).sort()).toEqual(['setId', 'status'])
    expect(Array.from(db.transaction(STORE.attempts).objectStore(STORE.attempts).indexNames).sort()).toEqual(['at', 'segmentId'])
    expect(Array.from(db.transaction(STORE.settings).objectStore(STORE.settings).indexNames)).toEqual([])
    expect(db.transaction(STORE.media).objectStore(STORE.media).keyPath).toBe('id')
    expect(db.transaction(STORE.settings).objectStore(STORE.settings).keyPath).toBe('key')
  })
})

describe('§3.3 启动探针（写-读-删临时 key）', () => {
  it('成功 → ok:true，且 settings 无探针残留', async () => {
    expect(await probeStorage()).toEqual({ ok: true })
    expect(await rows(STORE.settings)).toEqual([])
  })

  it('打开失败（无痕/存储不可用）→ ok:false + 人话 reason；坏连接不缓存，恢复后可重探', async () => {
    await closeDb()
    const broken = {
      open: () => {
        throw new Error('存储不可用（无痕模式）')
      },
    }
    globalThis.indexedDB = broken as unknown as IDBFactory
    const result = await probeStorage()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('无痕')
    globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
    expect(await probeStorage()).toEqual({ ok: true })
  })
})
