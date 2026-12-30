# DictBee CLI（句单生成器）

## 快速开始

**一键启动（推荐）**：仓库根目录或 `web/` 下**任一入口**，一条命令同时起 web dev(:5180) 与 cli serve(:8765)：

```bash
# 入口 A：仓库根目录（走 dev.sh 编排）
pnpm install && pnpm dev    # 首次先装根依赖（仅 concurrently 一个 devDependency）

# 入口 B：web/ 直跑（复用根 node_modules 里的 concurrently）
(cd web && pnpm install) && (cd web && pnpm dev)
```

- 两个入口**等价**：都先跑端口预检（`scripts/preflight.sh 5180 8765`，自动清理本项目残留、非本项目占用人话拦截），再由 concurrently 并行拉起 `web`（Vite dev，http://localhost:5180，strictPort）与 `serve`（`cli/serve.sh`，http://127.0.0.1:8765）；Ctrl-C 一次两个进程一起退、端口即释放、无孤儿。
- **防双 serve 打架**：从根目录起时 dev.sh 会 `export DICTBEE_SKIP_PREFLIGHT=1`，嵌套的 web dev 检测到该变量就只起 vite、不再重复起 serve —— 任何入口下 8765 永远只有一个监听者。
- 依赖缺失都有人话提示：web 的 vite 缺失 → `cd web && pnpm install`；web/ 直跑时根 concurrently 缺失 → 根目录 `pnpm install`；serve 的 `.venv` 缺失由 serve.sh 提示 `cd cli && uv sync`（此时 web 也会随之退出，装好再 `pnpm dev` 即可）。
- 不想装根依赖也可分开起（老办法，仍然可用）：

```bash
cd cli && ./serve.sh        # 起本机解析服务 http://127.0.0.1:8765（首次先装依赖：cd cli && uv sync）
cd web && pnpm dev          # 起网页 dev；导入页会自动探测 8765 上的 serve
```

- web/ 直跑 `pnpm dev` 与根目录入口跑同一份端口预检（`bash ../scripts/preflight.sh 5180 8765`）并同样用 concurrently 把 serve 一起拉起——不再「只起 vite 不起 serve」。

- **serve 必须先起**：网页导入页每 5s 自动重探 `GET /api/ping`，serve 一就绪 chip 自动翻为「CLI 已连接 · <模型>」，**无需刷新页面**（CLI 比 vite 慢是正常时序，页面不会永久停在「CLI 未连接」）。
- **`dictbee-serve`/`dictbee-prep` 不是全局命令**——它们只装在 `cli/.venv/bin/` 里，裸敲必报 `command not found`。实测可用的写法（按推荐排序）：
  1. `cd cli && ./serve.sh`（解析媒体用 `./prep.sh <媒体文件>`；.venv 缺失时脚本会提示先安装）
  2. `cd cli && .venv/bin/dictbee-serve`（免激活、带路径直跑）
  3. `cd cli && source .venv/bin/activate && dictbee-serve`（激活 venv 后用裸命令名）
  4. `cd cli && python3.13 -m dictbee_cli serve`（模块入口；系统解释器没装 faster-whisper 时只能起 serve 供探活，真正解析请用前三种）
- 报 `Address already in use` 说明 8765 上已有 serve 在跑：先 `lsof -tiTCP:8765 | xargs kill` 再起，或换 `--port`。

对音/视频素材做 whisper 词级转写 + 规则断句，产出课程句单来源「句单 JSON v2」（`dictbee.sentences`，契约见 `docs/design/mvp.md` §3.1）。
解码走 PyAV（faster-whisper 自带），mp4/m4a/mp3/wav 直接读，**无需系统 ffmpeg**。

## 故障排查：导入页 chip 显示「CLI 未连接」

chip 每 5s 自动重探，成功即翻绿「CLI 已连接 · <模型>」。持续不翻时按三种成因对照（判据看 `pnpm dev` 终端 / dev.log）：

