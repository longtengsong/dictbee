# DictBee 英语听写 · 技术契约（v2）

> 上游需求：`docs/PRD-dictation.md`；交互硬约束：`docs/design/interaction-spec.md`。
> 本文档是当前 HEAD 的架构契约：实现、测试与后续接口变更以本文为准；变更接口时先改本文，再改两端。
> 产品未上线、无兼容要求：已删除的旧交互与旧字段不作为契约保留；本文只写现状。

## 0. 范围与目标

**做什么**：在课程库选择或导入音/视频素材 → 探测可播放（不过则拦截，确认后仍可解析）→ 调用本机 CLI 解析 → 句单核对（显式保存）→ 听写 → 复盘。素材、句单、听写记录与设置全部保存在浏览器 IndexedDB；解析在本机 `cli` 进程完成，无后端、无登录、无云端业务存储。

**设备形态**：桌面 PC 三档视口：1180×820、1440×900、1920×1080。不做移动布局。

**听写口径**：每句只做单一整句槽位检查；结果在听写页内联显示。检查态可用「空格 / 回车」进入下一句；检查本身不落库，检查态确认下一句、离开听写页或点「结束并复盘」时才插入听写记录（DIC-025）。`Outcome` 三值是内部细节：`first-pass`（直接听对）、`rewritten-pass`（改后听对）、`failed`（没听对）；界面与复盘主口径是听对 / 没听对。

**当前不做**：手动粘贴句单来源、页级降级、多课程管理、全量备份、PWA/A2HS、云端请求、双语翻译、提示按钮、模式切换、独立检查屏；不做删除听写记录。

## 1. 技术栈与运行形态

### 1.1 前端

- Vite + TypeScript strict，零 UI 框架，无运行时外部依赖。
- 测试使用 Vitest；IndexedDB 测试使用 `fake-indexeddb`。包管理为 pnpm。
- 屏层采用控制器 + 视图 + CSS 分离；状态收敛，DOM 只投影状态。
- 回归命令以项目 `AGENTS.md` 为准，不在本文重复固定用例数。

### 1.2 设计与 CSS

| 事实源 | 用途 |
|---|---|
| `design/redesign/direction-b/` | 视觉事实源：HTML 结构、tokens、组件与屏样式 |
| `docs/design/interaction-spec.md` | 交互事实源：路由、按钮、键盘、反馈、遮挡、导入、复盘与无障碍规则 |
| `web/src/styles/tokens.css` | 当前双主题 token。浅色是默认 `:root`；运行时深色跟随系统 `prefers-color-scheme`。`:root[data-theme="dark"]` 只是显式覆盖选择器钩子，Web 端当前没有读 URL 参数或写 `data-theme` 的代码（`web/src/styles/tokens.css:92`–`:166`） |

组件样式位于 `web/src/styles/components/`，屏样式位于 `web/src/styles/screens/`；图标使用 `web/public/icons.svg`。字体走系统栈，不加载 webfont。

### 1.3 运行

- 开发主入口：仓库根目录 `pnpm dev`，同时启动 web dev（:5180）与本机 CLI serve（:8765）；`cli/README.md` 记录分步启动与故障排查。
- Hash 路由共 6 条 pattern / 5 屏（`web/src/main.ts:13`–`:22`）；query 参数由路由层解析进 `RouteParams`（`web/src/router.ts:67`–`:92`）。

| pattern | 屏 |
|---|---|
| `/home` | 课程库 |
| `/import` | 新建课程 |
| `/dictation/:setId` | 听写；query 支持 `?scope=all\|failed` 或 `?ids=<逗号分隔>` |
| `/dictation/:setId/:segId` | 听写深链定位句；query 语义同上 |
| `/sentences/:setId` | 句单核对 |
| `/review/:setId` | 复盘 |

句单核对页用 `setLeaveGuard()` 注册离开守卫，用 `proceedPendingNavigation()` 放行被拦截的导航，用 `cancelPendingNavigation()` 留下并把 hash 拨回当前路由（`web/src/router.ts:39`–`:61`）。

未知路由由 `web/src/router.ts:63`–`:92` 重定向到 `/home`。
- 构建：`pnpm build` 执行 TypeScript 检查与 Vite 构建。
- 前端只访问静态资源和本机/局域网 CLI serve；业务数据不出设备。
- serve 可同源托管 `web/dist`；桌面端（PyInstaller onedir + pywebview）加载 `http://127.0.0.1:<port>/?cliPort=<port>&desktop=1`，M1 开发入口是 `dictbee-desktop`，M2 提供 macOS arm64 打包。GitHub Pages 站保留为 demo；桌面版下载入口为 GitHub Releases（M3），行为不变。

## 2. 模块与依赖方向

### 2.1 当前目录结构

