# DictBee 重构前只读盘点报告

盘点日期：2026-12-25；仓库 HEAD：`master`。本报告只盘点事实，不做保留/删除决策。所有路径以仓库根为基准。

## 0. 目标态基准摘要

| 事实 | 证据 |
|---|---|
| 流程固定为素材库 → 导入 → 句单核对 → 听写 → 整句判分 → 复盘 | `docs/design/interaction-spec.md:11` |
| hash 路由必须保持 `#/home`、`#/import`、`#/sentences/:setId`、`#/dictation/:setId`、`#/review/:setId`；未知路由回 home | `docs/design/interaction-spec.md:44` |
| 听写采用单一键盘驱动整句判分；一词一槽；回车或填满后一次性判分 | `docs/design/interaction-spec.md:74` |
| 打字期中性、判分后才出现红/绿/琥珀；不提供提示操作、退出作答、额外模式、底部键帽条 | `docs/design/interaction-spec.md:85`–`docs/design/interaction-spec.md:87` |
| 视频区常驻、不可折叠、无背景卡/提示 chip；控件在画面下方一行居中 | `docs/design/interaction-spec.md:87`, `docs/design/interaction-spec.md:150`–`docs/design/interaction-spec.md:154` |
| 判定内联在听写页；`#/verdict` 只允许作为深链兼容处理，不进入主动菜单 | `docs/design/interaction-spec.md:45` |
| 成绩口径为一次过 / 重写后过 / 未通过，规范标注“待确认” | `docs/design/interaction-spec.md:31`, `docs/design/interaction-spec.md:220` |
| 只支持 PC 三档 1180×820、1440×900、1920×1080 | `docs/design/interaction-spec.md:235` |
| 遮挡区默认不遮；入口只允许听写页控制条与素材卡，不允许导入页步骤 | `docs/design/interaction-spec.md:191`–`docs/design/interaction-spec.md:213` |
| 方向 B 视觉明确移除提示阶梯、模式切换、底部操作条；视频常驻；成绩口径变更 | `design/redesign/direction-b/index.html:596`–`design/redesign/direction-b/index.html:612` |
| 方向 B 保持流程、真实数据口径、固定槽宽、遮挡两入口、单顶栏、底部 20px | `design/redesign/direction-b/index.html:616`–`design/redesign/direction-b/index.html:621` |

## 1. 模块清单

### 1.1 壳与路由

| 文件 | 行数 | 职责 | 导出符号 | fan-in | 测试覆盖 |
|---|---:|---|---|---|---|
| `web/index.html` | 36 | 应用壳：单 `header.app-bar`、`#bar-lead/#bar-slot`、设置齿轮、`#view` 容器，并加载 `src/main.ts` | 无 | 被 Vite 入口加载；`main.ts:40` 查 `#view`，`settings-panel.ts:141` 查 `#settings-btn` | E2E A1 查 `#view`、G1 查设置面板 |
| `web/src/main.ts` | 43 | 静态引入全局 CSS；注册路由、捕获 A2HS、初始化 app-bar 与设置面板；DEV 注入 dev 屏 | 无 | 无 | 无直接单测；E2E A 组启动验证 |
| `web/src/router.ts` | 46 | hash pattern 匹配、`document.title`、未知路由重定向 home | `RouteParams`, `View`, `Route`, `startRouter`（`web/src/router.ts:6`–`web/src/router.ts:30`） | `main.ts`, `dev-free-text.ts`, `dev-player.ts`, `dictation.ts`, `review.ts`, `verdict.ts` | 无直接单测；E2E A3/A4 |
| `web/src/screens/app-bar.ts` | 109 | 单顶栏槽位读写、`data-ref` 双落点查询、顶栏 `data-act` 委托 | `DEFAULT_BAR_CONTENT`, `setBarLead`, `setBarContent`, `resetBar`, `barQuery`, `BarActHandler`, `setBarActHandler`, `barActTarget`（`web/src/screens/app-bar.ts:28`–`web/src/screens/app-bar.ts:82`） | `main.ts`, dictation/review/sentences-edit/verdict | `app-bar.test.ts` 8 例，纯函数/最小桩 |
| `web/src/screens/settings-panel.ts` | 181 | 设置弹层控制器：读/写 settings、焦点陷阱、Esc、广播 `SETTINGS_EVENT` | `initSettingsPanel`（`web/src/screens/settings-panel.ts:140`） | `main.ts` | 无直接控制器单测；`settings-view.test.ts` 10 例覆盖模板 |
| `web/src/screens/settings-view.ts` | 131 | 设置面板纯模板与规则 patch：听写、循环、判定规则 | `SETTINGS_EVENT`, `LOOP_TIMES`, `LOOP_GAPS`, `RULE_META`, `ruleRowsHtml`, `segGroupHtml`, `applyRulePatch`, `shellHtml`, `panelHtml`（`web/src/screens/settings-view.ts:1`–`web/src/screens/settings-view.ts:80`） | dictation/verdict/settings-panel | `settings-view.test.ts` 10 例，HTML 字符串 + 纯逻辑 |

### 1.2 screens 全量非测试文件

fan-in 只列真实 import；覆盖列只列静态或动态导入该文件的单测及用例数。

