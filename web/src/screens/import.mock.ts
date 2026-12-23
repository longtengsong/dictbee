/**
 * U6 dev 走查钩子（仅 import.meta.env.DEV 动态引入，不进产物）：
 * ?mockState=parsing|done 直接渲染对应两态 + 设计稿的页面画面 mock，供与
 * design/dictation/import.html 对照截屏。真实流程不经过这里。
 */
import type { State } from './import'

export interface DevMock {
  state: Partial<State>
  playerHtml: string
}

function mockPlayer(): string {
  return `
    <div class="screen page-frame">
      <div class="pg-head"><span>Unit 4 · p.18</span><span>MODAL VERBS</span></div>
      <p>You must stop when the traffic light is red.</p>
      <p>Can you swim across the river?</p>
      <p>We might be a little late today.</p>
      <p class="hint">▸ 已选文件 · 解析将以本视频音频为准</p>
    </div>
    <div class="pctrl">
      <button class="pause-big" aria-label="暂停"><svg><use href="/icons.svg#i-pause"/></svg></button>
    </div>
    <div class="pbar">
      <svg style="width:15px;height:15px;flex:none"><use href="/icons.svg#i-play"/></svg>
      <div class="progress"><i></i></div>
      <span>03:12 / 06:12</span>
    </div>`
}

export function applyDevMock(): DevMock | null {
  const mock = new URLSearchParams(location.search).get('mockState')
  if (mock === 'parsing') {
    return {
      state: { fileName: 'unit4-modal.mp4', step: 'parsing', phase: 'transcribe', pct: 62, etaSec: 40 },
      playerHtml: mockPlayer(),
    }
  }
  if (mock === 'done') {
    return {
      state: {
        fileName: 'unit4-modal.mp4',
        step: 'done',
        summary: { setId: 'mock-set', created: true, warnings: [], count: 28, medianWords: 9, maxWords: 14, totalMs: 372000 },
      },
      playerHtml: mockPlayer(),
    }
  }
  return null
}