```
web/
├─ index.html                 # 单 app-bar 壳 + #view
├─ package.json  pnpm-lock.yaml  tsconfig.json  vite.config.ts
├─ public/
│  ├─ bee.svg
│  └─ icons.svg
└─ src/
   ├─ main.ts                 # 路由注册 + 全局样式 + 设置面板接线
   ├─ router.ts               # hash 路由
   ├─ legacy-guard.test.ts    # 旧交互残留与依赖方向守卫
   ├─ core/
   │  ├─ judge.ts             # 槽位生成与整句检查
   │  ├─ mask-rect.ts         # 遮挡区归一化/换算
   │  ├─ normalize.ts         # 归一化与分词
   │  ├─ sentences.ts         # 句单 JSON v2 类型与校验
   │  ├─ session.ts           # 听写会话纯状态机
   │  ├─ settings.ts          # 播放常量与 SETTINGS_EVENT
   │  ├─ dictation-plan.ts    # 听写范围 / scopeKey / 选句计划（:1–:95）
   │  └─ types.ts             # Token / NormRules / Outcome / MaskRect 等类型
   ├─ cli/
   │  └─ client.ts            # serve 探活/解析/进度/取消桥接
   ├─ components/
   │  ├─ confirm.ts           # 控件二次确认
   │  ├─ dialog.ts            # 弹层焦点陷阱 / Esc / 焦点还原
   │  ├─ mask-dialog.ts       # 遮挡编辑弹窗
   │  ├─ slot-input.ts        # 听写槽位输入组件
   │  ├─ undo-toast.ts        # 5 秒撤销条
   │  └─ video-zone.ts        # 视频区与控制条
   ├─ media/
   │  ├─ probe.ts             # 离屏媒体可播放探测（:1–:69）
   │  ├─ player.ts            # 区间播放 / 循环 / 变速
   │  ├─ mask-editor.ts       # 遮挡区拖拽编辑器
   │  └─ mask-playback.ts     # 遮挡弹窗播放行（:1–:97）
   ├─ storage/
   │  ├─ common.ts            # 仓储内部共享件
   │  ├─ db.ts                # IndexedDB v2 封装与探针
   │  ├─ editing.ts           # 文本/边界/拆并/重导/导出
   │  ├─ repo.ts              # 仓储公开 API
   │  └─ settings.ts          # 设置 KV
   ├─ screens/
   │  ├─ app-bar.ts
   │  ├─ dictation.ts  dictation-view.ts
   │  ├─ home.ts  home-view.ts
   │  ├─ import.ts  import.view.ts
   │  ├─ review.ts  review-view.ts  review-model.ts
   │  ├─ sentences-edit.ts  sentences-edit.view.ts  sentences-edit.state.ts  sentences-edit.io.ts  sentences-edit.audition.ts
   │  └─ settings-panel.ts  settings-view.ts
   └─ styles/
      ├─ tokens.css  app.css  mask-editor.css  mask-playback.css
      ├─ components/slot-input.css  components/video-zone.css
      └─ screens/{home,import,sentences-edit,dictation,review,settings}.css

cli/
├─ dictbee_cli/
│  ├─ __init__.py  __main__.py
│  ├─ contract.py            # 句单 v2 构建与校验
│  ├─ dictbee_prep.py        # one-shot CLI
│  ├─ server.py              # serve HTTP API
│  ├─ desktop.py             # dictbee-desktop（pywebview 窗口）
│  └─ split.py               # 两段式断句纯逻辑
├─ tests/                    # Python unittest
├─ download-model.sh  prep.sh  serve.sh
├─ pyproject.toml  requirements.txt
└─ README.md

packaging/
├─ dictbee-desktop.spec       # PyInstaller onedir/windowed/.app
├─ entry_desktop.py           # 冻结入口垫片
├─ build_mac.sh  verify_mac.sh
├─ requirements-build.txt     # 构建工具钉版
└─ icon/dictbee-icon.svg      # .icns 图标源

dist/                        # macOS 包产物（gitignore）
.build/                      # 构建 venv、PyInstaller 中间物与验收工作区（gitignore）

e2e/
├─ acceptance.mjs            # CDP 业务验收
└─ README.md

docs/
├─ PRD-dictation.md
└─ design/{mvp.md, interaction-spec.md, redesign/*}
```

同层 `*.test.ts` 与相关测试文件与源码同目录；E2E 截图输出在 gitignore 的 `e2e/shots/`。

### 2.2 依赖方向

```
core       → 无外部层依赖
storage    → core
media      → core
components → core, media
cli(client)→ core
screens    → core, storage, media, components, cli/client, 自己的 view/css
main/router→ screens, screens/app-bar
Python CLI ↔ Web：只通过句单 JSON v2 与 serve HTTP API 通信
```

硬规则：

1. `core/**` 不得出现 `document`、`indexedDB` 或 `fetch`（`web/src/legacy-guard.test.ts:161`–`:166`）。
2. `components/**` 不得 import `storage`、`screens` 或 `cli`（`web/src/legacy-guard.test.ts:85`–`:89`）。
3. `storage/**` 不得 import `screens`、`components`、`media` 或 `cli`（同文件 `:91`–`:95`）。
4. 屏与屏不得互相 import；跨屏复用下沉到 `core` 或 `components`（同文件 `:107`–`:113`）。
5. 唯一文档化例外：`web/src/media/mask-editor.ts:23` import `web/src/components/dialog.ts`。`dialog.ts` 是零业务耦合的弹层焦点/Esc/还原工具，该例外由守卫测试白名单钉住。

## 3. 数据契约

### 3.0 仲裁规则

- 句单 JSON 与 serve HTTP API 是 Web 与 Python CLI 的唯一接口。
- TypeScript 仲裁实现在 `web/src/core/sentences.ts`；Python 仲裁实现在 `cli/dictbee_cli/contract.py`。
- 两端都只接受 `format: "dictbee.sentences"` 且 `version: 2`；无旧版本兼容分支。

### 3.1 句单 JSON v2

```jsonc
{
  "format": "dictbee.sentences",
  "version": 2,
  "generator": {
    "tool": "dictbee-cli",           // 导出编辑结果时为 "dictbee-web"
    "toolVersion": "0.1.0",
    "engine": "faster-whisper",
    "model": "small",
    "language": "en",
    "device": "cpu",
    "computeType": "int8"
  },
  "media": {
    "fileName": "1.mp4",
    "durationMs": 382100,
    "sizeBytes": 123456789,
    "fileHash": "sha256:..."        // 可选；内容指纹：sizeBytes ≤ 4 MiB 整文件 SHA-256，否则 SHA-256(sizeLe64‖头/中/尾各 1 MiB)；CLI 与 Web 同规则
  },
  "options": {
    "pauseSplitMs": 900,
    "padStartMs": 150,
    "maxWords": 30,
    "maxSec": 20,
    "minWords": 3,
    "dropLowConf": true
  },
  "sentences": [
    {
      "index": 0,
      "startMs": 1130,
      "endMs": 4560,
      "text": "This is the first sentence.",
      "confidence": 0.86,           // 可选
      "source": "asr",              // asr | user
      "groupId": "g1",              // 可选；同一语法句拆段时存在
      "partIndex": 1,               // 可选；1 起
      "partCount": 2                // 可选
    }
  ]
}
```

