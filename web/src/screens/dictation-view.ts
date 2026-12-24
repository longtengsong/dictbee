/**
 * U8 · 听写页渲染层（纯模板，零副作用）：设计稿 dictation.html 类名照抄拼装，
 * 由 screens/dictation.ts 调用。「实现补充」的顶栏件（返回/面包屑/进度/徽章/复盘）
 * 也在此拼装 —— 收尾批次 A 起写入全局壳 app-bar 的槽位（screens/app-bar.ts，单顶栏统一）；
 * 模板纯函数在 ./dictation-view。
 */
import type { Slot, SlotFinal } from '../core/types'

export const esc = (v: string): string =>
  v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

export interface TemplateOpts {
  /** 课程标题（媒体文件名去扩展名） */
  title: string
  /** 当前句 index（0 起，展示 +1） */
  segIndex: number
  /** 当前句全文（peek 揭开帧展示） */
  segText: string
  /** 同语法句段位（CLI v2.1 组标记；partCount>1 时展示「第 n 句(p/c)」） */
  partIndex?: number
  partCount?: number
  /** 循环间停（settings.loopGapMs，遮罩面板文案） */
  loopGapMs: number
  /** 初始变速（thumb 变速按钮标签） */
  rateLabel: string
  /** 句单setId（待核对徽章 / 结束并复盘跳转；空 = 不跳） */
  setId: string
}

/** 同语法句段位标签：整句未拆 → ''；拆分句 → `(2/3)`（听写页 chip / 揭开帧共用） */
export const partTag = (seg: { partIndex?: number; partCount?: number }): string =>
  seg.partCount !== undefined && seg.partCount > 1 && seg.partIndex !== undefined
    ? `(${seg.partIndex}/${seg.partCount})`
    : ''

/**
 * 顶栏内容（收尾批次 A · 单 app-bar 统一）：原 .dict-bar 整条收编进全局壳 app-bar
 * （screens/app-bar.ts 两个槽位），结构与文案照抄原 .dict-bar —— lead 槽放返回键，
 * 内容槽放面包屑/展开/进度/统计/徽章/复盘出口（写进 index.html 的 #bar-slot）。
 */
export function leadHtml(): string {
  return `<a class="icon-btn" href="#/home" aria-label="返回素材库"><svg><use href="/icons.svg#i-back"/></svg></a>`
}

export function barHtml(o: TemplateOpts): string {
  return `
    <div class="bar-crumb"><span>听写</span><span class="sep">/</span><b>${esc(o.title)}</b></div>
    <button class="chip" type="button" data-act="fold" data-nofocus data-ref="unfold-btn" hidden>展开视频区</button>
    <span class="bar-grow"></span>
    <div class="bar-progress" role="progressbar" aria-label="课程进度"><i data-ref="prog" style="width:0%"></i></div>
    <span class="chip" data-ref="chip-stat">句 0/0</span>
    <a class="chip chip-accent" data-ref="badge" href="#/sentences/${esc(o.setId)}">待核对 · 核对句单</a>
    <a class="chip" href="#/review/${esc(o.setId)}"><svg><use href="/icons.svg#i-chart"/></svg>结束并复盘</a>`
}

