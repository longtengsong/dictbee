# DictBee 英语听写 MVP · 技术设计（架构契约）

> 上游：`docs/PRD-dictation.md` v0.4（FR/AC 口径基准）、`design/dictation/`（界面已定稿：DESIGN.md + 8 屏 HTML + tokens.css/app.css）。
> 本文档是 MVP 实现的**架构契约**：实现工人照 §6 的 UNIT 顺序执行，接口与规则以本文为准。
> 本文与 PRD 的**有意偏离**（由派发指令拍板，优先级高于 PRD）：
> 1. **解析管线 = whisper 直出**【★主流程更新，用户拍板】：**唯一主流程 = 导入视频 → 自动解析（本机 CLI）→ 句单编辑确认 → 听写**。CLI（Python + faster-whisper）对音/视频断句+转写产出「句单 JSON」直接作为答案文本；PRD 的「粘贴教材文本录入（FR-1.2）」与「手动听音标句（FR-2.2）」**降级为无 CLI 环境的兜底，P2 暂缓实现、入口弱化**（原型 import.html 已按此改：`.fallback` 弱化条）。
> 2. **MVP 实现范围**：S2 导入页 = 选视频 + 自动解析状态流（新 import.html 原型）；U10 = 新原型屏 `sentences-edit.html`；S3 打点标句（segment.html）/S4 页级降级（page-mode.html）**不实现**（P2 兜底候选）。
> 3. **MVP 提示阶梯含 H1–H4 全档**（原型 thumb-bar 已含 H2/H3 按钮，实现成本低，与派发口径一致）。
> ⚠️ `design/dictation/DESIGN.md` 文件清单尚未同步 sentences-edit.html 与新 import 流程（其 mtime 早于 HTML 改动）——**实现以 HTML 原型为准**，DESIGN.md 由设计侧后续补记。

## 0. 范围与目标

**做什么**：选视频 → 网页调起本机 CLI 自动解析（进度状态流）→ 句单编辑确认（U10，主流程必经节点；「直接听写」可跳过但留「待核对」标记）→ 逐句遮罩听写（循环/变速/逐词填空/提示/判定）→ 判定回顾 → 复盘。全数据本地 IndexedDB，无后端、无登录、无云端（解析在本机 Mac 运行）。

**平台**：iPad Safari（横屏 1180×820 优先）+ Mac Chrome。Vite 静态站；除首次 CLI 模型下载外全离线（NFR-1）。

**明确不做（本 MVP）**：视频帧 OCR、字幕导入、**粘贴教材文本 + 手动标句（P2 兜底，暂缓实现）**、素材库重命名/多 Set 管理（每媒体 1 个生效句单）、**全量数据导出/备份**（句单 JSON 导出属 U10 范围）、SW 离线、键盘快捷键完整层、双语对照、统计图表。

**★主流程更新 · CLI 桥接方式与理由**（原「CLI 产文件 → 网页导入」决定被用户拍板的主流程取代）：
- 主流程要求导入页呈现**解析状态流（进度/完成摘要）**（import.html 原型 parsing/done 两态、home.html 解析中卡片），网页必须能发起解析并取进度 → 采用 **CLI `serve` 子命令**：Python stdlib `http.server` 起本地服务（零新增依赖），网页经 fetch 上传视频、轮询进度、取句单 JSON。
- 地址推导：网页用 `location.hostname` 推导服务地址（Mac Chrome 同机 = `127.0.0.1:8765`；iPad Safari = Mac 局域网 IP，需 CLI 以 `--host 0.0.0.0` 显式开放）。CORS 由 CLI 侧加 `Access-Control-Allow-Origin: *` 单头解决。
- **NFR-1 口径澄清**：回环/局域网 fetch 不算「业务请求」，音频与文本不出用户设备；App 本身仍是纯静态站。
- 降级兜底（入口弱化，原型 `.fallback` 条）：CLI 不可达（探针超时 800ms）→「手动导入句单 JSON」；无 CLI 且无 JSON →「粘贴文本+手动标句」（P2 暂缓）。
- **原「CLI 命令行产 JSON → 网页导入」路径保留为兜底与自动化验收通道**（U4 的 one-shot 子命令继续存在，serve 复用同一转写+断句管线）。

---

## 1. 技术栈决定

### 1.1 前端：Vite + TypeScript，**零框架**（无 React/Vue/Preact）

**理由**：
1. **原型即纯 HTML/CSS**：各屏已定稿为 class 切态（`data-state`，每屏 1–2 态），无组件树、无跨屏共享组件状态；迁移 = 把 `<style>` 块搬到 css 文件，动量最小。
2. **核心交互是命令式的**：`<video>` 循环播放、软键盘/composition、循环计时器、`preservesPitch` 全是命令式 API；虚拟 DOM 在这里帮不上忙，反而垫一层 ref/effect 复杂度（iPad Safari 调试更难）。
3. **单人维护 + 零运行时依赖**：bundle <50KB，无框架升级维护负担，离线加载零请求。
4. **判定核心本就框架无关**（NFR-7 分层：core 纯函数 + 薄 UI）。

**代价与纪律（必须遵守）**：
- 每屏一个模块，**状态对象 + 显式 `render()`**；禁止散落式 DOM 修改。
- 听写屏（S5）是唯一状态密集屏：状态收敛进一个 `state` 对象，只允许 `update(patch)` 入口改状态并触发渲染。
- **逃生舱（实现时决定）**：若听写屏 DOM 同步复杂度失控（预计槽位 ≤30 词/句，不应发生），允许局部引入 Preact（`preact` + `@preact/preset-vite`），**须先在 PR 报告说明失控点**；其余屏永不引框架。

**配套**：`vitest`（纯函数单测，jsdom 不引——DOM 逻辑靠 dev 走查）；`typescript` strict；包管理 pnpm（node 24 / pnpm 10 已就绪）。状态管理不引库；IndexedDB 手写 ~100 行薄封装（见 §3.2），**不引 `idb` 依赖**（MVP 5 个 store 用不上其抽象，减少一个依赖）。

### 1.2 CSS 迁移方案（设计稿 = 事实源，类名不变）

