// @ts-expect-error node:fs 无类型声明
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const videoZone = css('../components/video-zone.css')
const dictation = css('./dictation.css')
const sentences = css('./sentences-edit.css')
const importCss = css('./import.css')
const appCss = css('../app.css')
const homeCss = css('./home.css')
const tokens = css('../tokens.css')

function collectTsFiles(directory: string): string[] {
  type Dirent = { isDirectory(): boolean; isFile(): boolean; name: string }
  return (readdirSync(directory, { withFileTypes: true }) as Dirent[]).flatMap((entry): string[] => {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) return collectTsFiles(path)
    return entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : []
  })
}

/** 仅剥掉 TS 注释，保留换行位置；字符串里的 // 不会被当作注释。 */
function stripTsComments(source: string): string {
  let output = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end === -1 ? source.length : end + 2
      output += source.slice(index, stop).replace(/[^\n]/g, ' ')
      index = stop
      continue
    }
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', index)
      const stop = end === -1 ? source.length : end
      output += source.slice(index, stop).replace(/[^\n]/g, ' ')
      index = stop
      continue
    }
    if (char === '\'' || char === '"' || char === '`') {
      const quote = char
      output += char
      index += 1
      while (index < source.length) {
        const inner = source[index]
        output += inner
        index += 1
        if (inner === '\\') {
          if (index < source.length) {
            output += source[index]
            index += 1
          }
          continue
        }
        if (inner === quote) break
        if (quote !== '`' && inner === '\n') break
      }
      continue
    }
    output += char
    index += 1
  }
  return output
}