校验规则（`web/src/core/sentences.ts:114`–`:193`；`cli/dictbee_cli/contract.py:100`–`:155`）：

- `generator` 七个字符串字段全必填。
- `media.fileName` 必填；`durationMs` 与 `sizeBytes` 是非负整数；`fileHash` 可选但必须是字符串。`fileHash` 语义是内容指纹，分支由 `sizeBytes` 决定（≤ 4 MiB 整文件；否则 `sizeLe64 ‖ 头 1 MiB ‖ 中 1 MiB ‖ 尾 1 MiB`，中段起点 `⌊(size − 1 MiB)/2⌋`，`sizeLe64` = 文件字节数小端 8 字节）。CLI `contract.file_fingerprint` 与 Web `web/src/storage/fingerprint.ts` 为同一规则两端实现，共用同一组跨语言向量。
- `options` 六字段全必填：五个整数字段下界分别为 `pauseSplitMs ≥ 1`、`padStartMs ≥ 0`、`maxWords ≥ 1`、`maxSec ≥ 1`、`minWords ≥ 1`；`dropLowConf` 必须是布尔。
- `sentences` 至少 1 句；`index` 从 0 连续；`startMs`/`endMs` 是整数且满足 `0 ≤ startMs < endMs`；当媒体时长有效时 `endMs ≤ durationMs + 2000`。
- `text` 必填；`source` 只能是 `asr` 或 `user`；`confidence` 可选但必须是有限数字。
- `groupId`、`partIndex`、`partCount` 是同一语法句拆段的成组附加字段；整段未拆的语法句不写。
- Web 导入/重导/导出前使用同一 `validateSentenceJson`；错误以人话明细返回，不部分导入（`web/src/storage/common.ts:20`–`:24`）。
- 导出时 `generator.tool = "dictbee-web"`，`source` 按各句 `textSource` 写回（`web/src/storage/editing.ts:308`–`:341`）。

配对提示不是硬拒绝：句单时长与媒体时长差超过 2000ms，或内容指纹不一致，会返回警告（`web/src/storage/common.ts` 的 `pairingWarnings`）。指纹口径：① 任一侧无 `fileHash` → 不比对；② 相等 → 通过；③ 不等且 `sizeBytes` 不同、或媒体 ≤ 4 MiB → 警告「句单指纹与当前视频不一致（…），句单可能来自其他视频」；④ 不等、`sizeBytes` 相同、媒体 > 4 MiB → 对媒体现算一次整文件 SHA-256（媒体 > 256 MiB 时跳过核对、直接警告并在控制台说明；核对失败同样保留警告），与句单 `fileHash` 相等即 M2.6 前 CLI 的整文件哈希句单（同一文件），不警告；否则警告。抽样指纹对头/中/尾三段之外的字节变化不敏感（提示信号，硬门禁仍是时间窗校验）。

### 3.2 IndexedDB schema v2

DB 名 `dictbee`，版本 `2`。打开升级时先删除全部旧 object store，再按当前 schema 重建；不做旧数据迁移（`web/src/storage/db.ts:8`–`:107`）。

五个 object store：

| store | keyPath | index | 行字段 |
|---|---|---|---|
| `media` | `id` | — | `id, fileName, kind('audio'\|'video'), mime, durationMs, sizeBytes, blob, fileHash?, maskRect?, createdAt`；入库时 `MediaDraftMeta.kind?` 由探测结果传入（`web/src/storage/repo.ts:29`–`:35`） |
| `sets` | `id` | `mediaId` | `id, mediaId, format, version, generator, options, sentenceCount, confirmed, createdAt, lastActiveAt, cursor?: {segId, scopeKey}`（`web/src/storage/db.ts:39`–`:52`） |
| `segments` | `id` | `setId` | `id, setId, mediaId, index, startMs, endMs, text, textSource('asr'\|'user'), boundaryAdjusted, confidence?, groupId?, partIndex?, partCount?, outcome(Outcome\|null), lastActiveAt` |
| `attempts` | `id` | `segmentId` | `id, segmentId, seq, outcome, wordAttempts, extraCount, elapsedMs, at` |
| `settings` | `key` | — | KV：`normRules, loopTimes, loopGapMs, rate, autoJudge, strictNorm` |

关键行语义：

- `sets.id = mediaId`，每媒体最多一个生效课程（`web/src/storage/common.ts:56`–`:61`）。
- `sets.cursor?` 是单游标续听位置：`segId` 加 `scopeKey` 表示某听写范围内的最近一次中断；它是可选字段，不改 IndexedDB 版本，因为 IDB 记录没有 schema 需要升级。
- `segments.outcome` 是最近一次听写记录的内部结果；`null` 表示未听写。用户可见状态只有未听写 / 听对 / 没听对（`web/src/storage/db.ts:54`–`:71`）。
- `attempts.wordAttempts` 与答案槽位一一对应：`{ slotIndex, input, final('correct'\|'wrong'\|'missed') }`；`extraCount` 记录不占槽的多余词（`web/src/core/types.ts:34`–`:56`）。
- 设置键与默认值以 `web/src/storage/settings.ts:13`–`:29` 为准：`normRules` 四开关全开；`loopTimes=3`；循环间停 `600ms`；`rate=1`；`autoJudge=true`；`strictNorm=false`。

