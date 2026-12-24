/**
 * U11 · 复盘页渲染层（纯模板，零副作用）：设计稿 review.html 类名照抄拼装，
 * 由 screens/review.ts 调用；聚合口径与导出产物在 ./review-model（可单测）。
 */
import type { ReviewModel, WordBookEntry } from './review-model'

export const esc = (v: string): string =>
  v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)

// ---------- 格式化 ----------

export const fmtDur = (ms: number): string => {
  const s = Math.round(ms / 1000)
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

const fmtSecs = (ms: number): string => `${Math.max(1, Math.round(ms / 1000))}s`

const fmtRel = (ts: number): string => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000)
  const hm = `${String(new Date(ts).getHours()).padStart(2, '0')}:${String(new Date(ts).getMinutes()).padStart(2, '0')}`
  return days <= 0 ? `今天 ${hm}` : days === 1 ? `昨天 ${hm}` : `${days} 天前`
}

const segNo = (index: number): string => String(index + 1).padStart(2, '0')

const pct = (n: number, d: number): string => (d > 0 ? `${Math.round((n / d) * 100)}%` : '0%')

// ---------- 模板 ----------

export interface StorageInfo {
  ok: boolean
  persisted: boolean | null
  /** 已用量（人话），存储不可用时为提示文案 */
  usage: string
  /** 配额（人话），未知为空串 */
  quota: string
}

/** 返回键（收尾批次 A · 单 app-bar 统一）：写入壳 app-bar 的 lead 槽（brand 之前） */
export function leadHtml(): string {
  return `<a class="icon-btn" href="#/home" aria-label="返回素材库"><svg><use href="/icons.svg#i-back"/></svg></a>`
}

/** 顶栏内容（写入壳 app-bar 的 #bar-slot；原 .review-bar 整条收编）：面包屑 + 状态 chip + 出口 */
export function barHtml(m: ReviewModel, o: { error?: string | null; notice?: string | null; busy?: boolean } = {}): string {
  const retry = m.retryIds.length
  return `
    <div class="bar-crumb"><span>复盘</span><span class="sep">/</span><b>${esc(m.title)}</b></div>
    ${o.error ? `<span class="chip chip-bad"><svg><use href="/icons.svg#i-x"/></svg>${esc(o.error)}</span>` : ''}
    ${o.notice ? `<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>${esc(o.notice)}</span>` : ''}
    <span class="bar-grow"></span>
    <div class="bar-actions">
      <a class="chip" role="button" data-act="export-json"><svg><use href="/icons.svg#i-download"/></svg>导出成绩 JSON</a>
      ${
        retry > 0
          ? `<a class="btn btn-primary${o.busy ? ' is-busy' : ''}" role="button" data-act="retry"><svg><use href="/icons.svg#i-replay"/></svg>错句重练 · ${retry} 句</a>`
          : '<span class="chip chip-good"><svg><use href="/icons.svg#i-check"/></svg>无待重练错句</span>'
      }
    </div>`
}

const wordRowHtml = (m: ReviewModel, w: WordBookEntry): string => {
  const jump = `#/dictation/${esc(m.setId)}/${esc(w.segId)}`
  const formText = w.forms.length > 0 ? `写成 ${esc(w.forms.join(' / '))}` : ''
  const mixed = w.forms.length > 0 && w.missed > 0 ? '、' : ''
  const missedText = w.missed > 0 ? `漏写 ${w.missed} 次` : ''
  // 出处句带同语法句段位（CLI v2.1 组标记；统计口径仍按段，不合并同组）
  const part = w.partCount !== undefined && w.partCount > 1 ? ` · ${w.partIndex}/${w.partCount}` : ''
  return `
    <div class="wrow">
      <span class="wd">${esc(w.word)}</span>
      <span class="forms">${formText}${mixed}${missedText}</span>
      <span class="cnt">×${w.count}</span>
      <a class="chip src" href="${jump}" title="跳回原句听写">句 ${segNo(w.segIndex)}${part} ↗</a>
      <a class="icon-btn" href="${jump}" aria-label="播放出处句 · 跳回原句听写" title="跳回原句听写"><svg><use href="/icons.svg#i-play"/></svg></a>
    </div>`
}

