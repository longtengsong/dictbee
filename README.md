# DictBee · 英语听写训练

DictBee 是本地优先的英语听写训练工具。它把本机视频或音频交给本机 CLI 解析成逐句句单，再按「素材库 → 新建课程 → 句单核对 → 听写 → 复盘」的流程练习：一词一槽输入、整句判分、内联显示结果与 5 秒撤销。全部课程、媒体和练习记录保存在浏览器 IndexedDB；无后端、无登录、无云端请求。

## 快速开始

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

浏览器打开 <http://localhost:5180>。导入页会自动探测本机 8765 上的 serve（每 5 秒重试，就绪后状态自动恢复）。如需从局域网另一台电脑访问，可用 `./cli/serve.sh --host 0.0.0.0` 显式开放，并只用于可信网络。

## 使用流程

1. **素材库**（`#/home`）：查看课程状态与进度；可继续听写、核对句单、查看复盘、设置遮挡区、导出句单或删除课程。删除提供 5 秒撤销。
2. **新建课程**（`#/import`）：选择视频后自动创建草稿并调用本机 CLI 解析，句单自动保存。解析可取消；取消后回到草稿态并保留文件，失败可直接重试。CLI 不可达时可用手动导入句单 JSON 兜底。完成后进入「核对句单」或「直接听写」。
3. **句单核对**（`#/sentences/:setId`）：逐句修正文本、拆句、并句或微调起止时间（±100ms）。文本与编辑结果自动保存，关键编辑提供 5 秒撤销；顶栏显示「已核 n / N」，`n` 按当前句序号推导。循环试听与带前后衔接试听开关常驻列表头。
4. **听写**（`#/dictation/:setId`）：视频区与作答卡同屏；一词一槽固定宽居中。打字态用空格交词、退格回改、回车整句判分；槽满自动判分可关。判分结果内联显示，不跳独立页；未通过可撤销判定并从首个错词重写，通过后检查态用空格或回车进入下一句。
5. **复盘**（`#/review/:setId`）：按「一次过 / 重写后过 / 未通过」统计分布；错词本整行跳回出处句；错句可勾选重练（重练会清空选中句的旧成绩与练习历史）；提供导出与独立危险区清除入口。

## 项目结构

```
├── cli/        Python CLI（dictbee-prep 句单生成器 / dictbee-serve 本机 HTTP 桥）
├── web/        Vite + TypeScript 零框架前端；components / core / storage / screens 分层
├── design/     design/redesign/direction-b 视觉事实源；direction-a 保留作对比稿
├── docs/       PRD、docs/design/interaction-spec.md、docs/design/redesign/ 实施与交接文档
├── eval/       解析质量评估（样例素材、评估脚本与报告）
├── scripts/    preflight.sh（端口预检与残留进程拦截）
└── dev.sh      一键开发编排（并行启动 web + serve）
```

前端实现按零框架分层：`core/` 承载归一化、槽位与整句判分纯函数；`storage/` 封装 IndexedDB v2 与仓储；`components/` 提供槽位输入、视频区、弹层等可复用部件；`screens/` 编排五屏。

## 开发常用命令

```bash
pnpm dev                            # 根目录一键起 web + serve（Ctrl-C 一次全退）
cd web && pnpm test                 # 前端单测（vitest run）
cd web && pnpm typecheck            # 前端类型检查（tsc --noEmit）
cd web && pnpm build                # 前端类型检查 + 产物构建（dist/）
cd cli && .venv/bin/python -m unittest discover -s tests    # CLI 单测
cd cli && ./prep.sh ../eval/1.mp4   # 命令行解析视频 → 句单 JSON
node e2e/acceptance.mjs             # E2E 验收（前置：web:5180 + serve:8765 常驻）
```

回归命令、期望规模与前置条件以仓库根 `AGENTS.md` 为准；E2E 的运行细节见 `e2e/README.md`。

## 文档索引

| 文档 | 内容 |
|---|---|
| `docs/PRD-dictation.md` | 产品需求、范围、验收标准与已决口径 |
| `docs/design/interaction-spec.md` | 交互规范（交互硬约束与验收清单） |
| `docs/design/mvp.md` | MVP 架构契约（接口、规则、数据模型与实现顺序） |
| `design/redesign/direction-b/` | 选定视觉方向与六屏设计稿（视觉事实源） |
| `docs/design/redesign/` | 实施计划、侦察报告与开发交接快照 |
| `cli/README.md` | CLI 详细用法、参数、双栈监听与故障排查 |
| `eval/eval-report.md` | 解析质量评估报告 |

## 明确不做（当前承诺外）

- 不做内容库 / 素材分发。
- 不做云端 ASR / OCR / 同步 / 账号体系。
- 不做原生 iOS / macOS App。
- 不做移动端 / 平板界面（仅 PC 三档视口）。
- 不做跟读发音评分、通用字幕编辑器。