不变量：

1. 新课程 `confirmed=false`；句单核对确认后置 `true`（`web/src/storage/common.ts:143`–`:165`；`web/src/storage/repo.ts:215`–`:223`）。
2. 听写记录只插不改。检查时只更新内存与内联横幅，不写 IDB；检查态确认下一句、以任何方式离开听写页或点「结束并复盘」时先由 `saveAttempt` 在单事务内插入 1 行 attempt 并更新 `segments.outcome`（DIC-025）。
3. 仓储不提供自动选句接口；听写范围与起始句由 `web/src/core/dictation-plan.ts` 的纯函数层决定，游标只由范围内的 `loadSeg` 写入（DIC-024）。
4. 删除课程时在单事务级联删除 `media → sets → segments → attempts`（`web/src/storage/repo.ts:226`–`:238`）。
5. attempt 行只插入、不更新。删除只随结构删行（并句被并的行、重导超出且未人工修正的行）或随课程级联发生；文本变更与重新听写不清空记录。结构性删除随行清理，避免孤儿 attempt（`web/src/storage/editing.ts:142`–`:193`、`:195`–`:301`；`web/src/storage/common.ts:174`–`:183`）。
6. 句段 id 首次生成后不变；拆句前半保留原 id 与听写记录，后半新 id 加 `.n` 后缀并从零记录；并句只重排 `index`（`web/src/storage/common.ts:78`–`:88`；`web/src/storage/editing.ts:86`–`:140`）。
7. 安全来源（localhost / https）下内容指纹（与 CLI 句单 `fileHash` 同规则，M2.6）相同的新文件复用同一 `mediaId` 并重导；非安全来源（如局域网 http）无法计算指纹，退回「文件名 + 时长差 ≤2 s」去重，并控制台警告一次；同名但内容不同新建 `mediaId` / 课程并提示「同名文件内容不同：已新建课程，原课程保留」（IMP-019）。同一课程重导按 `index` 匹配。`textSource='user'` 或 `boundaryAdjusted=true` 的人工修正句保留文本、边界与听写记录；未修正句更新文本 / 时间但保留听写记录；仅超出新句单且未人工修正的句删除并随行清记录；句数差异超过 ±30% 给警告；`confirmed` 重置为 `false`（`web/src/storage/common.ts:73`–`:76`；`web/src/storage/editing.ts:195`–`:301`）。
8. 句子编辑统一走 `updateSegment(id, { text?, startMs?, endMs? })`；编辑不触碰 outcome / attempts（`web/src/storage/editing.ts:42`–`:84`）。

### 3.3 存储安全

- `probeStorage()` 在 `settings` store 内写-读-删临时 key，失败即视为本地存储不可用（`web/src/storage/db.ts:219`–`:234`）。
- 课程库与复盘页读取 `navigator.storage.persisted()` 与 `estimate()`，展示已用量、配额与持久化状态（`web/src/screens/home.ts:128`–`:148`；`web/src/screens/review.ts:115`–`:130`）。
- 用户可在设置面板或复盘页显式申请 `navigator.storage.persist()`；结果即时提示（`web/src/screens/settings-panel.ts:74`–`:90`、`:174`–`:181`；`web/src/screens/review.ts:325`–`:335`）。
- 非安全来源（如局域网 http）缺少 `crypto.subtle`，无法计算内容指纹；导入去重退回「文件名 + 时长差 ≤2 s」，并控制台警告一次（`web/src/storage/repo.ts:70`–`:78`、`:86`–`:95`）。

## 4. CLI 设计（Python 3.11–3.13）

### 4.1 命令与参数

```
cd cli && .venv/bin/dictbee-prep <media> [-o out.json] [one-shot options]
cd cli && .venv/bin/dictbee-serve [--host 127.0.0.1] [--port 8765] [--model small] [--model-dir dir] [--web-dir dir]
```

one-shot 参数（`cli/dictbee_cli/dictbee_prep.py:99`–`:140`）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `<media>` | — | 输入音/视频文件 |
| `-o, --out` | `<媒体名>.sentences.json` | 输出路径 |
| `--model` | `small` | `tiny/base/small/medium` |
| `--language` | `en` | 转写语言 |
| `--vad` | `auto` | `auto/on/off`：auto 先自检 VAD 可信度，不可信自动改全音频；on 强制 VAD；off 强制全音频 |
| `--device` | `auto` | `auto/cpu` |
| `--pause-split-ms` | `900` | 句内强停顿分段阈值；最小 1 |
| `--max-words` | `30` | 单段词数上限；最小 1 |
| `--max-sec` | `20` | 单段时长上限；最小 1 |
| `--min-words` | `3` | 短段并入阈值；最小 1 |
| `--pad-start-ms` | `150` | 句首气口；最小 0 |
| `--drop-low-conf` / `--no-drop-low-conf` | 开 | 低置信孤立词段防线开关 |
| `--initial-prompt` | 空 | 转写提示文本 |
| `--hotwords` | 空 | 空格分隔的偏门词 |
| `--model-dir` | — | 本地模型目录 |
| `--overwrite` | 关 | 覆盖输出文件 |

serve 启动参数（`cli/dictbee_cli/server.py:617`–`:635`）只有 `--host`、`--port`、`--model`、`--model-dir`、`--web-dir`。`--host` 默认 `127.0.0.1`，仅本机 IPv4 回环（无鉴权，不对局域网开放）；显式 `::` 为双栈任意接口、`0.0.0.0` 为 IPv4 任意接口，均对局域网开放，仅供可信网络下的 iPad / 局域网访问，启动时 stderr 警告（`server.py:617`–`:667`）。

