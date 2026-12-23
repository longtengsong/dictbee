/**
 * 设置 KV（docs/design/mvp.md §3.2 settings store；§5.1 规则开关默认值）。
 * 行 = { key, value }；读侧以 DEFAULT_SETTINGS 补齐未写入键，深浅拷贝互不污染。
 */
import { DEFAULT_NORM_RULES } from '../core/normalize'
import type { NormRules } from '../core/types'
import { STORE, allRows, putRow, withTransaction } from './db'
import type { AttemptMode, SettingRow } from './db'

export interface SettingsRecord {
  normRules: NormRules
  loopTimes: number
  loopGapMs: number
  /** D6 自动交卷开关 */
  autoSubmit: boolean
  /** D9 默认模式 */
  defaultMode: AttemptMode
  autoReplay: boolean
  maskOn: boolean
}

export const DEFAULT_SETTINGS: SettingsRecord = {
  normRules: { ...DEFAULT_NORM_RULES },
  loopTimes: 3,
  loopGapMs: 600,
  autoSubmit: true,
  /** D9 默认模式：整句输入为默认（B1 批次翻转；听写页消费端后续批次接线） */
  defaultMode: 'free-text',
  autoReplay: true,
  maskOn: true,
}

export async function getSettings(): Promise<SettingsRecord> {
  const rows = await withTransaction([STORE.settings], 'readonly', (tx) => allRows<SettingRow>(tx, STORE.settings))
  const out: SettingsRecord = { ...DEFAULT_SETTINGS, normRules: { ...DEFAULT_SETTINGS.normRules } }
  for (const row of rows) {
    if (row.key in out) (out as unknown as Record<string, unknown>)[row.key] = row.value
  }
  return out
}

export async function getSetting<K extends keyof SettingsRecord>(key: K): Promise<SettingsRecord[K]> {
  return (await getSettings())[key]
}

export async function setSetting<K extends keyof SettingsRecord>(key: K, value: SettingsRecord[K]): Promise<void> {
  await withTransaction([STORE.settings], 'readwrite', (tx) => putRow(tx, STORE.settings, { key, value }))
}

export async function setSettings(patch: Partial<SettingsRecord>): Promise<void> {
  const entries = Object.entries(patch) as [string, unknown][]
  await withTransaction([STORE.settings], 'readwrite', async (tx) => {
    for (const [key, value] of entries) await putRow(tx, STORE.settings, { key, value })
  })
}
