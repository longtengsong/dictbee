/**
 * 句单 JSON v1 契约（docs/design/mvp.md §3.1）。
 *
 * CLI（cli/dictbee_prep.py dataclass 镜像）与 Web 的唯一接口，两边都以设计文档为仲裁：
 * 任何字段增删必须先改文档并升 version，再改两端。本文件是 Web 侧的仲裁实现，
 * 纯类型 + 纯校验函数 —— 零 DOM、零 storage（§2.2 core 不变量）。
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
  /** `sha256:...`；可选，给了则与本地视频 hash 比对（§3.1 配对校验） */
  fileHash?: string
}

/** 断句参数快照（可复现 / 对比实验） */
export interface SentenceOptions {
  gapMs: number
  maxWords: number
  maxSec: number
  minWords: number
  /**
   * 句首气口毫秒（CLI 新增，可选附加字段：旧句单没有，校验器不校验、透传）。
   * 语义：句 startMs = max(0, 首词 start − padStartMs)，与句尾 300ms 气口对称。
   */
  padStartMs?: number
}

/** `asr` = 机器文本，预期有错、允许用户在 Web 端改；`user` = 用户文本（预留） */
export type SentenceSource = 'asr' | 'user'

export interface Sentence {
  /** 从 0 递增，导入时校验连续 */
  index: number
  /** 句级时间戳（int 毫秒），0 ≤ startMs < endMs ≤ media.durationMs + 2000 */
  startMs: number
  endMs: number
  text: string
  /** 句内词概率均值，可选 */
  confidence?: number
  source: SentenceSource
  /**
   * 同一语法句组标记（CLI v2.1 长停顿拆分，v1 可选附加字段；校验器不校验、透传）。
   * 语法句（句末标点界定）被语音长停顿拆成 ≥2 段时：同组各段 groupId 相同（`g<n>`，
   * n 为语法句序号 1 起）、partIndex 1 起、partCount 为该组总段数；整句未拆不设。
   * text 保持该段实际转写文本。编辑语义见 storage/editing.ts（拆句继承重算、跨组并句清组）。
   */
  groupId?: string
  partIndex?: number
  partCount?: number
}

export interface SentenceJson {
  /** 固定标识，导入时校验 */
  format: 'dictbee.sentences'
  /** 整数；向上兼容字段可加，不识别的 version → 拒绝 */
  version: 1
  generator: SentenceGenerator
  media: SentenceMedia
  options: SentenceOptions
  sentences: Sentence[]
}

/** 校验结果：违反任何一条 → 导入整体拒绝（NFR-3，不部分导入），errors 为人话 + 位置 */
export type ValidateResult =
  | { ok: true; data: SentenceJson }
  | { ok: false; errors: string[] }

/** endMs 允许超出媒体时长的容差（句尾气口 pad，§3.1） */
const END_PAD_MS = 2000

const FORMAT = 'dictbee.sentences' as const
const SUPPORTED_VERSION = 1

type Dict = Record<string, unknown>

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function needStr(src: Dict, key: string, where: string, errors: string[]): void {
  if (!isStr(src[key])) errors.push(`${where}：${key} 缺失或不是字符串`)
}

function needInt(src: Dict, key: string, where: string, errors: string[], min = 0): void {
  const v = src[key]
  if (!isInt(v) || v < min) errors.push(`${where}：${key} 缺失或不是 ≥${min} 的整数（收到 ${JSON.stringify(v)}）`)
}

function needDict(src: Dict, key: string, where: string, errors: string[]): Dict | null {
  if (!isDict(src[key])) {
    errors.push(`${where}：${key} 缺失或不是对象`)
    return null
  }
  return src[key] as Dict
}

/**
 * 校验句单 JSON（§3.1）：
 * - format 固定 `dictbee.sentences`；version 仅识别 1；
 * - sentences ≥ 1 句、index 从 0 连续递增；
 * - 每句 0 ≤ startMs < endMs ≤ media.durationMs + 2000；
 * 收集全部错误（不抛异常），由导入层决定如何呈现。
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
  if (gen) for (const k of ['tool', 'toolVersion', 'engine', 'model', 'language', 'device', 'computeType']) needStr(gen, k, 'generator', errors)

  const media = needDict(input, 'media', 'media', errors)
  if (media) {
    needStr(media, 'fileName', 'media', errors)
    needInt(media, 'durationMs', 'media.durationMs（媒体总时长，毫秒）', errors)
    needInt(media, 'sizeBytes', 'media', errors)
    if (media.fileHash !== undefined && !isStr(media.fileHash)) errors.push('media：fileHash 应为字符串（如 "sha256:..."）')
  }

  const opts = needDict(input, 'options', 'options', errors)
  if (opts) for (const k of ['gapMs', 'maxWords', 'maxSec', 'minWords']) needInt(opts, k, `options.${k}`, errors)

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
      if (s.index !== i) errors.push(`${where}：index 应为 ${i}（从 0 连续递增，收到 ${JSON.stringify(s.index)}）`)
      needInt(s, 'startMs', where, errors)
      needInt(s, 'endMs', where, errors)
      needStr(s, 'text', where, errors)
      if (s.confidence !== undefined && !(typeof s.confidence === 'number' && Number.isFinite(s.confidence))) {
        errors.push(`${where}：confidence 应为数字（句内词概率均值）`)
      }
      if (s.source !== 'asr' && s.source !== 'user') errors.push(`${where}：source 应为 "asr" 或 "user"（收到 ${JSON.stringify(s.source)}）`)
      if (isInt(s.startMs) && isInt(s.endMs)) {
        if (s.startMs < 0) errors.push(`${where}：startMs 不能为负数`)
        else if (s.startMs >= s.endMs) errors.push(`${where}：startMs(${s.startMs}) ≥ endMs(${s.endMs})，时间戳倒序或零长`)
        if (durationMs !== null && s.endMs > durationMs + END_PAD_MS) {
          errors.push(`${where}：endMs(${s.endMs}) 超出媒体总长 ${durationMs}ms + ${END_PAD_MS}ms 容差`)
        }
      }
    })
  }

  return errors.length === 0 ? { ok: true, data: input as unknown as SentenceJson } : { ok: false, errors }
}