| 文件 | 行数 | 职责 | 导出符号（代表） | fan-in | 覆盖 |
|---|---:|---|---|---|---|
| `screens/a2hs.ts` | 75 | PWA/A2HS 安装事件与入口形态判定 | `captureInstallPrompt`, `installEntryOf`, `currentInstallEntry` 等（`screens/a2hs.ts:19`–`screens/a2hs.ts:66`） | `main.ts`, `home-view.ts`, `home.ts` | `a2hs.test.ts` 5 |
| `screens/home.ts` | 413 | 素材库编排：列表、解析任务轮询/补结果、删除、导出 | `PARSE_MISS_LIMIT`, `homeView`（`screens/home.ts:24`, `screens/home.ts:57`） | `main.ts` | `home.test.ts` 10 动态导入 |
| `screens/home-view.ts` | 320 | 素材库纯模板：六态卡、侧栏、A2HS 入口 | `CardModel`, `HomeState`, `template`（`screens/home-view.ts:20`–`screens/home-view.ts:34`） | `home.ts` | `home-view.test.ts` 20 |
| `screens/import.ts` | 527 | 导入编排：选文件、草稿、CLI 探针/轮询/取消、手动 JSON、遮挡区编辑 | `Step`, `Summary`, `State`, `isNakedAnchor`, `skipPlayerRender`, `importScreen`（`screens/import.ts:33`–`screens/import.ts:90`） | `main.ts`, `import.view.ts` | `import.test.ts` 12 |
| `screens/import.view.ts` | 193 | 导入页纯模板与格式化：步骤、player、ready/parsing/done、mask row | `stepsHtml`, `playerHtml`, `cardHtml` 等（`screens/import.view.ts:10`–`screens/import.view.ts:177`） | `import.ts` | `import.test.ts` 12 |
| `screens/import.mock.ts` | 52 | DEV-only 走查 mock，不进产品路由 | `DevMock`, `applyDevMock`（`screens/import.mock.ts:16`–`screens/import.mock.ts:32`） | 动态由 `import.ts:515` 引入 | 无 |
| `screens/sentences-edit.ts` | 841 | 句单核对编排：列表、行编辑、拆并、时间轴、浮窗、导出/确认 | `sentencesEditScreen`（`screens/sentences-edit.ts:819`） | `main.ts` | 无直接；子模块有测 |
| `screens/sentences-edit.view.ts` | 361 | 句单核对纯模板：课程条、时间轴、行/面板、视频浮窗 | `EditState`, `screenHtml`, `timelineBlocks`, `fwinHtml` 等（`screens/sentences-edit.view.ts:16`–`screens/sentences-edit.view.ts:132`） | `sentences-edit.ts`, state 测试 | `sentences-edit.view.test.ts` 5；state 测试也引用 |
| `screens/sentences-edit.state.ts` | 115 | 句单编辑纯状态/试听区间/撤销提示 | `loopPlanOf`, `auditionRangeOf`, `collapsedPanel`, `saveNotice` 等（`screens/sentences-edit.state.ts:11`–`screens/sentences-edit.state.ts:110`） | `sentences-edit.ts`, audition | `sentences-edit.state.test.ts` 16 |
| `screens/sentences-edit.audition.ts` | 78 | 拆句/边界试听播放控制器封装 | `Audition`（`screens/sentences-edit.audition.ts:12`） | `sentences-edit.ts` | 无直接 |
| `screens/sentences-edit.fwin.ts` | 100 | 视频浮窗矩形约束/预设/默认位置纯函数 | `clampRect`, `presetRect`, `defaultRect`, `videoRect`（`screens/sentences-edit.fwin.ts:20`–`screens/sentences-edit.fwin.ts:95`） | `sentences-edit.ts`, view | `sentences-edit.fwin.test.ts` 10 |
| `screens/sentences-edit.io.ts` | 31 | 导出下载与确认句单后路由 | `exportAndDownload`, `confirmAndGo`（`screens/sentences-edit.io.ts:6`–`screens/sentences-edit.io.ts:21`） | `home.ts`, `sentences-edit.ts` | `home.test.ts` mock/覆盖导出分支 |
| `screens/dictation.ts` | 1144 | 听写编排：双模式挂载、播放器、遮挡、交卷/下一句、Chrome patch、设置监听 | `dictationView`, `newFreeSlotsSession`, `judgeFreeSlots`, `FreeTextSlotsInput` 等（`screens/dictation.ts:707`–`screens/dictation.ts:1031`） | `main.ts` | `dictation.test.ts` 61 动态导入 |
| `screens/dictation-view.ts` | 200 | 听写页纯模板：顶栏、视频控制、旧拇指区、free-text 槽区 | `barHtml`, `template`, `freeSlotsHtml` 等（`screens/dictation-view.ts:41`–`screens/dictation-view.ts:169`） | `dictation.ts` | `dictation-view.test.ts` 21 |
| `screens/slots.ts` | 415 | 旧 cloze 逐词会话模型与 `ClozeInput` DOM 组件，含 H2/H3 | `newSession`, `submitWord`, `useH2`, `useH3`, `ClozeInput`（`screens/slots.ts:24`–`screens/slots.ts:245`） | `dictation.ts` | `slots.test.ts` 39 |
| `screens/free-text-input.ts` | 179 | 独立 `FreeTextInput` 组件，用于 dev 屏；生产听写另用 `dictation.ts` 内组件 | `FreeTextInput`（`screens/free-text-input.ts:64`） | `dev-free-text.ts` | `free-text-input.test.ts` 9 |
| `screens/free-text-view.ts` | 75 | 整句 DP diff/图例/foot 纯模板 | `alignOpsHtml`, `footHtml`, `legendChipsHtml`（`screens/free-text-view.ts:15`–`screens/free-text-view.ts:42`） | `dictation.ts`, `free-text-input.ts` | `free-text-view.test.ts` 9 |
| `screens/verdict.ts` | 396 | 独立判定页编排：attempt 读取、答案改写、重写、next/review | `verdictScreen`（`screens/verdict.ts:325`） | `main.ts` | 无直接；view 有测 |
| `screens/verdict.view.ts` | 409 | 判定页纯模板：徽章、提示用量、槽位回顾、动作区 | `badgeOf`, `slotReviewHtml`, `screenHtml` 等（`screens/verdict.view.ts:56`–`screens/verdict.view.ts:374`） | `verdict.ts` | `verdict.view.test.ts` 15 |
| `screens/review.ts` | 235 | 复盘编排：聚合、导出、重练、危险清除 | `reviewView`（`screens/review.ts:170`） | `main.ts` | 无直接 |
| `screens/review-view.ts` | 202 | 复盘纯模板：分布、提示用量、错词/错句、存储卡 | `leadHtml`, `barHtml`, `screenHtml`（`screens/review-view.ts:29`–`screens/review-view.ts:174`） | `review.ts` | 无直接；`review-view.test.ts` 测 model |
| `screens/review-model.ts` | 279 | 复盘纯模型：三档、错词本、最难题、导出 payload | `tierOf`, `aggregateReview`, `wrongWordsCsv`, `buildExportPayload`（`screens/review-model.ts:21`–`screens/review-model.ts:230`） | `review.ts`, view | `review-view.test.ts` 17 |
| `screens/dev-player.ts` | 345 | DEV-only `#/dev/player` 播放器验收屏 | `devPlayerView`（`screens/dev-player.ts:124`） | `main.ts` DEV 动态 | 无 |
| `screens/dev-free-text.ts` | 89 | DEV-only `#/dev/free-text` 整句输入验收屏 | `devFreeTextView`（`screens/dev-free-text.ts:13`） | `main.ts` DEV 动态 | 无 |

### 1.3 core / media / storage / CLI client

| 文件 | 行数 | 职责 | 导出符号 | fan-in | 覆盖 |
|---|---:|---|---|---|---|
| `core/types.ts` | 105 | 判定/槽位/遮挡核心类型 | `Token`, `NormRules`, `AlignOp`, `Slot`, `WordAttempt`, `AttemptJudge`, `MaskRect` 等（`core/types.ts:8`–`core/types.ts:99`） | core/media/screens/storage 共 25 文件 | 类型层被多个测试 import |
| `core/normalize.ts` | 200 | N1–N10 归一化、规则、token/key | `DEFAULT_NORM_RULES`, `resolveRules`, `normalize`, `tokenize`, `tokenKey`（`core/normalize.ts:13`–`core/normalize.ts:195`） | core/screens/storage 共 15 文件 | `normalize.test.ts` 42 |
| `core/align.ts` | 62 | 词级 DP 对齐 | `alignWords`（`core/align.ts:13`） | `judge.ts` | `align.test.ts` 14 |
| `core/judge.ts` | 125 | 槽位生成、槽判、整句判、attempt 聚合 | `buildSlots`, `judgeSlot`, `judgeAttempt`, `judgeFreeText`, `computeFirstTryPass`（`core/judge.ts:26`–`core/judge.ts:121`） | free-text/dictation/review/slots/verdict/repo | `judge.test.ts` 29；`slots.test.ts` 39 |
| `core/free-text.ts` | 102 | 整句自由输入结果到 WordAttempt 的纯转换 | `opsToWordAttempts`, `FreeTextJudge`, `judgeFreeTextAttempt`（`core/free-text.ts:29`–`core/free-text.ts:76`） | dictation/free-text/dev 屏 | `free-text.test.ts` 10 |
| `core/sentences.ts` | 178 | 句单 JSON v1 契约与 Web 侧校验 | `SentenceJson`, `Sentence`, `validateSentenceJson`（`core/sentences.ts:9`–`core/sentences.ts:116`） | screens/storage 共 9 文件 | `repo.test.ts` 56 中大量契约/roundtrip |
| `core/mask-rect.ts` | 133 | 遮挡区归一化/contain 映射纯函数 | `containContentBox`, `maskRectToPx`, `normalizeMaskRect`, `clampMaskRect`（`core/mask-rect.ts:14`–`core/mask-rect.ts:130`） | mask-editor/dictation/repo | `mask-rect.test.ts` 19 |
| `media/player.ts` | 433 | `SegmentPlayer`：媒体节点复用、A/B 区间、循环、气口、速率 | `SegmentPlayer`, `clampRate`, `normalizeRange`, `shouldPauseSync`, `needsSeek`（`media/player.ts:19`–`media/player.ts:75`） | dictation/verdict/sentences-edit/dev-player | `player.test.ts` 21 只测纯 helper |
| `media/mask-editor.ts` | 401 | 遮挡区弹窗 DOM 组件：手柄/拖拽/保存清除 | `mountMaskEditor`, `MaskEditorHandle`（`media/mask-editor.ts:49`–`media/mask-editor.ts:57`） | dictation/import | 无单测；`import.test.ts` mock |
| `cli/client.ts` | 268 | serve HTTP 客户端、地址探测、错误人话化 | `ping`, `startParse`, `getJob`, `getJobResult`, `cancelJob`, `listJobs`（`cli/client.ts:129`–`cli/client.ts:265`） | home/import | `client.test.ts` 11 |
| `storage/db.ts` | 249 | IndexedDB 连接、schema、事务与通用行 API、探针 | `DB_NAME`, `STORE`, row types, `withTransaction`, `probeStorage`（`storage/db.ts:9`–`storage/db.ts:234`） | screens/storage 共 17 文件 | `db.test.ts` 3；repo.test 56 |
| `storage/common.ts` | 208 | repo/editing 共享校验、行生成、建课、级联删 | `RepoError`, `pairingWarnings`, `createSetAndSegments`, `recountPartMarks`（`storage/common.ts:11`–`storage/common.ts:181`） | repo/editing | `repo.test.ts` 56 |
| `storage/editing.ts` | 347 | 句文本/边界、重练、拆并、重导、导出 | `updateSegmentText`, `updateSegmentBoundary`, `splitSegment`, `mergeSegments`, `reimportSet`, `exportSetJson`（`storage/editing.ts:32`–`storage/editing.ts:313`） | repo re-export | `repo.test.ts` 56 |
| `storage/repo.ts` | 288 | 公开仓储 API：媒体草稿、课程、attempt、状态、删除 | `saveMediaDraft`, `importCourse`, `getCourse`, `saveAttempt`, `nextSegment`, `deleteMedia`（`storage/repo.ts:64`–`storage/repo.ts:275`） | screens 共 15 文件 | `repo.test.ts` 56 |
| `storage/settings.ts` | 56 | settings KV 默认值/读/写 | `SettingsRecord`, `DEFAULT_SETTINGS`, `getSettings`, `setSetting`（`storage/settings.ts:10`–`storage/settings.ts:50`） | repo re-export | `repo.test.ts` 5 个 settings 用例 |