| 成因 | 判据 | 处理 |
|---|---|---|
| ① **serve 没起** | 日志里没有 `[serve] listening http://127.0.0.1:8765` 行；`curl http://127.0.0.1:8765/api/ping` 连接被拒 | `cd cli && ./serve.sh` 单独起；`.venv` 缺失按提示先 `uv sync` |
| ② **serve 起了但崩/被杀** | 有 `[serve] listening …`，随后出现 `exited with code SIGTERM`（或 Traceback）。最常见：**5180/8765 被残留进程占用** → 新 web 起不来（`Port 5180 is already in use`），concurrently `--kill-others` 连带杀掉刚起的 serve，而残留 vite 还在喂页面——看起来「页面正常但 CLI 永远未连接」 | 本项目残留已由启动预检**自动清理**后正常启动（根 dev.sh 与 web/ 直跑共用 `scripts/preflight.sh`）；仅当占用者是非本项目进程时才拦截提示（含 pid 与 `kill` 命令），确认后手动 kill 再重跑 `pnpm dev` |
| ③ **探针时序（CLI 比 vite 慢）** | 页面先打开、serve 数秒后才就绪；chip 几秒内自动翻绿 | 就绪后自动开始解析；取消后回到已选草稿可再开始，失败时可用「重新解析」；前端已周期重试，无需刷新/重启 |

另：8765 被非 DictBee 程序占用时，chip/点击提示会写明「探测到的不是 DictBee CLI」，`lsof -iTCP:8765` 确认占用者后处理。

> **安全默认（localhost→::1 假阴性回归背景）**：serve 默认 `--host 127.0.0.1`，仅本机 IPv4 回环；本服务无鉴权，不对局域网开放。自查 `lsof -nP -iTCP:8765 -sTCP:LISTEN` 应看到 `127.0.0.1:8765`（不是 `*:8765` 或 `[::]:8765`）。要双栈或局域网访问时显式传 `--host ::` 或 `--host 0.0.0.0`：二者均对局域网开放且无鉴权，只能在可信网络使用，启动时 stderr 会打警告。历史回归里浏览器把 localhost 解析成 `::1` 曾造成假阴性；前端探针已固定 `127.0.0.1` 字面量并把 `localhost` 仅作备用候选，因此默认 IPv4 回环即可。

## 安装（一条命令）

