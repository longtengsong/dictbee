/**
 * #/dev/player —— U7 SegmentPlayer 验收屏（§7.2：仅 dev build 注入，不进产物）。
 *
 * 验收项：选已导入媒体 + 任意句 → 循环 3 次带 500ms 气口正确（事件日志计数）、
 * ∞ 循环可被停止打断、0.5–2.0x 变速、播放/暂停/重播、A–B 区间与播放头位置。
 * 播放控制区类名照抄设计稿：.transport / .seg / .chip / .player / .ab(.track .seg-a .head .meta)。
 */
import '../styles/screens/dev-player.css'
import type { View } from '../router'
import { MIN_RANGE_MS, SegmentPlayer, fmtClock } from '../media/player'
import type { SentenceJson } from '../core/sentences'
import type { MediaRow, SegmentRow } from '../storage/db'
import { getCourse, getSettings, importCourse, listMedia, saveMediaDraft } from '../storage/repo'

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
const TIMES = [1, 2, 3, 0] as const // 0 = ∞

/** dev 探针句单：一条覆盖开头 4s 的假句，走真实 importCourse 校验与落库 */
function fakeJson(fileName: string, sizeBytes: number, durationMs: number): SentenceJson {
  const endMs = Math.max(MIN_RANGE_MS + 1000, Math.min(5000, durationMs - 200))
  return {
    format: 'dictbee.sentences',
    version: 2,
    generator: {
      tool: 'dictbee-cli', toolVersion: '0.0.0-dev', engine: 'dev-probe',
      model: 'none', language: 'en', device: 'cpu', computeType: 'int8',
    },
    media: { fileName, durationMs, sizeBytes },
    options: { pauseSplitMs: 900, padStartMs: 300, maxWords: 30, maxSec: 20, minWords: 3, dropLowConf: false },
    sentences: [{ index: 0, startMs: Math.min(1000, endMs - MIN_RANGE_MS), endMs, text: 'Dev probe sentence for the segment player.', source: 'asr' }],
  }
}

/** 读本地文件时长（<video> 元数据），失败 reject 人话 */
function probeDurationMs(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    const finish = (err: Error | null): void => {
      v.removeEventListener('loadedmetadata', ok)
      v.removeEventListener('error', bad)
      URL.revokeObjectURL(url)
      err ? reject(err) : resolve(Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0)
    }
    const ok = (): void => finish(null)
    const bad = (): void => finish(new Error('读不到该文件时长（容器可能不被浏览器支持，试 mp4/m4a）'))
    v.addEventListener('loadedmetadata', ok)
    v.addEventListener('error', bad)
    v.src = url
  })
}