### 1.4 styles

| 文件 | 行数 | 职责 | fan-in | 测试 |
|---|---:|---|---|---|
| `styles/tokens.css` | 157 | 颜色/字号/间距等 token | `main.ts:1` | 无 |
| `styles/app.css` | 392 | 全局壳、按钮、卡、app-bar、通用 chip | `main.ts:2` | 无 |
| `styles/screens/home.css` | 206 | 素材库样式，含 `.go` 行防裁字 | `main.ts:3` | `home-go-row.test.ts` 4 |
| `styles/screens/import.css` | 161 | 导入页样式 | `import.ts:12` | 无 |
| `styles/screens/sentences-edit.css` | 244 | 句单核对样式 | `sentences-edit.ts:12` | 无 |
| `styles/screens/dictation.css` | 265 | 听写布局/槽宽/拇指区/折叠态 | `dictation.ts:35` | `dictation-slots.test.ts` 6；`dictation-thumb.test.ts` 6 |
| `styles/screens/verdict.css` | 148 | 独立判定页样式 | `verdict.ts:13` | 无 |
| `styles/screens/review.css` | 87 | 复盘样式 | `review.ts:12` | 无 |
| `styles/screens/settings.css` | 172 | 设置弹层样式 | `settings-panel.ts:10` | 无 |
| `styles/screens/dev-player.css` | 69 | DEV 播放器/整句 Dev 样式 | `dev-player.ts:8`, `dev-free-text.ts:8` | 无 |
| `styles/mask-editor.css` | 68 | 遮挡区弹窗样式 | `mask-editor.ts:23` | 无 |

## 2. 依赖图摘要与共享件矩阵

### 2.1 screens → 基础层

| screen/编排 | core | storage | media | CLI client |
|---|---|---|---|---|
| home | `sentences.ts:26`, `a2hs.ts:25` | `repo.ts:28` | 无 | `client.ts:23` |
| import | `types.ts:26`, `sentences.ts:27` | `repo.ts:30` | `mask-editor.ts:29` | `client.ts:13` |
| sentences-edit | 无直接 core；view/state 用类型与 player | `repo.ts:17` | `player.ts:11`/audition | 无 |
| dictation | `free-text.ts`, `judge.ts`, `mask-rect.ts`, `normalize.ts`, `types.ts`（`dictation.ts:27`–`dictation.ts:36`） | `repo.ts:39` | `mask-editor.ts:37`, `player.ts:38` | 无 |
| verdict | `judge.ts`, `types.ts`（`verdict.view.ts:11`–`verdict.view.ts:13`） | `repo.ts:15`, `db.ts:14` | `player.ts:18` | 无 |
| review | `types.ts`, judge 间接经 model | `repo.ts:15`, `db.ts:14` | 无 | 无 |
| settings-panel | `normalize.ts`, `types.ts`（`settings-panel.ts:11`–`settings-panel.ts:12`） | `repo.ts:13` | 无 | 无 |
| dev-player/dev-free-text | sentences/free-text/normalize/types | repo/db | player | 无 |

### 2.2 跨屏共享件使用矩阵

| 共享件 | home | import | sentences-edit | dictation | verdict | review | settings |
|---|---|---|---|---|---|---|---|
| `app-bar.ts` | 只经 main reset；不 set content | 无 | `sentences-edit.ts:15` | `dictation.ts:39` | `verdict.ts:14` | `review.ts:14` | 无 |
| `settings-view.ts` / `SETTINGS_EVENT` | 无 | 无 | 无 | `dictation.ts:42` | `verdict.ts:18` | 无 | panel/view |
| `slots.ts` | 无 | 无 | 无 | `dictation.ts:34` | 无 | 无 | 无 |
| `verdict.view.esc` | 无 | 无 | 无 | 无 | verdict.view 内部；未跨屏复用 | 无 | 无 |
| 公共 CSS `.btn/.icon-btn/.chip/.card/.seg` | home/view | import/view | sentences/view | dictation/view | verdict/view | review/view | settings/view |
| `tokens.css/app.css` | `main.ts:1`–`main.ts:3` 全局加载 | 同左 | 同左 | 同左 | 同左 | 同左 | 同左 |
| `SentenceJson`/`validateSentenceJson` | `home.ts:26` | `import.ts:27` | io/state | 无 | 无 | 无 | 无 |
| `SegmentPlayer` | 无 | 无 | audition/state | `dictation.ts:38` | `verdict.ts:18` | 无 | 无 |
| `mountMaskEditor` | 无 | `import.ts:29` | 无 | `dictation.ts:38` | 无 | 无 | 无 |

## 3. 按新规范已废弃 / 需重写候选（只列事实）

规范依据：提示阶梯删除见 `interaction-spec.md:307`；放弃删除见 `:308`；双模式删除见 `:309`；独立判定页处理见 `:314`；视频不可折叠见 `:88`；底部键帽/按钮删除见 `:87`；导入遮挡步骤删除见 `:213`；PC-only 见 `:312`。