/** 整屏模板（§1.1：状态对象 + 显式 render；模板是纯函数）。顶栏内容见 barHtml/leadHtml（壳槽位） */
export function template(o: TemplateOpts): string {
  const segNo = o.segIndex + 1
  const tag = partTag(o)
  return `
  <div class="session">
    <div class="stage">
      <div class="player-card" data-ref="card">
        <div class="corner-l">
          <span class="chip" data-ref="chip-seg">第 ${segNo} 句${tag} · 听写中</span>
          <span class="chip" data-ref="chip-loop"></span>
        </div>
        <div class="fold"><button class="chip" type="button" data-act="fold" data-nofocus><svg><use href="/icons.svg#i-fwd"/></svg>折叠视频区，给输入让位</button></div>

        <!-- 点按视频播放/暂停（纯命中层；.mask 退化为视觉层） -->
        <div class="video-hit" data-act="toggle" data-nofocus role="button" aria-label="播放/暂停"></div>

        <!-- 全屏遮罩：无 maskRect 时显示；有 maskRect 时隐藏 -->
        <div class="mask" aria-hidden="true">
          <span class="lock"><svg><use href="/icons.svg#i-eye-off"/></svg></span>
          <h2 data-ref="mask-title">画面已遮罩 · 只出声</h2>
          <p>画面就是教材原文 = 答案。练习时默认遮住，靠耳朵写；需要提示再「看一眼」（会记入提示档位）。遮罩是自律辅助不是防作弊：随时可以暂停偷看，但看会被记录（三档诚实统计）。</p>
          <div class="wave" aria-hidden="true">
            <i style="height:10px"></i><i style="height:22px"></i><i style="height:34px"></i><i style="height:18px"></i><i style="height:28px"></i><i style="height:12px"></i><i style="height:30px"></i><i style="height:20px"></i><i style="height:8px"></i><i style="height:24px"></i><i style="height:14px"></i><i style="height:32px"></i>
          </div>
        </div>

        <!-- 区域遮罩：仅遮字幕，黑色矩形由 JS 按 contain 映射定位 -->
        <div class="mask-region" data-ref="mask-region" aria-hidden="true"></div>

        <!-- 播放控制条：重播/减速/变速上移；循环/间停也从 .loop-meta 迁来 -->
        <div class="player-controls" data-nofocus>
          <div class="pc-row">
            <button class="pc-btn" type="button" data-act="toggle" data-nofocus aria-label="播放/暂停"><svg><use data-ref="pp-use" href="/icons.svg#i-play"/></svg></button>
            <button class="pc-btn" type="button" data-act="replay" data-nofocus><svg><use href="/icons.svg#i-replay"/></svg><b>重播</b></button>
            <button class="pc-btn" type="button" data-act="slow" data-nofocus><b>0.75x</b></button>
            <button class="pc-btn" type="button" data-act="speed" data-nofocus><b data-ref="rate-label">${o.rateLabel}</b></button>
            <span class="pc-status" data-ref="player-status" role="status" aria-live="polite"></span>
          </div>
          <div class="pc-row pc-loop-row">
            <span class="pc-label">循环</span><div class="seg" data-ref="loop-seg"></div>
            <span class="pc-label" data-ref="gap-label">循环间停 ${o.loopGapMs}ms</span><div class="seg" data-ref="gap-seg"></div>
            <button class="pc-btn pc-mask" type="button" data-act="mask-edit" data-nofocus data-ref="mask-edit-btn"><svg><use href="/icons.svg#i-eye-off"/></svg><b>遮挡区</b></button>
          </div>
        </div>

        <div class="reveal">
          <div class="banner">
            <svg><use href="/icons.svg#i-eye"/></svg>
            <span>画面即原文 = 整句答案。看一眼 = 最高档提示 H4，本句将记为「已放弃」。</span>
            <div class="peek-confirm">
              <button class="btn btn-sm btn-honey-soft" type="button" data-act="peek-confirm" data-nofocus>确认 · 记放弃并到下一句</button>
              <button class="btn btn-sm btn-ghost" type="button" data-act="peek-cancel" data-nofocus>取消，回去听写</button>
            </div>
          </div>
          <div class="frame page-frame">
            <div class="pg-head"><span>${esc(o.title)}</span><span>第 ${segNo} 句${tag}</span></div>
            <p class="cur"><span>${esc(o.segText)}</span></p>
          </div>
        </div>
      </div>
    </div>
    <div class="card input-card">
      <div class="trans-row">
        <span class="chip chip-honey" data-ref="hint-chip" hidden></span>
      </div>
      <div class="slots-wrap"><div data-ref="slots-host"></div></div>
      <!-- B3 · 整句模式快捷键提示条（实现补充，设计稿无）：dictation.ts patchChrome 按会话态写入四态文案；cloze 模式恒 hidden -->
      <div class="shortcut-bar" data-ref="shortcut-bar" role="status" aria-live="polite" hidden></div>
      <div class="slots-legend" data-ref="cloze-legend">
        <span class="chip"><span class="dot" style="background:var(--good)"></span>已提交 · 对</span>
        <span class="chip"><span class="dot" style="background:var(--bad)"></span>错 · 跳词不阻断 · 点槽重写</span>
        <span class="chip"><span class="dot" style="background:var(--honey)"></span>H3 已揭示</span>
        <span class="chip"><span class="dot" style="background:var(--accent)"></span>当前词</span>
        <span class="chip">空词空格 = 跳过 · 退格回上一词</span>
      </div>
      <div class="input-foot">
        <button class="btn btn-sm btn-danger-soft" type="button" data-act="fix" data-nofocus data-ref="fix-btn"><svg style="width:15px;height:15px"><use href="/icons.svg#i-x"/></svg>回头改错（0）</button>
        <span class="chip chip-good"><svg><use href="/icons.svg#i-lock"/></svg>自动更正 / 预测已关（诚实判定）</span>
        <span class="grow"></span>
        <span class="chip" data-ref="status-chip"></span>
      </div>
      <div class="confirm-bar" data-ref="confirm-bar">
        <svg style="width:16px;height:16px;flex:none"><use href="/icons.svg#i-help"/></svg>
        <span data-ref="confirm-text"></span>
        <button class="btn btn-sm btn-danger-soft" type="button" data-act="submit-force" data-nofocus>仍要交卷</button>
        <button class="btn btn-sm btn-ghost" type="button" data-act="fix" data-nofocus>回头改错</button>
      </div>
    </div>
    <div class="thumb-zone">
      <span class="grow"></span>
      <button class="tbtn" type="button" data-act="h2" data-nofocus><svg><use href="/icons.svg#i-list"/></svg><b>首字母 H2</b><small>预填当前槽 · 提示后过</small></button>
      <button class="tbtn" type="button" data-act="h3" data-nofocus><svg><use href="/icons.svg#i-eye"/></svg><b>揭示一词 H3</b><small>揭开当前槽 · 可重复</small></button>
      <button class="tbtn peek" type="button" data-act="peek" data-nofocus><svg><use href="/icons.svg#i-eye-off"/></svg><b>看一眼 H4</b><small>揭开画面 = 记放弃</small></button>
      <button class="tbtn submit" type="button" data-act="submit" data-nofocus><svg><use href="/icons.svg#i-check"/></svg><b>交卷判定</b><small data-ref="submit-small"></small></button>
      <!-- B3 · 整句评分模式（free-text = 槽位输入+整句检查）专用三钮：patchChrome 按会话态揭/藏；cloze 模式恒 hidden -->
      <button class="tbtn submit" type="button" data-act="check" data-nofocus data-ref="check-btn" hidden><svg><use href="/icons.svg#i-check"/></svg><b>检查</b><small>整句一次性评分 · 填空不判词</small></button>
      <button class="tbtn" type="button" data-act="rewrite" data-nofocus data-ref="rewrite-btn" hidden><svg><use href="/icons.svg#i-loop"/></svg><b>重写</b><small>回到可编辑 · 可只改错词</small></button>
      <button class="tbtn submit" type="button" data-act="next-seg" data-nofocus data-ref="next-btn" hidden><svg><use href="/icons.svg#i-fwd"/></svg><b>下一句</b><small>已检查 · 前进（末句进判定）</small></button>
    </div>
  </div>`
}