退出码：`0` 成功；`2` 参数或文件错误；`3` 解码失败；`4` 模型加载或下载失败（`dictbee_prep.py:29`）。

### 4.2 安装与模型

- 首选 `cd cli && uv sync`；无 uv 时用 `python3 -m venv .venv` 后安装 `requirements.txt -e .`（`cli/README.md`）。
- 桌面端加装可选 extra：`cd cli && uv sync --extra desktop` 或 `.venv/bin/pip install -e '.[desktop]'`；运行期 `HF_HOME` 默认写入产品数据目录的 `hf/`。
- M2 打包在独立 `.build/venv` 中安装 `packaging/requirements-build.txt` 与 `-e cli[desktop]`；PyInstaller 和 hooks-contrib 成对钉版。M2.5 起默认 small 模型随包分发：spec datas → `Contents/Resources/models/faster-whisper-small/`（`sys._MEIPASS` 经符号链接可见），build 前 `packaging/models-small.sha256` 校验，随包 `THIRD_PARTY_NOTICES.md`；其余档位仍按 HF 下载到 `hf/`。
- 直接依赖是 `faster-whisper`；PyAV 版本由 `cli/pyproject.toml:6`–`:13` 钉住，支持 Python 3.11–3.13。
- 模型解析顺序：显式 `--model-dir` → 按运行环境二选一（冻结包查 `sys._MEIPASS/models/faster-whisper-small/`，仓库态查 `cli/models/faster-whisper-<model>/`，冻结态不会再去查 `cli/models/`） → HuggingFace 下载。`download-model.sh` 支持预下载。
- 运行期只监听本地/局域网端口，不发起业务外联。

### 4.3 解码与转写

- PyAV 直接解码音轨；常见 mp4/m4a/mp3/wav 无需系统 ffmpeg。
- 转写先解码一次 16kHz 音轨并跑 Silero VAD，再按 `--vad` 选路（`cli/dictbee_cli/dictbee_prep.py:231`–`:310`）。`auto` 用 50ms 帧自检 VAD gap 的能量：gap 总长 <5s 或 gap 有声帧占比 <50% 判可信；≥5s 且占比 ≥50% 判不可信并回退全音频。VAD 完全没有可用语音参照时，用全音频 P90 RMS 计算有声帧占比；满幅音乐/唱回退，全数字静音仍可信（`:313`–`:374`）。
- 可信或 `--vad on` 走 `vad_filter=True` + `vad_parameters={speech_pad_ms:600, min_silence_duration_ms:2500}`；不可信或 `--vad off` 走 `vad_filter=False` + `condition_on_previous_text=False`，并在未提供 `initial_prompt` 时使用中性标点 prompt。两条路径都用 `language`、`beam_size=5`、`temperature=0.0`、`word_timestamps=True`，并透传可选 `hotwords`（`dictbee_prep.py:265`–`:296`）。
- 词级结果转换为毫秒 `Word(start_ms, end_ms, text, probability)`（同文件 `:297`–`:310`）。
- 解码失败可按错误提示用 ffmpeg 抽音轨后重试。

### 4.4 断句算法：标点定句、句内停顿分段

实现事实源：`cli/dictbee_cli/split.py:1`–`:45` 与 `:267`–`:344`。

1. **第一阶段：语法句**。词尾剥掉尾引号/括号后，以 `. ? !` 断出语法句；整个词流没有任何句末标点时启用无标点流兜底：强停顿分出的各段直接成句，不打 `groupId/partIndex/partCount`（`split.py:115`–`:131`、`:297`、`:336`–`:341`）。
2. **第二阶段：句内段**。同一语法句内，下一词 `startMs` 与当前词 `endMs` 的间隙 ≥ `pauseSplitMs` 时拆段（`:134`–`:146`）。
3. **上限兜底**。段词数超过 `maxWords` 或时长超过 `maxSec` 时重复切分：最近逗号 → 最大正向词间隙（同间隙靠中点，再并列取后者）→ 硬断；词数溢出时前段不超过 `maxWords`（`:81`–`:111`、`:149`–`:164`）。
4. **短段合并**。词数小于 `minWords` 的段只与同一语法句内相邻段合并，优先前段；不跨越强停顿，并后不得超过 `maxWords` 或 `maxSec`（`:167`–`:189`）。
5. **低置信防线**。开启 `dropLowConf` 时，满足「单词段、词概率 < 0.3、与前词不相连（强停顿或重叠/贴合）、与后词强停顿」的幻觉段并入词流上一段；词流开头无前段则丢弃（`:52`–`:56`、`:198`–`:264`）。
6. **输出**。`startMs = max(0, 首词 start − padStartMs)`；`endMs = min(媒体时长, 末词 end + 300ms)`，并保证 `startMs < endMs`；句概率均值写入可选 `confidence`；同一语法句拆成 ≥2 段且不是无标点流时写 `groupId/partIndex/partCount`（`:310`–`:344`）。

可解释不变量：每个输出段内最长词间隙小于 `pauseSplitMs`；同一语法句各段文本按序拼回不丢词、不重排（`:32`–`:33`）。

### 4.5 serve HTTP API