| # | 候选 | 现状证据 | 依赖方 | 测试耦合 |
|---|---|---|---|---|
| 1 | H2/H3/H4 提示、peek、`hintsUsed`、`hintLevel` | 模型字段 `slots.ts:34`–`slots.ts:37`；H2/H3 函数 `slots.ts:148`–`slots.ts:172`；按钮 `dictation-view.ts:137`–`dictation-view.ts:139`；提交载荷 `dictation.ts:806`–`dictation.ts:817`；IDB `db.ts:88`–`db.ts:90`, `db.ts:77`；复盘统计 `review-model.ts:182`–`review-model.ts:186` | `dictation.ts`, `verdict.view.ts:66`–`verdict.view.ts:148`, `review.ts/model`, `storage/repo.ts:176`–`storage/repo.ts:223` | `slots.test.ts:169`–`slots.test.ts:225`; `dictation.test.ts:597`–`dictation.test.ts:767`; `review-view.test.ts:100`–`review-view.test.ts:106`; `verdict.view.test.ts:111`–`verdict.view.test.ts:131`; `repo.test.ts` H4/given-up 用例 |
| 2 | 放弃 / `given-up` | 状态枚举 `db.ts:25`；repo 状态流转 `repo.ts:176`–`repo.ts:186`；verdict UI `verdict.view.ts:352`–`verdict.view.ts:357`；复盘三档 `review-model.ts:87`–`review-model.ts:92`, `review-view.ts:116`–`review-view.ts:122` | repo/saveAttempt/nextSegment、review、verdict、E2E D4 | `repo.test.ts:883` given-up reset；`review-view.test.ts:106`; `verdict.view.test.ts:232`; E2E D4 `acceptance.mjs:375` |
| 3 | cloze 逐词即时判 vs free-text 整句判并存 | `AttemptMode='cloze'|'free-text'` `db.ts:27`；按 `defaultMode` 挂载 `dictation.ts:1129`；cloze 交卷 `dictation.ts:801`–`dictation.ts:820`；free-text 下一句 `dictation.ts:859`–`dictation.ts:899` | dictation、slots/free-text-view、repo、settings | `dictation.test.ts:335` 起 61 例大范围覆盖双模式；`slots.test.ts` 39；E2E C0/C1/C 组 |
| 4 | 独立 `#/verdict` 页 | 路由 `main.ts:26`；屏 `verdict.ts:325`；cloze/free-text 末句跳转 `dictation.ts:820`, `dictation.ts:898` | main/dictation/review 回流 | `dictation.test.ts:692`–`dictation.test.ts:861`; `verdict.view.test.ts` 15；E2E C15/D1–D7 |
| 5 | 设置项“听写模式” | UI `settings-view.ts:99`–`settings-view.ts:104`; 写入 `settings-panel.ts:80`–`settings-panel.ts:82`; 存储默认 `settings.ts:17`, `settings.ts:28` | dictation mountInput、E2E 模式切换 | `settings-view.test.ts`; `dictation.test.ts:725`–`dictation.test.ts:756`; E2E G3/C0/C1/C |
| 6 | `autoSubmit` 的旧语义与提示相关设置 | `settings.ts:14`–`settings.ts:19`; UI “自动交卷” `settings-view.ts:95`–`settings-view.ts:98`; cloze 完成触发 `dictation.ts:830`–`dictation.ts:835` | dictation/settings/verdict autoReplay | `dictation.test.ts` D6/设置监听；`settings-view.test.ts` |
| 7 | 视频折叠 | 顶栏/卡内按钮 `dictation-view.ts:48`, `dictation-view.ts:68`; toggle 分支 `dictation.ts:969`–`dictation.ts:975`; CSS `.folded` 测试 | dictation | `dictation-thumb.test.ts:45`–`dictation-thumb.test.ts:72`; E2E 无直接折叠用例但有 `.folded` CSS 契约 |
| 8 | 底栏拇指区/交卷钮/键帽 | `dictation-view.ts:135`–`dictation-view.ts:140`; handler `dictation.ts:993`–`dictation.ts:1012`; 整句模式隐藏 `.thumb-zone` `dictation-view.ts:141`–`dictation-view.ts:142` | dictation/view/CSS/E2E | `dictation-view.test.ts:108`–`dictation-view.test.ts:132`; `dictation-thumb.test.ts` 6; E2E C1-2/C4/C6b |
| 9 | `submit-force` 确认条 | DOM `dictation-view.ts:128`–`dictation.ts:132`; handler `dictation.ts:1012`; 显示逻辑 `dictation.ts:740`–`dictation.ts:746` | dictation cloze 交卷 | `dictation.test.ts:782` confirm-bar；E2E C15 `acceptance.mjs:361`–`acceptance.mjs:365`（E2 教训已标废弃） |
| 10 | “诚实判定” chip | `dictation-view.ts:124`; slots 注释 `slots.ts:11` | dictation view | `dictation-view.test.ts` 未专门断言此文案；重构会移除位置 |
| 11 | 导入页遮挡区步骤 | state `import.ts:62`–`import.ts:75`; UI `import.view.ts:98`–`import.view.ts:118`; handler `import.ts:471`–`import.ts:484` | import/mask-editor/repo | `import.test.ts:104`–`import.test.ts:133`, `:222`–`:248` |
| 12 | dev 调试页 `dev-player/dev-free-text` | 路由 `main.ts:31`–`main.ts:38`; screens `dev-player.ts:2`, `dev-free-text.ts:2` | DEV-only 动态；`import.mock.ts` DEV mock | 无产品测试；`player.test.ts` 注释依赖真机 dev/player 走查 `player.test.ts:3` |
| 13 | A2HS / PWA 安装提示 | manifest `web/public/manifest.webmanifest:1`–`manifest.webmanifest:20`; capture `a2hs.ts:19`–`a2hs.ts:28`; home 按钮 `home-view.ts:211`；范围矛盾：新规范 PC-only `interaction-spec.md:235`, 附录 B `:312` | main/home-view/home | `a2hs.test.ts` 5；`home-view.test.ts:297`–`home-view.test.ts:304` |
| 14 | 复盘三档文案与数据口径 | 旧口径一次过/提示后过/放弃 `review-model.ts:87`–`review-model.ts:92`, `review-view.ts:116`–`review-view.ts:122`; 新口径一次过/重写后过/未通过 `interaction-spec.md:220`, `:311` | review/model/verdict/repo | `review-view.test.ts:98`–`:106`; `verdict.view.test.ts:111`–`:148` |

## 4. IndexedDB schema 现状

`DB_NAME='dictbee'`, `DB_VERSION=1`（`web/src/storage/db.ts:9`–`db.ts:10`）。五个 store 与索引在 `db.ts:108`–`db.ts:119`：media(id + createdAt)、sets(id + mediaId)、segments(id + setId/status)、attempts(id + segmentId/at)、settings(key)。

### 4.1 media

| 字段 | 类型 | 用途 | 读/写证据 | 废弃嫌疑 |
|---|---|---|---|---|
| `id` | string | 主键/课程 id | 写 `repo.ts:65`–`repo.ts:81`; 读 `getCourse(repo.ts:143)` | 否 |
| `fileName` | string | 展示与重复素材匹配 | 写 `repo.ts:67`; 匹配 `repo.ts:46`–`repo.ts:55`; home 展示 `home-view.ts:80` | 否 |
| `kind` | `'audio'|'video'` | 控制遮挡/播放 UI | 写 `repo.ts:68`; dictation `dictation.ts:753`; review `review.ts:127` | 否 |
| `mime` | string | 原始类型 | 写 `repo.ts:69`; 展示/分支 | 否 |
| `durationMs` | number | 配对、卡片、播放区间 | 写 `repo.ts:70`–`repo.ts:85`; pairingWarnings `common.ts:37` | 否 |
| `sizeBytes` | number | 元数据/导出 JSON | 写 `repo.ts:71`; export `editing.ts:326` | 否 |
| `blob` | Blob | 本地媒体本体 | 写 `repo.ts:72`; player src/删除级联 | 否 |
| `fileHash?` | string | 精确配对/导出 | 写 `repo.ts:73`–`repo.ts:86`; compare `common.ts:42`; export `editing.ts:327` | 否 |
| `maskRect?` | `MaskRect` | 归一化遮挡区 | 唯一写 `repo.ts:98`–`repo.ts:110`; dictation/import 读 | 默认语义需改，但字段可复用 |
| `createdAt` | number | 排序 | 索引 `db.ts:109`–`db.ts:110`; 写 `repo.ts:74`; listMedia sort `repo.ts:152`–`repo.ts:154` | 否 |

### 4.2 sets

| 字段 | 类型 | 用途 | 读/写证据 | 废弃嫌疑 |
|---|---|---|---|---|
| `id` | string | 同 mediaId | 写 `common.ts:149`–`common.ts:150` | 否 |
| `mediaId` | string | 媒体关联/索引 | 索引 `db.ts:111`–`db.ts:112`; 写 `common.ts:151`; 级联 `repo.ts:279` | 否 |
| `format` | `'dictbee.sentences'` | 契约标识 | 写 `common.ts:152`; reimport `editing.ts:294` | 否 |
| `version` | 1 | 契约版本 | 写 `common.ts:153`; reimport `editing.ts:295` | 未来升版要迁移 |
| `generator` | object | 生成器快照/导出 | 写 `common.ts:154`; export `editing.ts:322` | 否 |
| `options` | object | 断句参数快照/导出 | 写 `common.ts:155`; export `editing.ts:329` | CLI extra options 可透传 |
| `sentenceCount` | number | 卡片/统计 | 写 `common.ts:156`; bump `common.ts:170`–`common.ts:173` | 否 |
| `confirmed` | boolean | 待核对 | 建课 false `common.ts:157`; confirm true `repo.ts:264`–`repo.ts:269`; reimport false `editing.ts:299` | 否 |
| `createdAt` | number | 排序/展示 | 写 `common.ts:158` | 否 |
| `lastActiveAt` | number | 最近活跃 | 写 `common.ts:159`, `repo.ts:268` | 否 |

### 4.3 segments

