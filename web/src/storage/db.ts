/**
 * IndexedDB v2 薄封装（architecture-plan §C.1–§C.2）。
 * 只负责打开/版本重建、事务与请求 promise 化、行类型定义。
 */
import type { MaskRect, Outcome, WordAttempt } from '../core/types'
import type { SentenceGenerator, SentenceOptions } from '../core/sentences'

export const DB_NAME = 'dictbee'
export const DB_VERSION = 2

export const STORE = {
  media: 'media',
  sets: 'sets',
  segments: 'segments',
  attempts: 'attempts',
  settings: 'settings',
} as const

export type StoreName = (typeof STORE)[keyof typeof STORE]

// ---------- 行类型 ----------

export type MediaKind = 'audio' | 'video'
export type TextSource = 'asr' | 'user'

export interface MediaRow {
  id: string
  fileName: string
  kind: MediaKind
  mime: string
  durationMs: number
  sizeBytes: number
  blob: Blob
  /** 内容指纹（storage/fingerprint.ts 规则，与 CLI 句单 media.fileHash 同口径）。 */
  fileHash?: string
  maskRect?: MaskRect
  createdAt: number
}

export interface SetRow {
  id: string
  mediaId: string
  format: 'dictbee.sentences'
  version: number
  generator: SentenceGenerator
  options: SentenceOptions
  sentenceCount: number
  confirmed: boolean
  createdAt: number
  lastActiveAt: number
  /** 续听游标（按听写范围 scopeKey 区分）。可选字段，不升版：IDB 记录无 schema。 */
  cursor?: { segId: string; scopeKey: string }
}

export interface SegmentRow {
  id: string
  setId: string
  mediaId: string
  index: number
  startMs: number
  endMs: number
  text: string
  textSource: TextSource
  boundaryAdjusted: boolean
  confidence?: number
  groupId?: string
  partIndex?: number
  partCount?: number
  /** v2 唯一事实源：null = 尚无听写记录。 */
  outcome: Outcome | null
  lastActiveAt: number
}

export interface AttemptRow {
  id: string
  segmentId: string
  seq: number
  outcome: Outcome
  wordAttempts: WordAttempt[]
  extraCount: number
  elapsedMs: number
  at: number
}

export interface SettingRow {
  key: string
  value: unknown
}

// ---------- 打开与 v2 重建 ----------

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      // 产品未上线：不做字段迁移。所有旧 store（含 v1 索引）整体删除后重建。
      for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name)

      db.createObjectStore(STORE.media, { keyPath: 'id' })
      const sets = db.createObjectStore(STORE.sets, { keyPath: 'id' })
      sets.createIndex('mediaId', 'mediaId')
      const segments = db.createObjectStore(STORE.segments, { keyPath: 'id' })
      segments.createIndex('setId', 'setId')
      const attempts = db.createObjectStore(STORE.attempts, { keyPath: 'id' })
      attempts.createIndex('segmentId', 'segmentId')
      db.createObjectStore(STORE.settings, { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'))
    req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用，请关闭后重试'))
  })
}

/** 打开（进程内缓存单连接）；测试可先 closeDb() 再替换 globalThis.indexedDB。 */
export function getDb(): Promise<IDBDatabase> {
  dbPromise ??= openDb()
  return dbPromise
}

export async function closeDb(): Promise<void> {
  if (!dbPromise) return
  const db = await dbPromise.then(
    (d) => d,
    () => null,
  )
  dbPromise = null
  db?.close()
}

// ---------- 事务与请求 promise 化 ----------

function reqAs<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'))
  })
}

/** 事务完成 promise：complete → resolve；error/abort → reject。 */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'))
  })
}

/**
 * 在单个事务内跑 body（可为 async；await 链保持微任务即不丢事务）。
 */
export function withTransaction<T>(
  names: StoreName[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  return getDb().then((db) => {
    const tx = db.transaction([...names], mode)
    let running: Promise<T>
    try {
      running = Promise.resolve(body(tx))
    } catch (err) {
      try {
        tx.abort()
      } catch {
        /* 事务已结束 */
      }
      return Promise.reject(err)
    }
    return running.then(
      (value) => txDone(tx).then(() => value),
      (err) => {
        try {
          tx.abort()
        } catch {
          /* 事务已结束 */
        }
        return txDone(tx).then(
          () => Promise.reject(err),
          () => Promise.reject(err),
        )
      },
    )
  })
}

// ---------- 行级读写 ----------

export function putRow(tx: IDBTransaction, name: StoreName, value: unknown): Promise<void> {
  return reqAs(tx.objectStore(name).put(value)).then(() => undefined)
}

export function getRow<T>(tx: IDBTransaction, name: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return reqAs(tx.objectStore(name).get(key)) as Promise<T | undefined>
}

export function delRow(tx: IDBTransaction, name: StoreName, key: IDBValidKey): Promise<void> {
  return reqAs(tx.objectStore(name).delete(key)).then(() => undefined)
}

export function allRows<T>(tx: IDBTransaction, name: StoreName): Promise<T[]> {
  return reqAs(tx.objectStore(name).getAll()) as Promise<T[]>
}

export function allByIndex<T>(
  tx: IDBTransaction,
  name: StoreName,
  index: string,
  key: IDBValidKey,
): Promise<T[]> {
  return reqAs(tx.objectStore(name).index(index).getAll(key)) as Promise<T[]>
}

// ---------- 启动探针 ----------

const PROBE_KEY = '__dictbee_probe__'

export type ProbeResult = { ok: true } | { ok: false; reason: string }

/** 写-读-删临时 key；任一步失败 → ok:false。 */
export async function probeStorage(): Promise<ProbeResult> {
  try {
    const stamp = Date.now()
    await withTransaction([STORE.settings], 'readwrite', async (tx) => {
      await putRow(tx, STORE.settings, { key: PROBE_KEY, value: stamp })
      const row = await getRow<SettingRow>(tx, STORE.settings, PROBE_KEY)
      if (row?.value !== stamp) throw new Error('存储探针写后读不一致')
      await delRow(tx, STORE.settings, PROBE_KEY)
    })
    return { ok: true }
  } catch (err) {
    await closeDb()
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
