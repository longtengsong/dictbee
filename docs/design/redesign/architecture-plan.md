# DictBee「界面与交互重设计（方向 B）+ 对应后端」实施前架构裁决

> 角色：Architect（只读）。本文件是唯一交付物，仓库零写入。
> 基线：`master` @ `ca67e6c`（2026-12-25）；源码与 HEAD 一致（工作区仅有 `AGENTS.md` 与 `.agents/roles/` 的未提交改动，不影响本计划）。
> 输入：`/tmp/dictbee-recon/report.md`（454 行侦察）、`docs/design/interaction-spec.md`（v1，174 条）、`design/redesign/direction-b/*`、`docs/design/mvp.md`、`docs/PRD-dictation.md`、`dictbee-ledger-memory/{LESSONS,DECISIONS}.md`。
> 方法：先读侦察报告，再用 codebase-memory MCP + `nl -ba` 逐文件核对行号；所有 `path:line` 均已在工作区复核。

## 0. 裁决基线与全局前提

| 前提 | 结论 | 证据 |
|---|---|---|
| 产品未上线、无兼容要求 | IDB 直接升 v2 重建；路由/字段可直接删；**最终产物不留任何兼容层**（批间的双写过渡态在批 1b 末由 WS-1G 删除） | `dictbee-ledger-memory/DECISIONS.md:30`（2026-12-25 决策） |
| 不推倒重来 | 纯函数资产（normalize/judge/mask-rect/player helper/sentences）、播放器、IDB 薄封装、CLI 管线全部保留；重写集中在「交互壳 + 数据口径 + 视觉」 | `report.md` §8 |
| 交互规范是硬约束 | 与 PRD/DESIGN.md 冲突时以规范为准，冲突项回写（本计划把它落到批 3 文档写集） | `docs/design/interaction-spec.md:22`–`:24`、附录 B `:300`–`:311` |
| 三档成绩口径 | **已按采纳规划**：一次过 / 重写后过 / 未通过（规范标「待确认」，用户未反对，按采纳处理） | `docs/design/interaction-spec.md:220` |
| PC 三档 only | 1180×820 / 1440×900 / 1920×1080；设计稿里的手机底部 tabbar 不实现 | `docs/design/interaction-spec.md:235`；`design/redesign/direction-b/home.html:930`–`:935` |
| 零框架 / 零外部运行时 | 保持 Vite + TS 手写 DOM；图标/字体本地或系统栈 | `docs/design/mvp.md:30`–`:44`；`docs/design/interaction-spec.md:278` |

---

## A. 逐模块裁决表

### A.1 裁决统计（按文件计）

| 裁决 | 数量 | 说明 |
|---|---:|---|
| 保留 | 12 | 纯函数/薄封装/CLI 管线等无需改动的资产 |
| 优化 | 17 | 接口或局部行为调整，主体保留 |
| 重写 | 34 | 同一文件内重做（视觉/数据口径/交互全换） |
| 新增 | 10 | 见 A.11（`components/` 6 个 + `core/session.ts` + 2 个组件 CSS + 守卫测试） |
| 删除 | 17 | 旧交互/死代码/被取代的模块与设计稿（`design/dictation/*` 按 1 条计，实为 14 文件） |
| **合计** | **90** | 覆盖 `web/src` 全部非测试文件 + `web/index.html` + `web/public/*` + `e2e/*` + `cli/dictbee_cli/*` + `cli/tests/*` + `docs/design/mvp.md` + `docs/PRD-dictation.md` + `design/dictation/*` |

> 统计口径见 A.2–A.11 各表；同一文件只计一次。测试文件的处置单列在 G.1，不计入上表（除 `e2e/*` 与 `cli/tests/*` 这类「测试即契约」的文件）。

### A.2 壳与路由

| 路径 | 现状 | 裁决 | 理由 | 证据 | 关联测试 |
|---|---|---|---|---|---|
| `web/index.html` | 单 `header.app-bar` + `#bar-lead/#bar-slot` + 设置齿轮 + `#view`；无 manifest、无 theme-color meta | **优化** | 壳结构正确（NAV-001）；删 manifest 链接与两条 theme-color meta；深浅色由 tokens 随系统切换，补 `lang`/`data-theme` 无需 | `web/index.html:3`–`:8`, `:10`–`:30` | E2E A1 改 |
| `web/src/main.ts` | 注册 7 条路由（含 `#/verdict`、`/dictation/:setId/:segId`）+ 2 条 DEV 路由；捕获 A2HS | **优化** | 删 verdict 路由与 dev 路由注册、删 `captureInstallPrompt`；保留 `startRouter`/`initSettingsPanel` 接线 | `web/src/main.ts:17`, `:26`, `:32`–`:38` | E2E A3/A4 改 |
| `web/src/router.ts` | hash 匹配、`document.title`、未知路由 `location.replace('#/home')` | **保留** | 46 行、零依赖、行为正确；旧 `#/verdict` 深链靠未知路由兜底回 home，不需要兼容分支 | `web/src/router.ts:30`–`:46`（`:42` 兜底） | 无直接单测；E2E A4 |
| `web/src/screens/app-bar.ts` | 双槽位读写 + `data-act` 委托；`leadHtml` 由各屏返回固定 `#/home` 链接 | **优化** | 槽位机制保留；新增 `backHtml()`（`data-act="back"`）与壳层委托：有历史 `history.back()`，无历史回 `#/home`（NAV-004）；删除各屏硬编码 home 链接 | `web/src/screens/app-bar.ts:30`–`:46`, `:82`–`:108`；违规点 `web/src/screens/dictation-view.ts:42`、`review-view.ts:42`–`:44` | `app-bar.test.ts` 增 2 例（back 目标） |

### A.3 screens（非测试）

| 路径 | 现状 | 裁决 | 理由 | 证据 | 关联测试 |
|---|---|---|---|---|---|
| `screens/settings-panel.ts` | 设置弹层控制器：读写 settings、焦点陷阱、Esc、广播 `SETTINGS_EVENT`；面板字段含听写模式/自动重播 | **优化** | 控制器骨架（焦点陷阱/Esc/广播）保留；改「改动即存 + 下一句生效」语义；数据区只留存储状态与持久化申请（清除全部留在复盘危险区，REV-006）；焦点陷阱抽到 `components/dialog.ts` | `web/src/screens/settings-panel.ts:110`–`:138`, `:140`–`:180` | `settings-view.test.ts` 重写；新增 panel 行为 2 例 |
| `screens/settings-view.ts` | 模板：听写（自动交卷/听写模式/循环/间停/自动重播）+ 归一化 8 条 + 恢复默认 | **重写** | 字段换为「播放（循环档位 1/2/3/5/∞、间停 300/600/1000/1500、默认速度 0.75/1/1.25）+ 判定（填满自动判分、大小写/标点/撇号/连字符、严格模式）+ 数据」；删模式/自动重播/maskOn；归一化收敛为 4 条 | `web/src/screens/settings-view.ts:78`–`:129`；设计 `design/redesign/direction-b/settings.html:156`–`:213` | `settings-view.test.ts` 重写 |
| `screens/a2hs.ts` | PWA 安装事件捕获、入口形态判定、iOS 手动引导 | **删除** | PC-only（RWD-001）；无 service worker（全仓无注册）；安装入口不在新设计内；NAV-010 要求未开放入口置灰而非假入口 | `web/src/screens/a2hs.ts:19`–`:66`；`web/src/main.ts:17`；`report.md` §9 | `a2hs.test.ts` 删除 |
| `screens/home.ts` | 卡片列表/轮询/删除/导出；删除用原生 `confirm`；失败卡「重试解析」只是跳 `#/import` | **重写** | 六态卡（等待/解析中/失败/待核对/进行中/已完成）、续读带、遮挡区入口、删除 5 秒撤销、**失败卡用 IDB 里的 blob 直接重传**（HOME-004 不重选文件）、原生 confirm 全删 | `web/src/screens/home.ts:64`–`:82`（四态）、`:393`–`:412`（confirm + 重试只跳 import） | `home.test.ts` 重写 |
| `screens/home-view.ts` | 纯模板：四态卡 + 侧栏 + A2HS + 导出/删除 | **重写** | 方向 B 书架卡（书脊状态色、书页预览、一次过印章、卡工具行）、续读带、侧栏目录（错词本/统计/备份置灰「即将开放」）、空态 | `web/src/screens/home-view.ts:14`–`:32`, `:119`–`:202`, `:246`–`:318`；`design/redesign/direction-b/home.html:785`–`:835` | `home-view.test.ts` 重写 |
| `screens/import.ts` | 选文件→ready→**需再点「开始解析」**；取消/失败/手动 JSON；含遮挡区编辑步骤；轮询 1s | **重写** | 选视频即自动解析（IMP-001）；草稿态≠解析中（IMP-003）；取消立即回 ready（IMP-002）；重试复用文件（IMP-004）；删遮挡区步骤（MSK-003）；三步进度映射 | `web/src/screens/import.ts:33`（Step）、`:198`–`:258`（beginParse 需点击）、`:306`–`:320`（cancel）、`:387`–`:432`（mask 编辑器） | `import.test.ts` 重写 |
| `screens/import.view.ts` | 纯模板：steps、player、ready/parsing/done、mask row | **重写** | 方向 B「藏书入库」：四步导航、视频区 + 下方控制条、idle/ready/parsing/done/error/cli-off 六态互斥、手动 JSON 常驻兜底、唯一命令写法 `cd cli && ./serve.sh` | `web/src/screens/import.view.ts:98`–`:118`（mask row）；`design/redesign/direction-b/import.html:211`–`:240` | `import.test.ts` 重写 |
| `screens/import.mock.ts` | DEV-only 走查 mock | **删除** | 无产品路由引用价值；新导入状态机用 E2E 的 CDP Fetch 拦截做确定性桩，不再需要源码内 mock | `web/src/screens/import.mock.ts:16`–`:32`（唯一引用 `import.ts:515`） | 无 |
| `screens/sentences-edit.ts` | 列表/行编辑/拆并/时间轴/浮窗/导出/确认；**显式「保存/取消」面板**；无「已核 n/N」、无上一句/下一句 | **重写** | 自动保存 + 5 秒撤销（IMP-008）；顺序核对（上一句/下一句/Enter 下一句/已核 n/N，IMP-007）；删浮窗（新设计是停靠视频区）；拆/并/边界/试听逻辑保留 | `web/src/screens/sentences-edit.ts:518`–`:582`（savePanel/cancelPanel）、`:728`–`:752`（无 Enter 导航）；`design/redesign/direction-b/sentences-edit.html:252`（停靠 video-zone） | `sentences-edit.*.test.ts` 重写 |
| `screens/sentences-edit.view.ts` | 纯模板：课程条、时间轴、行/面板、视频浮窗 | **重写** | 方向 B 目录行（✓/序号/m:ss.s/文本/试听·编辑·拆·并）、编辑面板（自动保存注记 + 撤销本次改动）、拆分面板（±100ms）、列表头常驻循环/衔接开关 | `web/src/screens/sentences-edit.view.ts:155`–`:283`；`design/redesign/direction-b/sentences-edit.html:283`–`:333` | `sentences-edit.view.test.ts` 重写 |
| `screens/sentences-edit.state.ts` | 纯状态/试听区间/撤销提示 | **优化** | 保留 `loopPlanOf/auditionRangeOf/collapsedPanel`；新增「已核 = 当前句序号」纯函数、自动保存撤销快照 | `web/src/screens/sentences-edit.state.ts:11`–`:110` | `sentences-edit.state.test.ts` 重写 |
| `screens/sentences-edit.audition.ts` | 试听播放封装 | **保留** | 78 行、零改动的稳定封装 | `web/src/screens/sentences-edit.audition.ts:12` | 无直接单测（经 state 测试间接） |
| `screens/sentences-edit.fwin.ts` | 视频浮窗矩形约束/预设/默认位置 | **删除** | 新设计是停靠 30vh 视频区，无浮窗；`fwin` 相关 DOM/CSS/测试一并删 | `web/src/screens/sentences-edit.fwin.ts:20`–`:95`；`design/redesign/direction-b/sentences-edit.html:252` | `sentences-edit.fwin.test.ts` 删除 |
| `screens/sentences-edit.io.ts` | 导出下载 + 确认句单后路由 | **保留** | 31 行纯 IO，接口不变 | `web/src/screens/sentences-edit.io.ts:6`–`:21` | `home.test.ts` mock 覆盖 |
| `screens/dictation.ts` | 1144 行：双模式挂载、交卷/下一句、cloze 提示链、折叠、拇指区、设置监听 | **重写** | 单一整句判分；内联横幅 + 5 秒撤销；键盘驱动；视频区常驻；设置「下一句生效」；进度口径换 outcome | `web/src/screens/dictation.ts:551`–`:570`（mountInput 双模式）、`:801`–`:828`（doSubmit）、`:859`–`:907`（doNext）、`:969`–`:975`（fold）、`:993`–`:1012`（h2/h3/peek/submit） | `dictation.test.ts` 重写（61→约 35） |
| `screens/dictation-view.ts` | 纯模板：顶栏、视频控制、旧拇指区、free-text 槽区、确认条 | **重写** | 页眉状态行（DIC-016）、透明视频区（组件挂载点）、作答卡（槽区宿主 + 内联横幅 + 键位提示条）、遮挡弹窗宿主 | `web/src/screens/dictation-view.ts:45`–`:54`, `:57`–`:144` | `dictation-view.test.ts` 重写 |
| `screens/slots.ts` | 旧 cloze 逐词会话模型 + `ClozeInput`，含 H2/H3 | **删除** | 单一整句判分后无调用方；H2/H3 随提示阶梯删除 | `web/src/screens/slots.ts:24`–`:38`, `:149`–`:172`, `:232`–`:414` | `slots.test.ts` 删除 |
| `screens/free-text-input.ts` | 独立 `FreeTextInput` 组件（dev 屏用） | **删除** | 生产听写已不用它；新组件收敛到 `components/slot-input.ts` | `web/src/screens/free-text-input.ts:64`（唯一 fan-in `dev-free-text.ts`） | `free-text-input.test.ts` 删除 |
| `screens/free-text-view.ts` | DP diff 行/图例/foot 模板 | **删除** | DP 对齐在槽位模型下无调用方（见 D.5）；图例改由作答卡内联 | `web/src/screens/free-text-view.ts:24`–`:42`, `:49`–`:74` | `free-text-view.test.ts` 删除 |
| `screens/verdict.ts` | 独立判定页编排（`#/verdict/:setId/:attemptId`） | **删除** | 判定内联（DIC-009/NAV-006）；路由与屏一并删，旧深链靠 router 未知路由兜底 | `web/src/screens/verdict.ts:325`；`web/src/main.ts:26` | `verdict.view.test.ts` 删除；E2E D 组删 |
| `screens/verdict.view.ts` | 判定页纯模板（徽章/提示用量/槽位回顾/动作区） | **删除** | 同上；可复用的「计数/槽位回显」已由 `dictation-view` 的新内联横幅覆盖 | `web/src/screens/verdict.view.ts:56`–`:374` | 同上 |
| `screens/review.ts` | 复盘编排：聚合、导出、**全部 t3 一次性重练**、原生 `confirm` 清除 | **重写** | 三档分布、错词整行跳转、**逐句勾选重练**（REV-004）、继续听写剩 n、危险区控件变色二次确认（CFM-004/REV-006） | `web/src/screens/review.ts:140`–`:155`（全量 retry）、`:158`–`:172`（原生 confirm） | `review-view.test.ts` 重写 + 新增控制器测试 |
| `screens/review-view.ts` | 复盘纯模板：分布、提示用量、错词/错句、存储卡 | **重写** | 方向 B 批注页：三档堆叠条 + 口径说明、错词行整行可点、错句勾选列表、数据卡、危险区 | `web/src/screens/review-view.ts:82`–`:187`；`design/redesign/direction-b/review.html:150`–`:205` | `review-view.test.ts` 重写 |
| `screens/review-model.ts` | 三档（一次过/提示后过/放弃）+ 错词本 + 最难题 + 导出 | **重写** | 三档改 outcome；删 `HintUsage`；`retryIds` = 非一次过；错词本从 attempts 聚合 | `web/src/screens/review-model.ts:87`–`:94`, `:182`–`:187`, `:207` | `review-view.test.ts` 重写 |
| `screens/dev-player.ts` | DEV `#/dev/player` 播放器验收屏 | **删除**（批 3） | 批 1–2 可作手工验收工具；VID 验收自动化（E2E + 截图）后删除，产物 DCE 不进包 | `web/src/screens/dev-player.ts:124`；`web/src/main.ts:32`–`:34` | 无 |
| `screens/dev-free-text.ts` | DEV `#/dev/free-text` 整句输入验收屏 | **删除**（批 1） | 其验证对象 `FreeTextInput` 已被生产组件取代 | `web/src/screens/dev-free-text.ts:13`；`web/src/main.ts:36`–`:37` | 无 |