| 字段 | 类型 | 用途 | 读/写证据 | 废弃嫌疑 |
|---|---|---|---|---|
| `id` | string | 主键/attempt 外键 | `common.ts:79`–`common.ts:88`, `common.ts:94` | 否 |
| `setId` | string | 所属课/索引 | 索引 `db.ts:113`–`db.ts:115`; 写 `common.ts:95`; 查询 `common.ts:63` | 否 |
| `mediaId` | string | 所属媒体 | 写 `common.ts:96`; boundary 校验 `editing.ts:56` | 冗余但用于级联/播放 |
| `index` | number | 句序/路由定位 | 写 `common.ts:97`; sort `common.ts:63`–`common.ts:66`; nextSegment `repo.ts:256` | 否 |
| `startMs/endMs` | number | 播放区间 | 写导入 `common.ts:98`–`common.ts:99`; 编辑 `editing.ts:52`–`editing.ts:67`; split/merge | 否 |
| `text` | string | 答案真源 | 写 `common.ts:100`; 编辑 `editing.ts:32`–`editing.ts:40`; judge | 否 |
| `textSource` | `'asr'|'user'` | 人工修正保留/导出 source | 写 `common.ts:101`, `editing.ts:37`; isManuallyFixed `common.ts:73`–`common.ts:75` | 否 |
| `boundaryAdjusted` | boolean | 边界人工改/重导保留 | 默认 false `common.ts:102`; true `editing.ts:66`, `:114`, `:121`, `:168` | 否 |
| `confidence?` | number | ASR 置信 | 导入 `common.ts:103`; split 清空 `editing.ts:127`; patch 白名单 `repo.ts:231`–`repo.ts:247` | 可选 |
| `groupId/partIndex/partCount?` | string/number | 长停顿同语法句组 | 导入 `common.ts:109`–`common.ts:113`; recount `common.ts:125`–`common.ts:143`; split/merge/reimport/export | 否 |
| `status` | 五值枚举 | 听写进度 | 枚举 `db.ts:25`; 导入 unstarted `common.ts:104`; save `repo.ts:220`; reset `editing.ts:78`–`repo.ts:83`; terminal `repo.ts:253` | `given-up` 废弃；`skipped` 新规范无独立跳过终态 |
| `attemptsCount` | number | 次数 | 初始 0 `common.ts:105`; +1 `repo.ts:221`; split 新段 0 `editing.ts:123` | 可从 attempts 派生 |
| `firstTryPass?` | boolean | 一次过缓存 | 初始 absent `common.ts:107`; save `repo.ts:222`; free-text 回写 `dictation.ts:885` | 新口径若确认需重定义 |
| `hintsUsed` | number | 提示次数 | 初始 0 `common.ts:106`; +1 `repo.ts:223`; verdict chip `verdict.view.ts:66` | 是，提示功能删除 |
| `lastActiveAt` | number | 最近练习 | 初始 0 `common.ts:107`; save `repo.ts:224`; reset `editing.ts:82` | 否 |

### 4.4 attempts

| 字段 | 类型 | 用途 | 读/写证据 | 废弃嫌疑 |
|---|---|---|---|---|
| `id` | string | 主键 | `segmentId#seq` `repo.ts:201`–`repo.ts:204` | 否 |
| `segmentId` | string | 所属句/索引 | 索引 `db.ts:116`–`db.ts:118`; 写 `repo.ts:203`; delete by index `common.ts:181`–`repo.ts:184` | 否 |
| `seq` | number | 不可变历史序号 | prior length + 1 `repo.ts:198`–`repo.ts:204` | 否 |
| `mode` | `'cloze'|'free-text'` | 记录判定模式 | 枚举 `db.ts:27`; 写 cloze `dictation.ts:812`, free-text `dictation.ts:871`, repo `repo.ts:205` | 是：新规范单一整句 |
| `wordAttempts[]` | WordAttempt | 槽级结果 | 类型 `types.ts:56`–`types.ts:64`; repo 写 `repo.ts:206`; review/model 消费 | `hintUsed` 废弃；其余可复用 |
| `passed` | boolean | 通过 | 写 `repo.ts:207` | 否 |
| `hintLevel` | number 0–4 | 最高提示档 | `db.ts:88`; dictation cloze `dictation.ts:815`, free-text 恒 0 `dictation.ts:874`; repo `repo.ts:208`; review/model | 是 |
| `hintKind?` | `'text'|'video-peek'` | H4 类型 | `db.ts:90`; dictation `dictation.ts:816`; repo `repo.ts:209` | 是 |
| `elapsedMs` | number | 用时 | dictation `dictation.ts:817`, `:875`; repo `repo.ts:210`; review | 否 |
| `at` | number | 时间/索引 | repo `repo.ts:200`, `:211`; index `db.ts:118` | 否 |

`WordAttempt` 嵌套字段：`slotIndex`, `input`, `missCount`, `hintUsed`, `final` 定义于 `core/types.ts:56`–`types.ts:64`；`hintUsed` 随提示阶梯废弃，`missCount/final` 可支持新三档中的错词统计。

### 4.5 settings

| key | 默认 | 用途 | 读/写 | 废弃嫌疑 |
|---|---|---|---|---|
| `normRules` | `DEFAULT_NORM_RULES` | N2–N9 归一化开关 | `settings.ts:11`, `:23`; UI `settings-view.ts:119`–`settings-view.ts:125`; dictation `dictation.ts:1078`–`dictation.ts:1089` | N3/N4/N5 与槽位扩展相关，需架构定 |
| `loopTimes` | 3 | 循环 | `settings.ts:12`, `:24`; UI `settings-view.ts:106`–`settings-view.ts:112`; dictation `dictation.ts:1073`–`dictation.ts:1077` | 否 |
| `loopGapMs` | 600 | 间停 | `settings.ts:13`, `:25`; 同上 | 否 |
| `autoSubmit` | true | 填满交卷 | `settings.ts:14`–`settings.ts:15`; UI `settings-view.ts:95`–`settings-view.ts:98`; cloze `dictation.ts:833` | 保留语义需从 cloze 改整句 |
| `defaultMode` | `'free-text'` | 双模式 | `settings.ts:16`–`settings.ts:28`; UI `settings-view.ts:99`–`settings-view.ts:104`; dictation `dictation.ts:1080` | 是，模式删除 |
| `autoReplay` | true | 判定失败重播 | `settings.ts:18`, `:29`; UI `settings-view.ts:114`–`settings-view.ts:116`; verdict 读 `verdict.ts:353` | 需并入内联判定 |
| `maskOn` | true | 声明遮罩开关 | 定义/默认 `settings.ts:19`, `:30`; 全仓无业务读取，仅测试写入 `repo.test.ts:865` | 是：无读取方；且新规范默认不遮 |

## 5. CLI 与接口

### 5.1 HTTP 路由表

| 方法 | 路径 | 请求 | 成功响应 | 其他 | 证据 |
|---|---|---|---|---|---|
| OPTIONS | 任意 | 预检 | 204 + CORS | 允许 GET/POST/OPTIONS、Content-Type | `server.py:290`–`server.py:296` |
| GET | `/api/ping` | 无 | `{tool:"dictbee-cli",version,model}` | 探活 | `server.py:270`–`server.py:271`, `server.py:301`–`server.py:302` |
| GET | `/api/jobs` | 无 | `[{jobId,fileName,phase,pct}]`，只列未完成 | 24h prune | `server.py:190`–`server.py:194`, `server.py:303`–`server.py:304` |
| GET | `/api/jobs/{id}` | 无 | `{phase,pct,etaSec,error}`；不存在 404 | phase 见下 | `server.py:153`–`server.py:160`, `server.py:308`–`server.py:310` |
| GET | `/api/jobs/{id}/result` | 无 | 200 句单 JSON | 未完成/失败 409；取走后删临时文件、保留 job 记录 | `server.py:162`–`server.py:175`, `server.py:305`–`server.py:307` |
| POST | `/api/parse` | multipart `file` + 表单参数 | `{jobId}` | 缺 file/bad multipart 400；参数非法 400 | `server.py:314`–`server.py:335` |
| POST | `/api/jobs/{id}/cancel` | 无 | 200 `{jobId,phase,cancelled:true}` | 已完成 409；queued 直接 cancelled；转写协作取消 | `server.py:177`–`server.py:188`, `server.py:317`–`server.py:319` |
| GET | 其他 | 无 | 404 `{error}` | — | `server.py:311`–`server.py:312` |
| POST | 其他 | 无 | 404 `{error}` | — | `server.py:336`–`server.py:337` |

### 5.2 job 状态机与运行语义

