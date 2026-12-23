/**
 * U10 两个出口（§6 U10）：①顶栏「导出 .sentences.json」→ exportSetJson → Blob 下载；
 * ②底部主按钮「确认句单 · 开始听写」→ confirmSet（confirmed=true）→ 跳听写。
 * DOM 下载与导航在此，仓储调用结果交回编排层改状态。
 */
import type { SentenceJson } from '../core/sentences'
import { confirmSet, exportSetJson } from '../storage/repo'

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 导出并触发下载（v1 契约校验在 exportSetJson 内，失败抛 RepoError） */
export async function exportAndDownload(setId: string, baseName: string): Promise<SentenceJson> {
  const json = await exportSetJson(setId)
  triggerDownload(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${baseName}.sentences.json`)
  return json
}

/** 确认句单（confirmed=true）并跳听写（主流程必经出口） */
export async function confirmAndGo(setId: string): Promise<void> {
  await confirmSet(setId)
  location.hash = `#/dictation/${setId}`
}