### A.4 core / media / storage / cli(client)

| 路径 | 现状 | 裁决 | 理由 | 证据 | 关联测试 |
|---|---|---|---|---|---|
| `core/types.ts` | 判定/槽位/遮挡类型；含 `AlignOp/SlotEntry/AttemptOptions/AttemptOutcome` 与 `WordAttempt.hintUsed/missCount` | **重写** | 收敛为：`NormRules{n2,n6,n7,n8}`、`Slot{index,answer,width}`、`SlotFinal`、`WordAttempt{slotIndex,input,final}`、`SentenceJudge`、`Outcome`、`MaskRect`；删 DP/提示/逐槽重试相关类型 | `web/src/core/types.ts:14`–`:31`, `:34`–`:38`, `:56`–`:64`, `:75`–`:96` | 类型层测试随之重写 |
| `core/normalize.ts` | N1–N10；N3/N4/N5 词表、N9 数字映射、`tokenKey` | **优化** | 删 N3/N4/N5（无 UI、默认关、与槽数耦合）与 N9/tokenKey；保留 N1/N2/N6/N7/N8/N10；`normalize` + `tokenize` 签名不变 | `web/src/core/normalize.ts:12`–`:22`, `:38`–`:128`, `:157`–`:159`, `:195`–`:198` | `normalize.test.ts` 重写（42→约 30） |
| `core/judge.ts` | `buildSlots/judgeSlot/judgeAttempt/judgeFreeText/computeFirstTryPass/countUnresolved` | **重写** | 只留 `buildSlots` + 新 `judgeSentence(slots, texts, rules)`（1:1 槽判 + 计数 + extraCount）；删 DP/逐槽重试/一次过缓存函数 | `web/src/core/judge.ts:26`–`:34`, `:60`–`:91`, `:108`–`:124` | `judge.test.ts` 重写 |
| `core/free-text.ts` | DP 结果 → WordAttempt 映射 + 一次整句检查 | **删除** | 槽位模型下判定是 1:1；`judgeSentence` 取代；DP 无调用方 | `web/src/core/free-text.ts:29`–`:52`, `:76`–`:101` | `free-text.test.ts` 删除 |
| `core/align.ts` | 词级 DP 对齐 | **删除** | 同上；保留会成为死代码 | `web/src/core/align.ts:13` | `align.test.ts` 删除 |
| `core/sentences.ts` | 句单 JSON v1 契约 + 校验（gapMs 必填、padStartMs 可选透传） | **优化** | 契约升 v2：删 `options.gapMs`、删 `generator.modelDir`；`options` 改为 `{pauseSplitMs,maxWords,maxSec,minWords,padStartMs,dropLowConf}` 全必填校验；`version` 只认 2 | `web/src/core/sentences.ts:28`–`:38`, `:64`–`:73`, `:116`–`:177` | `repo.test.ts` 契约用例重写 |
| `core/mask-rect.ts` | 归一化/contain 映射纯函数 | **保留** | 133 行、零耦合、19 例覆盖；遮挡区需求不变 | `web/src/core/mask-rect.ts:14`–`:130` | `mask-rect.test.ts` 保留 |
| `core/session.ts` | — | **新增** | 槽位输入会话纯状态机（交词/回退/跳转/判分/撤销/重写），零 DOM，可单测；吸收 `dictation.ts` 的 `FreeSlotsState` 全部纯逻辑 | 来源 `web/src/screens/dictation.ts:124`–`:246` | 新增 `session.test.ts`（约 20 例） |
| `media/player.ts` | `SegmentPlayer`：媒体复用、A/B 区间、循环、气口、速率 + 5 个纯 helper | **保留** | 433 行稳定资产；新控件只换 UI 不换播放语义；L3 修复已在 `onPause` | `web/src/media/player.ts:19`–`:75`, `:411`–`:420` | `player.test.ts` 保留（21） |
| `media/mask-editor.ts` | 遮挡区弹窗 DOM 组件（手柄/拖拽/保存清除） | **优化** | 保留拖拽/映射/清除逻辑；焦点陷阱与 Esc 复用 `components/dialog.ts`；原生 controls 关闭/恢复收口到组件内（L4） | `web/src/media/mask-editor.ts:49`–`:57` | 新增最小单测（映射/清除回调） |
| `cli/client.ts` | ping/探测/上传/轮询/取消/列表；1s 轮询、800ms 探针、5s 重试；显式补 `pauseSplitMs=900` | **优化** | `startParse(base, blob, fileName, params?)` 支持 Blob 重传；探针节奏统一 5s；删显式 `pauseSplitMs`（服务端默认是唯一事实源）；新增 `phaseToStep()` 三步映射；无解析卡不轮询 | `web/src/cli/client.ts:16`–`:23`, `:129`–`:155`, `:188`–`:197` | `client.test.ts` 优化（11→约 12） |
| `storage/db.ts` | DB v1、五 store、行类型含 status/mode/hint 字段、`createdAt`/`status`/`at` 索引 | **重写** | DB v2：删旧 store 重建；行类型按 C.2；只保留实际使用的索引（`sets.mediaId`/`segments.setId`/`attempts.segmentId`） | `web/src/storage/db.ts:9`–`:10`, `:24`–`:93`, `:108`–`:119` | `db.test.ts` 重写 |
| `storage/repo.ts` | 草稿/导入/读/`saveAttempt`（mode/hint 记账）/`updateSegment`(status)/`nextSegment`(四终态)/级联删 | **重写** | `saveAttempt` 入参改 outcome；`nextSegment` = 首个 `outcome===null`；删 `status` patch；新增 `resetSegments(ids)`（重练清历史） | `web/src/storage/repo.ts:159`–`:229`, `:231`–`:251`, `:253`–`:259` | `repo.test.ts` 重写（56→约 50） |
| `storage/editing.ts` | 文本/边界/重练/拆并/重导/导出 | **优化** | `resetSegment`→`resetSegments(ids)`（删 attempts + outcome=null）；文本 token 变化时重置该句 outcome 并删 attempts；拆/并两半都重置；导出按 v2 | `web/src/storage/editing.ts:32`–`:41`, `:78`–`:86`, `:96`–`:189`, `:313`–`:346` | `repo.test.ts` 相应重写 |
| `storage/common.ts` | 共享校验、行生成、建课、级联删、组标记重算 | **优化** | `segmentFromJson` 写 `outcome:null`；删 `hintsUsed/status/attemptsCount` 初始化；其余保留 | `web/src/storage/common.ts:92`–`:115` | `repo.test.ts` |
| `storage/settings.ts` | KV：normRules/loopTimes/loopGapMs/autoSubmit/defaultMode/autoReplay/maskOn | **重写** | 键集换为 `normRules/loopTimes/loopGapMs/rate/autoJudge`；删 defaultMode/autoReplay/maskOn；`autoSubmit`→`autoJudge` | `web/src/storage/settings.ts:10`–`:31` | `repo.test.ts` settings 用例重写 |

### A.5 styles

| 路径 | 现状 | 裁决 | 理由 | 证据 | 关联测试 |
|---|---|---|---|---|---|
| `styles/tokens.css` | 冷灰白 + 蓝色强调；`prefers-color-scheme` 深色 | **重写** | 方向 B 纸/墨/琥珀 token（浅 + 深双通道成对定义）；字号阶收敛到一屏 4 档 | `web/src/styles/tokens.css:1`–`:157`；`design/redesign/direction-b/tokens.css:1`–`:80` | 无（视觉走查） |
| `styles/app.css` | 壳、按钮、卡、app-bar、chip；含旧 `.thumb-zone` 之外的通用件 | **重写** | 壳 + 按钮（主 40 实底/次 40 描边/工具 32）+ chip（26px、图标后缀）+ 弹层/确认/撤销条通用件；删旧判定色块语言 | `web/src/styles/app.css:6`–`:22`；`design/redesign/direction-b/app.css` | 无 |
| `styles/mask-editor.css` | 遮挡弹窗样式 | **优化** | 改纸页弹窗 + 琥珀虚线 + 四角手柄；保留定位/手柄命中区规则 | `web/src/styles/mask-editor.css:1`–`:68` | 无 |
| `styles/screens/home.css` | 素材库样式（含 `.go` 行防裁字） | **重写** | 书架网格（1180/1440 三列、1920 四列）、续读带、书脊卡、侧栏 | `web/src/styles/screens/home.css:1`–`:206` | `home-go-row.test.ts` 重写 |
| `styles/screens/import.css` | 导入页样式 | **重写** | 藏书入库：四步导航、视频区、状态卡 | `web/src/styles/screens/import.css:1`–`:161` | 无 |
| `styles/screens/sentences-edit.css` | 句单核对样式（含浮窗） | **重写** | 目录行/编辑面板/拆分面板/时间轴；删浮窗样式 | `web/src/styles/screens/sentences-edit.css:1`–`:244` | 无 |
| `styles/screens/dictation.css` | 听写布局/槽宽/拇指区/折叠态 | **重写** | 页眉状态行、透明视频区、作答卡、槽宽公式（**系数不动**）、检查态墨迹、键位提示条 | `web/src/styles/screens/dictation.css:1`–`:265` | `dictation-slots.test.ts` 重写；`dictation-thumb.test.ts` 删除 |
| `styles/screens/verdict.css` | 独立判定页样式 | **删除** | 屏已删 | `web/src/styles/screens/verdict.css:1`–`:148` | 无 |
| `styles/screens/review.css` | 复盘样式 | **重写** | 批注页双栏（1180 单栏）、三档堆叠条、错词行、勾选列表、危险区 | `web/src/styles/screens/review.css:1`–`:87` | 无 |
| `styles/screens/settings.css` | 设置弹层样式 | **重写** | 书口浮层（1180 满宽/1440 760px 居中）、分组、工具钮规格 | `web/src/styles/screens/settings.css:1`–`:172` | 无 |
| `styles/screens/dev-player.css` | DEV 屏样式 | **删除**（批 3） | 随 dev 屏删除 | `web/src/styles/screens/dev-player.css:1`–`:69` | 无 |
| `styles/screens/.gitkeep` | 目录占位 | **保留** | 无影响 | — | — |