| 事实 | 证据 |
|---|---|
| phase 枚举：queued → decode → transcribe → build → done；异常 → error；取消 → cancelled | `server.py:56`, `server.py:207`–`server.py:236`, `server.py:239`–`server.py:267` |
| 单 worker 串行、一个模型实例、队列排队 | `server.py:99`–`server.py:110`, `server.py:238`–`server.py:267` |
| 进度 pct = 已转写秒 / 总秒，上限 99；eta 外推 | `server.py:212`–`server.py:220` |
| 取消是协作式：worker 每步检查 `job.is_cancelled`，不是线程 terminate | `server.py:61`–`server.py:66`, `server.py:252`–`server.py:254`, `dictbee_prep.py:190`–`dictbee_prep.py:196` |
| job 内存态，重启丢失；临时文件在 result 被取走或 24h 后清理 | `server.py:5`–`server.py:7`, `server.py:162`–`server.py:201` |
| 服务默认双栈 `::`，可显式 `--host`；CORS `*` | `server.py:343`–`server.py:374`, `server.py:280`–`server.py:284`, `server.py:380`–`server.py:383` |
| serve 模型固定为启动参数；参数 per-job 表单覆盖 gap/pause/max/min/pad/prompt/hotwords | `server.py:128`–`server.py:151`, `server.py:383`–`server.py:385` |

### 5.3 句单 JSON contract

Python 与 Web 均声明以设计文档仲裁（`contract.py:1`–`contract.py:5`; `core/sentences.ts:1`–`core/sentences.ts:7`）。公共 v1 字段如下。

| 字段 | 类型 | 校验 | 证据 |
|---|---|---|---|
| `format` | `dictbee.sentences` | 必须精确 | `contract.py:15`, `sentences.ts:64`–`sentences.ts:67`, `sentences.ts:120`–`sentences.ts:124` |
| `version` | 1 | 只识别 1 | `contract.py:16`, `sentences.ts:125`–`sentences.ts:130` |
| `generator` | object | 7 个字符串字段 | `contract.py:25`–`contract.py:35`; `sentences.ts:9`–`sentences.ts:17`, `sentences.ts:132`–`sentences.ts:133` |
| `media` | object | fileName/durationMs/sizeBytes 必填，fileHash 可选 | `contract.py:40`–`contract.py:45`; `sentences.ts:19`–`sentences.ts:25`, `sentences.ts:135`–`sentences.ts:141` |
| `options` | object | gapMs/maxWords/maxSec/minWords 必填；实现附加 `pauseSplitMs/padStartMs/dropLowConf` 透传 | `contract.py:46`–`contract.py:51`, `dictbee_prep.py:246`–`dictbee_prep.py:254`; `sentences.ts:28`–`sentences.ts:38`, `sentences.ts:143`–`sentences.ts:144` |
| `sentences[]` | array | ≥1、index 连续、时间 `0≤start<end≤duration+2000` | `contract.py:63`–`contract.py:75`; `sentences.ts:146`–`sentences.ts:174` |
| sentence 可选/附加 | `confidence`, `source`, `groupId/partIndex/partCount` | source 必须为 asr/user；组字段只透传不硬校验 | `sentences.ts:43`–`sentences.ts:62`, `sentences.ts:162`–`sentences.ts:165`; `split.py:326`–`split.py:335` |

### 5.4 CLI 管线

| 事实 | 证据 |
|---|---|
| one-shot `dictbee-prep` 参数含 media/out/model/language/device/gap/pause/max/min/pad/drop-low-conf/initial-prompt/hotwords/model-dir/overwrite | `dictbee_prep.py:64`–`dictbee_prep.py:103` |
| 转写阶段输出版本 `[2/3] 转写中`，断句写出 `[3/3] 断句与写出` | `dictbee_prep.py:297`, `dictbee_prep.py:305` |
| `transcribe_words` 返回词列表 + duration，支持 progress 与 cancelled 回调 | `dictbee_prep.py:194`–`dictbee_prep.py:234` |
| `build_payload_with_pause` 在基础 payload 后重算 sentences，并注入 `pauseSplitMs/padStartMs/dropLowConf` | `dictbee_prep.py:235`–`dictbee_prep.py:265` |
| 断句两阶段：句末标点切语法句；语法句内强停顿 `pauseSplitMs` 拆段；上限/短段合并不跨语法句与强停顿 | `split.py:114`–`split.py:130`, `split.py:143`–`split.py:161`, `split.py:261`–`split.py:305` |
| `gapMs` 兼容保留但不再用于句边界 | `dictbee_prep.py:77`–`dictbee_prep.py:80`; `split.py:276`–`split.py:287` |
| 低置信孤立词段防线默认开启 | `dictbee_prep.py:92`–`dictbee_prep.py:96`; `split.py:303`–`split.py:305` |
| serve 参数缺省 `pauseSplitMs=900`，前端也显式补 900 | `server.py:144`–`server.py:148`; `client.ts:22`–`client.ts:23`, `client.ts:188`–`client.ts:197` |

### 5.5 前端 CLI client 调用节奏

| 事实 | 证据 |
|---|---|
| 默认端口 8765，探针超时 800ms，进度轮询 1s，探针重试 5s | `client.ts:16`–`client.ts:20`, `client.ts:155` |
| 回环固定 `127.0.0.1`，并探 localhost 变体；非回环 hostname 原样 | `client.ts:65`–`client.ts:87`, `client.ts:129`–`client.ts:155` |
| 调用 ping、probeServe、probeServeUntil、startParse、getJob、getJobResult、cancelJob、listJobs | `client.ts:129`–`client.ts:266` |
| import 调用 probe/start/poll/result/cancel；home 用 listJobs + getJobResult 补已完成任务 | `import.ts:13`–`import.ts:24`; `home.ts:23` |
| serve 文档只说运行 phase，client/实际含 queued/done/error/cancelled | `mvp.md:258`; `client.ts:31`; `server.py:56` |

### 5.6 MVP 契约与代码差异

| # | 差异 | 契约 | 代码 |
|---|---|---|---|
| 1 | serve 入口 | `dictbee-prep serve` 子命令 `mvp.md:199`–`mvp.md:202` | 独立 script `dictbee-serve` `cli/pyproject.toml:14`–`cli/pyproject.toml:17` |
| 2 | server 路径 | `cli/server.py` `mvp.md:250` | `cli/dictbee_cli/server.py` |
| 3 | host 默认 | 127.0.0.1 `mvp.md:211` | `::` 双栈 `server.py:380`–`server.py:383` |
| 4 | cancel 语义 | terminate 转写线程 `mvp.md:260` | 协作取消 `server.py:6`, `dictbee_prep.py:190`–`dictbee_prep.py:196` |
| 5 | 断句算法 | gap>gapMs 是句边界 `mvp.md:228`–`mvp.md:242` | 两段式，gapMs 兼容不用 `split.py:261`–`split.py:305` |
| 6 | options | 只列 4 个 `mvp.md:144`–`mvp.md:146` | 后置注入 pauseSplitMs/padStartMs/dropLowConf，validator 透传 `dictbee_prep.py:246`–`dictbee_prep.py:254` |
| 7 | one-shot 参数 | 无 pause/pad/drop/prompt/hotwords `mvp.md:203`–`mvp.md:210` | 全部存在 `dictbee_prep.py:77`–`dictbee_prep.py:100` |
| 8 | phase | 进度只列 decode/transcribe/build `mvp.md:258` | queued/done/error/cancelled 也存在 `server.py:56` |
| 9 | result 清理 | “随后 job 进入可清理状态” `mvp.md:259` | 取 result 即删临时文件并标 `tmp_gone`，job 记录保留 `server.py:168`–`server.py:172` |
| 10 | 命令文案 | 文档/老 client 有 `uv run dictbee-prep serve` | UI/humanize 引导 `cd cli && uv run dictbee-prep serve` `client.ts:247`–`client.ts:250`; 新交互规范要求唯一 `cd cli && ./serve.sh` `interaction-spec.md:204` |

### 5.7 CLI 测试盘点

| 文件 | 用例数 | 覆盖点 |
|---|---:|---|
| `cli/tests/test_golden_fixture.py` | 2 | golden fixture 可加载、30 句与 18 user/12 asr 基线 |
| `cli/tests/test_model_source.py` | 5 | 显式 model-dir、local models、HF fallback、错误分类 |
| `cli/tests/test_prep.py` | 11 | 参数下界、pause/pad/prompt/hotwords、payload 注入、转写参数 |
| `cli/tests/test_server.py` | 22 | multipart、job status/result/cancel/list/prune、HTTP 400/404、双栈探活 |
| `cli/tests/test_split.py` | 51 | 标点语法句、强停顿分组、上下限、合并、pad、组标记、低置信防线、契约不变量 |
| 合计 | 91 | `rg '^\s*def test_'` 统计 |