实现事实源：`cli/dictbee_cli/server.py`。默认端口 `8765`；浏览器来源经 Origin 白名单校验——本地 dev 回环（任意端口）、局域网 http（RFC1918 / 链路本地 / `*.local` / `*.home.arpa`）与 `https://<user>.github.io` 放行并回显 `Access-Control-Allow-Origin` + `Vary: Origin`，其余（含 `null`）403 且不带 CORS 头；无 Origin 的非浏览器请求放行（`origin_allowed`，`:68`–`:76`）。预检另带 `Access-Control-Allow-Private-Network: true`（兼容旧 PNA 引擎，非安全边界）。JSON 错误形如 `{"error": "人话信息"}`（docstring `:1`–`:12`；`_send` / `_body` / `_reject_origin` / `do_OPTIONS` `:426`–`:466`）。所有响应标识 `Server: dictbee-serve`，空闲连接 30 秒超时（Handler `:416`–`:424`）。`web_dir` 由 `resolve_web_dir` 解析：显式站点目录 → 冻结包 `sys._MEIPASS/web/dist` → 仓库 `web/dist` → None（纯 API）；命中都要求 `index.html`，存在时由 `resolve_static_path` 安全映射并同源托管（`:99`–`:138`，响应见 `_serve_static` `:488`–`:530`）。静态 200 带安全头且无 CORS 头；错误边界保证响应开始后若遇 I/O 错误只断连，不写第二个响应。白名单是纵深防御而非鉴权：放行所有 `*.github.io`（含他人站点），同账号项目站同源不受 CORS 约束；真正边界是浏览器本地网络权限提示，Safari 无此提示。

| 方法与路径 | 语义 |
|---|---|
| `OPTIONS` | CORS 预检：Origin 白名单外 → 403（无 CORS 头）；白名单内 → 204，回显 ACAO + `Vary: Origin` + PNA 兼容头（`:426`–`:466`） |
| `GET /` / `GET /<静态路径>` | 仅 `web_dir` 存在时进入：`/` → `index.html`，普通文件按显式 MIME 表回显 `no-cache`、`X-Frame-Options: DENY`、`CSP frame-ancestors 'none'`、`Referrer-Policy: no-referrer`、`nosniff` 且无 CORS 头；目录/目录尾斜杠/越界/控制字符 4xx，不列表（`:120`–`:138`、`:468`–`:530`） |
| `GET /api/ping` | 返回 `{"tool","version","model"}`（`:412`–`:413`） |
| `POST /api/parse` | multipart 上传；必须提供字段 `file`。可选字段：`vad`、`pauseSplitMs`、`maxWords`、`maxSec`、`minWords`、`padStartMs`、`initialPrompt`、`hotwords`；`vad` 仅接受空串/`auto`/`on`/`off`，空串按 `auto`。`dropLowConf` 是服务端固定默认开，不作为表单字段。成功返回 `{"jobId"}`；单文件 >2 GiB → 413，等待队列 >4 → 429（参数校验 `:263`–`:292`；上限落点 `create()` `:244`–`:261`、`_body()` `:441`–`:445`、`do_POST` 捕获 `:532`–`:563`；常量 `:51`–`:52`） |
| `GET /api/jobs` | 列出未完成 job：`jobId, fileName, phase, pct`（`:331`–`:335`） |
| `GET /api/jobs/<id>` | 返回 `phase, pct, etaSec, error`；不存在返回 404（`:294`–`:301`、`:480`–`:484`） |
| `GET /api/jobs/<id>/result` | `done` 返回句单 JSON v2；`error/cancelled` 或未完成返回 409；不存在返回 404（`:303`–`:316`） |
| `POST /api/jobs/<id>/cancel` | 请求取消；已结束返回 409；`queued` 直接转 `cancelled`；运行中设置协作取消标志（`:318`–`:329`） |

phase 枚举是 `queued | decode | transcribe | build | done | error | cancelled`；前四个未终态可进入 `GET /api/jobs`（`:49`、`:170`–`:193`）。

- 单 worker 串行消费；模型惰性加载并被所有 job 复用（`:225`–`:232`、`:380`–`:409`）。
- 进度按已转写音频秒数 / 总时长估算；`etaSec` 由进度外推（`:353`–`:361`）。
- 取消是段粒度协作取消：`transcribe_words` 在每个 segment 前检查标志，命中后抛出取消异常并标记 `cancelled`（`dictbee_prep.py:233`–`:240`、`:297`–`:299`；`server.py:374`–`:377`、`:402`–`:403`）。
- job 与临时文件在内存/临时目录管理。结果第一次被成功取走时删除临时文件；每 24 小时兜底清理；serve 退出时清理临时根；进程重启后内存 job 丢失（`:7`–`:10`、`:303`–`:313`、`:337`–`:345`、`:665`–`:666`）。
- 前端探针超时 800ms；CLI 不可达时每 5 秒重试；解析进度轮询 1 秒（`web/src/cli/client.ts:18`–`:25`）。
- 桌面端复用 `make_server` + `serve_forever`（daemon）；关窗 → shutdown/server_close/cleanup_tmp；端口占用按 `/api/ping` 的 `tool` 分两类提示页；SIGINT 由 Cocoa 终止（退出 0），SIGTERM 返回 143。页面 URL 带 `desktop=1`；冻结 GUI 在 fd 级重定向 stdout/stderr 到 `desktop.log`，C/C++ 输出也落同一文件。

## 5. 归一化、会话与检查

### 5.1 归一化

事实源：`web/src/core/normalize.ts:1`–`:75`。

| 规则 | 状态 | 说明 |
|---|---|---|
| N1 | 常开 | Unicode NFKC；剥零宽与格式控制符 |
| N2 | 可开关，默认开 | 弯引号、反引号转直引号 |
| N6 | 可开关，默认开 | 转小写 |
| N7 | 可开关，默认开 | 删除标点/符号，保留 `'` 与 `-` |
| N8 | 可开关，默认开 | 删除两侧均为字母的词内连字符，循环处理连续连字符 |
| N10 | 常开 | 折叠空白、分词，并把 `'s/'ll/'re/'ve/'d/'m/'t` 碎片并入前一 token |

