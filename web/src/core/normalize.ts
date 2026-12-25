/**
 * 归一化管道（Q4：N1 + N2/N6/N7/N8 可开关，N10 常开）。
 *
 * 答案与用户输入走同一管道；纯字符串变换，零 DOM、零 storage import、零副作用。
 * strict 语义只出现在 resolveRules：开启时四个等价开关全部视为 false，
 * 但四个开关值仍按设置原样保存。
 */
import type { NormRules } from './types'

/** 默认开关：N2/N6/N7/N8 全开。 */
export const DEFAULT_NORM_RULES: Readonly<NormRules> = Object.freeze({
  n2: true,
  n6: true,
  n7: true,
  n8: true,
})

/**
 * 补全部分开关为完整规则集（浅拷贝，不改入参）。
 * `strict=true` 是判定时的瞬时口径：关闭全部容错等价。
 */
export function resolveRules(partial?: Partial<NormRules>, strict = false): NormRules {
  if (strict) return { n2: false, n6: false, n7: false, n8: false }
  return { ...DEFAULT_NORM_RULES, ...partial }
}

/* ---- N1 附带（常开）：零宽/格式控制符剥离。这些字符不可见且不属于 \s，
 * 粘贴带入时会粘在词内让同词判错。 ---- */
const FORMAT_CHARS = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g

/* ---- N2：弯引号/反引号 → 直引号（含 ʻ U+02BB 与 ` U+0060）。 ---- */
const CURLY_SINGLE = /[\u2018\u2019\u02BB`]/g
const CURLY_DOUBLE = /[\u201C\u201D]/g

/* ---- N7：标点/符号剥离，保留 ' 与 -（\p{P}\p{S} 全删，例外回调放行）。 ---- */
const PUNCT_OR_SYMBOL = /[\p{P}\p{S}]/gu
const keepApostropheHyphen = (ch: string): string => (ch === "'" || ch === '-' ? ch : '')

/* ---- N8：词内连字符删除（仅当两侧均为字母；循环处理连续连字）。 ---- */
const IN_WORD_HYPHEN = /(\p{L})-(\p{L})/gu

/** N1 常开 → N2/N6/N7/N8 按开关 → N10 在 tokenize。非字符串输入防御性返回 ''。 */
export function normalize(text: string, rules?: Partial<NormRules>): string {
  const r = resolveRules(rules)
  if (typeof text !== 'string') return ''
  let s = text.normalize('NFKC') // N1 Unicode 归形：ﬁ→fi、全角→半角
  s = s.replace(FORMAT_CHARS, '') // N1 附带：剥零宽/格式控制符
  if (r.n2) s = s.replace(CURLY_SINGLE, "'").replace(CURLY_DOUBLE, '"')
  if (r.n6) s = s.toLowerCase()
  if (r.n7) s = s.replace(PUNCT_OR_SYMBOL, keepApostropheHyphen)
  if (r.n8) {
    let prev: string
    do {
      prev = s
      s = s.replace(IN_WORD_HYPHEN, '$1$2')
    } while (s !== prev)
  }
  return s
}

/* ---- N10 碎片 token 合并（常开）：token 以 ' 开头且词干属于该集合时并入前一 token。 ---- */
const APOSTROPHE_FRAGS = new Set(['s', 'll', 're', 've', 'd', 'm', 't'])

/** N10：折叠空白并分词（常开；空串 / 纯空白 → []） */
export function tokenize(normText: string): string[] {
  if (typeof normText !== 'string') return []
  const out: string[] = []
  for (const t of normText.trim().split(/\s+/)) {
    if (t.length === 0) continue
    const frag = t.charAt(0) === "'" && APOSTROPHE_FRAGS.has(t.slice(1).toLowerCase())
    if (frag && out.length > 0) out[out.length - 1] += t
    else if (!frag) out.push(t)
  }
  return out
}