## 6. 测试耦合清单

静态 `it(` 共 488 个；与项目说明 491 有差异，未运行测试。E2E 静态 `T(` 调用点 76 个；A3 循环 +2、C0-8b 循环 +3，D7 条件最多 +1，因此运行结果约 81–82，与项目说明 79 也存在差异。

### 6.1 Web 单测

| 文件 | 用例 | 断言类型 | 典型断言 |
|---|---:|---|---|
| `cli/client.test.ts` | 11 | fetch/网络行为 + 参数 + 文案 | `client.test.ts:41` 断 ping URL |
| `core/align.test.ts` | 14 | 纯函数输出 | `align.test.ts:11` exact op array |
| `core/free-text.test.ts` | 10 | 纯函数输出 | `free-text.test.ts:57` slotIndex/final |
| `core/judge.test.ts` | 29 | 纯函数输出 | `judge.test.ts:15`–`judge.test.ts:17` 槽数/宽度 |
| `core/mask-rect.test.ts` | 19 | 纯函数输出/误差 | `mask-rect.test.ts:25` normalized rect |
| `core/normalize.test.ts` | 42 | 纯字符串/token | `normalize.test.ts:11` |
| `media/player.test.ts` | 21 | 纯 helper，不测 DOM class | `player.test.ts:11` rate clamp |
| `screens/a2hs.test.ts` | 5 | 纯入口判定 | `a2hs.test.ts:14` manual |
| `screens/app-bar.test.ts` | 8 | 最小桩 + 委托纯函数 | `app-bar.test.ts:31` act target |
| `screens/dictation-view.test.ts` | 21 | HTML 字符串结构 + querySelector 属性 | `dictation-view.test.ts:68` video-hit/mask-region |
| `screens/dictation.test.ts` | 61 | mock repo/player + 桩 DOM + 模型纯函数 | `dictation.test.ts:285`–`dictation.test.ts:287` data-gap/on |
| `screens/free-text-input.test.ts` | 9 | 组件桩 + input/button 状态 | `free-text-input.test.ts:124`–`free-text-input.test.ts:127` disabled/hidden |
| `screens/free-text-view.test.ts` | 9 | HTML 字符串 class | `free-text-view.test.ts:32` `.w.w-ok` |
| `screens/home-view.test.ts` | 20 | HTML 字符串 href/data-act | `home-view.test.ts:105` dictation href |
| `screens/home.test.ts` | 10 | mock client/repo + innerHTML + mock calls | `home.test.ts:131` 解析中 42% |
| `screens/import.test.ts` | 12 | 模板字符串、mock repo/mask-editor、桩 DOM 事件 | `import.test.ts:49` naked anchor |
| `screens/review-view.test.ts` | 17 | review model 纯函数为主 | `review-view.test.ts:98` tier null |
| `screens/sentences-edit.fwin.test.ts` | 10 | 纯几何约束 | `sentences-edit.fwin.test.ts:10` clampRect |
| `screens/sentences-edit.state.test.ts` | 16 | 纯状态/区间/文案 | `sentences-edit.state.test.ts:51` boundaryMoved |
| `screens/sentences-edit.view.test.ts` | 5 | HTML 字符串结构 | `sentences-edit.view.test.ts:92` part mark |
| `screens/settings-view.test.ts` | 10 | HTML 字符串 + 规则纯函数 | `settings-view.test.ts:31` aria-checked |
| `screens/slots.test.ts` | 39 | cloze 模型 + slotsHtml 字符串 | `slots.test.ts:36` slot width |
| `screens/verdict.view.test.ts` | 15 | HTML 字符串 + 徽章/提示纯函数 | `verdict.view.test.ts:74` slot-ok |
| `storage/db.test.ts` | 3 | fake-indexeddb schema | `db.test.ts:28`–`db.test.ts:30` DB/store |
| `storage/repo.test.ts` | 56 | fake-indexeddb CRUD/级联/重导/导出/settings | `repo.test.ts:116` media 去重 |
| `styles/screens/dictation-slots.test.ts` | 6 | CSS 正则/规则体 | `dictation-slots.test.ts:35` width formula |
| `styles/screens/dictation-thumb.test.ts` | 6 | CSS grid/display 正则 | `dictation-thumb.test.ts:35` two-row grid |
| `styles/screens/home-go-row.test.ts` | 4 | CSS 正则 | `home-go-row.test.ts:17` min-width |

### 6.2 E2E 用例清单

静态调用点按 section 列出；循环展开见前述总数说明。

| 组 | 用例 | 目的 | 关键 DOM/数据依赖 | 证据 |
|---|---|---|---|---|
| A | A1–A4 | 壳/路由 | `#view`, title, unknown route | `acceptance.mjs:76`–`acceptance.mjs:83` |
| B | B1–B3 | 种子课程 + home 卡 | IDB schema、`.home-shell`、文案 | `acceptance.mjs:88`–`acceptance.mjs:92` |
| C0 | C0-1 到 C0-10，含 C0-8b×3 | free-text 槽零重排/宽度/裁切/光标 | `.slot-cur`, `.tw`, `.caret`, `--n`, `.slots`, `.slot-input` | `acceptance.mjs:109`–`acceptance.mjs:201` |
| C1 | C1-1 到 C1-8 | free-text 无拇指区、键盘、回改 | `.session.no-thumb`, `.thumb-zone`, `.slot-input`, `[data-ref=shortcut-bar]` | `acceptance.mjs:219`–`acceptance.mjs:281` |
| C | C1–C15 | 旧 cloze 页核心回归 | `[data-ref=slots-host]`, `.slot`, `[data-act=h2/h3/peek/submit]`, `.mask-region`, `.slot-input`, `submit-force` | `acceptance.mjs:287`–`acceptance.mjs:365` |
| D | D1–D7 | 独立判定页 | title/body、`.slot`、`[data-act=toggle-edit]`、dictation link | `acceptance.mjs:370`–`acceptance.mjs:381` |
| E | E1–E5 | 复盘页基础可见性 | title/body 文案 | `acceptance.mjs:386`–`acceptance.mjs:391` |
| F | F1–F3 | 句单编辑基础按钮 | title/body、`[data-act=split/merge/export/confirm]` | `acceptance.mjs:397`–`acceptance.mjs:400` |
| G | G1–G3 | 设置面板/开关/模式 | `#settings-btn`, `.settings-panel`, switch/checkbox, 模式文案 | `acceptance.mjs:408`–`acceptance.mjs:412` |
| H | H1–H2 | 刷新持久化 | `.home-shell`, IDB counts | `acceptance.mjs:420`–`acceptance.mjs:431` |
| I | I1 | console 无异常 | console filter | `acceptance.mjs:436` |

## 7. DOM 钩子契约

只列被 E2E 或单测实际依赖、且与重构强相关的钩子。CSS 类契约另有第 6 节测试。

