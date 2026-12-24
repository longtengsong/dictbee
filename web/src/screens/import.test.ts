/**
 * U6 回归单测（import.ts 缺陷「点弱化条『手动导入句单 JSON』→ 导航回 home、视图卸载」）：
 * 兜底条链接是 <a href="#" data-act>，委托处理未拦默认事件时点击会把 location.hash 打成
 * ''（路由回 home、本屏卸载、renderCard/pollLoop 打在 null 引用上抛 TypeError）。
 * 修复锚点 = isNakedAnchor：卡内 data-act 锚点一律 preventDefault，动作全部在本屏内完成。
 * 环境 node（无 DOM 包）：委托处理器需要的 DOM 走 headless 浏览器真流程自验（见验证报告），
 * 此处单测锁守卫函数的分类口径。
 */
import { describe, expect, it } from 'vitest'
import { isNakedAnchor, skipPlayerRender } from './import'
import { supportsMaskEdit } from './import.view'

const tag = (name: string): Element => ({ tagName: name }) as unknown as Element

const K = (objectUrl: string): string => objectUrl || 'idle' // renderPlayer 的去重键口径

describe('U6 回归：兜底条 <a href="#" data-act> 点击必须拦下默认导航', () => {
  it('「手动导入句单 JSON」「粘贴文本」是锚点 → preventDefault；按钮类（选文件/开始解析/取消）不拦', () => {
    expect(isNakedAnchor(tag('A'))).toBe(true) // href="#" data-act="json" / data-act="paste"
    expect(isNakedAnchor(tag('BUTTON'))).toBe(false) // data-act="pick" / "parse" / "cancel"
    expect(isNakedAnchor(tag('SPAN'))).toBe(false)
    expect(isNakedAnchor(null)).toBe(false) // 委托未命中 data-act → 早退，不碰默认行为
  })
})

describe('U6 回归：renderPlayer 键去重不得吞掉重挂载首绘（重入后「选择视频文件」按钮缺失）', () => {
  it('挂载复位后（playerKey=""）必须重绘按钮区，哪怕键值同为 idle 口径', () => {
    expect(skipPlayerRender('', K(''), false)).toBe(false) // 重入首绘：复位后才可能走到这支
  })
  it('同键不重绘（轮询期不打断预览）；dev mock 持有且无真实文件不重绘', () => {
    expect(skipPlayerRender('idle', K(''), false)).toBe(true)
    expect(skipPlayerRender(K('blob:x'), K('blob:x'), true)).toBe(true)
    expect(skipPlayerRender('mock', K(''), false)).toBe(true)
  })
  it('文件变化必须重绘（含 mock 持有期间来了真实文件）', () => {
    expect(skipPlayerRender(K('blob:a'), K('blob:b'), true)).toBe(false)
    expect(skipPlayerRender('mock', K('blob:b'), true)).toBe(false)
  })
})

describe('U6 · 遮挡区入口可见性（supportsMaskEdit）', () => {
  it('音频无画面 → false；视频 → true', () => {
    expect(supportsMaskEdit({ type: 'audio/mpeg' })).toBe(false)
    expect(supportsMaskEdit({ type: 'audio/mp4' })).toBe(false)
    expect(supportsMaskEdit({ type: 'video/mp4' })).toBe(true)
  })

  it('mime 未知/空（按视频处理）→ true；无文件 → false', () => {
    expect(supportsMaskEdit({ type: '' })).toBe(true)
    expect(supportsMaskEdit(null)).toBe(false)
  })
})
