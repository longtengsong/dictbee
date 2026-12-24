/**
 * 归一化管道 N1–N10（docs/design/mvp.md §5.1）。
 *
 * 答案与用户输入走同一管道（PRD FR-4.2 不变量）；纯字符串变换，
 * 零 DOM、零 storage import、零副作用、不改写入参。
 * 管道顺序固定 N1→N9（N10 折叠空白并分词在 tokenize），每条规则可开关
 * （N1/N10 常开；N1 同时剥零宽/格式字符），开关存 settings.normRules；N3/N4/N5 词表为
 * 模块常量，实现时按教材实际增补条目、不改接口。
 */
import type { NormRules } from './types'

/** 默认开关（一体一槽口径：N2/N6/N7/N8/N9 开，N3/N4/N5 关；N1/N10 常开无开关位） */
export const DEFAULT_NORM_RULES: Readonly<NormRules> = Object.freeze({
  n2: true,
  n3: false,
  n4: false,
  n5: false,
  n6: true,
  n7: true,
  n8: true,
  n9: true,
})

/** 补全部分开关为完整规则集（浅拷贝，不改入参、不污染 DEFAULT_NORM_RULES） */
export function resolveRules(partial?: Partial<NormRules>): NormRules {
  return { ...DEFAULT_NORM_RULES, ...partial }
}

/* ---- N1 附带（常开）：零宽/格式控制符剥离（U+00AD 软连字符、U+034F、U+061C、U+180E、
 * U+200B–U+200F 零宽空格/ZWNJ/ZWJ/LRM/RLM、U+202A–U+202E 与 U+2060–U+2064 双向/连接控制、
 * U+FEFF）——这些字符不可见且不属于 \s，输入法上屏/粘贴带入时会粘在词内让同词判错 ---- */
const FORMAT_CHARS = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g