| 钩子 | 用途 | 源位置 | 使用者 |
|---|---|---|---|
| `#view` | 路由容器 | `web/index.html:31` | E2E A1 |
| `#settings-btn` | 设置齿轮 | `web/index.html:27` | E2E G; settings-panel `:141` |
| `#bar-lead/#bar-slot` | 单顶栏槽位 | `web/index.html:21`, `web/index.html:25` | app-bar `:20`–`:22`；app-bar.test |
| `[data-act]` in `#bar-slot` | 顶栏动作委托 | `app-bar.ts:82`–`app-bar.ts:89` | app-bar.test 8 |
| `data-ref=slots-host` | 听写槽宿主 | `dictation-view.ts:112` | E2E C2 |
| `.slot-input` | 隐藏 input 缓冲 | `slots.ts:256`; free/dictation 同类 | E2E C0/C1/C; L6 教训 |
| `.slot-cur` / `data-cur` | 当前槽定位 | `slots.ts:201`; free slot view `dictation-view.ts:181` 起 | E2E C0/C1/C |
| `.slot-ok/.slot-bad/.slot-miss/.slot--w` | 槽态 | `slots.ts:203`–`slots.ts:208`; free view 同类 | E2E C7/C9/C11/C13; CSS tests |
| `--n` | 槽宽变量 | `slots.ts:199`; free view `dictation-view.ts:171`–`dictation-view.ts:173` | E2E C0; dictation-slots test |
| `[data-act=h2|h3|peek|submit|submit-force]` | 旧提示/交卷 | `dictation-view.ts:137`–`dictation-view.ts:140`, `:131` | E2E C4/C12/C13/C15; dictation-view test |
| `.thumb-zone` | 底栏拇指区 | `dictation-view.ts:135` | E2E C1/C4/C6b; dictation-thumb test |
| `[data-ref=shortcut-bar]` | 整句键位提示 | `dictation-view.ts:114` | E2E C1; dictation-view test |
| `[data-ref=cloze-legend]` | 旧 cloze 图例 | `dictation-view.ts:115` | dictation test `:484`, `:736`, `:755` |
| `.mask-region` | 区域遮挡层 | `dictation-view.ts:74` | E2E C5/C5b; dictation-view test |
| `[data-act=toggle|replay|slow|speed|mask-edit]` | 播放控制 | `dictation-view.ts:79`–`dictation-view.ts:88` | E2E C4; dictation-view test |
| `[data-ref=gap-label|loop-seg|gap-seg|player-status|rate-label]` | 播放状态局部 patch | `dictation-view.ts:82`–`dictation-view.ts:87` | dictation-view/dictation tests |
| `#/verdict` 内 `[data-act=toggle-edit|replay|next|review|rewrite|giveup]` | 独立判定动作 | `verdict.view.ts:350`–`verdict.view.ts:363`; handler `verdict.ts:264`–`verdict.ts:300` | E2E D5/D6/D7; verdict.view test |
| `[data-ref=answer-in]` | verdict 答案改写 | `verdict.view.ts:206` | verdict handler `:295`; verdict.view test |
| `[data-act=export-json]`, `data-set-id`, `data-base` | home 导出 | `home-view.ts:108` | home-view/home tests |
| `[data-act=install]` | A2HS | `home-view.ts:211` | home-view test |
| `.home-shell` | 素材库壳 | `home-view.ts:103` 起 | E2E B/H |
| import `data-ref=file-in/json-in/steps/player/card` | 导入结构 | `import.ts:150`–`import.ts:155` | import.test; E2E 未直测 |
| import `[data-act=pick|parse|cancel|mask-edit|mask-clear|json|paste]` | 导入动作 | view + handler `import.view.ts:93`–`import.view.ts:174`; `import.ts:468`–`import.ts:490` | import.test; E2E 不覆盖 |
| sentences `data-act=video|fwin-size|export|tl|edit|play|stop|split|split-word|split-confirm|split-cancel|merge|save-text|cancel-text|step|audition|confirm` | 句单编辑动作 | `sentences-edit.view.ts:132`–`sentences-edit.view.ts:341` | E2E F3 只断部分存在；edit tests 部分覆盖 |
| `[data-ref=video-dock|video-box|fwin-drag|fwin-resize|text-in|loop-toggle|ctx-toggle|edit]` | 句单编辑结构 | `sentences-edit.view.ts:155`–`sentences-edit.view.ts:283`; `sentences-edit.ts:808` | sentences-edit/state tests |
| `.settings-panel`、`data-set-key/data-set-val/data-set-act`、`[data-ref=set-saved]` | 设置面板 | `settings-view.ts:87`–`settings-view.ts:125`; panel handler `settings-panel.ts:154`–`settings-panel.ts:170` | E2E G; settings tests |

## 8. 可复用纯函数资产

| 资产 | 纯度 | 单测覆盖 | 复用事实 |
|---|---|---|---|
| `core/align.ts` | 纯函数；只 import normalize/types，无 DOM/IDB（`align.ts:10`–`align.ts:13`） | 14 | 可供任何整句 DP 对齐复用；与旧双模式字段无耦合 |
| `core/normalize.ts` | 纯字符串/token 管道；无 DOM/IDB（`normalize.ts:1`–`normalize.ts:10`） | 42 | 广泛复用于 core/screens/storage/settings；规则表可调 |
| `core/judge.ts` | 纯函数；import align/normalize/types（`judge.ts:8`–`judge.ts:10`） | 29 + slots.test 39 | `buildSlots/judgeFreeText/computeFirstTryPass` 可复用；`judgeAttempt` 绑定旧逐槽模型 |
| `core/sentences.ts` | 纯类型 + 校验；注释声明零 DOM/storage（`sentences.ts:1`–`sentences.ts:7`） | 经 repo.test 56 覆盖 | CLI/Web 契约仲裁；若 schema 改版必须同步 CLI |
| `core/free-text.ts` | 纯转换；import judge/normalize/types（`free-text.ts:16`–`free-text.ts:18`） | 10 | 可支撑新整句一次性判分；返回结构含旧 WordAttempt 契约 |
| `core/mask-rect.ts` | 纯几何；只 import type（`mask-rect.ts:11`） | 19 | 归一化/contain 映射可完整复用 |
| `media/player.ts` | 类与 DOM/media 副作用，不是纯模块；但导出 `clampRate/fmtClock/normalizeRange/shouldPauseSync/needsSeek` 纯 helper（`player.ts:19`–`player.ts:75`） | 21 只测 helper | `SegmentPlayer` 满足常驻媒体、seek、循环、气口等新规范基础；UI 控件需重排 |
| `media/mask-editor.ts` | DOM 组件；注释零 storage/screen 依赖（`mask-editor.ts:4`–`mask-editor.ts:6`） | 无单测，import.test mock | 弹窗交互可复用；入口位置需从 import 移除 |

## 9. 盘点方法与未覆盖项

### 方法

1. 使用 codebase-memory MCP 查询 schema、架构、imports/exports；不足处用只读 `rg`/`nl` 补齐行号证据。
2. 用临时 Node 脚本在内存解析 `web/src` 的 import/export/test 数量与 fan-in/fan-out，不写仓库。
3. 全读 `docs/design/interaction-spec.md`、`docs/design/mvp.md` 相关章，检索方向 B HTML 的交互约定/响应式/改动点与各屏结构。
4. CLI 逐路由读 `server.py`、contract、pipeline 与测试函数名；未启动服务、未跑任何测试。
5. 计数口径：Web 单测静态 `it(` 488；CLI test 函数 91；E2E 静态 `T(` 调用点 76，循环/条件运行数约 81–82。

### 未覆盖 / 需后续确认

| 项 | 说明 |
|---|---|
| 运行时用例数 | 按任务约束未跑 `pnpm test`、CLI unittest、E2E；采用静态计数，发现与 AGENTS 记载 491/79 不一致 |
| CSS 视觉层完整评估 | 只盘点 CSS 职责、行数、测试耦合与方向 B 关键约定；未截图对比或计算选择器覆盖率 |
| `index.html` PWA service worker | 仓库只见 manifest，未发现 service worker 文件；未审计离线缓存策略 |
| 部分 screen 控制器 | `sentences-edit.ts`、`review.ts`、`verdict.ts` 无直接控制器单测，只通过子模块和 E2E 部分覆盖 |
| schema 迁移路径 | 当前 DB version 1 无迁移分支；改 schema 时需架构师决定 destroy/升级策略 |
| 三档成绩“待确认” | 新规范标注待确认 `interaction-spec.md:31`，本报告不假设其替代字段已定稿 |
| direction B 每屏像素/样式 | 只读结构与文案约定，未逐条核对所有 class、色值、截图索引 |

## 10. 五行关键发现

1. 新旧交互已有“半迁移”：free-text 槽位与键盘路径存在，但 cloze/H2-H4/given-up/submit-force/独立 verdict 仍完整保留并被 61 个 dictation 单测与 E2E C–D 组耦合。
2. 提示与成绩口径穿透最深的不是 UI 而是数据：`segments.hintsUsed/status=given-up`、`attempts.mode/hintLevel/hintKind/wordAttempts.hintUsed`、复盘三档与 verdict 徽章都需要一起重定义。
3. 句单/CLI 契约已超前 MVP 文档：两段式断句、pad/pause/dropLowConf/prompt/hotwords、组标记与独立 `dictbee-serve` 都已实现，架构师应把代码事实升级为新契约或显式裁剪。
4. 可复用核心比较健康：normalize、align、free-text 转换、mask-rect、SegmentPlayer helper、句单校验均为零 DOM/零 IDB 或低耦合；`judgeAttempt` 和 `slots.ts` 则绑死旧逐词模型。
5. 测试契约对旧 DOM/CSS 高度敏感：E2E 仍断言旧拇指区、H2/H3/H4、`submit-force` 和 `#/verdict`；CSS 单测也钉住 `.thumb-zone/.folded/no-thumb`，重构必须把测试重写纳入同一工作包，不能只改产品代码。