### A.6 `web/public/*`

| 路径 | 现状 | 裁决 | 理由 | 证据 |
|---|---|---|---|---|
| `web/public/bee.svg` | 品牌图标 | **保留** | 品牌资产 | `web/public/bee.svg` |
| `web/public/icons.svg` | 图标雪碧图 | **优化** | 补方向 B 所需图标（`i-bee/i-mask/i-undo/i-check/i-cross/i-arrow-l/i-arrow-r/i-split/i-merge/i-pencil`），删不再使用的旧图标 | `web/public/icons.svg`；`design/redesign/direction-b/index.html` 图标表 |
| `web/public/manifest.webmanifest` | PWA manifest（含 standalone/图标） | **删除** | 无 service worker、PC-only、无安装入口；保留会误导为可安装 PWA | `web/public/manifest.webmanifest:1`–`:20`；`report.md` §9 |

### A.7 `e2e/*`

| 路径 | 现状 | 裁决 | 理由 | 证据 |
|---|---|---|---|---|
| `e2e/acceptance.mjs` | 11 组约 81 用例；大量断言旧 cloze/H2-H3/拇指区/`#/verdict` | **重写** | 按 G.2 的 11 组映射重写；新增导入组（CDP Fetch 拦截桩）与遮挡区组；种子脚本改 v2 schema | `e2e/acceptance.mjs:96`–`:201`（C0/C1）、`:287`–`:365`（C 组）、`:370`–`:381`（D 组） |
| `e2e/cdp.mjs` | 旧冒烟脚本（9222 端口、/tmp 截图、T1 起步） | **删除** | 与 acceptance.mjs 重复；README 的「冒烟」入口改指 acceptance 的 `--smoke` 子集 | `e2e/cdp.mjs:1`–`:30` |
| `e2e/README.md` | 11 组 79 用例说明、cloze 强制模式说明 | **重写** | 新分组/新计数/新运行方式（Fetch 拦截）；删 cloze 说明 | `e2e/README.md:12`–`:35` |
| `e2e/shots/*` | 8 张旧截图 | **重写**（重新生成） | 全部重截；文件名按新组命名 | `e2e/shots/` |

### A.8 `cli/dictbee_cli/*` 与 `cli/tests/*`

| 路径 | 现状 | 裁决 | 理由 | 证据 | 关联测试 |
|---|---|---|---|---|---|
| `cli/dictbee_cli/__init__.py` | 版本号 | **保留** | 无改动 | `cli/dictbee_cli/__init__.py` | — |
| `cli/dictbee_cli/__main__.py` | 入口 | **保留** | 无改动 | `cli/dictbee_cli/__main__.py:6`–`:14` | — |
| `cli/dictbee_cli/server.py` | 9 条路由分支；job 内存态、单 worker、协作取消；参数含死掉的 `gapMs` | **优化** | 路由全保留；`_job_args` 删 `gapMs`；`padStartMs` 已校验；phase 枚举补齐文档；其余不动 | `cli/dictbee_cli/server.py:40`, `:56`, `:128`–`:151`, `:290`–`:337` | `test_server.py` 优化 |
| `cli/dictbee_cli/contract.py` | v1 载荷构建 + 硬约束自查；options 只有 4 个必填 | **优化** | 升 v2：options 全字段必填（含 `dropLowConf` bool）；删 `generator.modelDir`；`CONTRACT_VERSION=2` | `cli/dictbee_cli/contract.py:15`–`:19`, `:22`–`:60`, `:63`–`:75` | `test_prep.py`/`test_golden_fixture.py` 重写 |
| `cli/dictbee_cli/dictbee_prep.py` | one-shot 参数（含死掉的 `--gap-ms`）+ 转写 + 载荷构建 | **优化** | 删 `--gap-ms`；`build_payload_with_pause` 不再后置注入（v2 契约原生含全部 options）；文案 v1→v2 | `cli/dictbee_cli/dictbee_prep.py:77`–`:79`, `:235`–`:265` | `test_prep.py` 重写 |
| `cli/dictbee_cli/split.py` | 两段式断句；`build_sentences(gap_ms=...)` 死参数 | **优化** | 删 `gap_ms` 形参与校验；其余算法不动 | `cli/dictbee_cli/split.py:261`–`:291` | `test_split.py` 重写（删 gap 用例） |
| `cli/tests/test_golden_fixture.py` | 2 例：夹具可加载、30 句基线 | **重写** | 夹具换 v2；基线句数不变 | `cli/tests/test_golden_fixture.py` | — |
| `cli/tests/test_model_source.py` | 5 例：模型来源/回退 | **保留** | 与契约无关 | `cli/tests/test_model_source.py` | — |
| `cli/tests/test_prep.py` | 11 例：参数下界/pad/prompt/hotwords/载荷注入 | **重写** | 删 gap 用例；v2 options 断言 | `cli/tests/test_prep.py:26`–`:37`, `:86`–`:101` | — |
| `cli/tests/test_server.py` | 22 例：multipart/job/取消/列表/ prune/400/404/双栈 | **优化** | 删 gap 表单字段用例；其余保留 | `cli/tests/test_server.py:30`–`:55`, `:111`–`:145`, `:190`–`:212` | — |
| `cli/tests/test_split.py` | 51 例：标点/停顿/上下限/合并/pad/组标记/低置信 | **重写** | 删 gap_ms 相关约 4 例；其余保留 | `cli/tests/test_split.py:62`, `:141`–`:154`, `:366`–`:397` | — |
| `cli/tests/fixtures/golden-1mp4.sentences.json` | v1 夹具（gapMs + pauseSplitMs） | **重写** | 升 v2 options；句数据不变 | `cli/tests/fixtures/golden-1mp4.sentences.json:1`–`:27` | — |

### A.9 `docs/*` 与 `design/*`

| 路径 | 现状 | 裁决 | 理由 | 证据 |
|---|---|---|---|---|
| `docs/design/mvp.md` | 455 行架构契约；与代码有 10 处差异（serve 入口/路径/host/取消/断句/options/参数/phase/清理/文案） | **重写** | 按 E.5 章节清单改写，使契约与代码一致；§5.2 DP 对齐整节删除；§6 单元拆分改为本计划批次 | `docs/design/mvp.md:66`–`:118`, `:119`–`:193`, `:250`–`:267`, `:314`–`:323`；差异表 `report.md` §5.6 |
| `docs/PRD-dictation.md` | 626 行产品需求；含提示阶梯/放弃/双模式/默认遮挡/iPad/独立判定页 | **重写** | 按规范附录 B 回写 8 条冲突（B01–B08）；流程图/路由表/U9 改内联判定；设备形态改 PC 三档 | `docs/design/interaction-spec.md:300`–`:311`（附录 B）；`docs/PRD-dictation.md` |
| `design/dictation/*`（14 文件） | 旧原型（CURRENT CSS 类名来源） | **批 3 已删除** | 已被方向 B 取代；删除后不再保留旧类名诱导；方向 A 已作为对比稿保留 | Git 状态：`design/dictation/DESIGN.md`、`app.css`、`dictation.html` 等 14 个删除；`report.md` §0 |
| `design/redesign/direction-b/*` | 选定方向 B 设计稿 + 截图 | **保留** | 视觉事实源 | `design/redesign/direction-b/index.html:596`–`:621` |
| `design/redesign/direction-a/*` | 落选方向 A 对比稿 | **保留** | 用户决策明确保留作对比 | `dictbee-ledger-memory/DECISIONS.md:29` |

### A.10 侦察报告 14 项废弃候选逐项结论

| # | 候选 | 结论 | 处置与证据 |
|---|---|---|---|
| 1 | H2/H3/H4、peek、`hintsUsed`、`hintLevel` | **删除** | `slots.ts`/`ClozeInput` 整体删；`db.ts` 字段删；`review-model` 提示用量删；`dictation.ts:993`–`:997` 分支删 |
| 2 | 放弃 / `given-up` | **删除** | `db.ts:25` 枚举删；`repo.ts:176`–`:187` `statusAfterAttempt` 删；`verdict.view` 放弃徽章删；E2E D4 删 |
| 3 | cloze 逐词即时判 vs free-text 整句判并存 | **删除 cloze 分支，保留并收敛整句** | `dictation.ts:551`–`:570` 双模式挂载删；`slots.ts` 删；`settings.defaultMode` 删；新 `core/session.ts` 只保留整句槽位语义 |
| 4 | 独立 `#/verdict` 页 | **删除** | `main.ts:26` 路由删；`verdict.ts`/`verdict.view.ts`/`verdict.css` 删；旧深链靠 `router.ts:42` 未知路由兜底回 home（NAV-006 允许「直接重定向」） |
| 5 | 设置项「听写模式」 | **删除** | `settings-view.ts:99`–`:104` 删；`settings.ts:16`–`:28` `defaultMode` 删；E2E G3 改 |
| 6 | `autoSubmit` 旧语义与提示相关设置 | **改名保留 + 删提示项** | `autoSubmit`→`autoJudge`（DIC-006「槽位填满自动判分」，默认开）；`autoReplay` 删（判定页没了）；`maskOn` 删（全仓无读取方） |
| 7 | 视频折叠 | **删除** | `dictation-view.ts:48`, `:68` 折叠按钮删；`dictation.ts:969`–`:975` 分支删；CSS `.folded` 删；`dictation-thumb.test.ts` 删 |
| 8 | 底栏拇指区/交卷钮/键帽 | **删除** | `dictation-view.ts:135`–`:143` 整块删；`dictation.ts:993`–`:1012` 删；CSS `.thumb-zone/.no-thumb` 删；E2E C 组删 |
| 9 | `submit-force` 确认条 | **删除** | `dictation-view.ts:128`–`:133` 删；`dictation.ts:1012` 删；E2E C15 删（E2 经验随之作废） |
| 10 | 「诚实判定」chip | **删除** | `dictation-view.ts:124` 删；检查态改内联横幅 + 墨迹 |
| 11 | 导入页遮挡区步骤 | **删除** | `import.ts:62`–`:75`（maskRect/maskEditing）与 `:387`–`:432` 编辑器入口删；`import.view.ts:98`–`:118` mask row 删；`import.test.ts` 相关 4 例删 |
| 12 | dev 调试页 `dev-player` / `dev-free-text` | **dev-free-text 批 1 删；dev-player 批 3 删** | 前者验证对象已消失；后者在 VID 验收自动化前保留作手工工具，批 3 随路由清理删除 |
| 13 | A2HS / PWA 安装提示 | **删除** | `a2hs.ts` + `a2hs.test.ts` + `manifest.webmanifest` 删；`main.ts:17` 捕获删；home 侧栏安装入口删（PC-only，RWD-001） |
| 14 | 复盘三档文案与数据口径 | **按采纳重写** | 旧「一次过/提示后过/放弃」→「一次过/重写后过/未通过」；`review-model.ts:87`–`:94` `tierOf` 改读 `segment.outcome`；导出字段 `firstTry/hintedPass/givenUp`→`firstPass/rewrittenPass/failed` |

### A.11 新增文件清单（10 个）

| 路径 | 用途 | 接口/内容来源 |
|---|---|---|
| `web/src/core/session.ts` | 槽位输入会话纯状态机 | 吸收 `screens/dictation.ts:124`–`:246` 的 `FreeSlotsState` 全部纯逻辑 |
| `web/src/components/video-zone.ts` | 视频区 + 画面下方居中控制条 | 抽取自 `screens/dictation-view.ts:63`–`:88`、`screens/dictation.ts:572`–`:609` |
| `web/src/components/slot-input.ts` | 整句判分唯一输入组件 | 抽取自 `screens/dictation.ts:290`–`:540` + `screens/dictation-view.ts:169`–`:199` |
| `web/src/components/mask-dialog.ts` | 遮挡区弹窗（两入口共用） | 抽取自 `screens/dictation.ts:616`–`:657`、`screens/import.ts:387`–`:432` |
| `web/src/components/dialog.ts` | 弹层焦点陷阱/Esc/焦点还原 | 抽取自 `screens/settings-panel.ts:121`–`:138` |
| `web/src/components/confirm.ts` | 控件变色二次确认 | 新写（替代 `screens/home.ts:393`–`:412`、`screens/review.ts:158`–`:172` 的原生 confirm） |
| `web/src/components/undo-toast.ts` | 5 秒撤销条 | 新写（CFM-003/005/007 共用） |
| `web/src/styles/components/video-zone.css` | 视频区样式 | 抽取自 `styles/screens/dictation.css` |
| `web/src/styles/components/slot-input.css` | 槽位样式（含 L5 宽度公式） | 抽取自 `styles/screens/dictation.css` |
| `web/src/legacy-guard.test.ts` | 旧交互残留守卫（G.4） | 新写 |

---

## B. 目标架构

### B.1 路由表（判定已内联后）

| hash | 屏模块 | title | 说明 |
|---|---|---|---|
| `#/home` | `screens/home.ts` | 素材库 | 默认路由；空 hash 也落这里 |
| `#/import` | `screens/import.ts` | 新建课程 | — |
| `#/sentences/:setId` | `screens/sentences-edit.ts` | 句单核对 | — |
| `#/dictation/:setId` | `screens/dictation.ts` | 听写 | 从 `nextSegment` 落首个 `outcome===null` |
| `#/dictation/:setId/:segId` | `screens/dictation.ts` | 听写 | 复盘「错词整行/跳回原句」定位；segId 无效回退首个未完成句 |
| `#/review/:setId` | `screens/review.ts` | 复盘 | — |
| 其它/未知 | — | — | `router.ts:42` `location.replace('#/home')`；旧判定页深链不设专门分支，走未知路由兜底 |

