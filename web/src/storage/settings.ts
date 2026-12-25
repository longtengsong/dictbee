/**
 * 设置 KV（v2 键集）。读侧以 DEFAULT_SETTINGS 补齐未写入键。
 */
import { DEFAULT_NORM_RULES } from '../core/normalize'
import type { LoopGapMs, LoopTimes, PlaybackRate } from '../core/settings'
import type { NormRules } from '../core/types'
import { STORE, allRows, putRow, withTransaction } from './db'
import type { SettingRow } from './db'

export { LOOP_TIMES, LOOP_GAP_MS, RATES, SETTINGS_EVENT } from '../core/settings'
export type { LoopGapMs, LoopTimes, PlaybackRate } from '../core/settings'

export interface SettingsRecord {
  normRules: NormRules
  loopTimes: LoopTimes
  loopGapMs: LoopGapMs
  rate: PlaybackRate
  autoJudge: boolean
  strictNorm: boolean
}

export const DEFAULT_SETTINGS: SettingsRecord = {
  normRules: { ...DEFAULT_NORM_RULES },
  loopTimes: 3,
  loopGapMs: 600,
  rate: 1,
  autoJudge: true,
  strictNorm: false,
}

export async function getSettings(): Promise<SettingsRecord> {
  const rows = await withTransaction([STORE.settings], 'readonly', (tx) =>
    allRows<SettingRow>(tx, STORE.settings),
  )
  const out: SettingsRecord = { ...DEFAULT_SETTINGS, normRules: { ...DEFAULT_SETTINGS.normRules } }
  for (const row of rows) {
    if (row.key in out) (out as unknown as Record<string, unknown>)[row.key] = row.value
  }
  return out
}

export async function getSetting<K extends keyof SettingsRecord>(key: K): Promise<SettingsRecord[K]> {
  return (await getSettings())[key]
}

export async function setSetting<K extends keyof SettingsRecord>(
  key: K,
  value: SettingsRecord[K],
): Promise<void> {
  await withTransaction([STORE.settings], 'readwrite', (tx) =>
    putRow(tx, STORE.settings, { key, value }),
  )
}

export async function setSettings(patch: Partial<SettingsRecord>): Promise<void> {
  const entries = Object.entries(patch) as [string, unknown][]
  await withTransaction([STORE.settings], 'readwrite', async (tx) => {
    for (const [key, value] of entries) await putRow(tx, STORE.settings, { key, value })
  })
}