| 动作 | 说明 |
|---|---|
| `tokens.css` → `web/src/styles/tokens.css` | **原样复制**（含深色 `prefers-color-scheme` 全套、`--safe-b`、`--tap`、`--font-book`） |
| `app.css` → `web/src/styles/app.css` | 原样复制（`.app/.app-bar/.btn/.tbtn/.slots/.slot/.diff-line/.w-*` 等公共件）。`.note-strip` 是设计标注条，实现**不渲染**该节点（CSS 规则保留无害，可删） |
| 各屏 `<style>` 块 → `web/src/styles/screens/<name>.css` | 每屏一份，选择器与类名**逐字照抄**；`--n` 槽宽变量机制（`.slot--w`）照用 |
| `icons.svg` → `web/public/icons.svg` | SVG sprite 原样复制；引用改 `<use href="/icons.svg#i-x"/>` |
| 字体 | 系统栈（`--font-sans`/`--font-book`），**不加载任何 webfont**（NFR-1 零请求） |
| 入口 | `web/src/main.ts` 按路由 import 对应屏 css（Vite 打包去重 tokens/app.css 全局两份） |
| ★主流程更新 | U6 照抄**新版 import.html**（parsing/done 两态 + `.fallback` 弱化条）；U10 照抄**新屏 `sentences-edit.html`**（句列表行内编辑/±100ms/拆并/试听/导出，含 `.fixed-mark` 修正标记）。segment.html 样式不再被引用 |

### 1.3 运行形态

- 路由：hash 路由（`#/home` `#/import` `#/dictation` `#/verdict` `#/sentences/:setId` `#/review/:setId`，另 `#/dev/player` 仅 dev build）。hash 路由避免静态站 404 回退配置。
- `web/manifest.webmanifest`（name/icons/standalone）+ A2HS 引导（BR-12，§6 U11）。
- ★主流程更新：**CLI 服务发现**：`web/src/cli/client.ts` 以 `http://${location.hostname}:8765` 为基准（端口可经 `?cliPort=` 覆写），启动探针 `GET /api/ping`（800ms 超时）；探测结果决定导入页主路径/兜底路径的呈现。
- 部署：`pnpm build` → `dist/` 静态目录；开发期 iPad 访问 `vite --host` 局域网地址（此时 CLI 需 `serve --host 0.0.0.0`）。无后端进程（CLI serve 是用户本机的伴生进程，非部署依赖）。

---

## 2. 模块划分与依赖方向

### 2.1 目录结构

```
dictbee/
├─ web/                      # Vite + TS 静态站（听写 App）
│  ├─ index.html  vite.config.ts  package.json
│  ├─ public/icons.svg  manifest.webmanifest
│  └─ src/
│     ├─ main.ts             # 入口：路由注册 + 全局 css
│     ├─ router.ts           # hash 路由（≤80 行）
│     ├─ core/               # ★ 纯函数层：零 DOM、零 storage import、可单测
│     │  ├─ types.ts         # 句单 JSON 契约 TS 类型 + validate()（§3.1）
│     │  ├─ normalize.ts     # 归一化管道（§5.1）
│     │  ├─ align.ts         # 词级 DP 对齐（§5.2）
│     │  └─ judge.ts         # 槽位/整句判定、attempt 聚合口径（D2/D4/D5，§5.3）
│     ├─ cli/                # ★主流程更新：本机 CLI 桥接客户端（零依赖，仅 core/types）
│     │  └─ client.ts        # 探测/上传视频/轮询进度/取结果/取消（≤150 行）
│     ├─ storage/            # 持久层
│     │  ├─ db.ts            # IndexedDB 打开/版本迁移/事务封装
│     │  └─ repo.ts          # CRUD + 句单编辑/重导/导出/确认 API（§6 U3）
│     ├─ media/
│     │  └─ player.ts        # SegmentPlayer：区间播放/循环/变速（命令式，§6 U7）
│     ├─ screens/            # 每屏一模块 + 同名 css 由 main.ts 引入
│     │  ├─ home.ts import.ts dictation.ts slots.ts verdict.ts sentences.ts review.ts dev-player.ts
│     └─ styles/  tokens.css app.css screens/*.css
├─ cli/                      # Mac 句单生成器（Python，§4）
│  ├─ pyproject.toml  uv.lock  requirements.txt
│  ├─ dictbee_prep.py        # 入口 + 参数（one-shot 子命令）
│  ├─ split.py               # 词时间戳 → 句单规则（≤150 行）
│  ├─ server.py              # ★主流程更新：serve 子命令（stdlib HTTP + 进度/取消，≤200 行）
│  └─ README.md              # 一条命令安装/使用/serve/离线说明
├─ design/dictation/         # 定稿原型，只读不动
└─ docs/                     # PRD + 本文档
```

### 2.2 依赖方向（禁止反向）

```
core ──(无依赖，纯函数)
cli(client) ──→ core(types)          # web 侧 CLI 桥接客户端；不依赖 storage/screens/media
storage ──→ core(types)
media ───→ core(types)               # 不依赖 storage/screens
screens ──→ core, cli(client), storage, media   # 每屏只经 router 跳转，禁止 import 其他 screen
main/router ──→ screens
cli(Python) ──(与 web 无代码共享；唯一耦合 = 句单 JSON 契约 + §4.6 HTTP API，见 §3.0)
```

不变量：`core/**` 内出现任何 `document`/`indexedDB`/`fetch` 即违规（评审必驳）；screens 互相 import 即违规。契约（§3.1 JSON + §4.6 serve API）是 web 与 cli 的**唯一接口**，改动先改本文档再改两端。

---

## 3. 数据契约

### 3.0 契约仲裁规则

`句单 JSON` 是 CLI 与 Web 的唯一数据接口；`serve HTTP API` 是主流程的唯一控制接口。TS 类型在 `web/src/core/types.ts`，Python 侧在 `cli/` 用 dataclass 镜像，**两边都以本文档为仲裁**；任何字段增删必须先改本文档（JSON 升 `version`；HTTP API 变更直接改 §4.6 并同步两端）。

### 3.1 句单 JSON（CLI 产物 / Web 导出物，v1）