- 路由不变量：NAV-005（`docs/design/interaction-spec.md:44`）；旧判定页深链只通过未知路由回 home（NAV-006，`:45`）。
- 不新增 `#/settings`：设置是齿轮触发的站内弹层（NAV-009，`:48`），不占路由。

### B.2 屏模块结构约定（controller / view / css 三件套）

```
screens/<name>.ts          # controller：状态对象 + 显式 render；事件用 AbortController 随挂载/卸载；
                           #   路由重入安全（不叠加监听、不写别人的屏）
screens/<name>-view.ts     # view：纯模板字符串函数，零 DOM、零 storage、零副作用；只 import core 类型与 esc
styles/screens/<name>.css  # 该屏样式，由 controller import
```

规则：
1. controller 可 import：`router`(type)、`core`、`storage`、`media`、`components`、`cli/client`、自己的 view/css。
2. view 只可 import：`core` 的类型与纯函数（`buildSlots` 等）、共享 `esc`；**禁止** import storage/DOM/其它屏。
3. **屏与屏禁止互相 import**（现行不变量，`docs/design/mvp.md:103`–`:117`）；跨屏复用一律下沉到 `components/` 或 `core/`。
4. 内联 `style=""` 只允许计算值（进度宽、槽 `--n`、遮罩 px）；禁止用内联样式补设计 token（现存的 `home-view.ts:108`/`:199`/`:231` 全部清除）。
5. 每屏一个主操作；按钮权重只有主（40 实底）/次（40 描边）/工具（32–36）三档（BTN-001/002/005）。
6. 破坏性操作走 `components/confirm.ts`（控件变色二次确认）或 `components/undo-toast.ts`（5 秒撤销）；**全站禁止原生 `confirm/alert/prompt`**（CFM-001，`docs/design/interaction-spec.md:118`）。

### B.3 共享组件（从哪些现有文件抽出来 → 目标路径）

| 组件 | 目标路径 | 抽取来源（现有证据） | 接口（实施契约） |
|---|---|---|---|
| 视频区 + 画面下方居中控制条 | `web/src/components/video-zone.ts` + `web/src/styles/components/video-zone.css` | `screens/dictation-view.ts:63`–`:88`（player-card/controls）、`screens/dictation.ts:572`–`:609`（loop/gap 渲染 + `applyRegionMask`）、`screens/dictation.ts:941`–`:1027`（播放控制分支）、`screens/import.view.ts` 的 `playerHtml`、`screens/sentences-edit.view.ts` 的 video dock | `mountVideoZone(host, {player, settings, mediaKind, maskRect?, controls?, onControl?, onMaskEdit?}) → {video, sync(settings), applyMask(), destroy()}`；L3/L4/VID-006/007/012 在组件内实现 |
| 遮挡区弹窗（两入口共用） | `web/src/components/mask-dialog.ts`（包 `media/mask-editor.ts`） | `screens/dictation.ts:616`–`:657`（pause/resume/保存/toast）、`screens/import.ts:387`–`:432`（同款重复）、`media/mask-editor.ts` | `openMaskDialog({video, mediaId, title, initial, save(rect\|null), onDone?})`；组件内负责暂停/恢复、`video.controls=false`（L4）、toast、焦点；**save 回调由屏注入**（组件不 import storage） |
| 槽位输入（整句判分唯一输入组件） | `web/src/components/slot-input.ts` + `web/src/styles/components/slot-input.css` | `screens/dictation.ts:124`–`:540`（FreeSlotsState + FreeTextSlotsInput）、`screens/dictation-view.ts:169`–`:199`（freeSlotsHtml）、`screens/slots.ts` 的键位/缓冲同步经验（L6） | `new SlotInput(host, rules, {onChange,onJudge,onNext})`；方法 `load(text)` / `setRules(rules)` / `undo('restore'\|'first-unresolved')` / `focus()` / `destroy()`；getter `session`；所有写入缓冲的路径收口 `setBuffer()` 同步 `inputEl.value` |
| 站内确认（控件变色二次确认） | `web/src/components/confirm.ts` | 新写（替代 `screens/home.ts:393`–`:412`、`screens/review.ts:158`–`:172` 的原生 confirm） | `armDanger(ctrl, {confirmLabel, onConfirm, revertMs=5000})`；首次点击变红+改文案，二次执行，失焦/超时回安全态（CFM-004/008） |
| 撤销条（5 秒 toast） | `web/src/components/undo-toast.ts` | 新写（删除课程 CFM-003、句单自动保存 IMP-008、判分撤销 DIC-009、遮挡保存 MSK-005 共用） | `showUndoToast({message, undoLabel?, onUndo, durationMs=5000})`；`role=status` + `aria-live=polite`，倒计时可见，超时移除（CFM-007） |
| 弹层焦点陷阱 / Esc / 焦点还原 | `web/src/components/dialog.ts` | `screens/settings-panel.ts:121`–`:138`（`trapTab`）、`:172`–`:179`（Esc） | `openLayer(layer, {initialFocus?, onClose(reason)}) → {close(), destroy()}`；`role=dialog`/`aria-modal` 由调用方模板保证 |
| 按钮 / chip / 卡片 / 状态 chip | `web/src/styles/app.css`（样式层，无 TS） | 现有 `app.css` 通用件重写为方向 B 规格 | 类名契约：`.btn .btn-primary .btn-ghost .tool .chip .chip-honey .chip-good .chip-bad`；高度 40/40/32–36，chip 26 |

> 说明：`components/` 是新增目录；它**不 import storage/screens**（保持依赖方向），需要落库的动作由屏以回调注入。

### B.4 依赖方向（禁止反向）

```
core ────────────────→ （无）
storage ─────────────→ core
media ───────────────→ core
media/mask-editor.ts → components/dialog（文档化例外）
components ──────────→ core, media
cli(client) ─────────→ core（仅类型）
screens ─────────────→ core, storage, media, components, cli(client), 自己的 view/css
main/router ─────────→ screens, screens/app-bar
```

硬不变量（code review 必查）：
- `core/**` 出现 `document` / `indexedDB` / `fetch` 即违规（`docs/design/mvp.md:117`）。
- `components/**` 出现 `storage/` 或 `screens/` import 即违规。
- `screens/A.ts` import `screens/B.ts` 即违规。
- `storage/**` 出现 `screens/` import 即违规。
- **文档化例外**：`media/mask-editor.ts:23` import `components/dialog.ts`，只复用焦点陷阱 / Esc / 焦点还原；`dialog.ts` 不引入 storage/screens 业务耦合。该例外由 `web/src/legacy-guard.test.ts:97`–`:105` 白名单钉住。

### B.5 目标目录树（节选）

```
web/src/
├─ main.ts  router.ts
├─ core/      types.ts normalize.ts judge.ts session.ts sentences.ts mask-rect.ts
├─ storage/   db.ts repo.ts editing.ts common.ts settings.ts
├─ media/     player.ts mask-editor.ts
├─ cli/       client.ts
├─ components/  video-zone.ts slot-input.ts mask-dialog.ts dialog.ts confirm.ts undo-toast.ts
├─ screens/   home.ts home-view.ts import.ts import.view.ts sentences-edit*.ts
│             dictation.ts dictation-view.ts review.ts review-view.ts review-model.ts
│             settings-panel.ts settings-view.ts app-bar.ts
└─ styles/    tokens.css app.css mask-editor.css
              components/{video-zone,slot-input}.css
              screens/{home,import,sentences-edit,dictation,review,settings}.css
```

A.10 已列出全部被删除的旧纯函数、旧屏、旧样式与安装入口；当前目标树即上文所列文件，不再包含这些历史文件。

---

## C. 数据模型

### C.1 DB 版本与迁移

| 项 | 决定 |
|---|---|
| `DB_NAME` | `dictbee`（不变） |
| `DB_VERSION` | `2` |
| 升级策略 | `onupgradeneeded` 里先 `deleteObjectStore` 掉所有旧 store，再按 C.2 重建；**不做字段迁移、不保留旧数据**（产品未上线，用户已确认无兼容要求） |
| 索引 | 只建实际被查询使用的：`sets.mediaId`、`segments.setId`、`attempts.segmentId`。删 `media.createdAt`、`segments.status`、`attempts.at`（`listMedia` 走 `getAll` 后内存排序，`review` 按 `segmentId` 取，均不用这些索引） |
| 探针 | `probeStorage()` 保留（写-读-删临时 key） |

### C.2 逐 store 逐字段

#### media（不变）

| 字段 | 类型 | 约束 | 用途 |
|---|---|---|---|
| `id` | string | 主键 | 课程 id（= setId） |
| `fileName` | string | 非空 | 展示、重导去重、重传文件名 |
| `kind` | `'audio' \| 'video'` | — | 控制条/遮挡入口/视频区形态 |
| `mime` | string | — | 播放/展示 |
| `durationMs` | number | ≥0 | 配对、卡片、播放区间 |
| `sizeBytes` | number | ≥0 | 卡片/导出 |
| `blob` | Blob | — | 媒体本体（**失败重传的数据源**） |
| `fileHash?` | string | — | 精确去重/导出 |
| `maskRect?` | `MaskRect` | 归一化 0..1 | 遮挡区；缺省 = 不遮挡 |
| `createdAt` | number | — | 排序 |

#### sets（不变）

| 字段 | 类型 | 约束 | 用途 |
|---|---|---|---|
| `id` | string | 主键 | = mediaId（每媒体 1 个生效句单） |
| `mediaId` | string | 索引 | 级联/反查 |
| `format` | `'dictbee.sentences'` | 常量 | 契约标识 |
| `version` | `2` | 常量 | 契约版本 |
| `generator` | `SentenceGenerator` | — | 导出/展示模型 |
| `options` | `SentenceOptions` | — | 断句参数快照 |
| `sentenceCount` | number | ≥1 | 卡片/统计 |
| `confirmed` | boolean | — | 待核对徽章；reimport 重置 false |
| `createdAt` / `lastActiveAt` | number | — | 排序/展示 |

#### segments（改：`status/firstTryPass/hintsUsed/attemptsCount` → `outcome`）

| 字段 | 类型 | 约束 | 用途 |
|---|---|---|---|
| `id` | string | 主键 | attempt 外键 |
| `setId` | string | 索引 | 归属 |
| `mediaId` | string | — | 级联/播放 |
| `index` | number | ≥0 连续 | 句序/路由定位 |
| `startMs` / `endMs` | number | `0 ≤ start < end` | 播放区间 |
| `text` | string | 非空 | 答案真源 |
| `textSource` | `'asr' \| 'user'` | — | 重导保留人工修正 |
| `boundaryAdjusted` | boolean | — | 边界人工改/重导保留 |
| `confidence?` | number | 0..1 | 展示/诊断 |
| `groupId?` / `partIndex?` / `partCount?` | string/number | 组标记 | 拆分句展示、拆并重算 |
| `outcome` | `Outcome \| null` | **null = 本轮未判分** | 三档成绩、进度、续读、复盘、卡片徽章的**唯一事实源** |
| `lastActiveAt` | number | — | 最近练习/续读排序 |

> 删除：`status`（五值枚举）、`firstTryPass`、`hintsUsed`、`attemptsCount`。
> 推导关系：进度 = `outcome !== null`；未完成 = `outcome === null`；一次过数 = `outcome === 'first-pass'` 计数。

#### attempts（改：删 `mode/passed/hintLevel/hintKind`，`WordAttempt` 瘦身）

| 字段 | 类型 | 约束 | 用途 |
|---|---|---|---|
| `id` | string | 主键 = `${segmentId}#${seq}` | — |
| `segmentId` | string | 索引 | 归属/复盘聚合 |
| `seq` | number | ≥1，句内递增 | 历史/最难题 |
| `outcome` | `Outcome` | — | 三档归档 |
| `wordAttempts` | `WordAttempt[]` | 与答案槽 1:1 对齐 | 槽位回显/错词本 |
| `extraCount` | number | ≥0 | 多余词数（不占槽） |
| `elapsedMs` | number | ≥0 | 用时统计 |
| `at` | number | — | 时间 |

`WordAttempt`：`{ slotIndex: number; input: string; final: 'correct' | 'wrong' | 'missed' }`。
删除：`hintUsed`、`missCount`（整句判分无逐槽重试）。

#### settings（键集重写）

| key | 类型/取值 | 默认 | 用途 |
|---|---|---|---|
| `normRules` | `{ n2, n6, n7, n8: boolean }` | 全 true | 判定等价开关（N1/N10 常开无开关） |
| `loopTimes` | `1 \| 2 \| 3 \| 5 \| 0`（0=∞） | `3` | 循环档位 |
| `loopGapMs` | `300 \| 600 \| 1000 \| 1500` | `600` | 间停 |
| `rate` | `0.75 \| 1 \| 1.25` | `1` | 默认速度（新） |
| `autoJudge` | boolean | `true` | 槽位填满自动判分（DIC-006） |

删除：`defaultMode`、`autoReplay`、`maskOn`。

