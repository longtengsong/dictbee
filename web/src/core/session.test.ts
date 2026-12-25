import { beforeEach, describe, expect, it } from 'vitest'
import { buildSlots } from './judge'
import { createSession, SessionError } from './session'

const three = (): ReturnType<typeof buildSlots> => buildSlots('one two three')

describe('createSession · typing', () => {
  let session: ReturnType<typeof createSession>
  beforeEach(() => {
    session = createSession(three())
  })

  it('载入后为空 typing 会话，hasContent 正确', () => {
    expect(session.state).toMatchObject({ cur: 0, typing: '', phase: 'typing', judges: 0, lastJudge: null })
    expect(session.hasContent()).toBe(false)
    expect(session.setTyping('one')).toBe(true)
    expect(session.hasContent()).toBe(true)
  })

  it('空格提交缓冲后前进；自动判分关闭时末词留在 typing 态', () => {
    session.setTyping('one')
    expect(session.commitWord(false)).toBe('committed')
    expect(session.state).toMatchObject({ cur: 1, phase: 'typing' })
    expect(session.state.texts[0]).toBe('one')
    session.setTyping('two')
    expect(session.commitWord(false)).toBe('committed')
    session.setTyping('three')
    expect(session.commitWord(false)).toBe('committed')
    expect(session.state).toMatchObject({ phase: 'typing', cur: -1 })
    expect(session.judge().passed).toBe(true)
  })

  it('末词空格 → 剩余槽全部 skipped；无内容时 rejected', () => {
    session.setTyping('one')
    session.commitWord(false)
    for (let i = 0; i < 2; i++) expect(session.commitWord(false)).toBe('committed')
    expect(session.state.skipped).toEqual([false, true, true])
    expect(session.judge().passed).toBe(false)
    const empty = createSession(three())
    expect(empty.commitWord(false)).toBe('committed')
    expect(empty.commitWord(false)).toBe('committed')
    expect(empty.commitWord(false)).toBe('rejected')
  })

  it('commitWord(true) 填满自动判分，进入 checking', () => {
    session.setTyping('one two three')
    expect(session.commitWord(true)).toBe('judged')
    expect(session.state.phase).toBe('checking')
    expect(session.state.judges).toBe(1)
    expect(session.nextOutcome()).toBe('first-pass')
  })

  it('commitWord(false) 留 typing；judge 后 undoJudge("restore") 回到末词提交前', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('two')
    session.commitWord(false)
    session.setTyping('three')
    session.commitWord(false)
    session.judge()
    expect(session.state.phase).toBe('checking')
    expect(session.undoJudge('restore')).toBe(true)
    expect(session.state).toMatchObject({ phase: 'typing', cur: 2, typing: 'three', judges: 1, lastJudge: null })
    expect(session.state.texts).toEqual(['one', 'two', ''])
  })

  it('打字态退格：缓冲非空删一字；缓冲空回退上一词进入编辑', () => {
    session.setTyping('abc')
    expect(session.backspace()).toBe(true)
    expect(session.state.typing).toBe('ab')
    session.setTyping('')
    expect(session.backspace()).toBe(false)
    session.setTyping('one')
    session.commitWord(false)
    expect(session.backspace()).toBe(true)
    expect(session.state.cur).toBe(0)
    expect(session.state.texts[0]).toBe('')
    expect(session.state.typing).toBe('one')
  })

  it('goTo 点槽回改：旧词进缓冲、槽清空；越界失败', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('temporary')
    expect(session.goTo(0)).toBe(true)
    expect(session.state.cur).toBe(0)
    expect(session.state.typing).toBe('one')
    expect(session.state.texts[0]).toBe('')
    expect(session.goTo(3)).toBe(false)
  })

  it('多 token 缓冲按答案前缀分布；溢出留在槽内并判 extraCount', () => {
    session.setTyping('one two')
    session.commitWord(false)
    expect(session.state.cur).toBe(2)
    session.setTyping('three junk')
    session.judge()
    expect(session.state.lastJudge).toMatchObject({ correctCount: 3, extraCount: 1, passed: false })
  })

  it('setRules 下一句 load 生效，不改当前句', () => {
    session.load('The')
    session.setTyping('the')
    session.judge()
    expect(session.state.lastJudge?.wordAttempts[0].final).toBe('correct')
    session.setRules({ n6: false })
    session.load('The')
    session.setTyping('The')
    session.judge()
    expect(session.state.slots[0].answer).toBe('The')
    expect(session.state.lastJudge?.wordAttempts[0].final).toBe('correct')
  })

  it('无可判内容 reject；判分失败三档口径正确', () => {
    expect(() => session.judge()).toThrow(SessionError)
    const single = createSession(buildSlots('one'))
    expect(single.commitWord(false)).toBe('rejected')
    session.setTyping('one wrong')
    expect(session.commitWord(true)).toBe('committed')
    expect(session.judge().passed).toBe(false)
    expect(session.nextOutcome()).toBe('failed')
    session.undoJudge('first-unresolved')
    session.setTyping('two')
    session.commitWord(false)
    session.goTo(2)
    session.setTyping('three')
    session.commitWord(true)
    expect(session.nextOutcome()).toBe('rewritten-pass')
  })

  it('undoJudge("first-unresolved") 定位首个非 correct 槽且 judges 不减', () => {
    session.setTyping('bad two')
    session.judge()
    expect(session.state.judges).toBe(1)
    expect(session.state.lastJudge?.wordAttempts.map((w) => w.final)).toEqual(['wrong', 'missed', 'missed'])
    expect(session.undoJudge('first-unresolved')).toBe(true)
    expect(session.state.cur).toBe(0)
    expect(session.state.typing).toBe('bad two')
    expect(session.state.texts).toEqual(['', '', ''])
    expect(session.state.phase).toBe('typing')
    expect(session.state.judges).toBe(1)
    expect(session.state.lastJudge).toBeNull()
  })

  it('strict 会话在下一句关闭全部等价；改回原词可 rewritten-pass', () => {
    const strict = createSession([], undefined, true)
    strict.load('The co-operate')
    expect(strict.state.slots.map((slot) => slot.answer)).toEqual(['The', 'co-operate'])
    strict.setTyping('the cooperate')
    expect(strict.judge().passed).toBe(false)
    strict.undoJudge('first-unresolved')
    strict.setTyping('The')
    strict.commitWord(false)
    strict.setTyping('co-operate')
    strict.judge()
    expect(strict.nextOutcome()).toBe('rewritten-pass')
  })

  it('checking 态 setTyping 拒绝；goTo 回改会 restore 后取目标槽旧词', () => {
    session.setTyping('bad two')
    session.judge()
    expect(session.setTyping('x')).toBe(false)
    expect(session.goTo(1)).toBe(true)
    expect(session.state).toMatchObject({ phase: 'typing', cur: 1, typing: '' })
    expect(session.state.texts[1]).toBe('')
  })

  it('load 重置 judges / lastJudge / phase', () => {
    session.setTyping('bad two')
    session.judge()
    expect(session.state.judges).toBe(1)
    session.load('another one')
    expect(session.state).toMatchObject({ phase: 'typing', cur: 0, judges: 0, lastJudge: null, typing: '' })
    expect(session.state.slots.map((slot) => slot.answer)).toEqual(['another', 'one'])
  })

  it('nextOutcome 未判分抛 SessionError；typing 末尾 setTyping 拒绝', () => {
    expect(() => session.nextOutcome()).toThrow(SessionError)
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('two')
    session.commitWord(false)
    session.setTyping('three')
    session.commitWord(false)
    expect(session.setTyping('x')).toBe(false)
  })

  it('空槽会话无内容、goTo / backspace / commit 都拒绝', () => {
    const empty = createSession([])
    expect(empty.hasContent()).toBe(false)
    expect(empty.goTo(0)).toBe(false)
    expect(empty.backspace()).toBe(false)
    expect(empty.commitWord(false)).toBe('rejected')
  })

  it('backspace 在首个槽返回 false', () => {
    expect(session.backspace()).toBe(false)
    expect(session.state.cur).toBe(0)
  })

  it('undoJudge("restore") 恢复判分时的当前槽而不是首个 unresolved', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('bad three')
    session.judge()
    expect(session.undoJudge('restore')).toBe(true)
    expect(session.state.cur).toBe(1)
    expect(session.state.typing).toBe('bad three')
    expect(session.state.texts).toEqual(['one', '', ''])
  })

  it('缓冲溢出超过末槽时拼到最后一个已填槽并计入 extraCount', () => {
    session.setTyping('one two three junk tail')
    session.judge()
    expect(session.state.lastJudge).toMatchObject({ correctCount: 3, extraCount: 2, passed: false })
    expect(session.state.texts[2]).toBe('three junk tail')
  })

  it('部分内容 hasContent 为 true；空格跳过不丢已填内容', () => {
    session.setTyping('one')
    session.commitWord(false)
    expect(session.hasContent()).toBe(true)
    session.commitWord(false)
    expect(session.state.skipped).toEqual([false, true, false])
    expect(session.hasContent()).toBe(true)
    expect(session.state.texts[0]).toBe('one')
  })

  it('typing 按 Unicode code point 退格，不拆代理对', () => {
    session.setTyping('a😀')
    expect(session.backspace()).toBe(true)
    expect(session.state.typing).toBe('a')
  })

  it('setRules(strict=true) 只影响下一次 load / judge', () => {
    session.load('The')
    session.setRules({}, true)
    session.load('The')
    session.setTyping('the')
    expect(session.judge().wordAttempts[0].final).toBe('wrong')
    session.undoJudge('restore')
    session.setTyping('The')
    expect(session.judge().wordAttempts[0].final).toBe('correct')
  })

  it('checking 态不能再次 judge，需要先撤销', () => {
    session.setTyping('one two three')
    session.judge()
    expect(() => session.judge()).toThrow(SessionError)
    expect(session.state.judges).toBe(1)
  })

  it('autoJudge=false 的末词可手动 judge；passed 后可 rewrite-pass', () => {
    session.setTyping('one two three')
    expect(session.commitWord(false)).toBe('committed')
    expect(session.judge().passed).toBe(true)
    expect(session.nextOutcome()).toBe('first-pass')
  })

  it('commitBuffer 多 token 首个不匹配时只填当前槽，后续槽保持空', () => {
    session.setTyping('x two three')
    session.commitWord(false)
    expect(session.state.cur).toBe(1)
    expect(session.state.texts).toEqual(['x two three', '', ''])
    expect(session.judge().extraCount).toBe(2)
  })

  it('restore 后 judges 不变；checking 转回 typing', () => {
    session.setTyping('one two three')
    session.judge()
    expect(session.state.judges).toBe(1)
    expect(session.undoJudge('restore')).toBe(true)
    expect(session.state.phase).toBe('typing')
    expect(session.state.judges).toBe(1)
    expect(session.state.lastJudge).toBeNull()
  })

  it('撤销首错：当前槽的整个未提交缓冲原样归还（探针 A）', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('two')
    session.commitWord(false)
    session.setTyping('teh')
    session.judge()
    expect(session.undoJudge('first-unresolved')).toBe(true)
    expect(session.state).toMatchObject({ cur: 2, typing: 'teh', phase: 'typing' })
    expect(session.state.texts).toEqual(['one', 'two', ''])
  })

  it('撤销首错：多 token 缓冲整段归还，不按绝对槽号拆词（探针 B）', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('bad three')
    session.judge()
    expect(session.undoJudge('first-unresolved')).toBe(true)
    expect(session.state).toMatchObject({ cur: 1, typing: 'bad three', phase: 'typing' })
    expect(session.state.texts).toEqual(['one', '', ''])
  })

  it('撤销首错：其它槽未提交缓冲先写回原槽，不被静默丢弃（探针 C）', () => {
    session.setTyping('bad')
    session.commitWord(false)
    session.setTyping('two')
    session.commitWord(false)
    session.setTyping('thr')
    session.judge()
    expect(session.undoJudge('first-unresolved')).toBe(true)
    expect(session.state).toMatchObject({ cur: 0, typing: 'bad', phase: 'typing' })
    expect(session.state.texts).toEqual(['', 'two', 'thr'])
  })

  it('autoJudge=false 填满后退格进入末槽重写，pending 快照失效', () => {
    session.setTyping('one')
    session.commitWord(false)
    session.setTyping('two')
    session.commitWord(false)
    session.setTyping('three')
    session.commitWord(false)
    expect(session.state.cur).toBe(-1)
    expect(session.backspace()).toBe(true)
    expect(session.state).toMatchObject({ cur: 2, typing: 'three', phase: 'typing' })
    expect(session.state.texts).toEqual(['one', 'two', ''])
  })
})
