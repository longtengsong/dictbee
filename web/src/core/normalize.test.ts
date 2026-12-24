/**
 * U2 单测：归一化管道 N1–N10（docs/design/mvp.md §5.1）。
 * 覆盖：每条规则正/反例与开/关、管道顺序组合、大小写/标点/撇号/数字、
 * 空串与纯标点等极端输入、纯函数无副作用（DEFAULT_NORM_RULES 不被污染）。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_NORM_RULES, normalize, resolveRules, tokenKey, tokenize } from './normalize'

describe('N1 Unicode 归形（常开）', () => {
  it('连字 ﬁ/ﬂ → fi/fl', () => {
    expect(normalize('ﬁle ﬂow')).toBe('file flow')
  })

  it('全角字母/标点 → 半角并剥标点', () => {
    expect(normalize('Ｈｅｌｌｏ， ｗｏｒｌｄ！')).toBe('hello world')
    expect(normalize('Ｈｅｌｌｏ， ｗｏｒｌｄ！', { n7: false })).toBe('hello, world!')
  })

  it('剥零宽/格式控制符（不可见且非 \\s）', () => {
    const off = { n2: false, n6: false, n7: false, n8: false, n9: false }
    expect(normalize('muse\u200bum', off)).toBe('museum')
    expect(normalize('mus\u00adeum', off)).toBe('museum')
    expect(normalize('\uFEFFmuseum\u200B', off)).toBe('museum')
    expect(tokenize(normalize('museum\u200b go', off))).toEqual(['museum', 'go'])
  })
})

describe('N2 弯引号/反引号 → 直引号', () => {
  it('‘ ’ “ ” ` 全部归一（其余规则关，断言纯替换）', () => {
    expect(normalize('‘a’ “b” `c`', { n3: false, n6: false, n7: false })).toBe(`'a' "b" 'c'`)
  })

  it('关闭 N2 时弯撇号被 N7 删除（直撇号例外不覆盖弯撇号）', () => {
    expect(normalize('don’t', { n2: false, n3: false })).toBe('dont')
  })
})

describe('N3 缩写展开·基本（默认关·一体一槽；开启后分词前字符串级替换）', () => {
  it("默认关（一体一槽）：don't/let's 不展开，各 1 token", () => {
    expect(tokenize(normalize("Don't stop, let's go."))).toEqual(["don't", 'stop', "let's", 'go'])
  })

  it("N3 开启回退旧行为：don't → do not（2 个 token，RK7 展开口径）", () => {
    expect(tokenize(normalize("Don't be late.", { n3: true }))).toEqual(['do', 'not', 'be', 'late'])
  })

  it("N3 开启：can't → cannot（单 token，不规则项）", () => {
    expect(tokenize(normalize("I can't go", { n3: true }))).toEqual(['i', 'cannot', 'go'])
  })

  it('N3 开启词边界：don\'ts 不被展开', () => {
    expect(normalize("don'ts and don't", { n6: false, n3: true })).toBe("don'ts and do not")
  })

  it("N3 开启且 N6 关闭时保留首字母大写：Don't → Do not、I'm → I am", () => {
    expect(normalize("Don't", { n6: false, n3: true })).toBe('Do not')
    expect(normalize("I'm here", { n6: false, n3: true })).toBe('I am here')
  })

  it("关闭 N3：don't 靠 N7 撇号例外原样保留", () => {
    expect(tokenize(normalize("don't", { n3: false }))).toEqual(["don't"])
  })
})

describe('N10 碎片 token 合并（一体一槽：撇号碎片并入前一 token）', () => {
  it("let 's 碎片合并：'s/'ll/'re/'ve/'d 各并入前一 token 成一个词", () => {
    expect(tokenize("let 's go")).toEqual(["let's", 'go'])
    expect(tokenize("I 'll go")).toEqual(["I'll", 'go'])
    expect(tokenize("they 're here")).toEqual(["they're", 'here'])
    expect(tokenize("we 've won")).toEqual(["we've", 'won'])
    expect(tokenize("I 'd go")).toEqual(["I'd", 'go'])
  })

  it("碎片在句首（前一 token 不存在）被丢弃", () => {
    expect(tokenize("'s go")).toEqual(['go'])
    expect(tokenize("'m fine")).toEqual(['fine'])
    expect(tokenize("'t")).toEqual([])
  })

  it('碎片表不区分大小写；表外撇号 token（如属格误切分）不合并', () => {
    expect(tokenize("we 'LL go")).toEqual(["we'LL", 'go'])
    expect(tokenize("the book 's cover")).toEqual(['the', "book's", 'cover']) // 前一 token 是 book
    expect(tokenize("O'Brien stays")).toEqual(["O'Brien", 'stays']) // 词中撇号本就是一个 token
    expect(tokenize("odd 'x out")).toEqual(['odd', "'x", 'out']) // 'x 不在碎片表，独立 token
  })

  it('真实管道：normalize + tokenize 后缩写一体一槽（N6 开小写、N7 剥标点）', () => {
    expect(tokenize(normalize("Tom 's car."))).toEqual(["tom's", 'car'])
    expect(tokenize(normalize("don't"))).toEqual(["don't"])
  })

  it('不影响 N8 连字符合并：co-op-erate 照旧一 token，碎片合并只认撇号', () => {
    expect(tokenize(normalize('co-op-erate'))).toEqual(['cooperate'])
    expect(tokenize(normalize('co-op-erate, let \'s go'))).toEqual(['cooperate', "let's", 'go'])
  })
})

describe('N4 缩写展开·口语（默认关）', () => {
  it('默认关闭：gonna 原样保留', () => {
    expect(normalize('gonna go')).toBe('gonna go')
  })

  it('开启：gonna → going to、wanna → want to（各成 2 token）', () => {
    expect(tokenize(normalize('gonna wanna go', { n4: true }))).toEqual([
      'going', 'to', 'want', 'to', 'go',
    ])
  })
})

describe('N5 填充词剔除（默认关）', () => {
  it('默认关闭：um/uh 原样保留', () => {
    expect(tokenize(normalize('um uh hello'))).toEqual(['um', 'uh', 'hello'])
  })

  it('开启：Um/uh 被剔除（大小写不敏感），残留空白由 N10 折叠', () => {
    expect(tokenize(normalize('Um, uh… hello', { n5: true }))).toEqual(['hello'])
  })

  it('词边界：another / gum / error 不被误删', () => {
    expect(tokenize(normalize('another gum error, um', { n5: true }))).toEqual([
      'another', 'gum', 'error',
    ])
  })
})

describe('N6 大小写', () => {
  it('开启（默认）：The END. → the end', () => {
    expect(normalize('The END.')).toBe('the end')
  })

  it('关闭：大小写原样保留', () => {
    expect(normalize('The End', { n6: false, n7: false })).toBe('The End')
  })
})

describe('N7 标点剥离（保留 \' 与 -）', () => {
  it("撇号与词内连字符保留，逗号/破折号/叹号删除（关 N8 以隔离 N7 的 '-' 例外）", () => {
    expect(tokenize(normalize("Well-known, O'Brien — don't!", { n3: false, n8: false }))).toEqual([
      'well-known', "o'brien", "don't",
    ])
  })

  it('关闭 N7：标点原样保留成 token', () => {
    expect(tokenize(normalize('Hello, world! 42%', { n7: false }))).toEqual([
      'hello,', 'world!', '42%',
    ])
  })
})

describe('N8 词内连字符', () => {
  it('开启（默认）：co-operate → cooperate，连续连字 co-op-erate → cooperate', () => {
    expect(normalize('co-operate well-known')).toBe('cooperate wellknown')
    expect(normalize('co-op-erate')).toBe('cooperate')
  })

  it('关闭 N8：连字符原样保留', () => {
    expect(normalize('co-operate', { n8: false })).toBe('co-operate')
  })

  it('独立破折号（两侧非字母）不被删除', () => {
    expect(tokenize(normalize('well - known'))).toEqual(['well', '-', 'known'])
  })
})

describe('N9 数字等价（tokenKey 层）', () => {
  it('数字词 ↔ 数字串同 key', () => {
    expect(tokenKey('two')).toBe('2')
    expect(tokenKey('2')).toBe('2')
    expect(tokenKey('zero')).toBe('0')
    expect(tokenKey('twenty')).toBe('20')
    expect(tokenKey('ninety')).toBe('90')
    expect(tokenKey('hundred')).toBe('100')
    expect(tokenKey('thousand')).toBe('1000')
    expect(tokenKey('1000')).toBe('1000')
  })

  it('关闭 N9：key 恒等，two 与 2 不等价', () => {
    expect(tokenKey('two', { n9: false })).toBe('two')
    expect(tokenKey('two', { n9: false })).not.toBe(tokenKey('2', { n9: false }))
  })

  it('大小写不在 key 层处理（由 N6 管道层决定）', () => {
    expect(tokenKey('THREE')).toBe('THREE')
    expect(tokenKey('three')).toBe('3')
  })

  it('已知局限：仅单 token 对单 token，twenty five 与 25 不等价（§7）', () => {
    const keys = tokenize(normalize('twenty five')).map((t) => tokenKey(t))
    expect(keys).toEqual(['20', '5'])
    expect(keys).not.toEqual([tokenKey('25')])
  })
})

describe('管道组合与顺序', () => {
  it('N2 先于 N3：弯撇号缩写也能展开（N3 开启）', () => {
    expect(tokenize(normalize('don’t say “hi”', { n3: true }))).toEqual(['do', 'not', 'say', 'hi'])
  })

  it('N2 归一直撇号后碎片合并照常（N3 关）：don’t → don\'t 一 token', () => {
    expect(tokenize(normalize('don’t say “hi”'))).toEqual(["don't", 'say', 'hi'])
  })
})

describe('空输入与极端输入', () => {
  it('空串 / 纯空白：normalize 不做字符串折叠（N10 落在 tokenize），tokenize → []', () => {
    expect(normalize('')).toBe('')
    expect(normalize('   \t\n  ')).toBe('   \t\n  ')
    expect(tokenize('')).toEqual([])
    expect(tokenize('   \t\n  ')).toEqual([])
  })

  it('纯标点：N7 开 → 空；N7 关 → 保留', () => {
    expect(tokenize(normalize('!!! ??? ...'))).toEqual([])
    expect(tokenize(normalize('!!! ???', { n7: false }))).toEqual(['!!!', '???'])
  })

  it('emoji 等符号被 N7 剥离；制表/换行折叠为单空格', () => {
    expect(tokenize(normalize('good 👍 job\tsecond\nline'))).toEqual([
      'good', 'job', 'second', 'line',
    ])
  })

  it('长输入不丢词', () => {
    expect(tokenize(normalize('word '.repeat(100)))).toHaveLength(100)
  })

  it('非字符串输入防御性返回空（不抛异常）', () => {
    expect(normalize(undefined as unknown as string)).toBe('')
    expect(tokenize(null as unknown as string)).toEqual([])
  })
})

describe('规则开关与纯度', () => {
  it('resolveRules 部分覆盖，其余取默认', () => {
    const r = resolveRules({ n3: false, n4: true })
    expect(r.n3).toBe(false)
    expect(r.n4).toBe(true)
    expect(r.n2).toBe(true)
    expect(r.n9).toBe(true)
  })

  it('resolveRules 不污染 DEFAULT_NORM_RULES（无副作用）', () => {
    resolveRules({ n9: false, n6: false })
    expect(DEFAULT_NORM_RULES.n9).toBe(true)
    expect(DEFAULT_NORM_RULES.n6).toBe(true)
    expect(DEFAULT_NORM_RULES.n4).toBe(false)
  })

  it('默认开关符合一体一槽口径（N3/N4/N5 关，其余开）', () => {
    expect(DEFAULT_NORM_RULES).toEqual({
      n2: true, n3: false, n4: false, n5: false, n6: true, n7: true, n8: true, n9: true,
    })
  })
})