```jsonc
{
  "format": "dictbee.sentences",     // 固定标识，导入时校验
  "version": 1,                      // 整数，向上兼容字段可加；不识别 → 拒绝
  "generator": {
    "tool": "dictbee-cli",           // 或 "dictbee-web"（编辑后导出，见 U10）
    "toolVersion": "0.1.0",
    "engine": "faster-whisper",      // web 导出时沿用导入时的 engine 记录
    "model": "small",
    "language": "en", "device": "cpu", "computeType": "int8"
  },
  "media": {                          // 与网页导入的视频做配对校验
    "fileName": "1.mp4",
    "durationMs": 382100,
    "sizeBytes": 123456789,
    "fileHash": "sha256:..."          // 可选；serve 模式由 CLI 侧计算回填（避免浏览器算 500MB hash）
  },
  "options": {                        // 断句参数快照（可复现/对比实验）
    "gapMs": 600, "maxWords": 30, "maxSec": 20, "minWords": 3
  },
  "sentences": [
    {
      "index": 0,                     // 从 0 递增，导入时校验连续
      "startMs": 1130, "endMs": 4560, // 句级时间戳（int 毫秒）
      "text": "This is the first sentence.",
      "confidence": 0.86,             // 句内词概率均值，可选
      "source": "asr"                 // "asr"（机器文本，可编辑）| "user"（人工修正后：Web 编辑导出时出现）
    }
  ]
}
```

设计要点：
- **「可编辑标记」**= `source: "asr"`：机器文本、预期有错、允许用户在 Web 端改（改后落 IDB `textSource: "user"`）。**U10 提供「导出句单」**：把编辑后的 segments 导回同构 v1 JSON（`source` 如实标 `asr|user`），保存/再导入/分享（U10 验收含 roundtrip）。
- **无 id/uuid**：段 id 由 Web 导入时生成（`${setId}:${index}`），JSON 保持可 diff、可手改。
- `sentences[]` 必须满足：`0 ≤ startMs < endMs ≤ media.durationMs + 2000`、index 连续、≥1 句。违反任何一条 → 导入整体拒绝 + 人话错误（NFR-3，不部分导入）。**导出时同一校验生效**（编辑出负时长/倒序会在导出前被拦）。
- **配对校验**：导入时校验 `|durationMs(句单) − durationMs(视频)| ≤ 2000`，超差给警告但允许继续；`fileHash` 存在且不匹配 → 硬警告可继续。

### 3.2 IndexedDB schema（PRD §6 裁剪到 MVP）

DB 名 `dictbee`，**version 1**，五个 object store（事务内级联删除）：

| store | keyPath | index | 字段（裁剪自 PRD §6） |
|---|---|---|---|
| `media` | `id` | `createdAt` | `id, fileName, kind(audio\|video), mime, durationMs, sizeBytes, blob(Blob), fileHash?, createdAt` |
| `sets` | `id` | `mediaId` | `id, mediaId, format, version, generator, options, sentenceCount, confirmed(bool), createdAt, lastActiveAt`（textOrigin 固定 `asr`、alignmentMethod 固定 `asr`，写入即常量，不建字段） |
| `segments` | `id` | `setId`, `status` | `id, setId, mediaId, index, startMs, endMs, text, textSource(asr\|user), boundaryAdjusted(bool), confidence?, status(unstarted\|attempting\|passed\|given-up\|skipped), attemptsCount, firstTryPass?, hintsUsed, lastActiveAt` |
| `attempts` | `id` | `segmentId`, `at` | `id, segmentId, seq, mode(cloze\|free-text), wordAttempts[{slotIndex, input, missCount, hintUsed, final(correct\|wrong\|missed)}], passed, hintLevel(0-4), hintKind?(text\|video-peek), elapsedMs, at` |
| `settings` | `key` | — | KV：`{normRules, loopTimes, loopGapMs, autoSubmit(D6), defaultMode(D9), autoReplay, maskOn}` |

裁剪说明（相对 PRD §6）：删 `TextAsset/Page/多 Set/SessionRecord/ExportRecord/translation/kind/granularity/mergedFrom/selfAssess`；`boundaryAdjusted` 保留（U10 时间编辑写它）；`WordStat` 错词本不做 store——**复盘页从 attempts 内存聚合**。PRD 数据模型字段在 V1 扩展时按原样补回，schema 升 version 迁移，不预留空字段。

**不变量**：
- `Attempt` 不可变历史：写入后不更新不删除（重练 = 新 seq）；答案编辑后**不回溯重判**历史 attempt。
- 删除 media 必须单事务级联删 `sets→segments→attempts`。
- `segments.status` 流转仅四事件驱动：首次提交（unstarted→attempting）、判定通过（→passed）、看答案/看一眼（→given-up）、用户跳过（→skipped）。
- **「待核对」状态（★主流程更新）**：解析完成建 set 时 `confirmed=false`；句单编辑页「确认句单」按钮置 `true`；导入页「直接开始听写」出口**不改**（保持 `false`）——听写不做硬门禁，但 home 课时卡与听写页 app-bar 显示「待核对」徽章（原型 home.html 已含），编辑页确认后消失。`reimportSet()` 后重置 `confirmed=false`（新解析结果需重新核对）。
- **重跑解析不覆盖人工修正**（PRD FR-2.5 口径）：对**同一 media**（fileHash 相同，或 fileName+时长差 ≤2s）重新解析/重新导入句单时走 `reimportSet()`（§6 U3）：按 `index` 匹配新句单与现有 segments，**凡 `textSource=user` 或 `boundaryAdjusted=true` 的句，保留其文本与 startMs/endMs**（attempts 历史原样保留）；未修正句按新 JSON 更新；新句单多出的句追加、缺的句删除（**已有人工修正的句永不删**）。句数严重不一致（±30% 以上）时 UI 警告建议改走「新建课程」。

### 3.3 存储安全（BR-12 MVP 子集）

- 启动探针：写-读-删一个临时 key，失败 = 无痕/存储不可用 → 警告并拒绝正式使用。
- `navigator.storage.persist()` 首次进入即申请；状态显示在 home 存储卡。
- `storage.estimate()` 余量 < 视频 2 倍时导入页警告；>200MB 视频警告仍可导入（BR-13，A5 实测点）。

---

## 4. CLI 设计（`cli/`，Python 3.11+）

### 4.1 命令与参数

```
# ★主流程更新：两个子命令共用同一转写+断句管线
uv run dictbee-prep <媒体文件> [-o 输出.json] [选项]      # one-shot：产 JSON 文件（兜底/验收通道）
uv run dictbee-prep serve [--port 8765] [--host 127.0.0.1|0.0.0.0] [--model …]   # 主流程：本地 HTTP 服务

one-shot 选项：
  -o, --out       输出路径；默认 <媒体名>.sentences.json（同目录）
  --model         tiny|base|small|medium，默认 small（int8 量化）
  --language      默认 en（教材朗读场景固定英文，不做 auto）
  --device        auto|cpu，默认 auto（M 系 = cpu+int8 已够快）
  --gap-ms 600  --max-words 30  --max-sec 20  --min-words 3
  --model-dir     手动指定模型目录（离线复用/预置）
  --overwrite     覆盖已存在输出
serve 选项：--port（默认 8765）/ --host（默认 127.0.0.1；iPad 经局域网用需显式 0.0.0.0，README 提示安全边界）/ 断句与模型参数同上（对全部 job 生效）
```