/** 整屏主区（设计稿 review.html <main class="review"> 类名照抄） */
export function screenHtml(m: ReviewModel, st: StorageInfo): string {
  const lastActiveAt = m.segs.reduce((n, s) => Math.max(n, s.seg.lastActiveAt), 0)
  const jump = (segId: string): string => `#/dictation/${esc(m.setId)}/${esc(segId)}`
  const avgAttempts = m.completed > 0 ? (m.attemptsTotal / m.completed).toFixed(1) : '0.0'
  const stackWidths = [pct(m.tiers.t1, m.completed), pct(m.tiers.t2, m.completed), pct(m.tiers.t3, m.completed)]
  const hMax = Math.max(1, m.hints.h1)
  const hbar = (name: string, small: string, count: number, h4 = false): string => `
    <div class="hbar${h4 ? ' h4' : ''}"><span class="name"><b>${name}</b><small>${small}</small></span>
    <span class="track"><i style="width:${Math.round((count / hMax) * 100)}%"></i></span><b>${count}</b></div>`
  return `
    <div class="head-row">
      <h1>本课复盘</h1>
      <span class="sub">最近练习 ${lastActiveAt > 0 ? fmtRel(lastActiveAt) : '—'} · 总用时 ${fmtDur(m.totalMs)} · ${m.completed} 句到达终态${
        m.unfinished > 0 ? ` · ${m.unfinished} 句未开始 / 听写中` : ''
      }</span>
      <span class="grow"></span>
      <span class="chip chip-honey"><svg><use href="/icons.svg#i-bee"/></svg>一次过率 ${pct(m.tiers.t1, m.completed)}</span>
    </div>
    <div class="cols">
      <section class="card">
        <h2><svg><use href="/icons.svg#i-chart"/></svg>成绩分布<span class="stat">听写口径</span></h2>
        <div class="score-top"><b>${m.completed}</b><span>/ ${m.total} 句完成 · ${
          m.unfinished > 0 ? `${m.unfinished} 句未开始 / 听写中` : '无未开始 / 听写中'
        }</span></div>
        <div class="metrics">
          <div class="metric"><b>${fmtDur(m.totalMs)}</b><small>总用时</small></div>
          <div class="metric"><b>${m.completed > 0 ? fmtSecs(m.totalMs / m.completed) : '—'}</b><small>平均每句</small></div>
          <div class="metric"><b>${avgAttempts} 次</b><small>平均尝试</small></div>
          <div class="metric"><b>${m.tiers.t1}</b><small>一次过</small></div>
        </div>
        <div class="stack" role="img" aria-label="三档成绩分布：一次过 ${m.tiers.t1}，提示后过 ${m.tiers.t2}，放弃 ${m.tiers.t3}">
          <i class="s1" style="width:${stackWidths[0]}"></i><i class="s2" style="width:${stackWidths[1]}"></i><i class="s3" style="width:${stackWidths[2]}"></i>
        </div>
        <div class="tiers">
          <div class="tier"><span class="dot" style="background:var(--honey)"></span>一次过 · 无提示首过<small>${pct(m.tiers.t1, m.completed)}</small><b>${m.tiers.t1}</b></div>
          <div class="tier"><span class="dot" style="background:var(--accent)"></span>提示后过 · H1–H3<small>${pct(m.tiers.t2, m.completed)}</small><b>${m.tiers.t2}</b></div>
          <div class="tier"><span class="dot" style="background:var(--bad); opacity:.65"></span>放弃 · 含「看一眼」H4<small>${pct(m.tiers.t3, m.completed)}</small><b>${m.tiers.t3}</b></div>
        </div>
        <div class="self-box">
          <b>口径（D2 · 改对不降档）</b><br>
          一次过 = 首次通过且未用 H2–H4 提示（H1 免费）；当场改对的词只进错词统计，不影响一次过。「看一眼」H4 把句子记为放弃。
        </div>
      </section>
      <section class="card">
        <h2><svg><use href="/icons.svg#i-target"/></svg>错词本<span class="stat">按次数降序 · 只聚合听写判定失败</span></h2>
        <div class="filters"><span class="chip chip-on">听写错（${m.wrongCount} 词次）</span></div>
        <div class="words">
          ${
            m.words.length > 0
              ? m.words.map((w) => wordRowHtml(m, w)).join('')
              : '<div class="self-box">还没有错词记录 · 完成几句听写后这里会按次数汇总。</div>'
          }
        </div>
        <div class="foot-actions">
          <a class="btn btn-primary" role="button" data-act="retry"><svg><use href="/icons.svg#i-replay"/></svg>错句重练 · ${m.retryIds.length} 句</a>
          <a class="btn btn-ghost" role="button" data-act="export-csv"><svg><use href="/icons.svg#i-download"/></svg>导出错词 CSV</a>
        </div>
      </section>
      <section class="card">
        <h2><svg><use href="/icons.svg#i-eye"/></svg>提示用量<span class="stat">H4 会把句子记为放弃</span></h2>
        <div class="hbars">
          ${hbar('H1 词数 · 时长', '免费常驻', m.hints.h1)}
          ${hbar('H2 首字母', '计提示后过', m.hints.h2)}
          ${hbar('H3 揭示一词', '可重复', m.hints.h3)}
          ${hbar('H4 看一眼', '整帧 = 记放弃', m.hints.h4, true)}
        </div>
        <h2 style="margin-top:4px"><svg><use href="/icons.svg#i-clock"/></svg>最费力的三句</h2>
        <div class="hardest">
          ${
            m.hardest.length > 0
              ? m.hardest
                  .map(
                    (h) =>
                      `<a class="chip" href="${jump(h.segId)}">句 ${segNo(h.index)} · ${h.attempts} 次尝试 · ${fmtSecs(h.elapsedMs)} ↗</a>`,
                  )
                  .join('')
              : '<span class="chip">还没有练习记录</span>'
          }
        </div>
        <div class="self-box">
          <b>说明</b><br>
          「看一眼」= 看原文，揭一次 = 放弃一句 —— 留痕但不强制（自律辅助）。数据全在本地浏览器，随时导出备份迁移。
        </div>
      </section>
      <section class="card storage-sec">
        <h2><svg><use href="/icons.svg#i-lock"/></svg>数据与隐私<span class="stat">仅存本机 · 无后端</span></h2>
        <div class="storage-card">
          <b>本地存储 · ${st.ok ? '正常' : '不可用'}</b>
          <div class="row"><svg><use href="/icons.svg#i-lock"/></svg><span>数据仅存本机浏览器 · 无后端、无上传；清除浏览器数据会一并删除</span></div>
          <div class="row"><svg><use href="/icons.svg#i-badge"/></svg><span>${esc(st.ok ? `已用 ${st.usage}${st.quota ? ` · 配额约 ${st.quota}` : ''}` : st.usage)}</span></div>
          <div class="row"><svg><use href="/icons.svg#i-check"/></svg><span>${
            st.persisted ? 'persistent storage 已开启' : st.persisted === false ? '持久化未开启 · 建议申请，防系统清理' : 'persistent storage 检测中'
          }</span></div>
          ${
            st.persisted === false
              ? '<div class="row persist-row"><a class="chip" role="button" data-act="persist"><svg><use href="/icons.svg#i-badge"/></svg>申请持久化存储</a></div>'
              : ''
          }
        </div>
        <div class="foot-actions">
          <a class="btn btn-danger-soft" role="button" data-act="clear-course"><svg><use href="/icons.svg#i-trash"/></svg>清除本课数据</a>
          <a class="btn btn-danger-soft" role="button" data-act="clear-all"><svg><use href="/icons.svg#i-trash"/></svg>清除全部数据</a>
        </div>
      </section>
    </div>`
}

/** 课程缺失 / 未建好 / 载入中的占位（同 dictation 空态风格，类名出自 app.css 公共件） */
export function emptyHtml(message: string, sub = ''): string {
  return `
    <div style="margin:auto;padding:var(--sp-6);max-width:560px;width:100%">
      <div class="card" style="padding:var(--sp-5);display:grid;gap:var(--sp-3)">
        <h2 style="font-size:var(--fs-17)">${esc(message)}</h2>
        ${sub ? `<p style="color:var(--muted);font-size:var(--fs-13)">${esc(sub)}</p>` : ''}
        <div style="display:flex;gap:var(--sp-2)">
          <a class="btn btn-primary" href="#/home"><svg><use href="/icons.svg#i-book"/></svg>回素材库</a>
        </div>
      </div>
    </div>`
}