### C.3 三档口径落字段：`outcome` 枚举 vs 可推导字段

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 存枚举 `outcome` | `segments.outcome` + `attempts.outcome` 都是 `first-pass/rewritten-pass/failed` | 与 REV-001 一一对应；首页/复盘/卡片零计算、零漂移；导出口径直接 | 写入方需在 commit 时算对（由 `core/session` 保证） | **采用** |
| B. 只存 `passed + judgeCount` | `outcome` 由 `passed && judgeCount===1` 推导 | 少一个枚举 | 每个 读点都要重算；首页要扫 attempts；文案/导出/徽章易分叉 | 否决 |
| C. 存 `firstTry + rewritten` 两个 bool | 组合表达三档 | 直观 | 两 bool 有非法组合（都 true），仍需约束 | 否决 |

`outcome` 的精确定义见 D.1；写入时机见 D.2（**判分不落库，前进才落库**）。

### C.4 不变量（重写 mvp.md §3.2）

1. `Attempt` 只插入不更新；删除只发生在两个显式入口：① 句子重练 `resetSegments(ids)` ② 课程级联删除。
2. 删除 media 必须单事务级联 `sets → segments → attempts`。
3. `segments.outcome` 只由 `saveAttempt` / `resetSegments` / 文本变更重置写入；其它路径不得改。
4. 答案文本的归一化 token 序列变化时（`updateSegmentText`/split/merge/reimport），该句 `outcome` 必须置 null 且 attempts 删除（旧判定对不上新答案）。
5. 重导（`reimportSet`）保留人工修正句的 `text/startMs/endMs` 与其 `outcome/attempts`；未修正且文本变化的句按第 4 条重置。

### C.5 句单 JSON 契约 v2

```jsonc
{
  "format": "dictbee.sentences",
  "version": 2,
  "generator": { "tool": "...", "toolVersion": "...", "engine": "...", "model": "...",
                 "language": "en", "device": "cpu", "computeType": "int8" },
  "media": { "fileName": "1.mp4", "durationMs": 382100, "sizeBytes": 123456789, "fileHash": "sha256:..." },
  "options": { "pauseSplitMs": 900, "padStartMs": 150, "maxWords": 30, "maxSec": 20,
               "minWords": 3, "dropLowConf": true },
  "sentences": [
    { "index": 0, "startMs": 1130, "endMs": 4560, "text": "This is the first sentence.",
      "confidence": 0.86, "source": "asr", "groupId": "g1", "partIndex": 1, "partCount": 2 }
  ]
}
```

| 变更 | 说明 |
|---|---|
| 删 `options.gapMs` | 断句已不用弱停顿阈值；保留是死字段 |
| 删 `generator.modelDir` | Web 从不读；仅调试用（`cli/dictbee_cli/contract.py:35`） |
| `options` 六字段全必填校验 | `padStartMs/dropLowConf` 从「透传不校验」升级为契约字段 |
| `version: 2` | 无存量数据，直接升；Web/CLI 两端只认 2 |

### C.6 serve job 记录（内存态，非 IDB；最终形状）

| 字段 | 类型 | 说明 | 裁决 |
|---|---|---|---|
| `id` | str | `j{seq}` | 保留 |
| `file_name` | str | 安全化后的文件名 | 保留 |
| `path` | Path | 临时文件；result 取走或 24h 后删 | 保留 |
| `args` | Namespace | 模型/断句参数快照 | 保留（删 `gap_ms`） |
| `created` | float | monotonic，用于 24h prune | 保留 |
| `phase` | str | `queued/decode/transcribe/build/done/error/cancelled` | 保留 |
| `pct` | float | 0–99 | 保留 |
| `eta_sec` | float? | 外推预计秒 | 保留 |
| `error` | str? | 人话错误 | 保留 |
| `result` | dict? | 句单 JSON v2 | 保留 |
| `cancel_req` | bool | 协作取消标志 | 保留 |
| `tmp_gone` | bool | 临时文件已清理 | 保留 |
| `t_start` | float | 转写起点（eta 用） | 保留 |

---

## D. 计分规则

### D.1 三档精确定义

| 档位 | `outcome` | 精确定义 | 例子 |
|---|---|---|---|
| 一次过 | `first-pass` | 本轮（本次进入该句到「下一句」提交）**首次判分即全对**，且期间没有撤销/重写 | 输入→回车→全对→回车下一句 |
| 重写后过 | `rewritten-pass` | 本轮**首次判分未全对**（或首次全对后被撤销重写），之后经过撤销/退格重写/点槽回改，**最终一次判分全对** | 输入→判分错 2→退格改→判分全对→下一句 |
| 未通过 | `failed` | 本轮**最终一次判分仍有错词/漏词/多余词** | 输入→判分错 1→下一句（或改了仍错→下一句） |

判定函数（`core/judge.ts`）：

```ts
// 1:1 槽判（槽位数 = 归一化答案 token 数；输入与答案同一条 normalize/tokenize 管道）
// slot.answer 已是归一化 token，所以输入 token 直接与之比较即可。
export function judgeSentence(slots: readonly Slot[], texts: readonly string[], rules?: Partial<NormRules>): SentenceJudge {
  const r = resolveRules(rules)
  let extraCount = 0
  const wordAttempts = slots.map((slot, i): WordAttempt => {
    const toks = tokenize(normalize(texts[i] ?? '', r))
    if (toks.length === 0) return { slotIndex: i, input: '', final: 'missed' }
    if (toks.length > 1) extraCount += toks.length - 1 // 多词落进同槽（粘贴/未按空格分布）
    const input = toks[0]
    return { slotIndex: i, input, final: input === slot.answer ? 'correct' : 'wrong' }
  })
  const count = (f: SlotFinal) => wordAttempts.filter((w) => w.final === f).length
  const wrongCount = count('wrong')
  const missedCount = count('missed')
  return {
    wordAttempts,
    correctCount: count('correct'),
    wrongCount,
    missedCount,
    extraCount,
    passed: wrongCount === 0 && missedCount === 0 && extraCount === 0,
  }
}
```

- **全对 = 对词数 = 槽数 且 错 0 漏 0 多 0**；`extraCount` 参与「未通过」但**不进错词本**（无正确拼写可给）。
- 归一化规则（大小写/标点/撇号/连字符）对答案与输入同时生效；关掉规则对两侧同时失效（公平判定）。
- 槽位判定是 1:1，不做 DP 对齐（理由见 D.5）。

### D.2 判分时写入什么（关键：判分不落库）

| 时机 | 动作 | 落库 |
|---|---|---|
| 用户回车/填满（打字态） | `judgeSession()` 算出 `SentenceJudge`，进入检查态；横幅显示对/错/漏 + 5 秒撤销入口；槽区按 correct/wrong/missed 上色 | **不写 IDB**（DIC-010「会话进度不记本次终态」） |
| 检查态按 5 秒「撤销判定」 | `undoJudge('restore')` 恢复判分前槽位/焦点/打字态；`judges` 计数保留 | 不写 |
| 检查态退格 | `undoJudge('first-unresolved')` 恢复 + 焦点落首个错词 + 该词进输入缓冲（同步 `inputEl.value`） | 不写 |
| 检查态点错词槽 | 同退格（DIC-008） | 不写 |
| 检查态回车（下一句） | `saveAttempt({segmentId, outcome, wordAttempts, extraCount, elapsedMs})`；更新本地 `course` 快照的 `seg.outcome` | **写 1 行 attempt + 更新 segment.outcome** |
| 保存失败 | 回滚 `submitted`，显示人话错误条 +「重试交卷」（现有 `showSubmitError` 逻辑保留） | 不写 |

`outcome` 在 commit 时由会话状态决定：

```ts
outcome = !judge.passed ? 'failed'
        : session.judges === 1 ? 'first-pass'
        : 'rewritten-pass'
```

> 为什么不在判分时落库：撤销判定必须「不记本次终态」；若判分即写，撤销就要删行（破坏 Attempt 只插入不变量）。把写入点后移到「下一句」，撤销是纯内存操作，语义最干净。

### D.3 撤销判定的语义

| 场景 | 行为 | 焦点 | `judges` |
|---|---|---|---|
| 5 秒「撤销判定」按钮 | 恢复判分前 `texts/skipped/cur/typing` 快照；检查态→打字态；横幅消失；槽区回中性 | 判分时的当前槽 | 不变（已发生的判分仍计入「重写过」） |
| 检查态退格 | 同上，但定位首个 `final !== 'correct'` 的槽；全对句定位首槽 | 首错词槽 | 不变 |
| 检查态点错词槽 | 同退格 | 被点槽 | 不变 |
| 超过 5 秒 | 撤销按钮消失（CFM-007），但检查态保留；退格/点槽仍可重写（DIC-007 无条件） | — | — |

- 撤销后**本次判分不产生任何持久化痕迹**（DIC-010）。
- 重写后再次判分 → `judges` 已 >1，若全对则 `rewritten-pass`（REV-001「撤销或重写后最终全对」）。

### D.4 复盘聚合口径

| 指标 | 口径 | 数据源 |
|---|---|---|
| 三档分布 | 按 `segments.outcome` 分组计数（null 不计入）；占比 = 档位句数 / 已判分句数 | `segments` |
| 一次过数（听写页/卡片/复盘） | `outcome === 'first-pass'` 的句数；三处同源 | `segments` |
| 错词本 | 遍历该课 attempts 的 `wordAttempts`，`final !== 'correct'` → 正确词（`buildSlots(seg.text)` 按 `slotIndex` 回查）；按词次降序，同词多句取最近 `at` | `attempts` + `segments` |
| 错句重练候选 | `outcome ∈ {failed, rewritten-pass}`（一次过不在列） | `segments` |
| 继续听写剩 n 句 | `outcome === null` 的句数 | `segments` |
| 总用时 / 最难题 | 该课 attempts 的 `elapsedMs` 求和 / 按 attempts 数排序取前 3 | `attempts` |
| 导出 | `totals: {firstPass, rewrittenPass, failed, passRatePct}` + 错词 + 最难题 | 同上 |

- 重练后：`resetSegments(ids)` 删除被选句的 attempts 并置 `outcome=null` → 三档、错词、进度自动按重置口径重算（REV-010）。
- 导出字段改名：`firstTry/hintedPass/givenUp` → `firstPass/rewrittenPass/failed`；`hints` 整块删除。

### D.5 与 `core/judge.ts` / `core/free-text.ts` / `core/align.ts` 的对应关系

| 现有符号 | 处置 | 理由 |
|---|---|---|
| `buildSlots(answerText, rules)` | **保留**（签名不变） | 槽位生成 = 归一化答案 token；槽宽 = 归一化词长（L5 基础） |
| `judgeSlot` | **删除** | 整句判分不再逐槽即时判；`judgeSentence` 内部比较 |
| `judgeAttempt` | **删除** | 绑定旧 `SlotEntry`/`missCount`/`passRatio` 模型 |
| `judgeFreeText`（DP） | **删除** | 槽位模型下输入与答案天然 1:1；DP 结果无法映射回「点槽回改/逐槽上色」 |
| `computeFirstTryPass` | **删除** | 由 `outcome` 取代（首次全对 = `judges===1 && passed`） |
| `countUnresolved` | **删除** | 无「带错交卷确认条」场景 |
| `core/free-text.ts` 全部 | **删除** | `opsToWordAttempts`/`judgeFreeTextAttempt` 的调用方只有旧 dictation/dev 屏 |
| `core/align.ts` 全部 | **删除** | 无调用方；保留即死代码 |
| 新增 `judgeSentence` | **新增** | 1:1 槽判 + 四计数 + passed；纯函数 |

> **为什么删 DP 是安全的**：新交互是「一词一槽 + 空格交词」，输入天然按槽对齐；唯一会产生多词的是「粘贴后未按空格直接回车」，由 `core/session` 在判分前把多 token 缓冲按前缀匹配分布到后续槽（复用现 `freeAutoAdvanceCount` 逻辑），分布不下的溢出计入 `extraCount`。DP 的「错位对齐」反而会破坏 DIC-008 的「点错槽回改」与 DIC-011 的逐槽三色。

### D.6 边界用例（必须进单测）

| # | 场景 | 期望 |
|---|---|---|
| 1 | 首次判分全对 | `first-pass`，`wordAttempts` 全 correct |
| 2 | 首次错 1 → 撤销 → 改对 → 判分 | `rewritten-pass`，`judges=2` |
| 3 | 首次全对 → 撤销 → 重写 → 判分全对 | `rewritten-pass`（撤销也计入） |
| 4 | 两次判分都错 | `failed`，`wordAttempts` 取最后一次 |
| 5 | 空槽（跳过） | `missed`，`passed=false` |
| 6 | 末槽粘贴 3 词 | 首 token 判该槽，`extraCount=2`，`passed=false` |
| 7 | 大小写关闭时 `The` vs `the` | `wrong` |
| 8 | 连字符等价开启时 `co-operate` vs `cooperate` | `correct` |
| 9 | 全跳过（无内容） | 不判分（`freeSlotsHasContent` 守卫保留），提示「至少输入一个词」 |
| 10 | 判分后不下一句直接离开 | 不写任何 attempt（DIC-010） |

---

## E. CLI / 接口契约

### E.1 `server.py` 入口逐个裁决