退出码（one-shot）：0 成功；2 参数/文件错误；3 解码失败（提示一行 ffmpeg 兜底命令）；4 模型下载失败（提示网络/镜像）。stderr 打印人类可读进度与统计。

### 4.2 安装（一条命令）

- **首选 uv**：`cd cli && uv sync`（生成 `.venv`、装锁版本；机器无 uv 时 README 第一行给 `brew install uv`）。
- **兜底 venv+pip**：`python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`（requirements.txt 与 pyproject 同步维护，仅 faster-whisper 一项直接依赖）。
- 运行：`uv run dictbee-prep …` 或 `.venv/bin/dictbee-prep …`（pyproject `[project.scripts]` 注册入口）。**serve 长驻进程与 one-shot 同一入口**。

### 4.3 解码与转写

- faster-whisper 自带 PyAV 解码容器音轨，**mp4 直接读、无需系统 ffmpeg**；视频只需音轨、内存占用可控。
- 转写参数固定：`vad_filter=True, word_timestamps=True, beam_size=5, temperature=0`（确定性输出，便于复现调参）。
- 兜底（不写代码，README 一行）：某容器 PyAV 解不了 → `ffmpeg -i in.mk4 -vn out.m4a` 再喂 CLI。

### 4.4 断句算法（`cli/split.py`）

输入 = 词级序列 `[{startMs, endMs, text}]`，扫描成句：

```
for 词 w in words:
  cur.append(w)
  断句 if:
    a) w.text 以 . ? ! 结尾（含尾引号，如 said."）→ 断
    b) w 与下一词的 gap > gapMs → 断
    c) cur 词数 > maxWords 或时长 > maxSec → 在 cur 内最近的逗号处断；
       无逗号则在最大词间隙处断；仍无 → 硬断
后处理：句词数 < minWords 且与相邻句时长和 < maxSec → 并入相邻句（优先前句）
输出：startMs = 首词 start，endMs = 末词 end + 300ms pad（句尾气口，≤媒体总长）
```

默认参数是**初始值**，须用 `~/Desktop/1.mp4`、`2.mp4` 实测校准（见 §7 实现时决定）。

### 4.5 离线与网络

唯一网络 = 首次运行从 HuggingFace 下载 `Systran/faster-whisper-<model>`（默认 small ≈ 460MB int8）；缓存在 `~/.cache/huggingface`，之后完全离线。`--model-dir` 支持手动预置模型。README 写明 `HF_ENDPOINT` 镜像环境变量可加速国内下载。**serve 模式运行期零外联**（只监听本地/局域网端口）。

### 4.6 serve HTTP API（★主流程新增；契约仲裁见 §3.0）

`cli/server.py` 用 Python stdlib `ThreadingHTTPServer` 实现（零新增依赖），所有响应带 `Access-Control-Allow-Origin: *`；数据 JSON（UTF-8）；错误返回 `{ "error": "人话信息" }` + 4xx/5xx。

| 方法与路径 | 语义 |
|---|---|
| `GET /api/ping` | 探活：`{"tool":"dictbee-cli","version":"0.1.0","model":"small"}` |
| `POST /api/parse` | multipart 上传视频/音频文件 + 可选断句参数 → 建后台 job，返回 `{"jobId":"j1"}`。文件存临时目录（job 生命周期内保留） |
| `GET /api/jobs/<id>` | 进度：`{"phase":"decode\|transcribe\|build","pct":0-100,"etaSec":40,"error":null}`；pct 按「已转写音频时长/总时长」估算（faster-whisper 增量吐 segment 时上报）；eta 可省略 |
| `GET /api/jobs/<id>/result` | 终态时返回 §3.1 句单 JSON（fileHash 由 CLI 侧计算回填）；随后 job 进入可清理状态 |
| `POST /api/jobs/<id>/cancel` | 取消（terminate 转写线程）；job 状态转 cancelled |
| `GET /api/jobs` | 列出未完成 job（home 页「解析中」卡片轮询用）：`[{"jobId","fileName","phase","pct"}]` |

约束：单 job 串行执行（同一时刻最多 1 个转写，排队即排队，不并发多模型）；job 结果被取走或 24h 后清理临时文件；serve 重启后内存 job 丢失（网页侧探针 ping 失败→重连后 jobs 列表为空，导入页引导重传）。
**文案口径**：原型 import.html 的「whisperX」字样按实现引擎改为「faster-whisper / whisper」（设计侧文案后续统一）。

---

## 5. 归一化与词级对齐（`web/src/core/`）

### 5.1 归一化管道（有序，每条规则可开关，存 `settings.normRules`）

