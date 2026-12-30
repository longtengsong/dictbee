# DictBee E2E 自验收

`acceptance.mjs` 是零 npm 依赖的 CDP E2E，用 Chromium headless-shell 驱动 `http://127.0.0.1:5180`。

## 运行

前置：`dictbee-web`（Vite :5180）与 `dictbee-serve`（:8765）已在 screen 常驻，不要重启。Chromium 定位顺序：`CHROME_BIN` → playwright 缓存里最新的 `chromium_headless_shell-*` → 系统 Chrome / Chromium → 都没有则报错退出码 2。

```bash
node e2e/acceptance.mjs
```

脚本会自动：

1. 启动独立 headless-shell（CDP :9223，不污染浏览器 profile）。
2. 导航到应用 origin 后写入 IndexedDB **DB v2** 种子（避免 about:blank 的 SecurityError）。
3. 用真实 CDP `Input` 事件打字、退格、回车、Tab / Esc；点击走页面事件。
4. 断言 DOM、`location`、IndexedDB 行和媒体遮挡区。
5. 输出截图到 `e2e/shots/`（gitignore）。

完整验收以运行 summary 为准；本表 16 组对应最近一次全量 `Ran 184 cases`。回归命令见项目 `AGENTS.md`。退出码 `1` = 存在失败用例，`2` = 未找到 Chromium（见上）。

## 同源托管

`same-origin.mjs` 验证 `dictbee-serve` 托管 `web/dist` 后导入页可同源连接 CLI；`cdp.mjs` 是它复用的 Chromium/CDP harness（`acceptance.mjs` 仍保持独立）。

```bash
cd web && VITE_BASE=/ pnpm build
cd .. && node e2e/same-origin.mjs
```

前置：base `/` 构建产物（Pages `/dictbee/` 产物会前置失败）、本机 Chromium（定位规则同上）、`cli/.venv/bin/python`。脚本自起 serve 与 Chromium，使用两个随机空闲 TCP 端口；不占用 acceptance 的 CDP :9223，也不依赖 :5180 / :8765 常驻。退出码：`0` 全部通过，`1` 存在失败或子进程启动失败，`2` 前置不满足。收到 `SIGINT` / `SIGTERM` 会走同一个幂等清理：serve 先收 `SIGINT` 以触发 `cleanup_tmp`，Chrome 收 `SIGTERM`，随后关闭 WebSocket 并删除临时浏览器目录。

## 覆盖范围

| 组 | 用例数 | 测什么 |
|---|---:|---|
| A 启动路由 | 10 | `#view`、课程库 title、路由模式与标题、未知路由回 home、旧检查页深链兜底、顶栏进度文字完整落在容器内（听写页「句 N / M」+ 句单核对页「第 n / N 句」：overflow visible、高度 ≥ 16、文字四边在容器内、细规尺 2px） |
| B 种子 + 课程库 | 17 | IDB v2 store / outcome 行形状；waiting / pending / active / done 卡与入口；`/api/jobs` Fetch 桩 parsing / failed；续读带、遮挡入口、删除 5 秒撤销 |
| A07 三档无页面滚动 | 12 | 1180×820 / 1440×900 / 1920×1080 下 home 与长句听写页均无页面级横纵滚动；fakeVideo 收起为 `data-media="none"`；句单页 / 导入 idle 三档无横向滚动，1180 确认栏纵向堆叠 |
| C0 槽位零重排 | 25 | `max(n×0.82em, 1.1em)+8px` 槽宽公式与 1.1em 地板、逐字左缘恒定、`.tw` 裁切与滚尾、宽字母短词、交词前后布局静止、检查态不改宽、14 词长句三档不裁切且至少两行 |
| C1 整句键盘 | 15 | 无拇指区、键位提示条、回车检查、检查态退格、已填 / 跳过槽 Tab①② 视觉顺序聚焦与回改、隐藏 `input.value` 同步、点画面不夺焦、检查态空格下一句 |
| D 内联检查 | 10 | 失败/通过横幅与计数、5 秒撤销、撤销恢复、检查不落库、下一句落库与进度同步 |
| I′ 遮挡区 | 14 | 听写控制条 / 素材卡两个入口打开同一弹窗；课程卡入口真实鼠标点击后舞台视频可见（搬入的 `.card-video` opacity 1 / absolute / 落在舞台内、编辑器可见）、取消后弹窗消失且卡片 video 复原；弹窗内播放 / 暂停 / 进度、取消恢复播放态；保存落库、听写页遮挡层出现、遮挡层为深色毛玻璃（`--mask-tint` alpha ≥ 0.73 且 RGB 深色、`backdrop-filter` / `-webkit-` 均为 blur、盒子真实渲染）、清除后不遮挡 |
| E 复盘 | 5 | 两态分布、听对率与直接 / 改后听对次级行、错词整行跳回、failed 候选「听写选中」深链且不写库 |
| J 范围与游标 | 9 | `scope=failed` 只走 failed、`scope=all` 重新听写、中断游标与续读带、深链优先、游标回到中断句、复盘选中 ids 深链 |
| G 设置 | 9 | role=dialog、焦点陷阱、Esc、播放三组档位、打开即高亮、四规则开关、严格模式禁用、改动即存、无听写模式项 |
| F 句单核对 | 19 | 目录行与默认进度、行工具、停靠视频、显式保存与取消丢弃、时间框真实鼠标单击保存、Esc 在确认条 / 无确认条下的留下 / 丢弃、Enter 保存并下一句、上一句、拆分即时落库、±100ms 草稿、dirty 离开 / 切行确认、确认跳听写、删除此句（确认条 → Esc 取消不落库 → 确认后行与 attempts 级联删除、序号重排、sentenceCount 更新、选中落到同序号后一行；继续删到只剩 1 句后入口禁用，2 句时仍可删；种子无单句课程，故放在 F 组末尾用 e2e-media-active 删到 1 句） |
| F′ 导入 | 19 | idle 入口、播放探测、选文件自动解析三步、预览限高（舞台 clamp(260px, 40vh, 400px)、画面落在舞台内、解析中 / 完成态均无页面滚动且解析进度区在视口内）、done 双出口、取消停轮询、草稿态、失败重试复用文件、cli-off 恢复、手动 JSON、直接听写、解析中掉线恢复、broken 文件拦截与仍然解析、连续 404 真实文案、无 JS 异常、无占位残留 |
| I Console | 2 | sentences 路由加载；全程无 JS 异常 |
| H 持久化 | 2 | 刷新后素材卡仍在；segments / attempts / settings 行数不变 |
| K5 批 5 行为回归 | 14 | 游标范围外 / 内深链与游标（DIC-024）、检查态结束复盘先保存且恰一次 / 打字态离开不落库（DIC-025）、已完成带游标进续读带与复盘按游标续听（HOME-002 / REV-005）、句单核对保存后焦点回行再 Enter 下一句 / 脏草稿 Enter 出确认条（IMP-007 / KEY-005）、0 词句保留原始序号且不计入 N（IMP-018 / NAV-012a）、同名不同内容新建课程 / 同内容去重回旧课（IMP-019） |
| K6 · M2.6 指纹配对口径（> 4 MiB） | 2 | 大文件抽样指纹一致导入无警告；同大小同时长不同内容提示指纹不一致 |