| # | 方法/路径 | 现状 | 裁决 | 说明 |
|---|---|---|---|---|
| 1 | `OPTIONS *` | 204 + CORS（GET/POST/OPTIONS、Content-Type） | **保留** | 浏览器跨 origin（5180→8765）multipart 预检必需 |
| 2 | `GET /api/ping` | `{tool,version,model}` | **保留** | 探活/模型展示；`client.ping` 语义不变 |
| 3 | `GET /api/jobs` | 未完成 job 列表 `[{jobId,fileName,phase,pct}]` | **保留** | home 解析中卡轮询；24h prune 保留 |
| 4 | `GET /api/jobs/{id}` | `{phase,pct,etaSec,error}`；不存在 404 | **保留** | phase 枚举不变（`queued/decode/transcribe/build/done/error/cancelled`）；前端自己映射三步展示 |
| 5 | `GET /api/jobs/{id}/result` | 200 句单 JSON；未完成/失败 409；取走即删临时文件 | **保留** | 行为不变；结果取走后 job 记录保留（`server.py:162`–`:175`） |
| 6 | `POST /api/parse` | multipart `file` + 参数 | **优化** | 参数删 `gapMs`；保留 `pauseSplitMs/maxWords/maxSec/minWords/padStartMs/initialPrompt/hotwords`；`dropLowConf` 走服务端默认（不暴露表单） |
| 7 | `POST /api/jobs/{id}/cancel` | 协作取消；queued 直接 cancelled；已完成 409 | **保留** | 语义不变；前端收到 200/409 都立即回 ready（IMP-002） |
| 8 | `GET` 其它 | 404 `{error}` | **保留** | — |
| 9 | `POST` 其它 | 404 `{error}` | **保留** | — |

> 报告称「10 类入口」= 上表 9 条分支 + `OPTIONS` 与两条 404 兜底分开计；本计划按 9 条路由分支裁决。

### E.2 job 状态机 / 取消 / 断线恢复 / 草稿态

| 项 | 决定 | 证据/理由 |
|---|---|---|
| phase 枚举 | `queued → decode → transcribe → build → done`；异常 `error`；取消 `cancelled` | `server.py:40`, `:56`, `:207`–`:236`；不改 |
| 前端三步展示 | `queued→等待解析开始`、`decode/transcribe→转写`、`build→断句`、`done+入库→对齐` | STA-006（`interaction-spec.md:104`）；第三步「对齐」= Web 校验+入库，不伪造 CLI 阶段 |
| 取消语义 | 协作取消（worker 每步查 `cancel_req`）；**前端不等服务端**，点取消立即停轮询、回 ready、保留草稿与文件 | `server.py:177`–`:188`；IMP-002（`:201`） |
| 断线/重启丢 job | 保留「任务丢失」检测：连续 N 次 `/api/jobs` 无对应 job → 卡片转「解析失败」；文案「本机 CLI 未连接或任务丢失」 | `server.py:5`–`:7`（内存态）；STA-007（`:105`）；`home.ts` `PARSE_MISS_LIMIT` |
| 任务丢失后的重试 | **用 IDB `media.blob` + `fileName` 直接重传**，不要求重选文件 | HOME-004（`:186`）；`repo.ts:72` 已存 blob |
| 草稿态归属 | **前端**：`saveMediaDraft` 在选文件时落 media 行（home 立即可见）；后端无草稿概念 | `repo.ts:64`–`:92`；IMP-003（`:202`） |
| 草稿态 ≠ 解析中 | `step: idle → (选文件) ready → (自动) parsing → done/error`；只有 CLI 不可达/取消/失败才停在 ready | IMP-001/003（`:200`, `:202`） |
| job 结果清理 | 取 result 即删临时文件；24h prune | `server.py:168`–`:172`, `:196`–`:201`；不改 |
| serve 启动方式 | 唯一写法 `cd cli && ./serve.sh` | IMP-005（`:204`）；`client.ts:247`–`:250` 文案改 |

### E.3 `contract.py` 句单 schema 字段裁决

| 字段 | 裁决 | 说明 |
|---|---|---|
| `format` / `version` | 保留 / **升 2** | 只认 v2 |
| `generator.{tool,toolVersion,engine,model,language,device,computeType}` | 保留 | — |
| `generator.modelDir` | **删除** | Web 不读 |
| `media.{fileName,durationMs,sizeBytes,fileHash?}` | 保留 | — |
| `options.gapMs` | **删除** | 断句不用；两段式只用强停顿阈值 |
| `options.pauseSplitMs` | **保留并必填** | 强停顿阈值 |
| `options.padStartMs` | **保留并必填** | 句首气口 |
| `options.maxWords/maxSec/minWords` | 保留 | — |
| `options.dropLowConf` | **保留并必填（bool）** | 低置信防线开关；从透传升级为契约字段 |
| `sentences[].{index,startMs,endMs,text,confidence?,source}` | 保留 | — |
| `sentences[].{groupId,partIndex,partCount}` | 保留（可选） | 拆分句展示与拆并重算 |

### E.4 前端 `client.ts` 轮询/探测节奏优化点

| 现状 | 优化 | 证据 |
|---|---|---|
| 探针超时 800ms、重试 5s、`beginParse` 内再 3×2s 短重试 | 统一为「CLI 不可达时每 5s 重连」（设计稿口径），去掉 import 内的 3×2s 二次重试 | `client.ts:16`–`:20`；`import.ts:204`–`:228`；`design/redesign/direction-b/import.html`（每 5 秒重连） |
| 进度轮询 1s | 保留 1s（本机低延迟），但**无解析中卡时不轮询**、路由离开即 abort | `client.ts:155`；`home.ts:300`–`:355` |
| `startParse(base, file)` 只收 File | 改 `startParse(base, blob, fileName, params?)`，支持从 IDB 取 blob 重传 | `client.ts:188`–`:197`；HOME-004 |
| 显式补 `pauseSplitMs=900` | 删除；服务端默认是唯一事实源 | `client.ts:22`–`:23`, `:189`–`:197` |
| 无 phase→展示映射 | 新增纯函数 `phaseToStep(phase)`：`queued→waiting`、`decode\|transcribe→transcribe`、`build→segment`、`done→align` | STA-006 |
| 错误文案 `cd cli && uv run dictbee-prep serve` | 改 `cd cli && ./serve.sh` | IMP-005；`client.ts:247`–`:250` |

### E.5 `mvp.md` 需要改写的章节清单（目标：契约文档与代码一致）

| 章节 | 动作 | 要点 |
|---|---|---|
| §0 范围与目标 | 优化 | 补「PC 三档、单一整句判分、内联判定」 |
| §1.1 前端 | 保留 | 零框架不变 |
| §1.2 CSS 迁移 | **重写** | 事实源改为方向 B 设计稿；tokens 双主题 |
| §2.1 目录结构 | **重写** | 加 `components/`、`core/session.ts`；删 verdict/dev/align/free-text |
| §2.2 依赖方向 | **优化** | 加 components 层规则与「screens 不得互 import」 |
| §3.1 句单 JSON | **重写** | v2（删旧断句字段/modelDir，options 六字段必填） |
| §3.2 IDB schema | **重写** | v2、`outcome` 三档、删 status/hint/mode/attemptsCount |
| §3.2 不变量 | **重写** | 见 C.4（Attempt 删除仅两个入口；文本变更重置） |
| §3.3 存储安全 | 保留 | 探针/persist/estimate |
| §4.1 命令与参数 | **优化** | 删 `--gap-ms`；补 `--drop-low-conf` |
| §4.4 断句算法 | **优化** | 删旧字段兼容段；两段式为准 |
| §4.6 serve HTTP API | **重写** | 路由 9 条、phase 含 queued/done/error/cancelled、参数表、result 清理、协作取消、host `::` |
| §5.1 归一化管道 | **重写** | 只留 N1/N2/N6/N7/N8/N10；删 N3/N4/N5/N9 |
| §5.2 词级对齐 DP | **删除** | 无调用方 |
| §5.3 判定语义 | **重写** | `judgeSentence` + outcome 三档 + 撤销语义 |
| §6 实现单元 U1–U11 | **重写** | 改为本计划 F 的批次/写集 |
| §7 风险与决定项 | **优化** | 更新为本计划 H |

---

## F. 写集拆分与分批

> 原则：**同一批次内的写集两两不相交**（glob 级）；跨批次允许重叠（顺序执行）。每批末统一跑回归门禁，绿了才 commit。
> 批 1 是第一个可提交的绿点；批 1 内部 1a→1b 顺序执行（1a 只增不删，1b 换屏后再删旧模块），避免中间态编译断裂。

### F.0 写集互斥校验