`NormRules` 只有 `n2/n6/n7/n8` 四个开关；N1 与 N10 不占开关位。默认全开（`web/src/core/types.ts:9`–`:22`；`normalize.ts:10`–`:16`）。`strict` 参数来自持久化设置 `settings.strictNorm`（设置面板「严格模式」，默认关，`web/src/storage/settings.ts:19`、`:28`；`settings-view.ts:88`–`:91`）；开启时 `resolveRules` 把四个开关全部视为 false，面板四个等价开关禁用但 `normRules` 存储值不改写（`normalize.ts:22`–`:24`；`settings-panel.ts:33`–`:44`）。听写屏用同一 `normRules + strictNorm` 组合生成槽位、载入会话与复盘跳回词数（`dictation.ts:119`、`:202`、`:379`）。

答案与用户输入必须走同一条 `normalize/tokenize` 管道（`web/src/core/judge.ts:3`–`:16`）。

### 5.2 听写会话

事实源：`web/src/core/session.ts`。

- `createSession` 维护槽位、已填文本、跳过标记、当前槽、输入缓冲、`typing/checking` 相位、检查次数与快照（`:76`–`:106`）。
- `setTyping()` 是唯一写缓冲入口；组件层再同步真实 `input.value` 与视图，避免状态与 DOM 分叉（`session.ts:47`–`:48`；`web/src/components/slot-input.ts:200`–`:205`）。
- 空格在打字态提交当前缓冲，在检查态进入下一句；回车在打字态对有输入的句子检查，无输入时不检查、不前进，在检查态进入下一句（DIC-005）。
- 检查态退格或点击没听对槽会恢复快照并进入回改；`restore` 恢复检查前状态，`first-unresolved` 定位首个非 correct 槽（`session.ts:283`–`:292`、`:166`–`:205`）。
- 设置变更通过 `SETTINGS_EVENT` 广播，听写屏在下一句消费；设置常量唯一源在 `web/src/core/settings.ts:5`–`:13`。

### 5.3 检查语义与听写结果

事实源：`web/src/core/judge.ts:23`–`:52`；`web/src/core/session.ts:274`–`:296`；`web/src/core/types.ts:45`–`:56`。

1. 槽位数等于归一化答案 token 数；每个槽保存归一化答案与归一化词长（`judge.ts:8`–`:16`）。
2. 听写计划与可听写句数 N 只包含归一化后 token 数大于 0 的句；听写相关界面的序号按可听写句重排，核对页 01/02/… 仍用句单原始序号；0 词句保留在核对页并标「无文字 · 不进入听写」（IMP-018）。
3. 检查时对每个槽内文本再次归一化并分词：空 token 记 `missed`；首个 token 与答案相同记 `correct`，否则 `wrong`；多余 token 累计进 `extraCount`，不占槽。
4. 通过条件是 `wrongCount === 0 && missedCount === 0 && extraCount === 0`。
5. 界面只显示听对 / 没听对两态。`Outcome` 三值在会话中由 `nextOutcome()` 决定：没听对为 `failed`；听对且 `judges === 1` 为 `first-pass`（直接听对）；听对但已发生后续检查为 `rewritten-pass`（改后听对）（`session.ts:293`–`:295`）。
6. 撤销检查不清除 `judges` 计数；因此首次检查后撤销再改对，最终仍归入 `rewritten-pass`（`:283`–`:292`）。
7. 内联横幅显示听对 / 没听对与对、错、漏、多余计数；撤销入口 5 秒后隐藏，但检查态槽色与回改仍可用（`web/src/screens/dictation.ts:166`–`:185`）。
8. 检查态下一句、检查态离开听写页或检查态点「结束并复盘」先调用 `saveAttempt`；保存失败保留重试入口且留在本句，成功后加载下一句或进入复盘。守卫保存进行中若用户取消导航，保存成功后按「下一句」继续会话且不二次落库；保存失败且导航已取消则留在本句报错，导航仍挂起则回拨听写页报错（DIC-025）。
9. 导出 JSON 的调用方必须传入与屏幕相同的归一化规则；未传时控制台警告一次并按默认口径导出（REV-011）。

续听游标：

- 范围内每次句段载入（`loadSeg`）都写 `SetRow.cursor = { segId, scopeKey }`；范围外深链不写游标，不改听写记录（DIC-024）。
- 当前范围走完时清除该课程游标，然后进入复盘（`dictation.ts:217`–`:259`）。

### 5.4 媒体呈现与可播放探测

事实源：`web/src/media/probe.ts:1`–`:69`；`web/src/components/video-zone.ts:13`–`:103` 与 `:236`–`:273`。

- 导入选择素材后调用 `probeMedia(url, timeoutMs = 4000)`。`loadeddata`（首帧已解码）视为可播放；`error` 或 4 秒超时不可播放。探测同时返回 `hasVideo`、`durationMs` 和 `reason`。
- 听写 / 核对页的 `VideoMediaKind` 是 `'video' | 'audio' | 'none'` 三态，`data-media` 只取这三个值。导入页按探测结果决定有画面 / 无画面形态，不按 MIME 猜测。
- 播放区无视频轨时进入 `audio` 形态：隐藏画面、显示 `video-note` 并保留控制条；解码错误或 5 秒无帧进入 `none` 形态：隐藏画面、显示说明并移除控制条。遮挡入口只在 `video` 形态出现。

遮挡弹窗：

- `MaskDialogOptions.playback = { pause, play, resume, isPlaying }`，`seekToMs` 缺省定位素材中点（`web/src/components/mask-dialog.ts:17`–`:38`、`:121`–`:129`）。
- 播放 / 暂停、进度拖动和时间显示由 `web/src/media/mask-playback.ts:1`–`:97` 渲染在画面下方独立一行；关闭弹窗先暂停并销毁播放行。

槽位布局契约：