describe('redesign CSS 契约', () => {
  it('无画面 [data-media="none"] 在共享组件与听写/句单停靠区都收起（VID-014）', () => {
    expect(videoZone).toContain('.video-zone:is([data-media="audio"], [data-media="none"]) .video-stage { display: none; }')
    expect(dictation).toMatch(/\.dict-page:has\(\.video-zone:is\(\[data-media="audio"\], \[data-media="none"\]\)\)\s*\{/)
    expect(dictation).toMatch(/\.video-host:has\(\.video-zone:is\(\[data-media="audio"\], \[data-media="none"\]\)\)/)
    expect(sentences).toMatch(/\.edit-video:has\(\.video-zone:is\(\[data-media="audio"\], \[data-media="none"\]\)\)\s*\{[\s\S]*?height:\s*auto;/)
  })

  it('import .media-zone 基础 min-height 已删，只对 drop-zone 和 video 生效', () => {
    const start = importCss.indexOf('.media-zone {')
    const body = start >= 0 ? importCss.slice(start, importCss.indexOf('}', start)) : ''
    expect(body).not.toContain('min-height')
    expect(importCss).toMatch(/\.media-zone:has\(\.drop-zone\),\s*\n\s*\.media-zone:has\(\.video-zone\[data-media="video"\]\)\s*\{\s*min-height:\s*300px;?\s*\}/)
    expect(importCss).not.toMatch(/\.media-zone\s*\{[^}]*min-height/)
  })

  it('句单显式保存面板保留新动作/错误/确认条，移除自动保存与旧撤销面板', () => {
    for (const selector of ['.dirty-bar', '.edit-actions', '.edit-error']) {
      expect(sentences).toMatch(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`))
    }
    expect(sentences).not.toContain('.auto-save')
    expect(sentences).not.toContain('.panel-undo')
  })

  it('import 探测提示样式存在', () => {
    expect(importCss).toContain('.probe-hint')
  })

  it('import 视频舞台由宿主给确定高度，避免固有尺寸视频撑出视口', () => {
    const stageStart = importCss.indexOf('.media-zone .video-zone[data-media="video"] .video-stage {')
    const stage = stageStart >= 0 ? importCss.slice(stageStart, importCss.indexOf('}', stageStart)) : ''
    expect(stageStart).toBeGreaterThanOrEqual(0)
    expect(stage).toContain('flex: none;')
    expect(stage).toContain('height: clamp(')

    // video-zone 组件依赖 stage 的确定高度，让 <video> 的 height:100% 能映射到舞台。
    const stageVideoStart = videoZone.indexOf('.video-zone[data-media="video"] .video-stage video {')
    const stageVideo = stageVideoStart >= 0 ? videoZone.slice(stageVideoStart, videoZone.indexOf('}', stageVideoStart)) : ''
    expect(stageVideo).toContain('height: 100%;')
  })

  it('遮挡弹窗舞台完整接管搬入 video 的呈现', () => {
    const stageVideoStart = appCss.indexOf('.mask-dialog-stage video {')
    const stageVideo = stageVideoStart >= 0 ? appCss.slice(stageVideoStart, appCss.indexOf('}', stageVideoStart)) : ''
    expect(stageVideoStart).toBeGreaterThanOrEqual(0)
    expect(stageVideo).toContain('position: absolute;')
    expect(stageVideo).toContain('inset: 0;')
    expect(stageVideo).toContain('width: 100%;')
    expect(stageVideo).toContain('height: 100%;')
    expect(stageVideo).toContain('opacity: 1;')

    const cardVideoStart = homeCss.indexOf('.card-video {')
    const cardVideo = cardVideoStart >= 0 ? homeCss.slice(cardVideoStart, homeCss.indexOf('}', cardVideoStart)) : ''
    expect(cardVideoStart).toBeGreaterThanOrEqual(0)
    expect(cardVideo).toContain('opacity: 0;')
  })

  it('无 data-tab 纸页弹窗不渲染黑色书签标签', () => {
    expect(appCss).toContain('.paper-dialog[data-tab]::before')
    expect(appCss).not.toMatch(/(?:^|[^\w-])\.paper-dialog::before/)
  })

  it('遮挡区使用专属深色底和毛玻璃，不支持模糊时用更深实色兜底', () => {
    const maskStart = videoZone.indexOf('.mask-region {')
    const mask = maskStart >= 0 ? videoZone.slice(maskStart, videoZone.indexOf('}', maskStart)) : ''
    expect(maskStart).toBeGreaterThanOrEqual(0)
    expect(mask).toContain('background: var(--mask-tint);')
    expect(mask).toContain('backdrop-filter: blur(var(--mask-blur));')
    expect(videoZone).toContain('@supports not (backdrop-filter: blur(1px))')
    expect(videoZone).toContain('.mask-region { background: rgba(8, 6, 4, 0.92); }')
    expect(tokens.match(/--mask-tint:/g)?.length).toBeGreaterThanOrEqual(3)
    expect(tokens).toContain('--mask-blur: 14px;')
  })

  it('顶栏进度保留细规尺布局，旧药丸进度条不回潮（NAV-012）', () => {
    const progressStart = appCss.indexOf('.bar-progress {')
    const progress = progressStart >= 0 ? appCss.slice(progressStart, appCss.indexOf('}', progressStart)) : ''
    const trackStart = appCss.indexOf('.bar-progress .track {')
    const track = trackStart >= 0 ? appCss.slice(trackStart, appCss.indexOf('}', trackStart)) : ''
    expect(progressStart).toBeGreaterThanOrEqual(0)
    expect(trackStart).toBeGreaterThanOrEqual(0)
    expect(appCss).not.toContain('.bar-progress[role="progressbar"]')
    expect(progress).toContain('display: flex;')
    expect(track).toContain('height: 2px;')
  })
})

describe('redesign 术语契约', () => {
  it('产品代码与页面 shell 不含旧词（注释除外）', () => {
    const webRoot = new URL('../../../', import.meta.url).pathname
    const targets = [new URL('../../../index.html', import.meta.url).pathname, ...collectTsFiles(new URL('../../', import.meta.url).pathname)]
      .filter((path) => !path.endsWith('.test.ts'))
    const hits = targets.flatMap((path) => {
      const stripped = stripTsComments(readFileSync(path, 'utf8'))
      return stripped.split(/\r?\n/).flatMap((line, offset) => {
        if (!/(素材库|成绩|判分|判定|交卷|一次过|重写后过|未通过|重练|课文|句块|自动保存|只听写错误的)/.test(line)) return []
        return [{ file: path.slice(webRoot.length), line: offset + 1, content: line.trim() }]
      })
    })
    expect(hits.map(({ file, line, content }) => `${file}:${line}:${content}`)).toEqual([])
  })
})
