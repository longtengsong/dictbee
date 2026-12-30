# DictBee · 英语听写训练

DictBee 是本地优先的英语听写训练工具。它把本机素材交给本机 CLI 解析成逐句句单，再按「选素材 → 解析 → 核对句单 → 听写 → 复盘」的流程完成课程：一词一槽输入、整句检查、回改、内联显示结果与 5 秒撤销检查。全部课程、素材和听写记录保存在浏览器 IndexedDB；无后端、无登录、无云端请求。

> 在线 demo：<https://longtengsong.github.io/dictbee/>（仅 web：可用「手动导入句单 JSON」直接听写；视频解析需在本机运行 CLI，见下文「快速开始」）。
>
> **桌面版（macOS Apple Silicon）**：到 [Releases](https://github.com/longtengsong/dictbee/releases/latest) 下载 `.dmg`，安装与校验见下方「下载安装」。

## 下载安装（macOS 桌面版）

- 系统要求：macOS 27（实测 27.2.1）Apple Silicon；Intel Mac 不支持。
- 从 [Releases](https://github.com/longtengsong/dictbee/releases/latest) 下载 `.dmg` 和 `SHA256SUMS`，执行 `shasum -a 256 -c SHA256SUMS` 并确认 `...dmg: OK`；只从本仓库 Releases 下载，校验值同渠道发布，只防传输损坏，不防渠道篡改。
- 打开 DMG，把 DictBee 拖到「应用程序」；首次启动先点「完成」，再到「系统设置 → 隐私与安全性」点「仍要打开」。
- 完整说明、已知限制与许可证见 [最新 Release](https://github.com/longtengsong/dictbee/releases/latest)。

## 快速开始

> 面向开发者：从源码运行 web + CLI。只想用桌面版，看上面「下载安装」。

### 1. 安装依赖

```bash
# 根目录（编排用 concurrently）+ web（Vite dev）
pnpm install
cd web && pnpm install && cd ..

# CLI（Python 3.11–3.13，faster-whisper + PyAV）
cd cli && uv sync && cd ..
# 无 uv 时：cd cli && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -e .
```

### 2. 下载转写模型（首次一次）

```bash
cd cli && ./download-model.sh        # 默认拉 small（≈483MB），tiny ≈75MB 用 ./download-model.sh tiny
```

模型落到 `cli/models/faster-whisper-<档>/` 后，`serve` / `prep` 默认离线可用。

### 3. 一键启动（web :5180 + CLI serve :8765）

```bash
pnpm dev
```

serve 默认只监听本机 `127.0.0.1`。浏览器打开 <http://localhost:5180>。导入页会自动探测本机 8765 上的 serve（每 5 秒重试，就绪后状态自动恢复）。如需从局域网另一台电脑访问，可用 `./cli/serve.sh --host 0.0.0.0` 显式开放，并只用于可信网络。

## 使用流程

1. **课程库**（`#/home`）：查看课程状态与进度；可通过「继续 · 第 N 句」回到中断句（N 是该句在可听写句中的序号，归一化后至少 1 词；核对页仍用句单原始序号），也可核对句单、查看复盘、设置遮挡区、导出句单或删除课程。已完成卡提供「重新听写」，有没听对句时提供「只听写没听对的」。
2. **新建课程**（`#/import`）：选择素材后先探测浏览器能否播放；不能播放会拦截并提供「换一个文件」或「仍然解析」。确认后创建草稿并调用本机 CLI 解析。解析可取消；取消后回到草稿态并保留文件，失败可直接重试。CLI 不可达时可用手动导入句单 JSON 兜底。完成后进入「核对句单」或「直接听写」。
3. **句单核对**（`#/sentences/:setId`）：逐句修正文本、拆句、并句或微调起止时间（`m:ss.s`）。文本与时间先进入草稿，改完点「保存」才落库；拆分 / 并句确认即落库。未保存修改离开前会弹站内确认条。顶栏显示「已核 n / N」，`n` 按当前句序号推导。
4. **听写**（`#/dictation/:setId`）：视频区与作答卡同屏；一词一槽固定宽居中。打字态用空格交词、退格回改、有输入时回车检查；槽满自动检查可关。检查结果内联显示，不跳独立屏；没听对可撤销检查并从首个没听对的词回改。听写记录只增不删，可用「继续 · 第 N 句」「重新听写」「只听写没听对的」或「听写选中」进入对应范围。
5. **复盘**（`#/review/:setId`）：按「听对 / 没听对」统计分布，听对下显示「直接听对 / 改后听对」；错词本整行跳回出处句；没听对句可勾选后「听写选中」。提供导出与只保留「删除课程」的危险区。

## 项目结构

```
├── cli/        Python CLI（dictbee-prep 句单生成器 / dictbee-serve 本机 HTTP 桥）
├── web/        Vite + TypeScript 零框架前端；media 可播放探测、core 选句计划、components / storage / screens 分层
├── design/     design/redesign/direction-b 视觉事实源；direction-a 保留作对比稿
├── docs/       PRD、docs/design/interaction-spec.md、docs/design/redesign/ 实施计划（architecture-plan.md）
├── scripts/    preflight.sh（端口预检与残留进程拦截）
└── dev.sh      一键开发编排（并行启动 web + serve）
```

前端实现按零框架分层：`media/probe.ts` 探测素材能否播放；`core/` 承载归一化、槽位、整句检查与选句计划纯函数；`storage/` 封装 IndexedDB v2 与仓储；`components/` 提供槽位输入、视频区、弹层等可复用部件；`screens/` 编排五屏。

## 开发常用命令

```bash
pnpm dev                            # 根目录一键起 web + serve（Ctrl-C 一次全退）
cd web && pnpm test                 # 前端单测（vitest run）
cd web && pnpm typecheck            # 前端类型检查（tsc --noEmit）
cd web && pnpm build                # 前端类型检查 + 产物构建（dist/）
cd cli && .venv/bin/python -m unittest discover -s tests    # CLI 单测
cd cli && ./prep.sh /path/to/your.mp4   # 命令行解析视频 → 句单 JSON
node e2e/acceptance.mjs             # E2E 验收（前置：web:5180 + serve:8765 常驻）
```

回归命令、期望规模与前置条件以仓库根 `AGENTS.md` 为准；E2E 的运行细节见 `e2e/README.md`。

## 在线 demo 与自行部署到 GitHub Pages

在线 demo 由 GitHub Actions 自动构建 `web/`（纯静态站）发布到项目站 `https://longtengsong.github.io/dictbee/`。它只包含 web：访客可用「手动导入句单 JSON」走完听写流程；要解析视频，需按「快速开始」在本机安装并启动 CLI——在线页面会探测访客自己机器上的 `127.0.0.1:8765`，Chrome / Edge / Firefox 151+ 首次会弹出「允许访问本地网络」——这是浏览器授予*本站*访问你本地网络的权限，其他任何站点也会请求同一权限；本机 CLI 当前无鉴权，请只在可信站点上点允许，浏览不可信网站时建议不要开着 `serve`；Safari 目前没有等价提示。局域网用法（iPad 打开 Mac 的 `http://<局域网 IP>:5180`）只在本地 http 页面成立，Pages 站不支持。

自行部署：Fork 后在仓库 Settings → Pages 把 Source 设为 **GitHub Actions**，之后 push 到 `master` 即自动发布到 `https://<你的用户名>.github.io/<仓库名>/`（构建时按仓库名自动推导资源路径；若仓库名本身就是 `<用户名>.github.io`，需在 workflow 里设 `VITE_BASE=/`）。注意同一账号下所有项目站同源，DictBee 的课程数据（IndexedDB）会与你的其他项目站共享同一个 origin。

## 文档索引

| 文档 | 内容 |
|---|---|
| `docs/PRD-dictation.md` | 产品需求、范围、验收标准与已决口径 |
| `docs/design/interaction-spec.md` | 交互规范（交互硬约束与验收清单） |
| `docs/design/mvp.md` | MVP 架构契约（接口、规则、数据模型与实现顺序） |
| `design/redesign/direction-b/` | 选定视觉方向与六屏设计稿（视觉事实源） |
| `docs/design/redesign/` | 实施计划与架构裁决（architecture-plan.md） |
| `cli/README.md` | CLI 详细用法、参数、监听地址（安全默认）与故障排查 |
## 明确不做（当前承诺外）

- 不做内容库 / 素材分发。
- 不做云端 ASR / OCR / 同步 / 账号体系。
- 不做原生 iOS / macOS App。
- 不做移动端 / 平板界面（仅 PC 三档视口）。
- 不做跟读发音评分、通用字幕编辑器。

## 许可证

MIT，见 [LICENSE](LICENSE)。