/* ---- N2：弯引号/反引号 → 直引号（含 ʻ U+02BB 与 ` U+0060） ---- */
const CURLY_SINGLE = /[\u2018\u2019\u02BB`]/g
const CURLY_DOUBLE = /[\u201C\u201D]/g

/* ---- N3：缩写展开·基本（分词前的字符串级替换，词边界整词匹配；默认关）。
 * 「一体一槽」口径：缩写默认不展开、按一个词一槽（don't/let's 各 1 槽）；
 * 开启后按展开词数计槽（do not = 2 槽）。can't→cannot、won't→will not 为不规则项；
 * 仅列出的条目会被展开（'s 属格如 "the book's cover" 不在表内，不展开）。 ---- */
const CONTRACTIONS: Readonly<Record<string, string>> = {
  "don't": 'do not',
  "doesn't": 'does not',
  "didn't": 'did not',
  "isn't": 'is not',
  "aren't": 'are not',
  "wasn't": 'was not',
  "weren't": 'were not',
  "hasn't": 'has not',
  "haven't": 'have not',
  "hadn't": 'had not',
  "can't": 'cannot',
  "won't": 'will not',
  "wouldn't": 'would not',
  "shouldn't": 'should not',
  "couldn't": 'could not',
  "mustn't": 'must not',
  "it's": 'it is',
  "that's": 'that is',
  "there's": 'there is',
  "what's": 'what is',
  "who's": 'who is',
  "he's": 'he is',
  "she's": 'she is',
  "let's": 'let us',
  "i'm": 'i am',
  "i've": 'i have',
  "you've": 'you have',
  "we've": 'we have',
  "they've": 'they have',
  "i'll": 'i will',
  "you'll": 'you will',
  "we'll": 'we will',
  "they'll": 'they will',
  "that'll": 'that will',
  "i'd": 'i would',
  "you'd": 'you would',
  "we'd": 'we would',
  "they'd": 'they would',
  "you're": 'you are',
  "we're": 'we are',
  "they're": 'they are',
}

/* ---- N4：缩写展开·口语（默认关，第二张表） ---- */
const COLLOQUIAL: Readonly<Record<string, string>> = {
  gonna: 'going to',
  wanna: 'want to',
  gotta: 'got to',
  kinda: 'kind of',
  outta: 'out of',
  lemme: 'let me',
  gimme: 'give me',
  dunno: 'do not know',
}

/* ---- N5：填充词剔除（词边界删除表，默认关；表可编辑 = 常量数组） ---- */
const FILLERS = ['um', 'uh', 'er', 'ah', 'hmm'] as const
const FILLER_RE = new RegExp(`\\b(?:${FILLERS.join('|')})\\b`, 'gi')

/* ---- N7：标点/符号剥离，保留 ' 与 -（\p{P}\p{S} 全删，例外回调放行） ---- */
const PUNCT_OR_SYMBOL = /[\p{P}\p{S}]/gu
const keepApostropheHyphen = (ch: string): string => (ch === "'" || ch === '-' ? ch : '')

/* ---- N8：词内连字符删除（仅当两侧均为字母；循环处理连续连字 co-op-erate，
 * 不用 lookbehind 以兼容旧 Safari） ---- */
const IN_WORD_HYPHEN = /(\p{L})-(\p{L})/gu

/* ---- N9：数字词 ↔ 数字串映射（仅单 token 对单 token；
 * "twenty five" 与 "25" 不等价为已知局限 §7） ---- */
const NUMBER_ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen',
  'eighteen', 'nineteen', 'twenty',
] as const
const NUMBER_TENS: ReadonlyArray<readonly [string, number]> = [
  ['thirty', 30], ['forty', 40], ['fifty', 50], ['sixty', 60],
  ['seventy', 70], ['eighty', 80], ['ninety', 90],
]
const NUMBER_WORDS: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>()
  NUMBER_ONES.forEach((word, n) => map.set(word, n))
  for (const [word, n] of NUMBER_TENS) map.set(word, n)
  map.set('hundred', 100)
  map.set('thousand', 1000)
  return map
})()

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 词表整词替换（N3/N4 共用）：\b 词边界、大小写不敏感；
 * 匹配词首字母大写时保留展开结果首字母大写（N6 关闭时口径不突变）。
 */
function expandWords(text: string, table: Readonly<Record<string, string>>): string {
  const keys = Object.keys(table).sort((a, b) => b.length - a.length)
  const re = new RegExp(`\\b(?:${keys.map(escapeRe).join('|')})\\b`, 'gi')
  return text.replace(re, (m: string) => {
    const expansion = table[m.toLowerCase()] ?? m
    const first = m.charAt(0)
    return first !== first.toLowerCase()
      ? expansion.charAt(0).toUpperCase() + expansion.slice(1)
      : expansion
  })
}

/** N1 常开（NFKC + 剥零宽/格式字符）→ N2…N9 按开关 → N10 在 tokenize。非字符串输入防御性返回 ''（不抛异常）。 */
export function normalize(text: string, rules?: Partial<NormRules>): string {
  const r = resolveRules(rules)
  if (typeof text !== 'string') return ''
  let s = text.normalize('NFKC') // N1 Unicode 归形：ﬁ→fi、全角→半角（常开）
  s = s.replace(FORMAT_CHARS, '') // N1 附带：剥零宽/格式控制符（不可见且非 \s，防粘词判错）
  if (r.n2) s = s.replace(CURLY_SINGLE, "'").replace(CURLY_DOUBLE, '"')
  if (r.n3) s = expandWords(s, CONTRACTIONS) // 默认关：缩写一体一槽，不展开
  if (r.n4) s = expandWords(s, COLLOQUIAL)
  if (r.n5) s = s.replace(FILLER_RE, ' ')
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

/* ---- N10 碎片 token 合并（一体一槽）：token 以 ' 开头且词干属于该集合
 * （不区分大小写）时并入前一 token（"let 's" → "let's"）；句首无前一 token
 * 则丢弃该碎片。不影响 N8 连字符合并与普通 token（词中撇号如 don't 本就是一个 token）。 ---- */
const APOSTROPHE_FRAGS = new Set(['s', 'll', 're', 've', 'd', 'm', 't'])

/** N10：折叠空白并分词（常开）+ 撇号碎片并入前一 token（一体一槽；空串 / 纯空白 → []） */
export function tokenize(normText: string): string[] {
  if (typeof normText !== 'string') return []
  const out: string[] = []
  for (const t of normText.trim().split(/\s+/)) {
    if (t.length === 0) continue
    const frag = t.charAt(0) === "'" && APOSTROPHE_FRAGS.has(t.slice(1).toLowerCase())
    if (frag && out.length > 0) out[out.length - 1] += t
    else if (!frag) out.push(t)
    // frag 且无前一 token（句首碎片）：丢弃
  }
  return out
}

/**
 * token key：N9 数字等价落在 key 层。大小写不在此处理（由 N6 开关决定），
 * 数字词匹配区分大小写——N6 关闭时 "Two" 与 "two" 不等价，口径不被 N9 隐式打破。
 */
export function tokenKey(token: string, rules?: Partial<NormRules>): string {
  if (!resolveRules(rules).n9) return token
  const mapped = NUMBER_WORDS.get(token)
  return mapped === undefined ? token : String(mapped)
}