真实 whisper CLI 解析不进 E2E；手工解析验收走 `cli/README.md` 的 prep 命令。

## 关键设计决策

- **种子写 IndexedDB v2，不走 UI**：media / sets / segments / attempts / settings 直接事务写入，
  `segments.outcome` 是两态 / 未听写唯一事实源；不写任何 v1 `status`。种子含 audio + video、
  failed / rewritten-pass / null 组合与独立 `scope` 课程。video 用 headless-shell 内 Canvas +
  MediaRecorder 生成的小 webm，保证遮挡编辑器能拿到 `videoWidth`；另构造不可解码的 broken mp4。
- **同 URL 换 hash 必须先 about:blank 再进**：Vite 应用只换 hash 不会整页重载，旧屏模块态和
  输入缓冲会残留；`reloadNav()` 统一中转。
- **单一整句模式**：不再写 `defaultMode`，也不切模式；听写页只有新 `SlotInput` 会话。
- **CDP Fetch 桩**：六态中的 `parsing` / `failed` 来自 `GET /api/jobs` 响应桩，补 CORS header；
  waiting / pending / active / done 由 IDB 行直接推导。
- **批 2 CLI Fetch 桩覆盖全 API**：`/api/ping`、`/api/parse`、`/api/jobs/:id`、result 与 cancel 都在
  Request stage 拦截；127.0.0.1 与 localhost 两个探针候选都拦，`pingMode: fail` 才能可靠模拟
  CLI 完全离线。`/api/jobs/j-e2e` 用响应队列按调用次数推进 queued → transcribe → build → done；
  连续三次 404 触发导入页的“任务丢失”分支。
- **导入文件用页面内 DataTransfer**：当前 headless-shell 的 `DOM.setFileInputFiles` 返回成功但
  不把 files 写入 input；因此 E2E 在浏览器里用 Canvas + MediaRecorder 生成小 webm（JSON 直接构造
  v2 File），赋给 `input.files` 后派发真实 change。这样不依赖系统文件权限，也不引入 npm 依赖。
- **键盘走真实 CDP Input 通道**：不是直接给 DOM 赋值；断言隐藏 `.slot-input-field` 的 value 时，
  槽内存的是归一化 token（例如 `time`），撤销恢复可能保留原始缓冲（例如 `The cat`）。
- **播放探测 / broken 文件**：导入页先渲染 `.probe-hint`，再用离屏 `<video>` 验证首帧；
  broken 文件走 `unplayable` 态，断言不建 media 草稿、不调 `/api/parse`，「仍然解析」后才建草稿。
- **截图禁动画**：截图前注入
  `*{animation:none!important;transition:none!important}`，避免倒计时 / 过渡造成不确定。

## 截图

每次完整跑输出到 `e2e/shots/`：`H-home.png`、`C0-slots.png`、`C1-typing.png`、
`C1-checking.png`、`E-review.png`、`G-settings.png`、
`I-prime-mask-dictation.png`、`F-sentences.png`、`F-prime-import-idle.png`、
`F-prime-import-parsing.png`、`F-prime-import-done.png`、`F-prime-import-cli-off.png`。
