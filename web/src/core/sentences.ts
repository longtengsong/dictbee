/**
 * 句单 JSON v2 契约（architecture-plan §C.5）。
 *
 * CLI 与 Web 的唯一接口；Web 侧的仲裁实现。纯类型 + 纯校验函数。
 */

export interface SentenceGenerator {
  tool: string
  toolVersion: string
  engine: string
  model: string
  language: string
  device: string
  computeType: string
}

export interface SentenceMedia {
  fileName: string
  durationMs: number
  sizeBytes: number
  /** 内容指纹 `sha256:...`：sizeBytes ≤ 4 MiB 整文件，否则 sizeLe64‖头/中/尾 1 MiB（与 storage/fingerprint.ts 同规则）；可选，给了则与本地媒体指纹比对。 */
  fileHash?: string
}

/** 断句参数快照（六字段全必填）。 */
export interface SentenceOptions {
  /** 强停顿必断阈值（ms）。 */
  pauseSplitMs: number
  /** 句首气口（ms）。 */
  padStartMs: number
  maxWords: number
  maxSec: number
  minWords: number
  dropLowConf: boolean
}

/** `asr` = 机器文本；`user` = 用户文本。 */
export type SentenceSource = 'asr' | 'user'

export interface Sentence {
  /** 从 0 递增，导入时校验连续。 */
  index: number
  startMs: number
  endMs: number
  text: string
  confidence?: number
  source: SentenceSource
  /** 同一语法句组长停顿拆分标记。 */
  groupId?: string
  partIndex?: number
  partCount?: number
}

export interface SentenceJsonV2 {
  format: 'dictbee.sentences'
  version: 2
  generator: SentenceGenerator
  media: SentenceMedia
  options: SentenceOptions
  sentences: Sentence[]
}

/** v2 是唯一运行时契约。 */
export type SentenceJson = SentenceJsonV2

export type ValidateResult =
  | { ok: true; data: SentenceJsonV2 }
  | { ok: false; errors: string[] }

/** endMs 允许超出媒体时长的容差（句尾气口 pad）。 */
const END_PAD_MS = 2000

const FORMAT = 'dictbee.sentences' as const
const SUPPORTED_VERSION = 2

type Dict = Record<string, unknown>

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function needStr(src: Dict, key: string, where: string, errors: string[]): void {
  if (!isStr(src[key])) errors.push(`${where}：${key} 缺失或不是字符串`)
}

function needInt(
  src: Dict,
  key: string,
  where: string,
  errors: string[],
  min = 0,
): void {
  const v = src[key]
  if (!isInt(v) || v < min) {
    errors.push(`${where}：${key} 缺失或不是 ≥${min} 的整数（收到 ${JSON.stringify(v)}）`)
  }
}

function needDict(src: Dict, key: string, where: string, errors: string[]): Dict | null {
  if (!isDict(src[key])) {
    errors.push(`${where}：${key} 缺失或不是对象`)
    return null
  }
  return src[key] as Dict
}

function needBool(src: Dict, key: string, where: string, errors: string[]): void {
  if (typeof src[key] !== 'boolean') errors.push(`${where}：${key} 缺失或不是布尔值`)
}

/**
 * 校验句单 JSON v2：收集全部错误（不抛异常）；六 options 字段全必填校验。
 */
export function validateSentenceJson(input: unknown): ValidateResult {
  const errors: string[] = []
  if (!isDict(input)) return { ok: false, errors: ['这不是 DictBee 句单：根节点应为 JSON 对象'] }

  if (input.format !== FORMAT) {
    errors.push(
      `这不是 DictBee 句单：format 应为 "${FORMAT}"（收到 ${JSON.stringify(input.format) ?? 'undefined'}）`,
    )
  }
  if (input.version !== SUPPORTED_VERSION) {
    errors.push(
      `不识别的句单版本：version = ${JSON.stringify(input.version)}。当前仅支持 version ${SUPPORTED_VERSION}，` +
        `请更新应用或用配套版本的 CLI 重新生成`,
    )
  }

  const gen = needDict(input, 'generator', 'generator', errors)
  if (gen) {
    for (const k of ['tool', 'toolVersion', 'engine', 'model', 'language', 'device', 'computeType']) {
      needStr(gen, k, 'generator', errors)
    }
  }

  const media = needDict(input, 'media', 'media', errors)
  if (media) {
    needStr(media, 'fileName', 'media', errors)
    needInt(media, 'durationMs', 'media.durationMs（媒体总时长，毫秒）', errors)
    needInt(media, 'sizeBytes', 'media', errors)
    if (media.fileHash !== undefined && !isStr(media.fileHash)) {
      errors.push('media：fileHash 应为字符串（如 "sha256:..."）')
    }
  }

  const opts = needDict(input, 'options', 'options', errors)
  if (opts) {
    needInt(opts, 'pauseSplitMs', 'options.pauseSplitMs', errors, 1)
    needInt(opts, 'padStartMs', 'options.padStartMs', errors)
    needInt(opts, 'maxWords', 'options.maxWords', errors, 1)
    needInt(opts, 'maxSec', 'options.maxSec', errors, 1)
    needInt(opts, 'minWords', 'options.minWords', errors, 1)
    needBool(opts, 'dropLowConf', 'options', errors)
  }

  const raw = input.sentences
  if (!Array.isArray(raw)) {
    errors.push('sentences 缺失或不是数组')
  } else {
    if (raw.length < 1) errors.push('句单里没有任何句子：至少要有 1 句')
    const durationMs = isDict(media) && isInt(media.durationMs) ? media.durationMs : null
    raw.forEach((s, i) => {
      const where = `第 ${i + 1} 句（sentences[${i}]）`
      if (!isDict(s)) {
        errors.push(`${where}：应为对象`)
        return
      }
      if (s.index !== i) {
        errors.push(`${where}：index 应为 ${i}（从 0 连续递增，收到 ${JSON.stringify(s.index)}）`)
      }
      needInt(s, 'startMs', where, errors)
      needInt(s, 'endMs', where, errors)
      needStr(s, 'text', where, errors)
      if (s.confidence !== undefined && !(typeof s.confidence === 'number' && Number.isFinite(s.confidence))) {
        errors.push(`${where}：confidence 应为数字（句内词概率均值）`)
      }
      if (s.source !== 'asr' && s.source !== 'user') {
        errors.push(`${where}：source 应为 "asr" 或 "user"（收到 ${JSON.stringify(s.source)}）`)
      }
      if (isInt(s.startMs) && isInt(s.endMs)) {
        if (s.startMs < 0) errors.push(`${where}：startMs 不能为负数`)
        else if (s.startMs >= s.endMs) errors.push(`${where}：startMs(${s.startMs}) ≥ endMs(${s.endMs})，时间戳倒序或零长`)
        if (durationMs !== null && s.endMs > durationMs + END_PAD_MS) {
          errors.push(`${where}：endMs(${s.endMs}) 超出媒体总长 ${durationMs}ms + ${END_PAD_MS}ms 容差`)
        }
      }
    })
  }

  // v2 是唯一运行时契约；这里已拒绝 version != 2，返回 v2。
  return errors.length === 0 ? { ok: true, data: input as unknown as SentenceJsonV2 } : { ok: false, errors }
}