export const devPlayerView: View = (root) => {
  const player = new SegmentPlayer()
  addEventListener('hashchange', () => player.destroy(), { once: true })

  const S = {
    mediaList: [] as MediaRow[],
    mediaId: '',
    blob: null as Blob | null,
    src: null as string | Blob | null,
    segs: [] as SegmentRow[],
    segIndex: 0,
    startMs: 1000,
    endMs: 5000,
    loopTimes: 3,
    loopGapMs: 600,
    rate: 1,
    playing: false,
    done: 0,
    logLines: [] as string[],
  }

  root.innerHTML = `
    <div class="dev-wrap">
      <div class="card dev-row">
        <span class="dev-label">媒体源</span>
        <select id="dev-media" class="dev-input"></select>
        <label class="btn btn-ghost">导入本地媒体<input id="dev-file" type="file" accept="video/*,audio/*" hidden /></label>
        <input id="dev-url" class="dev-input dev-grow" type="text" placeholder="或直接填媒体 URL（不走素材库），如 http://127.0.0.1:8899/1.mp4" />
        <button id="dev-url-load" class="btn btn-ghost">URL 加载</button>
      </div>
      <div class="card dev-row">
        <span class="dev-label">句子与区间</span>
        <select id="dev-seg" class="dev-input dev-grow"></select>
        <label class="dev-label">起 ms <input id="dev-start" class="dev-input dev-num" type="number" step="100" /></label>
        <label class="dev-label">止 ms <input id="dev-end" class="dev-input dev-num" type="number" step="100" /></label>
        <button id="dev-load-range" class="btn btn-primary">载入该区间</button>
      </div>
      <div class="player dev-player-card">
        <div id="dev-video-host" class="dev-video-host"></div>
        <div class="ab">
          <div class="track"><span class="seg-a"></span><span class="head"></span></div>
          <div class="meta">
            <span id="dev-loop-chip">循环 · 第 0/3 轮 · 气口 500ms</span>
            <span class="grow"></span>
            <span id="dev-ab-pos">0:00 / 0:00</span>
          </div>
        </div>
      </div>
      <div class="transport">
        <button id="dev-back" class="btn btn-ghost"><svg><use href="/icons.svg#i-replay" /></svg>回退 2s</button>
        <button id="dev-pp" class="btn btn-soft btn-lg"><svg id="dev-pp-icon"><use href="/icons.svg#i-play" /></svg><span id="dev-pp-label">播放</span></button>
        <button id="dev-replay" class="btn btn-ghost"><svg><use href="/icons.svg#i-replay" /></svg>重播本句</button>
        <button id="dev-stop" class="btn btn-danger-soft"><svg><use href="/icons.svg#i-x" /></svg>停止</button>
        <div class="seg" id="dev-rates"></div>
        <div class="seg" id="dev-times"></div>
        <label class="dev-label">气口 ms <input id="dev-gap" class="dev-input dev-num" type="number" step="100" /></label>
        <button id="dev-loop-reset" class="btn btn-ghost">重置循环</button>
        <span class="chip" id="dev-clock">0:00 / 0:00</span>
      </div>
      <div class="card dev-col">
        <span class="dev-label">事件日志（loopend / allloops / ended / error）</span>
        <pre id="dev-log" class="dev-log"></pre>
      </div>
    </div>`

  const $ = <T extends Element>(sel: string): T => {
    const el = root.querySelector<T>(sel)
    if (!el) throw new Error(`dev/player 缺节点 ${sel}`)
    return el
  }
  const refs = {
    media: $<HTMLSelectElement>('#dev-media'),
    file: $<HTMLInputElement>('#dev-file'),
    url: $<HTMLInputElement>('#dev-url'),
    seg: $<HTMLSelectElement>('#dev-seg'),
    start: $<HTMLInputElement>('#dev-start'),
    end: $<HTMLInputElement>('#dev-end'),
    gap: $<HTMLInputElement>('#dev-gap'),
    segA: root.querySelector<HTMLElement>('.ab .seg-a') as HTMLElement,
    head: root.querySelector<HTMLElement>('.ab .head') as HTMLElement,
    loopChip: $<HTMLElement>('#dev-loop-chip'),
    abPos: $<HTMLElement>('#dev-ab-pos'),
    rates: $<HTMLElement>('#dev-rates'),
    times: $<HTMLElement>('#dev-times'),
    ppIcon: $<SVGElement>('#dev-pp-icon use'),
    ppLabel: $<HTMLElement>('#dev-pp-label'),
    clock: $<HTMLElement>('#dev-clock'),
    log: $<HTMLElement>('#dev-log'),
  }

  const log = (msg: string): void => {
    const t = new Date().toTimeString().slice(0, 8) + '.' + String(Date.now() % 1000).padStart(3, '0')
    S.logLines.push(`[${t}] ${msg}`)
    if (S.logLines.length > 40) S.logLines.shift()
    refs.log.textContent = S.logLines.join('\n')
    refs.log.scrollTop = refs.log.scrollHeight
  }

  const renderLoopSeg = (): void => {
    refs.times.innerHTML = TIMES.map((t) => {
      const on = t === 0 ? S.loopTimes === 0 : S.loopTimes === t
      return `<button data-times="${t}" class="${on ? 'on' : ''}">${t === 0 ? '∞ 次' : `${t} 次`}</button>`
    }).join('')
    refs.loopChip.textContent = `循环 · 第 ${S.done}/${S.loopTimes === 0 ? '∞' : S.loopTimes} 轮 · 气口 ${S.loopGapMs}ms`
  }

  const renderRateSeg = (): void => {
    refs.rates.innerHTML = RATES.map((r) => `<button data-rate="${r}" class="${r === S.rate ? 'on' : ''}">${r}x</button>`).join('')
  }

  const renderPp = (): void => {
    refs.ppIcon.setAttribute('href', S.playing ? '/icons.svg#i-pause' : '/icons.svg#i-play')
    refs.ppLabel.textContent = S.playing ? '暂停' : '播放'
  }

  const updatePosition = (posMs: number): void => {
    const r = player.rangeMs
    const dur = player.mediaMs
    if (dur > 0) {
      refs.segA.style.left = `${(r.startMs / dur) * 100}%`
      refs.segA.style.right = `${Math.max(0, 100 - (r.endMs / dur) * 100)}%`
      refs.head.style.left = `${Math.min(100, Math.max(0, (posMs / dur) * 100))}%`
    }
    refs.clock.textContent = `${fmtClock(posMs)} / ${fmtClock(r.endMs)}`
    refs.abPos.textContent = `${Math.round(posMs)}ms / 区间 ${r.startMs}–${r.endMs}ms`
  }

  const applyLoopPlan = (resetLog = true): void => {
    player.setLoop({ times: S.loopTimes === 0 ? Number.POSITIVE_INFINITY : S.loopTimes, gapMs: S.loopGapMs })
    S.done = 0
    renderLoopSeg()
    if (resetLog) log(`setLoop times=${S.loopTimes === 0 ? '∞' : S.loopTimes} gap=${S.loopGapMs}ms`)
  }

  const loadRange = (src: string | Blob | null): void => {
    if (src === null) {
      log('还没有媒体源：先选素材 / 导入文件 / 填 URL')
      return
    }
    S.src = src
    S.startMs = Math.max(0, Math.round(Number(refs.start.value) || 0))
    S.endMs = Math.round(Number(refs.end.value) || 0)
    player.load(src, S.startMs, S.endMs)
    player.setRate(S.rate)
    const r = player.rangeMs
    S.startMs = r.startMs
    S.endMs = r.endMs
    refs.start.value = String(r.startMs)
    refs.end.value = String(r.endMs)
    S.done = 0
    renderLoopSeg()
    log(`load ${typeof src === 'string' ? src : 'blob'} 区间 ${r.startMs}–${r.endMs}ms`)
  }

  const renderSegOptions = (): void => {
    refs.seg.innerHTML = S.segs
      .map((sg, i) => `<option value="${i}" ${i === S.segIndex ? 'selected' : ''}>第 ${sg.index + 1} 句 · ${fmtClock(sg.startMs)}–${fmtClock(sg.endMs)} · ${sg.text.slice(0, 40)}</option>`)
      .join('')
  }

  const pickSeg = (i: number): void => {
    const sg = S.segs[i]
    if (!sg) return
    S.segIndex = i
    S.startMs = sg.startMs
    S.endMs = sg.endMs
    refs.start.value = String(sg.startMs)
    refs.end.value = String(sg.endMs)
    renderSegOptions()
    loadRange(S.blob)
  }

  const renderMediaOptions = (): void => {
    refs.media.innerHTML =
      `<option value="">— 选择已导入素材 —</option>` +
      S.mediaList.map((m) => `<option value="${m.id}" ${m.id === S.mediaId ? 'selected' : ''}>${m.fileName} · ${fmtClock(m.durationMs)}</option>`).join('')
  }

  const loadMedia = async (mediaId: string): Promise<void> => {
    S.mediaId = mediaId
    renderMediaOptions()
    if (!mediaId) return
    const course = await getCourse(mediaId)
    if (!course) {
      log(`素材 ${mediaId} 读不到课程`)
      return
    }
    S.blob = course.media.blob
    S.segs = [...course.segments].sort((a, b) => a.index - b.index)
    S.segIndex = 0
    renderSegOptions()
    if (S.segs.length > 0) pickSeg(0)
    else log('该素材还没有句单（dev 屏造的课自带 1 条假句；真实课请走导入流）')
  }

  // ---------- 事件接线 ----------
  player.attach($<HTMLElement>('#dev-video-host'))
  player.on('tick', (p) => updatePosition(p.posMs))
  player.on('state', (p) => {
    S.playing = p.playing
    renderPp()
  })
  player.on('loopend', (p) => {
    S.done = p.done
    renderLoopSeg()
    log(`loopend 第 ${p.done}/${p.total === Number.POSITIVE_INFINITY ? '∞' : p.total} 轮`)
  })
  player.on('allloops', (p) => {
    log(`allloops ✓ 共 ${p.done} 轮`)
    S.done = 0
    renderLoopSeg()
  })
  player.onEnded((p) => log(`ended reason=${p.reason}`))
  player.on('error', (p) => log(`error：${p.message}`))

  refs.media.addEventListener('change', () => void loadMedia(refs.media.value))
  refs.seg.addEventListener('change', () => pickSeg(Number(refs.seg.value)))
  refs.file.addEventListener('change', () => {
    const f = refs.file.files?.[0]
    if (!f) return
    void probeDurationMs(f)
      .then(async (durMs) => {
        const mediaId = await saveMediaDraft(f, { durationMs: durMs })
        await importCourse(mediaId, fakeJson(f.name, f.size, durMs))
        log(`已导入 ${f.name}（${(durMs / 1000).toFixed(1)}s）并建 dev 课程`)
        S.mediaList = await listMedia()
        return loadMedia(mediaId)
      })
      .catch((e: Error) => log(`导入失败：${e.message}`))
      .finally(() => {
        refs.file.value = ''
      })
  })
  $<HTMLButtonElement>('#dev-url-load').addEventListener('click', () => {
    const u = refs.url.value.trim()
    if (!u) return
    loadRange(u)
  })
  $<HTMLButtonElement>('#dev-load-range').addEventListener('click', () => loadRange(S.src ?? S.blob))
  refs.rates.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-rate]')
    if (!b) return
    S.rate = Number(b.dataset.rate)
    player.setRate(S.rate)
    renderRateSeg()
    log(`setRate ${S.rate}x（preservesPitch）`)
  })
  refs.times.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-times]')
    if (!b) return
    S.loopTimes = Number(b.dataset.times)
    applyLoopPlan()
  })
  $<HTMLButtonElement>('#dev-loop-reset').addEventListener('click', () => applyLoopPlan())
  refs.gap.addEventListener('change', () => {
    S.loopGapMs = Math.max(0, Math.round(Number(refs.gap.value) || 0))
    applyLoopPlan()
  })
  $<HTMLButtonElement>('#dev-pp').addEventListener('click', () => {
    if (S.playing) player.pause()
    else player.play()
  })
  $<HTMLButtonElement>('#dev-replay').addEventListener('click', () => player.replay())
  $<HTMLButtonElement>('#dev-stop').addEventListener('click', () => {
    player.stop()
    S.done = 0
    renderLoopSeg()
    log('stop()（∞ 循环可被打断）')
  })
  $<HTMLButtonElement>('#dev-back').addEventListener('click', () => {
    player.seekToMs(Math.max(0, player.positionMs - 2000))
  })

  // ---------- 初始化 ----------
  void (async () => {
    const st = await getSettings()
    S.loopTimes = Math.max(0, Math.round(st.loopTimes))
    S.loopGapMs = Math.max(0, Math.round(st.loopGapMs))
    refs.gap.value = String(S.loopGapMs)
    refs.start.value = String(S.startMs)
    refs.end.value = String(S.endMs)
    applyLoopPlan(false)
    S.mediaList = await listMedia()
    renderMediaOptions()
    renderRateSeg()
    renderLoopSeg()
    renderPp()
    updatePosition(0)
    log(`dev/player 就绪 · settings loopTimes=${S.loopTimes} loopGapMs=${S.loopGapMs}ms · 已导入素材 ${S.mediaList.length} 条`)
  })()
}