| 批次 | 写集对 | 是否相交 | 校验 |
|---|---|---|---|
| 1a | WS-1A × WS-1B | 否 | core/storage/settings/cli(client) vs components/styles/media/index/main/router/app-bar/public |
| 1a | WS-1A × WS-1C | 否 | `web/src/**` vs `cli/**` |
| 1a | WS-1B × WS-1C | 否 | `web/**` vs `cli/**` |
| 1b | WS-1D × WS-1E | 否 | dictation/slot-input/dictation.css vs home/home.css |
| 1b | WS-1D × WS-1F | 否 | dictation/** vs review/** |
| 1b | WS-1E × WS-1F | 否 | home/** vs review/** |
| 1b | WS-1D/1E/1F × WS-1G | 否 | 屏文件 vs storage/{db,repo}.ts（WS-1G 顺序收尾） |
| 2 | WS-2A × WS-2B | 否 | import.* vs sentences-edit.* |
| 3 | WS-3A × WS-3B | 否 | docs/e2e README vs 死文件删除 |

> 1a 与 1b 是**顺序**阶段（1b 依赖 1a 接口），因此 `core/**` 在 1a 由 WS-1A 写、在 1b 由 WS-1D 删除 `align.ts/free-text.ts` 不构成并发冲突；`components/**` 在 1a 由 WS-1B 写、在 1b 由 WS-1D 写 `slot-input.ts`（文件级不相交）。test-engineer 的 `*.test.ts` 写集与所有 executor 写集按扩展名天然不相交。

### F.1 批次总览

| 批次 | 目标 | 写集数 | 前置 | 绿点 |
|---|---|---:|---|---|
| **批 1** | 契约 v2 + 数据模型 v2 + 设计系统 + 壳 + 听写 + 素材库 + 复盘 + CLI + E2E 主体 | 7 executor（含 WS-1G 顺序收尾）+ 1 test | 无 | `pnpm test/typecheck` + CLI + E2E 全绿 |
| **批 2** | 导入页 + 句单核对（自动保存/顺序核对）+ E2E 补组 | 2 executor + 1 test | 批 1 | 同上 |
| **批 3** | 文档收口（mvp/PRD）+ 死文件清理 + 守卫测试 + 最终回归 | 2 executor + 1 test | 批 2 | 同上 + 文档评审 |

### F.2 批 1 · 基座与三屏（1a → 1b）

#### 批 1a（并行 3 写集，只增不删）

| 写集 | 允许的文件 glob | 交付物 |
|---|---|---|
| **WS-1A** core/storage/settings/client | `web/src/core/{types,normalize,judge,session,sentences,mask-rect}.ts`、`web/src/storage/{db,repo,editing,common,settings}.ts`、`web/src/screens/settings-panel.ts`、`web/src/screens/settings-view.ts`、`web/src/styles/screens/settings.css`、`web/src/cli/client.ts` | `types.ts` 新类型；`normalize` 4 规则；`judge.ts` 新增 `judgeSentence`（**暂留** `judgeAttempt/judgeFreeText` 供旧屏编译）；`session.ts` 新增；`sentences.ts` v2；`db.ts` v2（**过渡双写** outcome + 旧 status/passed/hintLevel/hintsUsed/attemptsCount）；`repo.ts` 新 `saveAttempt(outcome)`/`resetSegments`/`nextSegment(outcome)`；`editing.ts` 文本变更重置；`settings.ts` 新键集；`client.ts` blob 重传 + `phaseToStep` + 5s 探针 |
| **WS-1B** 共享件/设计系统/壳 | `web/src/components/video-zone.ts`、`mask-dialog.ts`、`dialog.ts`、`confirm.ts`、`undo-toast.ts`、`web/src/styles/components/video-zone.css`、`web/src/styles/tokens.css`、`web/src/styles/app.css`、`web/src/styles/mask-editor.css`、`web/src/media/player.ts`、`web/src/media/mask-editor.ts`、`web/index.html`、`web/src/main.ts`、`web/src/router.ts`、`web/src/screens/app-bar.ts`、`web/src/screens/a2hs.ts`（删除）、`web/public/icons.svg`、`web/public/manifest.webmanifest`（删除） | 5 个共享件 + 两套 token + 壳（删 manifest 链接/verdict+dev 路由/a2hs 捕获，`backHtml` + 委托）；`media/mask-editor.ts` 接 `dialog.ts` |
| **WS-1C** CLI 契约 | `cli/dictbee_cli/**`、`cli/tests/**`、`cli/tests/fixtures/**` | `contract.py` v2；`server.py` 删 `gapMs`；`split.py` 删 `gap_ms`；`dictbee_prep.py` 删 `--gap-ms`；夹具 v2；测试同步 |

**1a 约束**：不删任何旧屏依赖的模块（`core/align.ts`、`core/free-text.ts`、`screens/slots.ts` 等留给 1b）；旧字段只写不读，1b 完成后由 1b 的写集删除（见下）。

#### 批 1b（并行 3 写集，依赖 1a 接口）

| 写集 | 允许的文件 glob | 交付物 |
|---|---|---|
| **WS-1D** 听写页 + 槽位组件 | `web/src/screens/dictation.ts`、`web/src/screens/dictation-view.ts`、`web/src/components/slot-input.ts`、`web/src/styles/components/slot-input.css`、`web/src/styles/screens/dictation.css`、删除 `web/src/screens/slots.ts`、`free-text-input.ts`、`free-text-view.ts`、`verdict.ts`、`verdict.view.ts`、`dev-free-text.ts`、`web/src/styles/screens/verdict.css`、`web/src/core/align.ts`、`web/src/core/free-text.ts` | 单一整句判分屏；内联横幅 + 5 秒撤销；视频区常驻；设置下一句生效；进度 outcome |
| **WS-1E** 素材库 | `web/src/screens/home.ts`、`web/src/screens/home-view.ts`、`web/src/styles/screens/home.css` | 六态卡 + 续读带 + 遮挡入口 + 删除撤销 + blob 重传 |
| **WS-1F** 复盘 | `web/src/screens/review.ts`、`web/src/screens/review-view.ts`、`web/src/screens/review-model.ts`、`web/src/styles/screens/review.css` | 三档分布 + 错词整行 + 勾选重练 + 危险区确认 |
| **WS-1G** 过渡态收尾（顺序，1b 末） | `web/src/storage/db.ts`、`web/src/storage/repo.ts` | 删除批 1a 的过渡字段/双写（`status/firstTryPass/hintsUsed/attemptsCount`、`AttemptRow.mode/passed/hintLevel/hintKind`），使批 1 结束即达 C.2 最终形态 |

**1b 收尾动作（顺序执行，不与 1b 其它写集并发）**：WS-1D 在替换听写页后删除 `core/align.ts`、`core/free-text.ts`（`judgeSentence` 已覆盖全部调用方）；WS-1G 在 1b 末删除 `storage/db.ts`/`repo.ts` 的过渡字段与双写，使批 1 结束即达 C.2 的最终形态。

> 若总管希望降低单批规模，可把 1a/1b 拆成两次派发（1a 完成后先跑 `typecheck`，允许旧 E2E 暂红但不 commit），1b 完成后统一回归。**不建议把 1a 单独 commit**（旧屏仍在读旧字段，双写态不该落地）。

#### 批 1 的 test-engineer 写集

| 允许的文件 glob | 工作内容 |
|---|---|
| `web/src/**/*.test.ts`、`web/src/styles/**/*.test.ts`、`e2e/**` | 删除 8 个旧测试（`align/free-text/free-text-input/free-text-view/slots/verdict.view/a2hs/dictation-thumb`）；重写 `judge/normalize/db/repo/dictation/dictation-view/home/home-view/review-view/settings-view/client/dictation-slots`；新增 `core/session.test.ts`、`components/*.test.ts`；E2E 按 G.2 重写 A/B/C0/C1/C(删)/D(删→新内联组)/E/F/G/H/I |

#### 批 1 验收命令与期望

```bash
cd web && pnpm test && pnpm typecheck        # 全绿；用例数以运行结果为准（静态估计 300–360）
cd cli && .venv/bin/python -m unittest discover -s tests   # 全绿（约 85–90，删 gap 用例后）
node e2e/acceptance.mjs                       # 全绿（需 web:5180 + serve:8765；约 70–80）
```

### F.3 批 2 · 导入与句单核对

| 写集 | 允许的文件 glob | 交付物 |
|---|---|---|
| **WS-2A** 导入 | `web/src/screens/import.ts`、`web/src/screens/import.view.ts`、`web/src/styles/screens/import.css`、删除 `web/src/screens/import.mock.ts` | 选视频即解析；草稿/解析/失败/取消/重试状态机；三步进度；手动 JSON 兜底；无遮挡步骤 |
| **WS-2B** 句单核对 | `web/src/screens/sentences-edit.ts`、`sentences-edit.view.ts`、`sentences-edit.state.ts`、`web/src/styles/screens/sentences-edit.css`、删除 `web/src/screens/sentences-edit.fwin.ts` | 自动保存 + 5 秒撤销；上一句/下一句/Enter；已核 n/N；拆分面板 ±100ms；停靠视频区 |

**批 2 的 test-engineer 写集**：`web/src/**/*.test.ts`、`web/src/styles/**/*.test.ts`、`e2e/**` —— 重写 `import.test.ts`、`sentences-edit.*.test.ts`、`home-go-row.test.ts`；E2E 新增导入组 + 句单组。

**批 2 验收**：同批 1 三条命令，全绿。

### F.4 批 3 · 文档、清理与守卫

| 写集 | 允许的文件 glob | 交付物 |
|---|---|---|
| **WS-3A1** 契约文档 | `docs/design/mvp.md`、`cli/README.md`、`e2e/README.md`、`docs/design/redesign/architecture-plan.md` | 按 E.5 改写 mvp；同步 CLI/E2E 文档；登记计划勘误 |
| **WS-3A2** 产品文档 | `docs/PRD-dictation.md`、`docs/design/interaction-spec.md`、`README.md`、`docs/design/redesign/HANDOFF.md` | 按附录 B 回写 PRD；根 README 清理过期入口；交互规范与 HANDOFF 对账 |
| **WS-3B** 清理 | 删除 `web/src/screens/dev-player.ts`、`web/src/styles/screens/dev-player.css`、`e2e/cdp.mjs`、`design/dictation/**`（14 文件）；改 `web/src/main.ts`、`web/src/styles/tokens.css`、`web/src/styles/app.css`、`web/src/screens/app-bar.ts`、`web/index.html` | 死文件清零；main 去开发路由块；tokens 去旧 5 个别名；app.css 去 `.btn-danger-soft`；app-bar 注释对齐；index 去两条 theme-color meta |
| **WS-3C** 守卫测试 | `web/src/legacy-guard.test.ts`、`web/src/media/player.test.ts`、`web/src/screens/import.test.ts`、`web/src/screens/sentences-edit.test.ts`、`web/src/components/video-zone.test.ts` | legacy-guard 补禁用 token；player 注释对齐；导入用例 +3；句单核对用例 +4；video-zone 测试对齐 |
| **终审修复** | `web/src/screens/review.ts`、`docs/design/mvp.md`、`cli/README.md`、`e2e/README.md`、`docs/design/redesign/architecture-plan.md` | review.ts 严格模式同源 + 文档对账 |

**批 3 验收**：三条回归命令全绿 + `legacy-guard` 通过 + 文档评审（契约与代码一致）。

### F.5 code-reviewer 的检查输入

| 批次 | 输入 | 重点 |
|---|---|---|
| 每批 | `git diff --staged`（或该批完整 diff）+ `pnpm typecheck` 输出 + 本计划 A–H 对应条目 | ① 写集越界 ② 兼容性（批 1 过渡字段是否清干净）③ 一致性（三档/进度/文案三处同源）④ 测试遗漏（D.6 边界用例、CFM/MSK/VID 条款） |
| 批 1 | 额外附 `e2e/acceptance.mjs` 新旧映射表（G.2） | 旧交互残留（legacy guard 前置人工检查） |
| 批 3 | 额外附 `docs/design/mvp.md` 与代码对照清单（E.5） | 契约文档与代码一致 |

### F.6 验收条件（按模块，摘自规范硬条款）

| 模块 | 验收条款 | 可观察结果 |
|---|---|---|
| 壳/路由 | NAV-001/004/005/006/009 | 单顶栏；返回走浏览器历史；路由模式 + 未知回 home；旧判定页深链不白屏；齿轮开弹层 |
| 听写 | DIC-001…022、KEY-001…004、VID-001…013、MSK-001…010、CFM-005 | 一词一槽固定宽居中；空格/退格/回车全链路；打字态中性、检查态三色；内联横幅 + 5 秒撤销；视频常驻、控件下方居中；1180 无滚动 |
| 素材库 | HOME-001…012、STA-005/007、CFM-003 | 六态卡与底层事实一致；续读带直达；遮挡入口按钮；删除 5 秒撤销；失败卡重试不重选文件 |
| 导入 | IMP-001…015、STA-006/010 | 选视频即解析；草稿≠解析中；取消回 ready；重试复用文件；三步进度；无遮挡步骤；唯一命令写法 |
| 句单核对 | IMP-007…011、KEY-005/006 | 自动保存 + 5 秒撤销；上一句/下一句/Enter；已核 n/N；拆分 ±100ms；循环/衔接开关常驻 |
| 复盘 | REV-001…010、CFM-004/006 | 三档分布与三处同源；错词整行跳；勾选重练；危险区二次确认；继续听写剩 n |
| 设置 | DIC-006、VID-009/013、A11Y-002 | 播放/判定/数据三组；无模式项；改动即存；听写中改口径下一句生效；焦点陷阱/Esc |
| CLI | IMP-005、STA-006/007 | 9 条路由；协作取消；job 丢失可检测；`cd cli && ./serve.sh` 唯一写法 |

---

## G. 测试策略

### G.1 单测文件处置表

| 测试文件 | 处置 | 说明 |
|---|---|---|
| `web/src/cli/client.test.ts` | 重写 | blob 重传、`phaseToStep`、5s 探针节奏、错误文案 |
| `web/src/core/align.test.ts` | **删除** | 模块删除 |
| `web/src/core/free-text.test.ts` | **删除** | 模块删除 |
| `web/src/core/judge.test.ts` | 重写 | `buildSlots` + `judgeSentence` + D.6 十个边界 |
| `web/src/core/mask-rect.test.ts` | 保留 | 19 例不动 |
| `web/src/core/normalize.test.ts` | 重写 | 删 N3/N4/N5/N9 用例；N1/N2/N6/N7/N8/N10 保留 |
| `web/src/core/session.test.ts` | **新增** | 交词/回退/跳转/判分/撤销/重写/`judges` 计数（约 20 例） |
| `web/src/media/player.test.ts` | 保留 | 21 例 helper 不动 |
| `web/src/components/*.test.ts` | **新增** | `video-zone` 纯 helper（`phaseToStep` 不在此）、`undo-toast` 生命周期、`confirm` 二次确认、`dialog` 焦点陷阱、`slot-input` 缓冲同步（断 `inputEl.value`，L6） |
| `web/src/screens/a2hs.test.ts` | **删除** | 模块删除 |
| `web/src/screens/app-bar.test.ts` | 优化 | +2 例：有历史 back / 无历史回 home |
| `web/src/screens/dictation-view.test.ts` | 重写 | 页眉状态行/横幅/槽区/键位条结构 |
| `web/src/screens/dictation.test.ts` | 重写 | 61→约 35：判分不落库、撤销、下一句落库、进度、设置下一句生效、保存失败重试 |
| `web/src/screens/free-text-input.test.ts` | **删除** | 模块删除 |
| `web/src/screens/free-text-view.test.ts` | **删除** | 模块删除 |
| `web/src/screens/home-view.test.ts` | 重写 | 六态、续读带、遮挡入口、工具行、空态 |
| `web/src/screens/home.test.ts` | 重写 | 删除撤销、blob 重传、轮询停表 |
| `web/src/screens/import.test.ts` | 批 1 保留；批 2 重写 | 批 1 import 未动 |
| `web/src/screens/review-view.test.ts` | 重写 | 三档聚合、错词本、retryIds、导出 payload |
| `web/src/screens/review.test.ts` | **新增** | 勾选重练、危险区确认、继续听写剩 n |
| `web/src/screens/sentences-edit.fwin.test.ts` | **删除** | 模块删除 |
| `web/src/screens/sentences-edit.state.test.ts` | 重写 | 已核推导、自动保存撤销快照 |
| `web/src/screens/sentences-edit.view.test.ts` | 重写 | 目录行/编辑面板/拆分面板 |
| `web/src/screens/settings-view.test.ts` | 重写 | 播放/判定/数据三组、严格模式 |
| `web/src/screens/slots.test.ts` | **删除** | 模块删除 |
| `web/src/screens/verdict.view.test.ts` | **删除** | 模块删除 |
| `web/src/storage/db.test.ts` | 重写 | v2 store/索引 |
| `web/src/storage/repo.test.ts` | 重写 | outcome 记账、`resetSegments`、文本变更重置、v2 契约 roundtrip |
| `web/src/styles/components/slot-input.test.ts` | 重写 | 只钉三条：槽宽公式 `calc(max(var(--n) * 0.82em, 1.1em) + 8px)`、`.slots` safe center 且可换行、检查态不改变槽宽 |
| `web/src/styles/screens/dictation-thumb.test.ts` | **删除** | 拇指区删除 |
| `web/src/styles/screens/home-go-row.test.ts` | 重写 | 新 `.go` 行按钮不裁字（若新卡无需则删除） |
| `web/src/legacy-guard.test.ts` | **新增** | G.4 禁用词扫描 |

### G.2 E2E 用例从旧到新的映射（按 11 组）

| 旧组 | 旧用例 | 处置 | 新用例（要点） |
|---|---|---|---|
| **A** 启动路由 | A1–A4 | 改 | A1 `#view`；A2 title；A3 路由 title；A4 未知路由回 home；A5 旧判定页深链回 home（NAV-006） |
| **B** 种子+素材库 | B1–B3 | 改 | B1 v2 种子写入；B2 卡片文件名；B3 六态 chip（等待/解析中/失败/待核对/进行中/已完成）；B4 续读带「继续 · 第 N 句」；B5 遮挡区入口按钮（已设对勾）；B6 删除 → 5 秒撤销恢复 |
| **C0** 槽位零重排 | C0-1…C0-10 | 改 | 去掉「切整句模式」（已是唯一模式）；保留首槽左缘恒定、槽宽公式、`.tw` 裁切滚尾、宽字母短词不裁切、交词前后布局静止 |
| **C1** 整句键盘 | C1-1…C1-8 | 改 | 无 `.thumb-zone`；键位提示条随态切换；回车=判分；检查态回车=下一句；检查态退格=重写首错词；回退编辑态断 `inputEl.value`（L6）；点槽回改 |
| **C** 旧 cloze | C1–C15 | **删** | 全组删除（提示链/交卷/确认条/拇指区） |
| **D** 独立判定页 | D1–D7 | **删 → 新 D 组** | 新 D：内联横幅（通过/未通过 + 对/错/漏计数）、5 秒撤销入口、撤销恢复打字态、下一句清横幅、进度 n/N 同步 |
| **E** 复盘 | E1–E5 | 改 | 三档分布与占比；错词整行跳 `#/dictation/:setId/:segId`；勾选重练只重置选中句；「继续听写 · 剩 n 句」；危险区二次确认 |
| **F** 句单编辑 | F1–F3 | 改 | 列表与工具钮；自动保存 + 5 秒撤销；上一句/下一句/Enter 下一句；已核 n/N；拆分 ±100ms；确认句单 |
| **G** 设置 | G1–G3 | 改 | 弹层打开/焦点陷阱/Esc；播放档位（1/2/3/5/∞、300/600/1000/1500、0.75/1/1.25）；判定开关（4 规则 + 严格模式 + 填满自动判分）；**无「听写模式」** |
| **H** 持久化 | H1–H2 | 改 | 刷新后卡片仍在；`segments.outcome`/`attempts`/`settings` 行数不变（v2 schema） |
| **I** Console | I1 | 保留 | 全程无 JS 异常 |
| **新增 F′ 导入** | — | **增** | 选文件即解析（无需第二次点击）；取消立即回 ready 且保留文件；失败重试不弹文件框；草稿态≠解析中；三步进度文案；手动 JSON 兜底；无遮挡区入口（MSK-003） |
| **新增 I′ 遮挡区** | — | **增** | 两入口（听写控制条/素材卡）打开同一弹窗；保存后三处同步；清除后不遮；未设置不遮（MSK-008/009） |

> 导入 E2E 用 **CDP `Fetch` 域拦截 `http://127.0.0.1:8765/*`** 做确定性桩（ping/jobs/result/cancel），不依赖真实 whisper 耗时；另留 1 条真实 serve 冒烟（默认跳过，`DICTBEE_E2E_REAL_CLI=1` 才跑）。

### G.3 CSS 契约测试

| 测试 | 保留的机制 | 钉住的不变量 | 处置 |
|---|---|---|---|
| `web/src/styles/components/slot-input.test.ts` | 正则读 CSS 规则体 | ① `.slot`/`.slot-cur` 宽度公式完全一致：`calc(max(var(--n) * 0.82em, 1.1em) + 8px)` ② `.slots { justify-content: safe center; flex-wrap: wrap }` ③ 检查态（`.slot-ok/.slot-bad/.slot-miss`）不改 width | **已按 HEAD 重写** |
| `dictation-thumb.test.ts` | 正则读 grid/display | 旧两行/三行网格 | **删除** |
| `home-go-row.test.ts` | 正则读 `min-width` | `.go` 行按钮不裁字 | **重写**（新卡若无需则删） |

### G.4 回归门禁：防旧交互残留

1. **`legacy-guard.test.ts`**（纳入 `pnpm test`）：扫描 `web/src/**/*.{ts,css}` + `web/index.html`（排除 `*.test.ts` 与自身），出现以下任一 token 即失败：
   A.10/H.2 已裁决的全部旧交互 token，以及原生 `confirm(` / `alert(` / `prompt(`。具体清单由 `web/src/legacy-guard.test.ts:9`–`:38` 钉住。
2. **E2E A5/D 组**：旧深链回 home；判定内联、无独立页。
3. **code-review 检查表**：DIC-014（无提示/放弃/模式/底部键帽）、MSK-001（两入口）、IMP-013（导入无遮挡步骤）、CFM-001（无原生 confirm）逐条过。
4. **类型层**：删掉的枚举/字段让旧代码编译不过（`given-up`、`AttemptMode` 等不再存在），比 grep 更硬。

### G.5 覆盖目标

| 层 | 目标 |
|---|---|
| 纯函数 | `judgeSentence`/`session`/`normalize`/`mask-rect`/`player helper` 分支覆盖 ≥ 90% |
| 仓储 | `saveAttempt` 三档 × 失败重试、`resetSegments`、文本变更重置、级联删、v2 roundtrip |
| 控制器 | dictation 判分不落库/撤销/下一句、home 删除撤销/blob 重传、import 状态机、sentences 自动保存、review 勾选重练 |
| E2E | 11 组全绿 + 导入/遮挡两组新增；1180×820 无页面滚动（A07） |

---

## H. 风险与未决项

### H.1 Top 5 风险与缓解

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| 1 | **槽宽/零重排回归（L5）**：听写页重写最容易动到 `.slot` 宽度公式与居中行为 | 每敲一字整行重排、光标漂移（历史 bug） | HEAD 宽度公式为 `calc(max(var(--n) * 0.82em, 1.1em) + 8px)`；CSS 契约测试钉死；E2E C0 逐键量首槽坐标；三档视口截图核对 |
| 2 | **键盘/焦点/缓冲回归（L6、DIC-021）**：隐藏 input + 多路径写缓冲 | 回退后一敲字整词被删、焦点丢失 | `setBuffer()` 唯一入口同步 `state + inputEl.value + 重绘`；单测断 `inputEl.value`；E2E C1 真实键盘回退编辑态；点非交互区不夺焦 |
| 3 | **批 1 并行写集接口漂移**：7 个写集（1a 3 个 + 1b 4 个），components/core/storage 接口若实现偏差 | 集成期大量返工 | 本计划 B.3/C.2/D.1 把签名写死；1a 先落地接口、1b 再写屏；verifier 先 `typecheck` 再跑测；code-reviewer 查跨层 import |
| 4 | **契约 v2 打断真实解析**：Web 校验器与 CLI 同时改 options | 导入失败、E2E 红 | 两端同一批改；夹具 v2；CLI unittest 全量；E2E 导入组先用 Fetch 桩，再跑 1 条真实 serve 冒烟 |
| 5 | **范围蔓延**：方向 B 设计稿含规范未要求的「双语翻译 / 备份导出 / 手机 tabbar」 | 工期与数据模型膨胀 | 明确列入 H.2-Q6/Q7 不做；code-reviewer 对超范围实现直接驳回 |

### H.2 裁决记录

| # | 事项 | 本计划处理 | 状态 |
|---|---|---|---|
| Q1 | 三档成绩口径 | **已采纳**：一次过 / 重写后过 / 未通过，落 `outcome` 字段 | 已确认 |
| Q2 | `design/dictation/*` 旧原型 14 文件 | 删除 | 已拍板：删除 |
| Q3 | PWA / A2HS（manifest + a2hs.ts） | 删除 | 已拍板：删除 |
| Q4 | 归一化规则收敛为 4 条开关（删缩写展开 / 口语 / 填充词 / 数字等价） | N1/N10 常开，N2/N6/N7/N8 可开关且默认全开；strict 是瞬时口径 | 已拍板：采纳 |
| Q5 | 重练是否清空该句历史 attempts | 清空（`resetSegments` 删 attempts + outcome=null） | 已拍板：采纳 |
| Q6 | 设计稿「双语翻译 / 备份导出」 | 本轮不做 | 已确认：不做 |
| Q7 | 设计稿手机底部 tabbar | 不实现（PC-only） | 已确认：不做 |
| Q8 | 句单「已核 n/N」口径 | 取「当前句序号」推导（当前句之前 = 已核），不新增持久化字段 | 已确认 |

### H.3 派发前提醒（总管）

- 原提醒「派发前先确认工作区未提交改动」**已处理（历史记录）**：总管已在派发前完成工作区核对并取得用户确认。
- 回归基线静态计数与 `AGENTS.md` 记载不一致（Web 488 vs 491；E2E 约 81 vs 79）。以实施后的**运行结果**为准，不用静态数对账。

---

## References

| 类别 | 路径 |
|---|---|
| 侦察报告 | `/tmp/dictbee-recon/report.md`（§1 模块清单、§3 废弃候选、§4 IDB、§5 CLI、§6 测试耦合、§7 DOM 钩子、§8 纯函数资产） |
| 交互规范 | `docs/design/interaction-spec.md`（NAV `:43`–`:48`、BTN `:56`–`:70`、DIC `:74`–`:93`、STA `:97`–`:115`、CFM `:118`–`:128`、KEY `:132`–`:144`、VID `:148`–`:163`、MSK `:168`–`:178`、HOME `:182`–`:192`、IMP `:200`–`:212`、REV `:220`–`:229`、RWD `:235`–`:246`、TXT `:250`–`:262`、A11Y `:266`–`:278`、附录 B `:300`–`:311`） |
| 方向 B 设计 | `design/redesign/direction-b/index.html:500`–`:560`（交互约定）、`:596`–`:621`（改动点）、`:627`–`:680`（四屏职责）；`dictation.html:526`–`:660`；`home.html:737`–`:835`；`import.html:194`–`:240`；`sentences-edit.html:240`–`:340`；`review.html:120`–`:205`；`settings.html:147`–`:213`；`tokens.css:1`–`:80` |
| 现行契约 | `docs/design/mvp.md` §2 `:66`–`:117`、§3 `:119`–`:193`、§4.6 `:250`–`:267`、§5 `:268`–`:323`、§6 `:325`–`:417` |
| 现行实现 | `web/src/main.ts:19`–`:43`、`router.ts:30`–`:46`、`storage/db.ts:9`–`:119`、`storage/repo.ts:159`–`:259`、`storage/settings.ts:10`–`:31`、`screens/dictation.ts:124`–`:570`/`:801`–`:1018`、`screens/dictation-view.ts:45`–`:199`、`screens/home.ts:64`–`:82`/`:393`–`:412`、`screens/import.ts:33`–`:88`/`:198`–`:320`/`:387`–`:432`、`screens/sentences-edit.ts:518`–`:582`、`screens/review.ts:140`–`:172`、`screens/review-model.ts:87`–`:94`/`:182`–`:207`、`core/judge.ts:26`–`:124`、`core/normalize.ts:12`–`:199`、`core/sentences.ts:28`–`:177`、`media/player.ts:19`–`:75`/`:411`–`:420` |
| CLI | `cli/dictbee_cli/server.py:40`–`:56`/`:128`–`:201`/`:290`–`:337`、`contract.py:15`–`:75`、`dictbee_prep.py:64`–`:103`/`:235`–`:265`、`split.py:261`–:`291` |
| 记忆库 | `dictbee-ledger-memory/LESSONS.md`（L3/L4/L5/L6/E2/E8/E10）、`DECISIONS.md:20`–`:30` |

## I. 勘误记录

> 下表只保留历史原文，用于说明计划文档与 HEAD 的偏差；现行裁决以表内“现文”为准。

| 日期 | 位置 | 原文 → 现文 | 依据 |
|---|---|---|---|
| 2026-12-25 | §G.3 CSS 契约测试 | `.slot`/`.slot-cur` 宽度公式由 `calc(var(--n) * 0.62em + 8px)` 改为 `calc(max(var(--n) * 0.82em, 1.1em) + 8px)`；`.slots` 由不换行改为 `safe center` + 换行；测试名/位置改为 `web/src/styles/components/slot-input.test.ts` | `web/src/styles/components/slot-input.css:2`、`:29`–`:30`、`:44`–`:45`；grep `0.82em web/src/**/*.test.ts` |
| 2026-12-25 | §H.1 风险 1 | 缓解中的宽度公式同步改为 `calc(max(var(--n) * 0.82em, 1.1em) + 8px)` | 同上 |
| 2026-12-25 | §B.4 依赖方向 | 补 `media/mask-editor.ts → components/dialog.ts` 文档化例外及理由 | `web/src/media/mask-editor.ts:23`；`web/src/legacy-guard.test.ts:97`–`:105` |
| 2026-12-25 | §A.9 旧原型 | `design/dictation/*` 由“12 文件、建议删除”改为“14 文件、批 3 已删除” | Git staged deletion 列出 14 个该目录文件 |
| 2026-12-25 | §F.4 批 3 写集 | 原 `WS-3A` 拆为契约文档 `WS-3A1` 与产品文档 `WS-3A2`；完整登记 `WS-3B` 清理、`WS-3C` 守卫/缺口测试与终审修复；manifest 与 import mock 分别已在批 1 / 批 2 删除 | 当前批 3 派发写集；`git status` 与目录核对 |
| 2026-12-25 | §A.2 壳 | 原“theme-color 改纸色 token”改为“批 3 删除两条 theme-color meta”；深浅色由 tokens 随系统切换 | `web/index.html:3`–`:30`；Q3 已拍板删除 PWA 安装入口 |
| 2026-12-25 | §H.2 / §H.3 | Q1/Q6/Q7/Q8 标为已确认；Q2 删除、Q3 删除、Q4 采纳、Q5 采纳标为已拍板；派发前工作区提醒标为已处理 | 2026-12-24/25 ledger 决策；当前批 3 前提 |
| 2026-12-25 | §G.1 单测处置 | `web/src/styles/screens/dictation-slots.test.ts` 与“不换行”改为 `web/src/styles/components/slot-input.test.ts` 与“safe center 且可换行”，三条不变量与 §G.3 一致 | 依据同 §G.3 |
| 2026-12-27 | §C.4 不变量 4 | 「文本变更重置成绩」作废——用户 2026-12-27 拍板听写记录只增不删 | 批 4 · 用户 2026-12-27 拍板 |
| 2026-12-27 | §D.4 / H.2-Q5 | 「重练清空 attempts」作废——同上；Q5 结论反转 | 批 4 · 用户 2026-12-27 拍板 |
