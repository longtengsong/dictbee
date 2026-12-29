import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { openMaskDialog } from './mask-dialog'

vi.mock('./dialog', () => ({
  openLayer: vi.fn((_layer: unknown, options: { onClose?: (reason?: string) => void }) => {
    const handle = {
      close: (reason = 'ok') => options.onClose?.(reason),
      destroy: (reason = 'destroy') => options.onClose?.(reason),
    }
    ;(options as unknown as { __handle?: unknown }).__handle = handle
    return handle
  }),
}))

vi.mock('../media/mask-editor', () => ({
  mountMaskEditor: vi.fn((options: {
    onSave?: (rect: unknown) => Promise<void> | void
    onClear?: () => Promise<void> | void
    onCancel?: () => void
  }) => ({
    onSave: options.onSave,
    onClear: options.onClear,
    onCancel: options.onCancel,
    destroy: vi.fn(),
    setWritable: vi.fn(),
    relayout: vi.fn(),
  })),
}))

vi.mock('../media/mask-playback', () => ({
  mountMaskPlayback: vi.fn(() => ({ destroy: vi.fn() })),
}))

vi.mock('./undo-toast', () => ({ showUndoToast: vi.fn() }))

type EditorHandle = {
  onSave?: (rect: { x: number; y: number; w: number; h: number }) => Promise<void> | void
  onClear?: () => Promise<void> | void
  onCancel?: () => void
  destroy: () => void
  setWritable: Mock
  relayout: () => void
}

type Listener = (event?: unknown) => void

class StubEl {
  tagName: string
  className = ''
  textContent = ''
  children: StubEl[] = []
  attrs = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  isConnected = true
  parent: StubEl | null = null
  after = vi.fn()
  appendChild = vi.fn((child: StubEl) => {
    child.parent = this
    this.children.push(child)
    return child
  })
  remove = vi.fn(() => {
    this.isConnected = false
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
  })
  replaceWith = vi.fn()

