import { beforeEach, describe, expect, it } from 'vitest'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { DB_NAME, DB_VERSION, STORE, closeDb, getDb, probeStorage, putRow, getRow, delRow, withTransaction } from './db'
import type { StoreName } from './db'

beforeEach(async () => {
  await closeDb()
  globalThis.indexedDB = new FakeIDBFactory() as unknown as IDBFactory
})

async function rows(store: StoreName): Promise<unknown[]> {
  const db = await getDb()
  const req = db.transaction(store, 'readonly').objectStore(store).getAll()
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as unknown[])
    req.onerror = () => reject(req.error ?? new Error('getAll 失败'))
  })
}

describe('IndexedDB v2 schema', () => {
  it('新建数据库：五 store，v2 只保留三个关系索引', async () => {
    const db = await getDb()
    expect(db.name).toBe(DB_NAME)
    expect(db.version).toBe(DB_VERSION)
    expect(Array.from(db.objectStoreNames).sort()).toEqual(
      [STORE.media, STORE.sets, STORE.segments, STORE.attempts, STORE.settings].map(String).sort(),
    )
    expect(Array.from(db.transaction(STORE.media).objectStore(STORE.media).indexNames)).toEqual([])
    expect(Array.from(db.transaction(STORE.sets).objectStore(STORE.sets).indexNames)).toEqual(['mediaId'])
    expect(Array.from(db.transaction(STORE.segments).objectStore(STORE.segments).indexNames)).toEqual(['setId'])
    expect(Array.from(db.transaction(STORE.attempts).objectStore(STORE.attempts).indexNames)).toEqual(['segmentId'])
    expect(Array.from(db.transaction(STORE.settings).objectStore(STORE.settings).indexNames)).toEqual([])
    expect(db.transaction(STORE.media).objectStore(STORE.media).keyPath).toBe('id')
    expect(db.transaction(STORE.settings).objectStore(STORE.settings).keyPath).toBe('key')
  })

  it('v1 升级：旧 store 与旧数据整体删除重建，不做字段迁移', async () => {
    const factory = globalThis.indexedDB as unknown as IDBFactory
    const v1 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const oldDb = req.result
        oldDb.createObjectStore('cards', { keyPath: 'id' })
        oldDb.createObjectStore(STORE.media, { keyPath: 'id' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = v1.transaction([STORE.media], 'readwrite')
      tx.objectStore(STORE.media).put({ id: 'old-media', legacy: true })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    v1.close()
    await closeDb()
    const db = await getDb()
    expect(db.version).toBe(DB_VERSION)
    expect(Array.from(db.objectStoreNames)).not.toContain('cards')
    await expect(rows(STORE.media)).resolves.toEqual([])
  })
})

describe('probeStorage', () => {
  it('写-读-删成功 → ok:true 且无探针残留', async () => {
    await expect(probeStorage()).resolves.toEqual({ ok: true })
    await expect(rows(STORE.settings)).resolves.toEqual([])
  })

  it('存储不可用 → ok:false + 人话；坏连接不缓存，恢复后可重探', async () => {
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
    await expect(probeStorage()).resolves.toEqual({ ok: true })
  })

  it('getDb 进程内缓存同一连接；closeDb 后重建', async () => {
    const first = await getDb()
    expect(await getDb()).toBe(first)
    await closeDb()
    const second = await getDb()
    expect(second).not.toBe(first)
  })

  it('行级 helper put/get/del 走同一事务；txDone 成功后 resolve', async () => {
    await expect(withTransaction([STORE.settings], 'readwrite', async (tx) => {
      await putRow(tx, STORE.settings, { key: 'k', value: 1 })
      expect(await getRow(tx, STORE.settings, 'k')).toEqual({ key: 'k', value: 1 })
      await delRow(tx, STORE.settings, 'k')
      expect(await getRow(tx, STORE.settings, 'k')).toBeUndefined()
      return 'ok'
    })).resolves.toBe('ok')
    await expect(rows(STORE.settings)).resolves.toEqual([])
  })

  it('withTransaction body 抛错会 abort 并保留错误', async () => {
    await expect(withTransaction([STORE.settings], 'readwrite', async () => {
      throw new Error('body failed')
    })).rejects.toThrow('body failed')
    await expect(rows(STORE.settings)).resolves.toEqual([])
  })

  it('settings keyPath 是 key，索引为空', async () => {
    const db = await getDb()
    const store = db.transaction(STORE.settings, 'readonly').objectStore(STORE.settings)
    expect(store.keyPath).toBe('key')
    expect(Array.from(store.indexNames)).toEqual([])
  })
})