- 槽底宽度是 `calc(max(var(--n) * 0.82em, 1.1em) + 8px)`，其中 `--n` 是归一化词长（`web/src/styles/components/slot-input.css:2`、`:44`–`:45`）。
- 槽行使用 `justify-content: safe center; flex-wrap: wrap;`，长句换行而不是压缩或溢出（同文件 `:29`–`:30`）。
- 检查态不改槽宽，避免检查时整行重排（CSS 契约测试钉住）。

## 6. 实施批次

实现按可回归提交推进，不再使用任务单元编号：

| 批次 | 结果 |
|---|---|
| 批 1（commit `affaad4`） | 句单契约 v2、IndexedDB v2、设置键集、设计 token 与壳、听写/课程库/复盘三屏、CLI v2 与 E2E 主体 |
| 批 2（commit `55af9bd`） | 导入页「藏书入库」：自动解析、草稿/失败/取消状态机；句单核对页：顺序核对、显式保存、拆分与确认 |
| 批 3（commit `3a0180b`） | 契约与产品文档回写；删除旧原型与死代码；补依赖/旧交互守卫与 CSS 缺口测试；执行最终回归 |
| 批 4 | 可播放探测、无画面收起、遮挡播放行、句单显式保存与离开守卫、听写记录只增不删、范围 / 续听、两态复盘与领域术语统一 |
| 批 5（当前） | 检查态离开落库、0 词句排除、游标范围、内容指纹去重、续读带、导出口径与文档对账；终审修正：守卫状态机、指纹特性探测、复盘续听入口 |
| 批 6（M2） | macOS arm64 打包、桌面态标记、冻结态 fd 日志、数据目录覆写与真跑产物验收 |
| 批 7（M2.5） | 内置 small 模型、锁文件与第三方声明、离线冒烟、桌面态文案 |
| 批 8（M3） | GitHub Releases 发布脚本（预检/构建/核验/draft 发布）、v0.1.0 发布说明、README 下载安装、第三方声明完整清单与 FFmpeg GPL 对应源码 |

每批以项目 `AGENTS.md` 的前端、CLI 与 E2E 回归命令为门禁；E2E 由总管统一调度。

## 7. 已决项与当前风险

### 7.1 已决项

| 决策 | 现状 |
|---|---|
| PC 三档视口 | 只支持 1180×820 / 1440×900 / 1920×1080 |
| 听写口径 | 界面两态听对 / 没听对；`Outcome` 三值是内部细分；检查态确认下一句、离开或结束并复盘先落库（DIC-025） |
| 检查形态 | 单一整句槽位检查，结果内联显示；无独立检查屏 |
| 归一化 | N1/N10 常开；N2/N6/N7/N8 可开关且默认全开；strict 来自 `strictNorm` 设置，检查时解析、不覆盖开关值 |
| 听写记录 | 只增不删；文本变更、重新听写与听写选中不清空；删除只随结构删行或课程级联 |
| 显式保存 | 句单文本 / 时间进入草稿，保存或回车落库；拆分 / 并句确认即落库 |
| 媒体呈现 | `probeMedia` 先探测可播放；视频区 `video/audio/none` 三态，无画面自动收起 |
| 遮挡区 | 默认关闭；入口在听写页视频区与课程库课程卡；编辑弹窗可播放并定位当前帧或素材中点 |
| 续听游标 | `SetRow.cursor?` 按 scopeKey 记住最近一次中断；可选字段不升版 |
| 旧设计 | 不保留旧原型、PWA/A2HS、提示档、模式切换、独立检查屏 |
| 范围外 | 双语翻译、全量备份导出、移动 tabbar 均不做 |
| M2 包 | macOS arm64 先不签名、不公证；bundle id 发布后不可改；默认 small 随包（MIT，锁文件 + 第三方声明）；其他档位 HF 下载；捆绑 CPython 3.13.3，发布前升级到最新补丁版重打包 |

### 7.2 当前风险与缓解

| 风险 | 缓解 |
|---|---|
| ASR 文本错误冤枉用户 | 句单核对是主流程；句单可编辑、重导保留人工修正；低置信孤立词段默认防线 |
| 键盘/焦点/缓冲不同步 | 会话状态机 + `setTyping` 唯一入口；组件同步真实 input；真实键盘测试覆盖 |
| 长句槽位重排/溢出 | 固定槽宽公式、1.1em 地板与 `safe center + wrap`；E2E 三档视口测量 |
| 本地存储被浏览器驱逐 | 启动探针、持久化状态展示、显式申请持久化；媒体 blob 与进度同库 |
| serve 进程生命周期 | 内存 job 重启丢失有明确提示；结果取走/24h 清理临时文件；取消为段粒度协作取消 |
| 模型缺失或解码失败 | 模型目录/预下载路径与人话错误；ffmpeg 抽音轨兜底 |
| 大视频解析耗时 | 单 worker 串行、1 秒轮询、协作取消；可按素材调整断句与模型参数 |
| 未签名分发 | M3 决定：不签名、不公证，经 GitHub Releases 分发（维护者决定）。缓解：ad-hoc 签名 + 同渠道 SHA256SUMS（只防损坏，不提供发布者身份）；README「下载安装」与发布说明写明下载来源、SHA-256 校验与 Gatekeeper「仍要打开」步骤；`packaging/release_mac.sh` 从干净 tag 树构建并以 draft → 核验 → 发布，DMG 根与 Release 资产含完整第三方声明（FFmpeg GPL-3.0-or-later 对应源码）；DMG ≈524 MB（GitHub Releases 单文件 2 GB 上限内）。残余风险：无法防渠道篡改；Gatekeeper 步骤对普通用户有门槛 |

---

*本文档为当前实现契约。句单 JSON、serve API、IndexedDB schema、设置键集或检查口径变更，必须先改本文并同步两端实现。*
