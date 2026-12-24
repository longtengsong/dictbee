/**
 * IndexedDB 薄封装（docs/design/mvp.md §1.1：手写薄封装、不引 idb 依赖；§3.2 schema；§3.3 探针）。
 * 只负责：打开/版本迁移、事务与请求 promise 化、行类型定义。
 * 业务 API：repo.ts（CRUD/状态/级联/确认）、editing.ts（句单编辑/重导/导出）、settings.ts（KV）。
 */
import type { MaskRect, WordAttempt } from '../core/types'
import type { SentenceGenerator, SentenceOptions } from '../core/sentences'

export const DB_NAME = 'dictbee'
export const DB_VERSION = 1

export const STORE = {
  media: 'media',
  sets: 'sets',
  segments: 'segments',
  attempts: 'attempts',
  settings: 'settings',
} as const

export type StoreName = (typeof STORE)[keyof typeof STORE]

// ---------- 行类型（§3.2，字段裁剪自 PRD §6） ----------

export type MediaKind = 'audio' | 'video'
export type SegmentStatus = 'unstarted' | 'attempting' | 'passed' | 'given-up' | 'skipped'
export type TextSource = 'asr' | 'user'
export type AttemptMode = 'cloze' | 'free-text'
export type HintKind = 'text' | 'video-peek'

export interface MediaRow {
  id: string
  fileName: string
  kind: MediaKind
  mime: string
  durationMs: number
  sizeBytes: number
  blob: Blob
  fileHash?: string
  /** 听写遮挡区；缺省 = 未设置 → 听写时画面不遮挡（用户设了才遮字幕区） */
  maskRect?: MaskRect
  createdAt: number
}

export interface SetRow {
  id: string
  mediaId: string
  format: 'dictbee.sentences'
  /** 句单 JSON 版本（§3.1，向上兼容字段可加） */
  version: number
  generator: SentenceGenerator
  options: SentenceOptions
  sentenceCount: number
  /** 「待核对」徽章口径（§3.2 ★主流程更新）：建课=false、确认句单=true、reimportSet 重置 false */
  confirmed: boolean
  createdAt: number
  lastActiveAt: number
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
  /** 同一语法句组标记（CLI v2.1 可选附加字段，原样透传；口径见 core/sentences.ts） */
  groupId?: string
  partIndex?: number
  partCount?: number
  status: SegmentStatus
  attemptsCount: number
  firstTryPass?: boolean
  hintsUsed: number
  lastActiveAt: number
}

export interface AttemptRow {
  id: string
  segmentId: string
  seq: number
  mode: AttemptMode
  wordAttempts: WordAttempt[]
  passed: boolean
  /** 本句最高提示档 0–4（H1 免费=0，H4 看一眼=4） */
  hintLevel: number
  hintKind?: HintKind
  elapsedMs: number
  at: number
}

export interface SettingRow {
  key: string
  value: unknown
}

// ---------- 打开与版本迁移（§3.2：DB dictbee / version 1 / 五 store） ----------

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      const media = db.createObjectStore(STORE.media, { keyPath: 'id' })
      media.createIndex('createdAt', 'createdAt')
      const sets = db.createObjectStore(STORE.sets, { keyPath: 'id' })
      sets.createIndex('mediaId', 'mediaId')
      const segments = db.createObjectStore(STORE.segments, { keyPath: 'id' })
      segments.createIndex('setId', 'setId')
      segments.createIndex('status', 'status')
      const attempts = db.createObjectStore(STORE.attempts, { keyPath: 'id' })
      attempts.createIndex('segmentId', 'segmentId')
      attempts.createIndex('at', 'at')
      db.createObjectStore(STORE.settings, { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'))
    req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用，请关闭后重试'))
  })
}

/** 打开（进程内缓存单连接）；测试可先 closeDb() 再替换 globalThis.indexedDB */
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

/** 事务完成 promise：complete → resolve；error/abort → reject */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'))
  })
}

/**
 * 在单个事务内跑 body（可为 async；await 链保持微任务即不丢事务）。
 * body 抛错/拒绝 → abort 事务并透传错误（调用方拿到错误而非半写状态）。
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

// ---------- 行级读写（tx 内使用） ----------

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

// ---------- §3.3 启动探针（写-读-删临时 key，失败 = 无痕/存储不可用） ----------

const PROBE_KEY = '__dictbee_probe__'

export type ProbeResult = { ok: true } | { ok: false; reason: string }

/** 任一步失败 → ok:false（人话 reason），由启动层拦截正式使用（U11 收尾消费） */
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
    await closeDb() // 不缓存坏连接，环境恢复后可重探
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
