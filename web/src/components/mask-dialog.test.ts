import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { openMaskDialog } from './mask-dialog'

vi.mock('./dialog', () => {
  return {
    openLayer: vi.fn((_layer: unknown, options: { onClose?: (reason?: string) => void }) => {
      const handle = {
        close: (reason = 'ok') => options.onClose?.(reason),
        destroy: (reason = 'destroy') => options.onClose?.(reason),
      }
      ;(options as unknown as { __handle?: unknown }).__handle = handle
      return handle
    }),
  }
})
vi.mock('../media/mask-editor', () => {
  const editors: Array<{ onSave?: (rect: unknown) => Promise<void> | void; onClear?: () => Promise<void> | void; onCancel?: () => void; destroy: () => void; relayout: () => void }> = []
  return {
    mountMaskEditor: vi.fn((options: { onSave?: (rect: unknown) => Promise<void> | void; onClear?: () => Promise<void> | void; onCancel?: () => void }) => {
      const handle = {
        onSave: options.onSave,
        onClear: options.onClear,
        onCancel: options.onCancel,
        destroy: vi.fn(),
        relayout: vi.fn(),
      }
      editors.push(handle)
      return handle
    }),
  }
})
vi.mock('./undo-toast', () => ({ showUndoToast: vi.fn() }))

type EditorHandle = {
  onSave?: (rect: { x: number; y: number; w: number; h: number }) => Promise<void> | void
  onClear?: () => Promise<void> | void
  onCancel?: () => void
  destroy: () => void
  relayout: () => void
}

function videoStub() {
  const video = {
    paused: true,
    controls: true,
    src: 'blob:x',
    ended: false,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    remove: vi.fn(),
    replaceWith: vi.fn(),
    appendChild: vi.fn(),
    parentNode: {
      replaceWith: vi.fn(),
    },
  } as unknown as HTMLVideoElement & { replaceWith: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
  return video
}

beforeEach(() => {
  class StubEl {
    tagName: string
    constructor(tagName = '') {
      this.tagName = tagName
    }
    className = ''
    children: StubEl[] = []
    attrs = new Map<string, string>()
    listeners = new Map<string, Array<(ev: unknown) => void>>()
    isConnected = false
    parent: StubEl | null = null
    removed = false
    appendChild = vi.fn((child: StubEl) => {
      child.parent = this
      this.children.push(child)
      return child
    })
    remove = vi.fn(() => {
      this.removed = true
      if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this)
    })
    setAttribute = vi.fn((name: string, value: string) => { this.attrs.set(name, value) })
    removeAttribute = vi.fn((name: string) => { this.attrs.delete(name) })
    addEventListener = vi.fn()
    removeEventListener = vi.fn()
    querySelector = vi.fn((selector: string) => {
      if (selector === '#mask-dialog-title') return new StubEl('h2')
      if (selector === '.mask-dialog-stage') return new StubEl('div')
      return null
    })
    querySelectorAll = vi.fn(() => [])
    replaceWith = vi.fn()
  }
  vi.stubGlobal('document', {
    body: { appendChild: vi.fn() },
    createElement(tag: string) { return new StubEl(tag) },
  } as unknown as Document)
  vi.stubGlobal('window', {})
})

const videoRegistry = new Map<unknown, { replaceWith: ReturnType<typeof vi.fn> }>()

afterEach(() => {
  videoRegistry.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function run(save: ReturnType<typeof vi.fn>, onDone: ReturnType<typeof vi.fn>) {
  const video = videoStub()
  videoRegistry.set(video, { replaceWith: video.replaceWith })
  const promise = openMaskDialog({
    video,
    mediaId: 'm1',
    title: 'Set mask',
    initial: null,
    save: save as unknown as (rect: { x: number; y: number; w: number; h: number } | null) => Promise<void>,
    onDone: onDone as unknown as (result: 'saved' | 'cleared' | 'cancelled') => void,
  })
  await Promise.resolve()
  const editor = ((await import('../media/mask-editor')).mountMaskEditor as Mock).mock.results.at(-1)!.value as EditorHandle
  return { promise, video, editor }
}

describe('openMaskDialog', () => {
  it('save(rect) → saved，save 被调用并显示保存 toast', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const onDone = vi.fn()
    const { promise, video, editor } = await run(save, onDone)
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(video.controls).toBe(false)
    editor.onSave?.({ x: 0, y: 0, w: 0.3, h: 0.3 })
    await expect(promise).resolves.toBe('saved')
    expect(save).toHaveBeenCalledWith({ x: 0, y: 0, w: 0.3, h: 0.3 })
    expect(onDone).toHaveBeenCalledWith('saved')
    expect(video.controls).toBe(true)
  })

  it('save(null) → cleared；取消 → cancelled', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const onDone = vi.fn()
    const cleared = await run(save, onDone)
    cleared.editor.onClear?.()
    await expect(cleared.promise).resolves.toBe('cleared')
    expect(save).toHaveBeenCalledWith(null)
    expect(onDone).toHaveBeenLastCalledWith('cleared')

    const cancelled = await run(save, onDone)
    cancelled.editor.onCancel?.()
    await expect(cancelled.promise).resolves.toBe('cancelled')
    expect(save).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenLastCalledWith('cancelled')
  })

  it('取消恢复 controls', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const onDone = vi.fn()
    const cancelled = await run(save, onDone)
    cancelled.editor.onCancel?.()
    await expect(cancelled.promise).resolves.toBe('cancelled')
    expect(cancelled.video.controls).toBe(true)
  })

  it('注入播放器控制时用 resume/play，不再直接操作 video', async () => {
    const video = videoStub()
    const pause = vi.fn()
    const resume = vi.fn()
    const promise = openMaskDialog({
      video,
      mediaId: 'm1',
      title: 'Set mask',
      initial: null,
      save: vi.fn().mockResolvedValue(undefined),
      pause,
      resume,
      isPlaying: () => true,
    })
    await Promise.resolve()
    const editor = ((await import('../media/mask-editor')).mountMaskEditor as Mock).mock.results.at(-1)!.value as EditorHandle
    expect(video.pause).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalledTimes(1)
    editor.onCancel?.()
    await expect(promise).resolves.toBe('cancelled')
    expect(resume).toHaveBeenCalledTimes(1)
    expect(video.play).not.toHaveBeenCalled()
  })

  it('resume 失败不吞错，回调 onError', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const video = videoStub()
    const onError = vi.fn()
    const promise = openMaskDialog({
      video,
      mediaId: 'm1',
      title: 'Set mask',
      initial: null,
      save: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
      resume: vi.fn().mockRejectedValue(new Error('player busy')),
      isPlaying: () => true,
      onError,
    })
    await Promise.resolve()
    const editor = ((await import('../media/mask-editor')).mountMaskEditor as Mock).mock.results.at(-1)!.value as EditorHandle
    editor.onCancel?.()
    await expect(promise).resolves.toBe('cancelled')
    await Promise.resolve()
    expect(onError).toHaveBeenCalledWith('视频恢复播放失败，请点播放键重试。')
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('handle.close("destroy") 可强制关闭并回调 cancelled', async () => {
    const onDone = vi.fn()
    const video = videoStub()
    const handle = openMaskDialog({
      video,
      mediaId: 'm1',
      title: 'Set mask',
      initial: null,
      save: vi.fn().mockResolvedValue(undefined),
      onDone,
    })
    await Promise.resolve()
    handle.close('destroy')
    await expect(handle).resolves.toBe('cancelled')
    expect(onDone).toHaveBeenCalledWith('cancelled')
    expect(video.controls).toBe(true)
  })
})