| 步 | 规则 | 等价 | 默认 | 实现 |
|---|---|---|---|---|
| N1 | Unicode 归形 | ﬁ→fi、全角→半角；剥零宽/格式控制符（U+200B–U+200F、U+2060–U+2064、U+FEFF、U+00AD 等，不可见且非 \s，输入法/粘贴带入会让同词判错） | 常开 | `s.normalize('NFKC')` + `replace(FORMAT_CHARS, '')` |
| N2 | 弯引号/反引号 | ' ' ` → '；" " → " | 开 | 正则 `/[\u2018\u2019\u02BB`]/g → "'"`，`/[\u201C\u201D]/g → '"'` |
| N3 | 缩写展开·基本 | don't = do not；I'm = I am | 开 | 词边界替换表（`\bdon't\b → do not`），~25 条常量表：n't 系（don't/doesn't/didn't/isn't/aren't/wasn't/weren't/hasn't/haven't/hadn't/can't→cannot/won't/wouldn't/shouldn't/couldn't/mustn't）+ 's/'m/'re/'ve/'ll/'d 系（it's/that's/there's/what's/let's→let us/i'm/i've/i'll/i'd/you're…）。**N3 是字符串级替换，发生在分词前**（do not = 两个 token） |
| N4 | 缩写展开·口语 | gonna = going to；wanna = want to | 关 | 同上，第二张表 |
| N5 | 填充词剔除 | um/uh/er/ah/hmm | 关 | 词边界删除表（表可编辑=常量数组） |
| N6 | 大小写 | The = the | 开 | `toLowerCase()` |
| N7 | 标点剥离 | 词内/词间标点全去，**保留 `'` 与 `-`** | 开 | `/[\p{P}\p{S}]/gu` 删除（排除 `'` `-`） |
| N8 | 连字符 | co-operate = cooperate | 开 | 词内 `-` 删除（`/-/g → ''`，仅当两侧是字母） |
| N9 | 数字等价 | 2 = two | 开 | token key 层映射：`one..twenty、thirty..ninety、hundred、thousand` ↔ 数字串（"two"与"2"同 key `"2"`）。**仅单 token 对单 token**；"twenty five" vs "25" 不等价（已知局限，§7） |
| N10 | 折叠空白并分词 | — | 常开 | `trim().split(/\s+/)` |

接口：`normalize(text, rules): string`、`tokenize(normText): string[]`、`tokenKey(token): string`（N9 落在 key）。**答案与用户输入走同一管道**（PRD FR-4.2 不变量）。表（N3/N4/N5）为模块常量，实现时按教材实际增补条目，不改接口。

### 5.2 词级对齐：单位成本 DP（词级 Levenshtein + 回溯）

**选型**：句长 ≤ maxWords(30)，O(n·m) ≤ 900 步、纯函数，DP 足够；回溯直接产出四类 op，与设计稿 diff 类一一对应（`.w-ok/.w-bad/.w-miss/.w-extra`）。

```
function alignWords(input: Token[], answer: Token[]): Op[]
  // cost(i,j) = 0 若 key(input[i]) == key(answer[j])，否则 1（替换）
  D[0][0] = 0
  for i in 0..n: for j in 0..m:
    D[i][j] = min(
      D[i-1][j-1] + cost(i,j),   // 对角：match（0）或 替换 wrong（1）
      D[i][j-1] + 1,             // 答案词 j 漏掉 → miss
      D[i-1][j] + 1)             // 输入词 i 多余 → extra
  // 回溯自 (n,m)，同分时**优先对角** → 同成本下「替换」优先于「漏+多」，
  // 打错词判为红词（替换）而非 miss+extra —— 与 D4 交互直觉一致
  ops = []; i=n; j=m
  while i>0 or j>0:
    if i>0 and j>0 and D[i][j] == D[i-1][j-1] + cost(i,j):
       ops.push(cost==0 ? {kind:'match', answerIdx:j-1, inputIdx:i-1}
                        : {kind:'wrong', answerIdx:j-1, inputIdx:i-1}); i--; j--
    elif j>0 and D[i][j] == D[i][j-1] + 1: ops.push({kind:'miss', answerIdx:j-1}); j--
    else: ops.push({kind:'extra', inputIdx:i-1}); i--
  return reverse(ops)
```

可选扩展（**实现时决定**）：连字符合并——input 相邻 token 拼接后再与 answer token 比 key（"well known" vs "well-known"）。默认不做，遇到真实错例再补。

### 5.3 判定语义（对齐 D1–D9 与 BR-7）

- **逐词填空模式（默认）**：槽位数 = 答案 token 数（槽宽=词长，H1 免费，D1）。空格/回车交词 → `judgeSlot(inputToken, answerToken)`：key 相等 → correct（绿锁定）；否则 wrong（红、不阻断、D4，`missCount++`）。**逐词模式 1:1 按槽比对，不走 DP**（槽位即索引）。
- **交卷聚合**（手动 D5 / 填满自动 D6，自动可关）：每槽 final = correct | wrong（红且未改） | missed（未填）。**通过 = 全 correct**（严格度 95% 可选项仅预留接口，不实现 UI）。
- **整句自由模式**（设置项 D9）：`tokenize(normalize(输入))` vs 答案 token 走 `alignWords` DP，四类 op 渲染 diff 行；verdict 复用同一 op 结构。
- **一次过口径（D2）**：`firstTryPass = 首个 passed 的 attempt 且 hintLevel == 0`（H1 不计）。当场改对不降档 = `missCount > 0` 不影响该标记；missCount 只进错词统计。
- **提示记账**：H1 免费；H2（预填当前槽首字母）/ H3（揭开当前槽，可重复，每次+1）→ 本句最高用到档位记 `hintLevel`，句终态=「提示后过」；H4（看一眼/揭示整句）→ `hintLevel=4`、句转 `given-up`（含 video-peek）。D7 作用域：当前槽已提交 → 下一未提交槽。
- **改答案**：句单编辑页（U10，主路径）与 verdict 页快捷入口编辑 Segment.text（`textSource=user`），**只影响后续 attempt**，历史不回溯。

---

## 6. 实现单元拆分（11 个 UNIT，按依赖序；★=本次主流程口径更新所改）

> 每个 UNIT 独立可验收：跑得通的命令 / 可判定的页面行为。单文件目标 ≤200 行（UI 屏可到 ~300 行/文件，超了必须拆）；样式 css 与类型声明不计行数预算。「涉及文件」列新写文件。编号保持稳定：U1–U11 不重排。

### U1 · 静态底座与样式迁移
- **文件**：`web/package.json, vite.config.ts, tsconfig.json, index.html, public/icons.svg, public/manifest.webmanifest, src/main.ts, src/router.ts, src/styles/tokens.css, src/styles/app.css`（后两个原样复制）+ vitest 配置。
- **内容**：Vite+TS 脚手架；hash 路由 + `.app/.app-bar` 壳 + 占位屏；pnpm scripts（dev/build/test/preview）。
- **验收**：`pnpm dev` 出现顶栏壳与空路由占位，`#/home` 可达；深/浅色随系统切换正确；`pnpm build` 与 `pnpm test`（0 用例）均绿；`icons.svg` 的 `<use>` 图标渲染正常。
- **依赖**：无。**行数**：TS ≤120。

### U2 · 判定核心（纯函数）
- **文件**：`web/src/core/normalize.ts, align.ts, judge.ts, types.ts(仅规则/Op/判定类型)` + `core/*.test.ts`。
- **内容**：§5 全部（N1–N10、DP、judgeSlot/judgeAttempt 口径）。**零 DOM、零 storage import**。
- **验收**：`pnpm test` ≥30 用例：每规则正反例 + 组合 + 空串/纯标点 + DP 四类 op + 「替换优先于漏+多」同分用例 + D2/D4 口径聚合用例 + 深浅拷贝无副作用。
- **依赖**：U1。

### U3 · 句单契约与 IndexedDB 仓储
- **文件**：`web/src/core/sentences.ts`（§3.1 类型 + `validateSentenceJson()`）+ `web/src/storage/db.ts, repo.ts` + `storage/*.test.ts`（fake-indexeddb）。
- **内容**：§3.2 五 store + 级联删除 + §3.3 探针封装；repo 接口：`importCourse(videoFile|mediaId, sentenceJson) / saveMediaDraft(file, meta)（解析启动时先落 media，卡片即刻可显示）/ listMedia / getCourse(mediaId) / saveAttempt / updateSegment / nextSegment(setId)（首个非终态句，FR-5.3）/ deleteMedia / settings get/set / confirmSet(setId)（confirmed=true）`；**句单编辑 API（U10 消费）**：`updateSegmentText(id, text) / updateSegmentBoundary(id, {startMs?, endMs?})（校验 0≤start<end≤media.durationMs，写 boundaryAdjusted=true）/ splitSegment(id, wordIndex, splitMs) / mergeSegments(idA, idB)（相邻句，均标 boundaryAdjusted）/ reimportSet(mediaId, newJson)（§3.2 不变量：人工修正句按 index 保留；confirmed 重置 false）/ exportSetJson(setId) → SentenceJson`（source 按各句 textSource 标 `asr|user`，generator.tool="dictbee-web"，导出前跑同一 validate）。
- **验收**：单测：合法句单 → import → 读回一致；version 不识别 / index 断号 / 时间倒序 / endMs 超界 → 拒绝且报错含人话与位置；级联删除后三 store 全空；编辑 API 落库后 `boundaryAdjusted/textSource` 正确、非法边界拒绝；`reimportSet`：改 2 句（1 文本 1 边界）后重导新 JSON → 该 2 句保留人工值、其余句更新、attempts 历史不变、confirmed 重置；`exportSetJson` 产物通过 validate 且重 import 后一致（roundtrip）；`confirmSet` 置位。
- **依赖**：U1（类型可先行，U2 并行无依赖）。

### U4 · CLI 句单生成器（one-shot + serve）★
- **文件**：`cli/pyproject.toml, requirements.txt, dictbee_prep.py, split.py, server.py, README.md`。
- **内容**：§4 全部（one-shot 子命令 + **serve 子命令：§4.6 HTTP API、进度/取消、CORS、临时文件生命周期**）。
- **验收**：
  1. `cd cli && uv sync` 一条命令装好；
  2. one-shot：`uv run dictbee-prep ~/Desktop/1.mp4` 产出 JSON **通过 U3 的 `validateSentenceJson()` 校验**；断网（模型已缓存）复跑成功；`--model base` 在 2.mp4 上句数/断点合理（人工抽查 10 句听感 ≤300ms）；
  3. serve：`uv run dictbee-prep serve` 起服务后 `curl` 走通 ping → POST 视频 → 轮询 jobs（pct 单调不减）→ result（同 one-shot 的 JSON，含 fileHash）→ cancel；响应头含 `Access-Control-Allow-Origin: *`；`--host 0.0.0.0` 下局域网另一设备 curl 可达；serve 重启后 jobs 列表为空（契约语义）。
- **依赖**：U3（契约）。可与 U5–U7 并行。

### U5 · Home 素材库页（S1）★
- **文件**：`web/src/screens/home.ts, src/styles/screens/home.css`（照抄**新版 home.html**）。
- **内容**：课时卡（名称/句数/进度/最近练习）+ 空态 + 导入入口 + 删除（二次确认→级联）+ 存储状态卡（persist 状态、探针结果）+ 设置入口（实现时决定形态）。★卡片**三态**：正常（进度）/ **解析中**（cli/client 轮询 `GET /api/jobs`，显示 pct 与「完成后：核对句单或直接听写」；失败态显示「解析失败」+ 重试/删除）/ **待核对**（`confirmed=false` 的徽章 + 「核对句单」主按钮 + 编辑句单入口）。
- **验收**：造 1 条 importCourse 数据 → 课时卡字段与进度正确、`confirmed=false` 显示待核对徽章、点「核对句单」跳 `#/sentences/:setId`；删除后空态且 IDB 空；serve 在跑时出现「解析中」卡片并随 job 完成转「待核对」（配合 U6）；对照新版 home.html 视觉一致。
- **依赖**：U1、U3（+U4 的 serve 用于三态联调；可用假 job 先行）。

### U6 · Import 导入页（S2）★主流程重写：选视频 → 自动解析 → 双出口
- **文件**：`web/src/screens/import.ts, src/styles/screens/import.css`（照抄**新版 import.html**：parsing/done 两态 + `.fallback` 弱化条）+ `web/src/cli/client.ts`（若未在 U5 前实现，本单元一并交付）。
- **内容**：步骤条（选视频 → 自动解析 → 句单确认 → 听写）+ 上视频预览（`accept` 与 `canPlayType` 校验，mkv/mov/avi 礼貌拒绝；`<video>` 元数据读 durationMs）+ **解析状态流**：探针 ping（800ms 超时）→ 可达则「自动解析」主按钮：上传视频（multipart）→ job 轮询渲染 parsing 态（阶段列表/大进度条/预计时间/取消）→ 完成态摘要 chips（句数/中位句长/总时长）→ **双出口**：核对句单（推荐，`#/sentences/:setId`）/ 直接开始听写（`#/dictation`，set 保持 `confirmed=false`）。解析启动时即 `saveMediaDraft` 落库（离开本页，home 卡片仍显示进度）；完成时按 §3.2 配对：命中已有 media → `reimportSet`（保留人工修正），否则新建课程。**CLI 不可达 → `.fallback` 弱化条**：「手动导入句单 JSON」（文件选择器 → validate → 同一完成态与双出口）；「粘贴教材文本 → 手动标句」链接仅占位（P2 暂缓实现，点击提示「暂未提供」）。
- **验收**：serve 在跑：选 1.mp4 → 解析中态进度推进 → 完成态摘要正确 → 「直接开始听写」可进且 home 卡片带待核对徽章；「核对句单」进 U10；解析中离开页面回 home 卡片仍显进度、完成转待核对；取消按钮终止 job；serve 未跑：主按钮变兜底入口，手动导入 1.sentences.json 走通同一完成态/双出口；坏 JSON 人话报错不白屏；mkv 拒绝不假死；iPad Safari 经局域网对 Mac serve 走通一次（`--host 0.0.0.0`）。
- **依赖**：U3、U4（serve）、U5（返回导航）。行数预算：import.ts ≤300、cli/client.ts ≤150。

### U7 · 播放控制器
- **文件**：`web/src/media/player.ts` + `web/src/screens/dev-player.ts`（仅 dev 路由 `#/dev/player`）。
- **内容**：`SegmentPlayer`：`attach(el)`、`playRange(startMs,endMs)`、`loop(startMs,endMs,{times,gapMs,rate})`（times 可 Infinity）、`stop()/setRate()`（`preservesPitch=true`）、事件 `loopend/allloops`；用 `timeupdate` + `requestAnimationFrame` 兜底监听出界；**DOM 节点复用不重挂**（横竖屏/键盘弹起播放不中断）。
- **验收**：`#/dev/player`（选已导入素材 + 任意句）：循环 3 次带 500ms 间隙正确；`∞` 循环可被 stop 打断；0.5x–2.0x 变速不变调（iPad Safari 实测 A4）；起停 ≤50ms 手感（NFR-2 走查）。
- **依赖**：U1、U3（读素材 blob）。

### U8 · 听写页（S5，MVP 核心）
- **文件**：`web/src/screens/dictation.ts, slots.ts, src/styles/screens/dictation.css`（照抄 dictation.html 两个 `<style>` 段）。
- **内容**：遮罩视频区（默认遮、可折叠）+ `SegmentPlayer` 循环/变速/减速重听 + `slots.ts` 槽位输入组件（状态：typing 光标/绿/红/虚线漏/H 标记/`--n` 槽宽）+ 键盘层（空格/回车交词、compositionend 后才判、`spellcheck/autocapitalize/autocorrect/autocomplete` 全关）+ 提示阶梯 H1–H4（按钮副标计分后果）+ D3 回退重写 + D4 带错跳词/「回头改错（n）」/交卷确认条 + D5 手动交卷 + D6 自动交卷（设置可关）+ D2 口径交卷 → `saveAttempt()` → 跳 `#/verdict`。进入定位「首个非终态句」（FR-5.3）。★`confirmed=false` 时 app-bar 显示「待核对」徽章（点击跳句单编辑页），不阻塞听写。
- **验收**：对照 `dictation.html` default/peek 两态走查：遮罩默认且只出声；逐词填空全 D1–D7 项行为正确（含故意拼错→红→跳词→回头改对→交卷一次过仍记 firstTryPass）；H2/H3 计数与档位、H4→句转放弃；空格交词在 Mac Chrome 可靠（iPad Safari 走查项，§7 RK2）；提交→反馈 ≤100ms；重开页面落点=第一个非终态句；待核对徽章出现且可跳编辑页。
- **依赖**：U2、U3、U6、U7。行数预算：dictation.ts ≤300、slots.ts ≤250。

### U9 · 判定页（S6）
- **文件**：`web/src/screens/verdict.ts, src/styles/screens/verdict.css`。
- **内容**：fail/pass 两态（照 verdict.html）：banner + 逐槽回顾（绿/红/虚线 + mark）+ 通过 2s 自动下一句（可停，倒计时）+ 未通过自动重播当前句（可关）→ 返回听写；重听/重写（清空槽位重来=回到 S5 当前句）；看答案（二次确认）→ 句 given-up + 显示整句；「答案有错？」入口 → 调用 U3 的 `updateSegmentText`（`textSource=user`，历史 attempt 不动，后续判定用新答案）+ 「去句单编辑页」链接（完整编辑在 U10）。
- **验收**：造 3 类句（一次过/带错交卷 fail/看答案放弃）→ 三种渲染与 verdict.html 对应态一致；自动下一句倒计时可停；编辑答案后下一 attempt 判定用新文本、旧 attempt 显示不变；句状态流转与 attempts 计数正确（IDB 查证）。
- **依赖**：U8。

### U10 · 句单编辑页（主流程必经节点 · 样式源 = `sentences-edit.html`）★升级
- **文件**：`web/src/screens/sentences.ts, src/styles/screens/sentences.css`（照抄**新屏 sentences-edit.html**）。
- **内容**：路由 `#/sentences/:setId`，入口 = home「待核对/核对句单/编辑句单」、import「核对句单」出口、verdict「答案有错」跳转。页面 = 上：课程信息条 + 句块时间轴（点击定位）；下：句列表（每行：序号、文本、词数、起止、`.fixed-mark` 修正标记；行操作：试听/拆分/合并）。选中行展开编辑区：
  - **文本编辑**：行内编辑，保存即 `updateSegmentText`（写回 segments store，`textSource=user`，防抖 500ms 持久化）；
  - **起止时间编辑**：`±100ms` 步进 ×4（起/止各一对）+ 数值输入（毫秒自由改，双向同步）+「试听该句范围」（`player.playRange` 即时验证）；
  - **拆句/并句**：拆句选词界拆（时间默认区间中点或播放头位置）→ `splitSegment`；并句合并到上一句 → `mergeSegments`（文本空格连接，序号自动重排）；
  - **★确认出口（主流程必经）**：底部主按钮「确认句单 · 开始听写」→ `confirmSet(setId)`（`confirmed=true`）→ 跳 `#/dictation`；
  - **导出句单**：顶栏「导出 .sentences.json」→ `exportSetJson(setId)` → Blob 下载（v1 契约、source 如实标）。
- **验收**：
  1. **写回**：改 1 句文本 + 调 1 句起止（±100ms 与直接输入两种方式各一次）→ 刷新后仍在，IDB segments store 中 `textSource=user`、`boundaryAdjusted=true` 且值为所改；
  2. **重跑解析不覆盖**：同视频经 U6 重新自动解析（改 gap 参数使边界不同）→ 走 `reimportSet` → 人工修正 2 句保持不变、其余更新、attempts 历史不变、set 回到 `confirmed=false` 待核对；
  3. **导出保存**：导出的 `.sentences.json` 通过 `validateSentenceJson()`，重新导入（新建课程）后句文本/时间与导出时逐句一致（roundtrip）；
  4. **确认流转**：「确认句单 · 开始听写」后 home/听写页待核对徽章消失（IDB `confirmed=true`）；
  5. 拆句后两句边界和 = 原句区间、文本按词界正确拆分；并句文本正确拼接；试听即时反映新边界。
- **依赖**：U3（编辑 API）、U7（试听播放）。行数预算：sentences.ts ≤300。

### U11 · 复盘页与存储安全收尾（S7 + BR-12）
- **文件**：`web/src/screens/review.ts, src/styles/screens/review.css`（+ 少量 main.ts 调整）。
- **内容**：三档分布（一次过/提示后过/放弃——从 segments 聚合）+ 错词本（attempts 内存聚合：word·missCount·wrongForms·出处句跳转 `#/dictation` 定位该句）+ 提示用量；BR-12 收尾：启动探针拦截无痕、`persist()` 申请、A2HS 引导（首次进入文案 + home 存储卡）、空间告警（导入页 >200MB 或余量不足）。
- **验收**：手工造 10 句混合数据 → 三档数字与错词本计数逐一正确、点击错词跳到出处句；Safari 无痕窗口打开 → 被拦截警告；A2HS 后关闭重开数据与落点恢复（AC-M6 走查）；`pnpm build && pnpm preview` iPad 实机走查全流程一遍（1.mp4 全流程 ≤10 分钟人工完成）。
- **依赖**：U9。

**依赖图（★更新）**：
```
U1 ─→ U2 ──────────────┐
 └→ U3 ─→ U4(serve, 可并行)
     └→ U5 ─→ U6 ─→ U7 ─→ U8 ─→ U9 ─→ U11
                └────→ U10（依赖 U3+U7，可插在 U7 后并行）
```
关键路径 = U1→U3→U4→U6→U7→U8→U9→U11；U2、U5（假数据先行）、U10（U7 后）可穿插并行。**U8 是唯一高风险单元**（iPad 键盘 R17），建议实现工人先做一个 1 屏键盘探针（临时页面验证空格/composition/autocapitalize）再写全功能——该探针不交付，验证结果记录进 PR 描述。

---

## 7. 风险与实现时决定项

### 7.1 风险（按影响排序）

| # | 风险 | 缓解 |
|---|---|---|
| RK1 | **ASR 文本当答案真源**（偏离 PRD「教材为准」不变量）：small 模型错词/漏词会冤枉用户 | ① **U10 句单编辑页为主流程必经核对节点**（文本+边界+拆并）；② verdict 页快捷改答案；③ 句单 JSON 可手改后重导（兜底通道）；④ README 写明「机器转写必有错，遇到冤枉先改答案」；⑤ CLI `--model medium` 升级路径一行参数 |
| RK2 | **iPad 软键盘**（R17）：空格 keydown 不可靠/composition 交词错乱/autocapitalize 失效 | U8 前置键盘探针；备用方案已定：槽满自动交词 + 回车交词双通道；compositionend 门禁写死在 slots.ts |
| RK3 | **断句质量**：无标点朗读/gap 阈值不合适 → 句过长或碎 | §4.4 规则三兜底（标点/gap/max）；参数 CLI 可调；1.mp4/2.mp4 实测校准默认值；U10 页内拆/并兜底 |
| RK8 | **拆句时间点精度**：句级时间戳无词级信息，拆分点默认区间中点可能切在词中间 | 拆分时用播放头精听定位（U10 交互）；试听按钮即时回放验证；边界 ±100ms 步进精修 |
| RK9 | **serve 桥接**【★新增】：CLI 进程不在/端口冲突/iPad 局域网不可达；大视频上传耗时；进度百分比精度 | 探针 800ms 超时即降级兜底入口（不白屏）；`?cliPort=` 覆写；README 写明 `--host 0.0.0.0` 的局域网暴露边界（仅可信网络）；上传走 multipart 流式（50MB≈秒级/局域网）；pct 按「已转写时长/总时长」估算，精度够展示即可；serve 重启丢 job → 导入页 ping 失败→重连→空列表→引导重传 |
| RK4 | **IndexedDB 大视频 blob**（A5）：50–500MB/课，配额/驱逐 | §3.3 警告 + persist + A2HS；导入页显示余量；实测点登记（AC-M6 走查时测 1.mp4 真实大小档） |
| RK5 | **Safari ITP 7 天清存储**（A9） | A2HS 引导为 P0 交付（U11）；MVP 无全量导出逃生门（句单 JSON 导出只保句单不保媒体/进度，文案如实说明） |
| RK6 | PyAV 解码某些 mp4 音轨失败 | 退出码 3 + README 一行 ffmpeg 兜底；不写自动转码 |
| RK7 | 逐词即时判定「答案=句中第 i 词」在答案含 N3 展开时槽位数变化 | 约束：**槽位按「归一化后答案 token 数」生成**（N3 开启时 do not = 2 槽）；UI 展示归一化口径（长度即 H1 免费）；教材缩写过多可关 N3 |

### 7.2 实现时决定项（给编码者的自由度 + 约束）

| 项 | 约束条件 |
|---|---|
| 前端框架逃生舱 | 仅听写屏可引 Preact，须先报告失控点（§1.1） |
| 断句默认参数（gap/max/min） | 以 1.mp4/2.mp4 实测中位句长 5–20 词为准调，改后回写本档 §4.4 |
| 缩写/填充词表条目 | 只增条目不改管道顺序；数字词表覆盖 0–20 与整十即可 |
| DP 连字符合并扩展 | 遇到真实错例（well-known 类）再补，默认不做 |
| 设置 UI 形态（卡片/抽屉） | 不新增屏；落 home 或 verdict 角落 |
| dev-player 路由 | 仅 dev build 注入（`import.meta.env.DEV` 门禁），不进产物 |
| 部署方式 | `dist/` 静态目录即可，iPad 经局域网访问；不得引入任何运行时云端请求（localhost/局域网 CLI 除外） |
| U10 时间编辑控件形态 | ±100ms 按钮 + 数值输入为必选；时间轴拖动手柄为加分项（可选实现） |
| serve 进度推送 vs 轮询 | MVP 轮询（1s 间隔）即可；SSE 为加分项，接口不改 |

### 7.3 交付级验收（对齐派发流程）

选 1.mp4 → 自动解析（serve 桥，进度流）→ **句单编辑页核对确认（改 2 句：文本+起止时间）→ 导出 JSON → 直接听写路径再走一次（待核对徽章出现）** → 完整听写 ≥10 句（含改对、跳词、H2/H3、看一眼各至少 1 次）→ 判定流转正确 → 复盘数字正确 → 关闭重开落点恢复。iPad 经局域网走通 serve 解析一次；全程 Network 面板仅 localhost/局域网请求；CLI 断网可跑（模型已缓存）。

---

*本文档为 MVP 实现的唯一架构契约；契约变更（句单 JSON / serve API / IDB schema / 判定口径）必须先改本文档。实现完成后 S3/S4 屏（segment.html/page-mode.html 原型）与「粘贴文本+手动标句」兜底作为 P2 候选重新评估（U10 已消化句列表编辑样式）。*
