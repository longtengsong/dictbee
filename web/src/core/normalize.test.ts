import { describe, expect, it } from 'vitest'
import { DEFAULT_NORM_RULES, normalize, resolveRules, tokenize } from './normalize'

describe('resolveRules', () => {
  it('默认四条全开；部分输入只覆盖给出的键', () => {
    expect(DEFAULT_NORM_RULES).toEqual({ n2: true, n6: true, n7: true, n8: true })
    expect(resolveRules({ n6: false })).toEqual({ n2: true, n6: false, n7: true, n8: true })
  })

  it('strict=true 瞬时关闭四条，不改保存值', () => {
    expect(resolveRules({ n6: true }, true)).toEqual({ n2: false, n6: false, n7: false, n8: false })
    expect(resolveRules(undefined, true)).toEqual({ n2: false, n6: false, n7: false, n8: false })
  })
})

describe('normalize', () => {
  it('N1：NFKC 与零宽格式字符常开', () => {
    expect(normalize('ﬁve')).toBe('five')
    expect(normalize('a\u200bb')).toBe('ab')
  })

  it('N2：弯引号、反引号转直引号，可关闭', () => {
    expect(normalize("don’t “y”", { n7: false })).toBe("don't \"y\"")
    expect(normalize('`it` ‘x’')).toBe("'it' 'x'")
    expect(normalize("don’t", { n2: false, n7: false })).toBe('don’t')
  })

  it('N6：默认小写，可关闭', () => {
    expect(normalize('The Bee')).toBe('the bee')
    expect(normalize('The Bee', { n6: false })).toBe('The Bee')
  })

  it('N7：剥离标点符号但保留 \' 与 -；可关闭', () => {
    expect(normalize('judge, my vow! “x”')).toBe('judge my vow x')
    expect(normalize("don't co-op", { n8: false })).toBe("don't co-op")
    expect(normalize('judge.', { n7: false })).toBe('judge.')
  })

  it('N8：仅词内连字符删除，可关闭', () => {
    expect(normalize('co-operate a-b')).toBe('cooperate ab')
    expect(normalize('co-operate', { n8: false })).toBe('co-operate')
  })

  it('N1 常开剥离格式控制符；非字符串防御为空', () => {
    expect(normalize('a\u00ADb\uFEFFc')).toBe('abc')
    expect(normalize(undefined as unknown as string)).toBe('')
  })

  it('N7 保留词内撇号与连字符，但剥离其他 Unicode 标点', () => {
    expect(normalize("o‘neil’s co—op: x?")).toBe("o'neil's coop x")
  })

  it('规则对象只影响本调用，默认规则不被修改', () => {
    const rules = { n2: false, n6: false, n7: false, n8: false }
    expect(normalize('Co-Operate.', rules)).toBe('Co-Operate.')
    expect(normalize('Co-Operate.')).toBe('cooperate')
  })

  it('resolveRules strict 优先于部分值；默认规则 frozen 但返回新对象', () => {
    expect(resolveRules({ n2: true, n6: true, n7: true, n8: true }, true)).toEqual({
      n2: false,
      n6: false,
      n7: false,
      n8: false,
    })
    expect(resolveRules()).not.toBe(DEFAULT_NORM_RULES)
    expect(DEFAULT_NORM_RULES).toEqual({ n2: true, n6: true, n7: true, n8: true })
  })

  it('N8 连续连字符全部折叠；行首/行尾连字符保留', () => {
    expect(normalize('co--op--erate')).toBe('co--op--erate')
    expect(normalize('-lead- and -trail-')).toBe('-lead- and -trail-')
  })

  it('N2 反引号与 U+02BB 都归直撇号；N7 保留直撇号', () => {
    expect(normalize("a\u02BBb `c` d'e")).toBe("a'b 'c' d'e")
  })

  it('N1 NFKC 归全角/连字；零宽字符剥离不产生空 token', () => {
    expect(normalize('Ｔｈｅ')).toBe('the')
    expect(normalize('ﬁx')).toBe('fix')
    expect(tokenize(normalize('a\u200Bb'))).toEqual(['ab'])
  })
})

describe('tokenize', () => {
  it('N10：折叠空白并分词；空串返回 []', () => {
    expect(tokenize('  one \t two\n')).toEqual(['one', 'two'])
    expect(tokenize('')).toEqual([])
    expect(tokenize('   ')).toEqual([])
  })

  it('N10：撇号碎片并入前一个 token，孤立碎片丢弃', () => {
    expect(tokenize("dog 's cat 'll x 's")).toEqual(["dog's", "cat'll", "x's"])
    expect(tokenize(" 's dog")).toEqual(['dog'])
    expect(tokenize("dog'S cat'Re")).toEqual(["dog'S", "cat'Re"])
  })
})