/** 课程不存在 / 全部完成的占位态（实现态，设计稿无） */
export function emptyHtml(html: string): string {
  return `<div class="dict-empty">${html}</div>`
}

// ---------- B3 · 整句评分模式（free-text = 槽位输入 + 整句检查）槽区模板 ----------

/** 整句评分模式槽区视图载荷（纯模板入参；组件从会话态拼装，见 screens/dictation.ts） */
export interface FreeSlotsView {
  slots: readonly Slot[]
  /** 各槽已提交词（'' = 未填） */
  texts: readonly string[]
  /** 该槽已被光标越过且留空（跳过） */
  skipped: readonly boolean[]
  /** 当前槽（打字位）；全部填完 = -1 */
  cur: number
  /** 当前槽输入缓冲 */
  typing: string
  /** 检查后的逐槽终态（未检查 = null：全程无红绿）；null 项 = 契约缺失兜底不标色 */
  finals: readonly (SlotFinal | null)[] | null
}

/**
 * 整句评分模式槽区（.slots/.slot 类名照抄复用）：
 * 填空中——当前槽打字位（slot-cur）、已填词中性展示（无红绿、可点回改）、跳过虚线、空槽按词长占宽；
 * 检查后——对绿（slot-ok）/错红带正确拼写角标（slot-bad + mark=答案词）/漏黄（slot-miss）；
 * 错漏槽带 data-rew 可点回改（重写定位 + 点槽直达共用）。
 */
export function freeSlotsHtml(v: FreeSlotsView): string {
  return `<div class="slots">${v.slots
    .map((slot, i) => {
      const text = v.texts[i] ?? ''
      if (v.finals) {
        const f = v.finals[i] ?? null
        if (f === 'correct') return `<span class="slot slot-ok">${esc(text)}</span>`
        if (f === 'wrong')
          return `<span class="slot slot-bad" data-rew="${i}" role="button">${esc(text)}<i class="mark">${esc(slot.answer)}</i></span>`
        return `<span class="slot slot-miss" data-rew="${i}" role="button"><i class="mark">漏</i></span>`
      }
      if (i === v.cur) {
        return `<span class="slot slot-cur" data-cur="${i}"><span class="typing">${esc(v.typing)}</span><span class="caret"></span><i class="mark">进行中</i></span>`
      }
      if (text !== '') return `<span class="slot" data-rew="${i}" role="button">${esc(text)}</span>`
      if (v.skipped[i]) return `<span class="slot slot-miss" data-rew="${i}" role="button"><i class="mark">跳过</i></span>`
      return `<span class="slot slot--w" style="--n:${slot.width}"></span>`
    })
    .join('')}</div>`
}