首选 [uv](https://docs.astral.sh/uv/)（无 uv 先 `brew install uv`）：

```bash
cd cli && uv sync
```

兜底（venv + pip，本机无 uv 时）：

```bash
cd cli && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -e .
```

（`-e .` 把 `dictbee-prep` 命令注册进 venv；直接依赖仅 faster-whisper 一项。）
**Python 版本：3.11–3.13**（av<14.3 尚无 cp314 的 macOS wheel，暂不支持 3.14；`requires-python` 已钉住，uv 会自动选对解释器）。

桌面端可选安装 pywebview（唯一新增运行时依赖，不进入基础依赖）：

```bash
cd cli && uv sync --extra desktop
# 或
cd cli && .venv/bin/pip install -e '.[desktop]'
```

pywebview 的基础依赖在 macOS / Windows 使用系统自带 GUI 后端；Linux 还需要 GTK 后端（如 `pywebview[gtk]` 与发行版 GTK/WebKit 依赖）。

## 模型：下载与离线解析（推荐先做）

模型来源解析顺序（serve/prep 共用，`dictbee_prep.resolve_model_source`）：

1. 显式 `--model-dir`（原样使用）；
2. 按运行环境二选一：冻结包查 `sys._MEIPASS/models/faster-whisper-small/`（M2.5 内置，只有 small）；仓库态查 `cli/models/faster-whisper-<model>/`（存在且含 `model.bin` 即采用——`download-model.sh` 的产物）。冻结态不会再去查 `cli/models/`；
3. HuggingFace 自动下载（需要能访问 HF，国内直连常被拒）。

装模型（默认 small ≈ 461MiB，默认走官方 huggingface.co，可随时重跑断点续传；国内可先 `export HF_ENDPOINT=https://hf-mirror.com`）：

```bash
cd cli && ./download-model.sh          # 或 ./download-model.sh tiny / both（两档都拉）
```

装好后 `./serve.sh` **不带参数即离线可用**；`cli/models/` 已 gitignore（模型大，不入库）。端点可覆写：`HF_ENDPOINT=https://hf-mirror.com ./download-model.sh`（国内镜像）。桌面安装包内置 small，默认解析离线可用；该人话报错通常仅在指定其他档位（`--model tiny/base/medium`）且无网时出现（包内模型文件缺失时也会触发）；`--model-dir` 指向不存在的目录是 faster-whisper 原报错，走「模型加载失败」提示，与网络无关：
`模型未下载且网络无法访问 HuggingFace。运行 cli/download-model.sh 安装本地模型后重试`（退出码 4）。

## 解析（一条命令）

```bash
cd cli
uv run dictbee-prep ~/Desktop/1.mp4          # 产出 ~/Desktop/1.sentences.json
# 或：.venv/bin/dictbee-prep ~/Desktop/1.mp4
# 或：.venv/bin/python -m dictbee_cli ~/Desktop/1.mp4
```

模型档位默认 small。**推荐先 `./download-model.sh` 装到 `cli/models/`（见「模型」一节），装好后默认离线可用**；没有本地模型时才从 HuggingFace 自动下载 `Systran/faster-whisper-<model>`（small ≈ 461MiB int8，缓存在 `~/.cache/huggingface`）。国内加速自动下载：`export HF_ENDPOINT=https://hf-mirror.com` 后再跑。

## serve：本机 HTTP 解析服务（mvp.md §4.5，网页导入页主流程）

```bash
cd cli && .venv/bin/python -m dictbee_cli serve            # http://127.0.0.1:8765，model=small
# 或：.venv/bin/dictbee-serve --model small --port 8765 [--model-dir 本地模型目录] [--web-dir 目录]
```

| 端点 | 语义 |
|---|---|
| `GET /` | 同源托管的 `index.html`（仅在静态目录可用时） |
| `GET /<静态路径>` | 同源托管静态文件；目录、越界与未知路径返回 4xx，不列表 |
| `GET /api/ping` | 探活 `{"tool":"dictbee-cli","version":…,"model":…}` |
| `POST /api/parse` | multipart 上传（字段名 `file`，可选 `pauseSplitMs/maxWords/maxSec/minWords/padStartMs/initialPrompt/hotwords`）→ `{"jobId":"j1"}` |
| `GET /api/jobs/<id>` | 进度 `{"phase":"queued\|decode\|transcribe\|build\|done\|error\|cancelled","pct":0-100,"etaSec":…,"error":null}` |
| `GET /api/jobs/<id>/result` | 终态返回句单 JSON v2（取走后清理临时文件） |
| `POST /api/jobs/<id>/cancel` | 取消（段粒度协作取消，转 cancelled） |
| `GET /api/jobs` | 未完成 job 列表（home「解析中」卡片轮询） |

浏览器来源经 Origin 白名单校验（本地 dev 回环 / 局域网 http / GitHub Pages），响应按来源回显 `Access-Control-Allow-Origin` 并带 `Vary: Origin`。单 job 串行执行（同一时刻最多 1 个转写，其余排队）；job 在内存（serve 重启即失，前端 ping 失败→重连后引导重传）；临时文件在结果被取走或 24h 后清理；进度同时打在 stderr（`[serve] job=j1 phase=… pct=…`）。

### 同源托管 web/dist

serve 启动时自动查找静态目录：显式 `--web-dir` → PyInstaller 冻结包 `sys._MEIPASS/web/dist` → 仓库 `web/dist`；都找不到时仅提供 API，并打印一行 `[serve] 未找到 web/dist…`。目录命中与显式 `--web-dir` 都要求存在 `index.html`；显式路径不是目录或缺它时立即以参数错误退出（码 2）。**只把 `--web-dir` 指向构建产物目录**：指向 `/` 或 `~` 会把该目录下所有常规文件暴露给本机（配 `--host 0.0.0.0`/`::` 则对局域网暴露）。静态目录可用时，`GET /` 返回 `index.html`；普通文件按显式 MIME 表回显，带 `Cache-Control: no-cache`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`CSP frame-ancestors 'none'` 与 `Referrer-Policy: no-referrer`，且不回显 CORS 头。目录、目录尾斜杠、`..`、控制字符和越界符号链接返回 4xx，不列目录。

**同源 dist 必须以 base `/` 构建**：`cd web && VITE_BASE=/ pnpm build`（不要带 `GITHUB_REPOSITORY`）。Pages 产物引用 `/dictbee/…`，由 serve 根路径访问会 404；Pages 站本身行为不变。桌面式地址是 `http://127.0.0.1:<port>/?cliPort=<port>`；只要端口不是 8765，**必须**带 `?cliPort=`。

桌面端（M1/M2）编程接入：

```python
manager = JobManager(model="tiny", model_dir="models/faster-whisper-tiny")
threading.Thread(target=manager.worker_loop, daemon=True).start()
srv = make_server(manager, "127.0.0.1", 0, web_dir=resolve_web_dir())
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
```

curl 走一遍：

```bash
curl http://127.0.0.1:8765/api/ping
curl -F file=@1.mp4 -F pauseSplitMs=900 http://127.0.0.1:8765/api/parse   # → {"jobId":"j1"}
curl http://127.0.0.1:8765/api/jobs/j1                              # 轮询进度
curl http://127.0.0.1:8765/api/jobs/j1/result > 1.sentences.json
```

## 桌面端：dictbee-desktop（M1，pywebview 独立窗口）

```bash
cd web && VITE_BASE=/ pnpm build && cd ../cli
.venv/bin/dictbee-desktop                          # 默认 http://127.0.0.1:8766
.venv/bin/dictbee-desktop --model small --port 8766 [--model-dir 目录] [--web-dir 目录]
```

窗口 origin 是 `http://127.0.0.1:<端口>`，页面 URL 永远带 `?cliPort=<端口>&desktop=1`。默认端口 **8766**；`--port` 可换。产品数据按 origin 隔离，因此换端口会看到另一份数据；也与浏览器开发态 `http://localhost:5180` 的数据不通（`localhost` 与 `127.0.0.1` 不是同一 origin）。

数据与日志位置：macOS 是 `~/Library/Application Support/DictBee/{logs,hf}`；Windows 是 `%APPDATA%\DictBee`；Linux 是 `~/.local/share/dictbee`。`DICTBEE_DATA_DIR` 可覆写产品数据根（空串/空白忽略；建议绝对路径）。WebKit 网站数据（课程 IndexedDB / 草稿 localStorage）按 bundle id 分离：M1 开发态在 `~/Library/WebKit/org.python.python/`，打包后在 `~/Library/WebKit/io.github.longtengsong.dictbee/`，两者**不互通**；`~/Library/Application Support/DictBee/{logs,hf}` 两态共用。`HF_HOME` 默认指向所选数据目录下的 `hf`；如需镜像下载模型，仍可在启动前导出 `HF_ENDPOINT=https://hf-mirror.com`。

自测会各开一次窗口；只有 HTTP 服务成功启动后才写入 `<log-dir>/selftest.json`：

```bash
.venv/bin/dictbee-desktop --selftest set --port 8799 --log-dir /tmp/dictbee-selftest
.venv/bin/dictbee-desktop --selftest get --port 8799 --log-dir /tmp/dictbee-selftest
```

JSON 字段是 `phase, ok, title, state, chip, connected, persisted, elapsed_ms, error`（另有 `url` 由桌面进程补写）；两项自测都必须 `ok=true, persisted=true`。

| 场景 | 退出码 |
|---|---|
| 主窗口关窗 / ⌘Q / 窗口阶段 Ctrl-C(SIGINT) | `0`（SIGINT/⌘Q 由 Cocoa 终止进程） |
| 错误页点「关闭」 | 该错误码（`1` / `2`） |
| 错误页 SIGTERM | `143` |
| 主窗口 SIGTERM | `143` |
| 启动阶段（`webview.start()` 前）Ctrl-C | `130` |
| selftest 期间 SIGTERM | `143`（`selftest.json` 仍落盘，`ok=false`） |
| selftest | `0` / `1` |

已知事项：M2 打包后 dock 图标与应用菜单使用 `DictBee.icns`，不再是 Python 图标；SIGINT/⌘Q 由 Cocoa 终止进程且退出码恒为 `0`，自动化请用 SIGTERM；windowed 模式下 argparse 错误文本不落盘；`--debug` 仅开发用（WebKit 检查器可读取本地课程数据）；导出文件走系统保存面板；冻结 GUI 会在 fd 级把 stdout/stderr 重定向到 `desktop.log`，因此 Python 与 C/C++ 级输出（包括 `ctranslate2` warning）同落一份日志。

INFO-1：LaunchServices 首次冷启动可能明显慢于后续启动（实测约 7.4 s；打包内 selftest 直启 set 约 3.2 s / get 约 1.45 s）。
INFO-2：`hdiutil create -format UDZO` 在 macOS 27 会输出 deprecated 警告，但退出码仍为 0；未签名包本机可直接打开，`spctl` 预期 rejected。

### 打包（macOS arm64，M2）

前置：pnpm、Python 3.11–3.13、macOS 自带 `hdiutil/iconutil/qlmanage/sips/codesign`；不需要 create-dmg 或 pip-audit。构建使用独立 `.build/venv`，构建工具钉在 `packaging/requirements-build.txt`，运行时依赖另按 `cli/pyproject.toml` 安装 `-e './cli[desktop]'`。

```bash
cd packaging && ./build_mac.sh && ./verify_mac.sh
```

构建会先执行 `VITE_BASE=/ pnpm build`，再做内置模型锁校验，然后用 PyInstaller onedir/windowed 产出 `.app`，最后用 `hdiutil` 产出 DMG。产物在 `dist/macos-arm64/`：`DictBee.app`（实测 `du -sh` 约 670 MiB，权重几乎不可压缩）、`DictBee-0.1.0-macOS-arm64.dmg`（约 500 MiB ≈ 524 MB）与 `SHA256SUMS`；锁文件 `packaging/models-small.sha256` 在 build 前校验，DMG 根与 `.app` 的 `Contents/Resources/` 都含 `THIRD_PARTY_NOTICES.md`。`verify_mac.sh` 会真跑 selftest、端口/日志契约、数据目录覆写、SIGTERM、内置 small 离线冒烟（`HF_HUB_OFFLINE=1`，无 `--model/--model-dir`）与 DMG 副本验收，共 51 项。

下载来源与校验：**只从本仓库 GitHub Releases 下载**。拿到包后执行 `shasum -a 256 -c SHA256SUMS`；同渠道校验值只能防传输损坏，不能防下载渠道被篡改。

产物还包含 `requirements-frozen.txt`（本次构建实际依赖）与捆绑的 Python（见 `Contents/Frameworks/Python.framework`）；**发布前用最新 3.13.x 重打包**。

默认 small 随包分发（MIT；锁文件钉 SHA-256；第三方声明随包）；其他档位仍按 HF 下载到 `<数据目录>/hf`，这与 `download-model.sh` 的 `cli/models/` 不是同一位置；`--model-dir` 优先级不变。可用 `DICTBEE_DATA_DIR` 把 logs、hf 与该目录承载的运行数据迁移到指定根（WebKit 数据仍按 bundle id 落盘）。发布用 `cd packaging && ./release_mac.sh v<ver>`（预检 → build → verify → 产物核对 → tag → draft → 上传核验 → 发布；`--dry-run` 不建 tag / 不建 release），`requirements-frozen.txt` 与 `THIRD_PARTY_NOTICES.md` 随 Release 作为资产上传。

未签名说明：本机构建没有 quarantine，可直接双击。下载或 AirDrop 后首次双击可能弹「Apple 无法验证…」；点「完成」（不要移到废纸篓），再打开系统设置 → 隐私与安全性 → 「安全性」→ **仍要打开**。macOS 15 起右键「打开」不再绕过该提示（Apple 102445）。发布后不可改 bundle id `io.github.longtengsong.dictbee`，否则 WebKit 课程/草稿数据会按新 id 另起一份。

## 参数（mvp.md §4.1）

| 参数 | 默认 | 说明 |
|---|---|---|
| `<素材文件>` | — | 输入音/视频 |
| `-o, --out` | `<媒体名>.sentences.json` | 输出路径（同目录） |
| `--model` | `small` | `tiny/base/small/medium`（int8 量化，medium 一行参数升级） |
| `--language` | `en` | 教材朗读固定英文 |
| `--vad` | `auto` | `auto/on/off`：auto 先自检 VAD 可信度，不可信自动改全音频；on 强制 VAD；off 强制全音频 |
| `--device` | `auto` | `auto/cpu`（M 系 Mac 用 cpu + int8 已够快） |
| `--pause-split-ms` | `900` | 句内分段阈值（两段式第二阶段：语法句内词间隙 ≥ 该值拆段并打同组标记；短段合并不跨越） |
| `--max-words` | `30` | 单句词数上限 |
| `--max-sec` | `20` | 单句时长上限（秒） |
| `--min-words` | `3` | 短句并入阈值 |
| `--pad-start-ms` | `150` | 句首气口毫秒（`startMs = max(0, 首词 start − 该值)`） |
| `--drop-low-conf` / `--no-drop-low-conf` | 开 | 低置信孤立词段防线开关 |
| `--initial-prompt` | — | 可选转写提示文本 |
| `--hotwords` | — | 空格分隔的偏门词/人名/术语 |
| `--model-dir` | — | 本地模型目录（离线复用/预置） |
| `--overwrite` | 关 | 覆盖已存在输出 |

退出码：`0` 成功；`2` 参数/文件错误；`3` 解码失败；`4` 模型加载或下载失败（桌面端内置 small，默认不触发下载）。进度与统计（句数/中位词数/耗时/模型名）打在 stderr，stdout 只输出产物路径。

serve（网页导入）按 job 透传：parse 表单字段 `vad` / `pauseSplitMs` / `maxWords` / `maxSec` / `minWords` / `padStartMs` / `initialPrompt` / `hotwords`；`vad` 空串/缺字段按 `auto`；`dropLowConf` 由服务端固定默认开，不是表单字段。

### VAD 可信度自检（`--vad auto`）

默认不是盲信 Silero VAD。CLI 先解码一次 16kHz 音轨、跑 VAD，再把 VAD 认定的 gap 按
50ms 帧算 RMS，与语音区 RMS 比较：gap 中「不低于语音 RMS −20dB」的帧叫有声帧。
gap 总长 <5s，或有声帧占比 <50%，判定 VAD 可信，继续用调过起音/尾音参数的 VAD 路径；
gap 总长 ≥5s 且有声帧占比 ≥50%，通常是音乐/歌声被 VAD 当成非语音，自动改走
全音频转写（`vad_filter=False` + `condition_on_previous_text=False` + 中性标点 prompt）。
VAD 完全没检出语音块（或块全为数字静音）时，改用全音频 P90 RMS 作参照：满幅音乐/唱
会回退，全数字静音仍判可信。`--vad on` / `--vad off` 可分别强制两条路径。判定结果
打在日志里，不写入句单契约。

## 断句规则（mvp.md §4.4，v3 两段式：标点定句、句内停顿分段）

用户拍板的两段式：**句 = 语法句，边界完全按标点**；语音停顿只在语法句内部起作用。
（早期标点优先会把句中 5–10s 强停顿并回句内；停顿优先解决了静音回流，但句边界
跟随停顿、可能切在语法中间；现行两段式综合两者——语法结构稳定，长停顿降级为句内分段。）

1. **第一阶段（语法断句）**：句末标点（`.?!`，容忍尾引号如 `said."`）→ 断句；
   整个词流没有任何句末标点 → 启用无标点流兜底：强停顿分出的各段直接成句，
   不打组标记。弱停顿/强停顿在有标点流中均不产生句边界。
2. **第二阶段（句内语音分段）**：语法句内部与下一词间隙 ≥ `--pause-split-ms`
   （默认 900ms）→ 在该处拆成多个「段」（sub-part），各段打同组标记
   `groupId`/`partIndex`/`partCount`；句内停顿都不长 → 整句一段，不设组字段。
3. 上限兜底：段词数 > `--max-words` 或时长 > `--max-sec` → 最近逗号 → 最大词间隙
   → 硬断；兜底切出的子段仍是同一语法句的段（同组）。
4. 短段合并：词数 < `--min-words` 的段并入相邻段（优先前段）——**只在同一语法句内的
   段之间**，且**不得跨越强停顿**（边界词间隙 ≥ `--pause-split-ms` 不并），并后词数
   ≤ `--max-words`、时长和 < `--max-sec` 也不并（上限兜底不被合并破坏）。
5. 句尾 +300ms 气口（≤媒体总长）。

可解释不变量：每个输出句（段）句内最长词间隙 < `--pause-split-ms`（强停顿必在段边界）；
有句末标点时，同一语法句的各段文本按序拼回 = 该语法句完整词文本（无丢词、无重排）。
无标点流兜底的强停顿段各自成句，没有「同属一个语法句」依据，因此不设组标记。

### 同一语法句的组标记（句单 JSON v2 可选附加字段）

语法句因句内长停顿/上限兜底被拆成 ≥2 段时，各段**保留同属一个语法句的标记**——
听写仍按段进行，界面与数据上体现「同一语法句的第 n 段」：

| 字段 | 类型 | 说明 |
|---|---|---|
| `groupId` | string | 同语法句各段相同，格式 `g<n>`（n 为该语法句在音频中的序号，1 起） |
| `partIndex` | int | 段序，1 起 |
| `partCount` | int | 该语法句拆出的总段数 |

- 粒度以**语法句**为准：同一语法句内的一切切分（句内强停顿分段、上限兜底）拆出的段
  都同组；整段未拆的语法句**不设**这三个字段（不设 `partCount=1` 占位）。
- `text` 保持该段实际转写文本，不改写、不补标点。
- 短段合并只在语法句内发生并遵守不跨强停顿，因此**不再出现**跨语法句的「混合段」，
  组标记总是完整覆盖被拆语法句的全部段。
- 契约定位：v2 契约的可选附加字段——`validateSentenceJson` 校验核心字段，
  组标记由 CLI 产出并在 Web 行内透传/重算；两端都只接受 version 2。

**校准结论（2026-12 两段式，真实素材 `~/Desktop/1.mp4` 287s/132 词、`2.mp4` 97s/38 词，small 模型，
同一份词级转写分别按 v2/v3 断句对比；另有 say + 9.5s 静音合成音频走全管线验证）**：

| 指标 | v2 停顿优先 | v3 两段式 |
|---|---|---|
| 1.mp4 句数 / 语法句数（组数） | 30 / 27 | 32 / 26 |
| 1.mp4 每句段数分布 | 1段×24, 2段×3 | 1段×20, 2段×6 |
| 1.mp4 句内最长静音 / 均值 | 680ms / 68ms | 520ms / 43ms |
| 1.mp4 句内静音 ≥900ms 句数 | 0 | 0 |
| 2.mp4 句数 / 组数 / 每句段数 | 9 / 9 / 1段×9 | 11 / 10 / 1段×9, 2段×1 |
| 语法句完整性（组拼回 = 语法句文本） | **不成立** | **成立**（词级拼回亦无损） |

- 一段 4 分 47 秒的测试素材（不入库）主回归句：语法句 `He turns left and Momo sits.`（跨度 14.4s，内埋 9.89s 静音）
  → 两段式拆 2 段并正确标组（`g8` 1/2、2/2），句边界仍按标点；旧短句并回口径里的「24.4s 句」是
  短句并回后的口径，两段式下该语法句本身 14.4s。
- v2 在同一素材产出跨语法句混合句（如 `the river. It turns left and`——句中混入
  上一语法句的尾巴且组标记缺失），两段式下不再出现。
- 合成音频（say + 9.5s 静音）验证：标点句独立成句；ASR 在长静音后自动补句号时由
  第一阶段按标点断句；无标点长流（35 个数字词）由上限兜底切成 2 段同组（`g4` 1/2、2/2）。

## 注意

- **机器转写必有错**：ASR 文本即答案真源（MVP 口径），遇到冤枉先在网页端「答案有错」改，或手改 JSON 重导。
- 某容器 PyAV 解不了 → `ffmpeg -i in.mk4 -vn out.m4a` 再喂 CLI。
- 离线机器：先在有网的机器跑 `./download-model.sh`，再把整个 `cli/models/faster-whisper-<档>/` 目录拷过去（或用 `--model-dir` 指向任意已预置的模型目录）。

## 自测（纯逻辑单测，无需下载模型）

```bash
cd cli && .venv/bin/python -m unittest discover -s tests -v
.venv/bin/dictbee-desktop --selftest set --port 8799 --log-dir /tmp/dictbee-selftest
.venv/bin/dictbee-desktop --selftest get --port 8799 --log-dir /tmp/dictbee-selftest
cd ..
# 同源托管 E2E：先 `cd web && VITE_BASE=/ pnpm build`，本机有 Chromium（可用 CHROME_BIN 指定）
node e2e/same-origin.mjs
```