  constructor(tagName = 'div') {
    this.tagName = tagName
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  private stages = new Map<string, StubEl>()

  querySelector(selector: string): StubEl | null {
    if (this.tagName !== 'div') return null
    if (selector === '#mask-dialog-title') return new StubEl('h2')
    if (selector === '.mask-dialog-stage') {
      const stage = this.stages.get(selector) ?? new StubEl('div')
      this.stages.set(selector, stage)
      return stage
    }
    if (selector === '.mask-dialog-foot') {
      const foot = this.stages.get(selector) ?? new StubEl('div')
      this.stages.set(selector, foot)
      return foot
    }
    return null
  }

  querySelectorAll(): StubEl[] {
    return []
  }

  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

function videoStub({
  readyState = 2,
  duration = Number.NaN,
  controls = true,
  videoWidth = 320,
  videoHeight = 180,
  error = null,
}: {
  readyState?: number
  duration?: number
  controls?: boolean
  videoWidth?: number
  videoHeight?: number
  error?: MediaError | null
} = {}) {
  const parent = new StubEl('div')
  const video = {
    readyState,
    duration,
    paused: true,
    ended: false,
    src: 'blob:x',
    controls,
    currentTime: 0,
    videoWidth,
    videoHeight,
    error,
    parentNode: parent,
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    remove: vi.fn(),
    replaceWith: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  return {
    video: video as unknown as HTMLVideoElement & {
      readyState: number
      duration: number
      currentTime: number
      play: Mock
      pause: Mock
      replaceWith: Mock
    },
    raw: video as typeof video & { addEventListener: Mock },
    parent,
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', {
    body: new StubEl('body'),
    createElement: vi.fn((tag: string) => new StubEl(tag)),
  } as unknown as Document)
})

afterEach(async () => {
  // 关闭弹窗是幂等路径；未关闭的活跃弹窗只可能在 skip 用例中留下。
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

type RunOptions = {
  video?: ReturnType<typeof videoStub>
  save?: (rect: { x: number; y: number; w: number; h: number } | null) => Promise<void> | void
  onDone?: (result: 'saved' | 'cleared' | 'cancelled') => void
  seekToMs?: number
} & Partial<Parameters<typeof openMaskDialog>[0]['playback']> & {
    onError?: (message: string) => void
  }

async function run(options: RunOptions = {}) {
  const media = options.video ?? videoStub()
  const video = media.video
  const save = options.save ?? (vi.fn(async () => undefined) as unknown as (rect: { x: number; y: number; w: number; h: number } | null) => Promise<void>)
  const onDone = options.onDone ?? vi.fn()
  const playback = options.pause !== undefined || options.resume !== undefined || options.isPlaying !== undefined
    ? {
        pause: options.pause as NonNullable<Parameters<typeof openMaskDialog>[0]['playback']>['pause'],
        play: options.play as NonNullable<Parameters<typeof openMaskDialog>[0]['playback']>['play'],
        resume: options.resume as NonNullable<Parameters<typeof openMaskDialog>[0]['playback']>['resume'],
        isPlaying: options.isPlaying as NonNullable<Parameters<typeof openMaskDialog>[0]['playback']>['isPlaying'],
      }
    : undefined
  const promise = openMaskDialog({
    video,
    mediaId: 'm1',
    title: '设置遮挡区',
    initial: null,
    save,
    onDone,
    seekToMs: options.seekToMs,
    ...(playback ? { playback } : {}),
  })
  await Promise.resolve()
  const editor = ((await import('../media/mask-editor')).mountMaskEditor as Mock)
    .mock.results.at(-1)!.value as EditorHandle
  const layer = ((document.createElement as unknown as Mock).mock.results
    .map((result) => result.value as StubEl))[1] as StubEl
  const stage = layer.querySelector('.mask-dialog-stage') as StubEl
  return { promise, video, raw: media.raw, editor, stage, save, onDone }
}

function noFrameIn(stage: StubEl): StubEl | null {
  return stage.children.find((child) => child.className === 'mask-dialog-noframe') ?? null
}

describe('MSK-011：openMaskDialog 播放控制', () => {
  it('未注入 playback 时元素级回退：pause/play 操作 video；controls=false 后恢复', async () => {
    const { promise, video, editor } = await run()
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(video.controls).toBe(false)
    const adapter = ((await import('../media/mask-playback')).mountMaskPlayback as Mock).mock.calls.at(-1)?.[2]
    adapter.isPlaying()
    expect(video.play).not.toHaveBeenCalled()
    editor.onCancel?.()
    await expect(promise).resolves.toBe('cancelled')
    expect(video.controls).toBe(true)
  })

  it('未注入 playback 的 adapter.play 回退到 video.play', async () => {
    const { promise, video } = await run()
    const adapter = ((await import('../media/mask-playback')).mountMaskPlayback as Mock).mock.calls.at(-1)?.[2]
    await adapter.play()
    expect(video.play).toHaveBeenCalledTimes(1)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
    expect((await import('../media/mask-playback')).mountMaskPlayback).toHaveBeenCalled()
  })

  it('注入 playback：打开 pause，关闭先 pause 再 resume，不直接操作 video', async () => {
    const calls: string[] = []
    const pause = vi.fn(() => calls.push('pause'))
    const resume = vi.fn(() => {
      calls.push('resume')
    })
    const { promise, video, editor } = await run({
      pause,
      play: vi.fn(),
      resume,
      isPlaying: () => true,
    })
    ;(video as unknown as { paused: boolean }).paused = false
    expect(pause).toHaveBeenCalledTimes(1)
    expect(video.pause).not.toHaveBeenCalled()
    editor.onCancel?.()
    await expect(promise).resolves.toBe('cancelled')
    expect(pause).toHaveBeenCalledTimes(2)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(calls.slice(-2)).toEqual(['pause', 'resume'])
    expect(video.play).not.toHaveBeenCalled()
  })

  it('进入前未播放时关闭只 pause，不 resume', async () => {
    const pause = vi.fn()
    const resume = vi.fn()
    const { promise, editor } = await run({
      pause,
      play: vi.fn(),
      resume,
      isPlaying: () => false,
    })
    editor.onCancel?.()
    await expect(promise).resolves.toBe('cancelled')
    expect(pause).toHaveBeenCalledTimes(1)
    expect(resume).not.toHaveBeenCalled()
  })

  it('播放行挂在 .mask-dialog-stage 之后作为兄弟节点', async () => {
    const { promise } = await run()
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
    const mount = (await import('../media/mask-playback')).mountMaskPlayback as Mock
    const playbackHost = mount.mock.calls.at(-1)?.[0] as StubEl
    const created = ((document.createElement as unknown as Mock).mock.results
      .map((result) => result.value as StubEl))
    // openMaskDialogOnce 创建顺序固定：placeholder → layer → playbackHost。
    const stage = created[1]?.querySelector('.mask-dialog-stage') as StubEl
    expect(playbackHost.tagName).toBe('div')
    expect(stage?.after).toHaveBeenCalledWith(playbackHost)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })

  it('底部操作栏挂在 .mask-dialog-foot，不在舞台内', async () => {
    const { promise } = await run()
    try {
      const mount = (await import('../media/mask-editor')).mountMaskEditor as Mock
      const editorOptions = mount.mock.calls.at(-1)?.[0] as { barHost?: StubEl }
      const created = ((document.createElement as unknown as Mock).mock.results
        .map((result) => result.value as StubEl))
      const stage = created[1]?.querySelector('.mask-dialog-stage') as StubEl
      const playbackHost = created[2] as StubEl
      const foot = created[3] as StubEl
      expect(editorOptions.barHost).toBe(foot)
      expect(foot.className).toBe('mask-dialog-foot')
      expect(playbackHost?.after).toHaveBeenCalledWith(foot)
      expect(stage.children).not.toContain(editorOptions.barHost)
    } finally {
      promise.close('cancel')
      await expect(promise).resolves.toBe('cancelled')
    }
  })

  it('readyState >= 1 立即 seek；seekToMs 优先；非有限 duration 不 seek', async () => {
    const explicit = videoStub({ readyState: 2, duration: 6 })
    const { raw: explicitRaw, promise: explicitPromise } = await run({ video: explicit, seekToMs: 1250 })
    expect(explicitRaw.currentTime).toBe(1.25)
    explicitPromise.close('cancel')
    await expect(explicitPromise).resolves.toBe('cancelled')

    const unknown = videoStub({ readyState: 2, duration: Number.NaN })
    const { raw: unknownRaw, promise: unknownPromise } = await run({ video: unknown })
    expect(unknownRaw.currentTime).toBe(0)
    unknownPromise.close('cancel')
    await expect(unknownPromise).resolves.toBe('cancelled')
  })

  it('readyState >= 1 且未传 seekToMs 时缺省 seek 到有限 duration 中点', async () => {
    const media = videoStub({ readyState: 2, duration: 6 })
    const { raw, promise } = await run({ video: media })
    expect(raw.currentTime).toBe(3)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })

  it('readyState < 1 等 loadedmetadata 一次再 seek；非有限 duration 不 seek', async () => {
    const media = videoStub({ readyState: 0, duration: 8 })
    const { raw, promise } = await run({ video: media, seekToMs: 1250 })
    expect(raw.currentTime).toBe(0)
    const metadata = raw.addEventListener.mock.calls.find((call) => call[0] === 'loadedmetadata')
    if (!metadata) throw new Error('loadedmetadata listener was not registered')
    metadata[1]()
    expect(raw.currentTime).toBe(1.25)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')

  })
})

describe('openMaskDialog 无画面轨', () => {
  it('readyState >= 1 且 videoWidth=0 → 叠加说明并进入只读', async () => {
    const media = videoStub({ readyState: 2, videoWidth: 0 })
    const { promise, stage, editor } = await run({ video: media })
    const noFrame = noFrameIn(stage)
    expect(noFrame).not.toBeNull()
    expect(noFrame?.attrs.get('role')).toBe('status')
    expect(noFrame?.textContent).toBe(
      '这个文件没有画面——浏览器解不出它的视频编码，只能按音频播放，无法设置遮挡区。',
    )
    expect(editor.setWritable).toHaveBeenCalledWith(false)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })

  it('video.error 非空 → 显示素材无法播放', async () => {
    const media = videoStub({
      readyState: 2,
      videoWidth: 0,
      error: {} as unknown as MediaError,
    })
    const { promise, stage } = await run({ video: media })
    expect(noFrameIn(stage)?.textContent).toBe('素材无法播放，不能设置遮挡区。')
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })

  it('videoWidth > 0 → 不叠加说明，也不进入只读', async () => {
    const { promise, stage, editor } = await run()
    expect(noFrameIn(stage)).toBeNull()
    expect(editor.setWritable).not.toHaveBeenCalled()
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })

  it('readyState < 1 → 先正常挂载，元数据到后仍无画面再进入只读', async () => {
    const media = videoStub({ readyState: 0, videoWidth: 0 })
    const { promise, raw, stage, editor } = await run({ video: media })
    expect(noFrameIn(stage)).toBeNull()
    const listeners = raw.addEventListener.mock.calls
      .filter((call) => call[0] === 'loadedmetadata')
      .map((call) => call[1] as () => void)
    listeners.forEach((listener) => listener())
    expect(noFrameIn(stage)?.textContent).toBe(
      '这个文件没有画面——浏览器解不出它的视频编码，只能按音频播放，无法设置遮挡区。',
    )
    expect(editor.setWritable).toHaveBeenCalledWith(false)
    promise.close('cancel')
    await expect(promise).resolves.toBe('cancelled')
  })
})

describe('openMaskDialog 结果路径', () => {
  it('save(rect) → saved；save(null) → cleared；cancel → cancelled', async () => {
    const save = vi.fn(async () => undefined)
    const onDone = vi.fn()
    const first = await run({ save, onDone })
    first.editor.onSave?.({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    await expect(first.promise).resolves.toBe('saved')
    expect(save).toHaveBeenLastCalledWith({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    expect(onDone).toHaveBeenLastCalledWith('saved')

    const second = await run({ save, onDone })
    second.editor.onClear?.()
    await expect(second.promise).resolves.toBe('cleared')
    expect(save).toHaveBeenLastCalledWith(null)
    expect(onDone).toHaveBeenLastCalledWith('cleared')

    const third = await run({ save, onDone })
    third.editor.onCancel?.()
    await expect(third.promise).resolves.toBe('cancelled')
    expect(onDone).toHaveBeenLastCalledWith('cancelled')
  })

  it('handle.close 强制取消并恢复 controls', async () => {
    const onDone = vi.fn()
    const forced = await run({ onDone })
    forced.promise.close('destroy')
    await expect(forced.promise).resolves.toBe('cancelled')
    expect(onDone).toHaveBeenCalledWith('cancelled')
    expect(forced.video.controls).toBe(true)
  })
})
