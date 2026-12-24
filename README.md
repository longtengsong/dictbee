# DictBee · 英语听写训练

本地优先的英语听写训练工具：导入朗读视频 → 本机 CLI 自动转写断句 → 逐句遮罩听写（逐词填空 / 整句自由输入）→ 判定回顾 → 复盘。全数据本地 IndexedDB，无后端、无登录、无云端请求。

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

下载到 `cli/models/faster-whisper-<档>/` 后，`serve` / `prep` 默认离线可用。

### 3. 一键启动（web :5180 + CLI serve :8765）

```bash
pnpm dev
```

浏览器打开 <http://localhost:5180>，导入页会自动探测 8765 上的 serve（每 5s 重探，就绪 chip 自动翻绿）。iPad Safari 走局域网时用 `./cli/serve.sh --host 0.0.0.0` 显式开放（仅限可信网络）。

### 4. 使用流程

1. **素材库**（#/home）：课时卡三态——解析中 / 待核对 / 进行中（含导出、删除）。
2. **新建课程**（#/import）：选视频 →（可选）框住字幕遮挡区 → 自动解析（进度流：queued → decode → transcribe → build → done）→ 句单落库。
3. **句单核对**（#/sentences/:setId）：改文本 / 拆句 / 并句 / 微调起止（±100ms）→ 确认。机器转写必有错，遇到冤枉先在这页改答案。
4. **听写**（#/dictation/:setId）：视频原样播放（设了遮挡区则只遮字幕、画面可见；未设则不遮挡，听写页可随时调整）+ 循环 / 变速 + 逐词填空（空格交词、退格回改）或整句自由输入 + 提示阶梯（H1 免费 / H2 首字母 / H3 揭一词 / H4 看一眼=放弃）。
5. **判定**（#/verdict/…）：逐槽对错回顾 + 答案有错修改 + 通过态自动下一句倒计时。
6. **复盘**（#/review/:setId）：一次过 / 提示后过 / 放弃分布 + 错词本（出处句跳转）+ 错句重练。

## 项目结构

```
├── cli/        Python CLI（dictbee-prep 句单生成器 / dictbee-serve 本机 HTTP 桥）
├── web/        Vite + TypeScript 零框架前端（9 屏 + core 判定纯函数 + IndexedDB 存储）
├── design/     HTML/CSS 设计原型（DESIGN.md 交互决策 + 8 屏原型，实现以原型为准）
├── docs/       PRD（产品需求）+ MVP 架构契约（接口/规则唯一基准）
├── eval/       解析质量评估（1.mp4 ground truth + 评估脚本/报告）
├── scripts/    preflight.sh（端口预检：本项目残留自动清理、非本项目人话拦截）
└── dev.sh      一键开发编排（concurrently 并行拉起 web + serve）
```

## 开发常用命令

```bash
pnpm dev                            # 根目录一键起 web + serve（Ctrl-C 一次全退）
cd web && pnpm test                 # 前端单测（vitest）
cd web && pnpm typecheck            # 前端类型检查（tsc --noEmit）
cd web && pnpm build                # 前端类型检查 + 产物构建（dist/）
cd cli && .venv/bin/python -m unittest discover -s tests -v   # CLI 单测（91 用例）
cd cli && ./prep.sh ../eval/1.mp4   # 命令行解析视频 → 句单 JSON
```

## 文档索引

| 文档 | 内容 |
|---|---|
| `docs/PRD-dictation.md` | 产品需求（用户画像、功能需求、验收标准） |
| `docs/design/mvp.md` | MVP 架构契约（接口 / 判定规则 / IDB schema / 单元顺序） |
| `design/dictation/DESIGN.md` | 设计系统 + 交互决策（实现以原型为准） |
| `cli/README.md` | CLI 详细用法（双栈监听、故障排查、断句参数） |
| `eval/eval-report.md` | 解析质量评估报告（对照用户校对句单） |

## 明确不做（当前承诺外）

- 不做内容库 / 素材分发（版权与成本）
- 不做云端 ASR / OCR / 同步 / 账号体系
- 不做原生 iOS / macOS App（PWA 路线）
- 不做 iPad 应用内 OCR（OCR 全在 CLI 侧）
- 不做跟读发音评分、通用字幕编辑器
