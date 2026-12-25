# DictBee 界面与交互重设计 · 开发交接（2026-12-25）

> 本文为开发接手时的交接快照；现状以代码与 `docs/design/interaction-spec.md` 为准。以下批次状态保留作执行记录。

## 0. 执行状态（2026-12-25）

- 批 1（基座与三屏）已提交：`affaad4`。
- 批 2（导入页与句单核对页）已提交：`55af9bd`。
- 批 3（文档回写、旧文件清理、守卫与全量回归）已执行；提交以后续 `git log` 为准。
- §4 四项已按推荐拍板：Q2 删除旧原型 / Q3 删除安装到主屏幕路线 / Q4 归一化收敛采纳 / Q5 重练清空 attempts 采纳。

## 1. 接手时快照

接手时，设计稿（方向 B「纸页教材」，六屏）与交互规范 v1 已由用户确认并提交（`ca67e6c`）；实施前侦察与架构裁决已完成并提交；开发尚未开始，等用户拍板 Q2–Q5 后派批 1a。当前进度见上方「执行状态」。

## 2. 文件索引（接手时；现为批 3 后口径）

| 文件 | 内容 |
|---|---|
| `design/redesign/direction-b/*.html` + `index.html` + `shots/` | **选定方向 B** 六屏设计稿（素材库 / 导入 / 句单核对 / 听写 / 复盘 / 设置），PC 三档浅深色截图；`index.html` 的「交互约定 / 响应式 / 改动点」是实现依据 |
| `design/redesign/direction-a/*` | 方向 A（未采纳，保留作对比，不实现） |
| `docs/design/interaction-spec.md` | 交互规范 v2；主编号条款 162 条，另有 A11Y-001–012 共 12 条；附录 A = 设计稿验收清单，附录 B = PRD 回写记录（批 3 已完成） |
| `docs/design/redesign/architecture-plan.md` | **架构裁决**：逐文件 保留/优化/重写/新增/删除、目标架构、IDB v2 schema、计分规则、CLI 契约 v2、写集拆分与分批（F 节）、测试策略（G 节）、风险与未决项（H 节） |
| `docs/design/redesign/recon-report.md` | 实施前只读侦察（模块清单 / 依赖图 / IDB 字段 / CLI 路由 / 测试耦合 / DOM 钩子 / 纯函数资产） |
| `dictbee-ledger-memory/DECISIONS.md` | 2026-12-24 ～ 12-25 的全部用户决定（D1–D7、无兼容前提、选 B 等） |
| `dictbee-ledger-memory/LESSONS.md` | 教训 L<n> 与经验 E<n> 持续递增（派发前按编号查相关条目，不在此冻结计数） |

## 3. 已定决定（接手时；现为批 3 后口径，细节见 DECISIONS 与规范）

- 前提：**未上线，无技术债、无兼容**；前端 + 对应后端（`cli/` serve·prep）一体做干净实现；能保留就保留、能删就删，不留兼容层。
- 听写页：键盘驱动单一「整句判分」；一词一槽固定宽居中；空格前进 / 退格回改 / 回车判分 / 检查态空格或回车下一句；删提示阶梯 H2–H4、放弃、模式切换、底部按钮、独立判定页（内联判定 + 撤销判定）；视频区透明容器 + 画面下方居中控制条、常驻不折叠。
- 遮挡区：弹窗两处入口（听写页控制条 / 素材库卡片按钮）；导入页无遮挡区步骤。
- 按钮两档权重；仅 PC 三档（1180 / 1440 主 / 1920）；三档成绩口径 一次过 / 重写后过 / 未通过（已按采纳规划）。
- 架构：DB v2 重建，`segments.outcome` 取代 `status/firstTryPass/hintsUsed/attemptsCount`；**判分不落库，检查态空格或回车「下一句」才写 attempt**；句单契约 v2；删 `core/align.ts`（DP 对齐）等 17 文件。

## 4. 待用户拍板（新会话第一件事：问这 4 条）

| # | 事项 | 推荐 |
|---|---|---|
| Q2 | 删除旧原型 `design/dictation/*`（14 文件） | 删 |
| Q3 | 删除 PWA / A2HS（manifest + a2hs.ts，含设计稿侧栏「安装到主屏幕」项） | 删 |
| Q4 | 归一化收敛为 4 条（大小写 / 标点 / 撇号 / 连字符）+ 严格模式；删「数字等价 2=two」 | 采纳 |
| Q5 | 错句重练时清空该句历史 attempts | 采纳 |

其余已按采纳规划：备份导出本轮不做（侧栏项保留「即将开放」占位）、手机 tabbar 不做、句单「已核 n/N」按当前句序号推导。

## 5. 批 1a 派发方案（已执行）

按 `architecture-plan.md` §F.2 执行，顺序 **1a → typecheck → 1b → 过渡收尾 → test-engineer → code-reviewer → verifier 全量回归 → commit**。1a 不单独 commit。

| 写集 | 内容 | 模型 |
|---|---|---|
| WS-1A | `core/{types,normalize,judge,session,sentences,mask-rect}.ts`、`storage/*`、settings 面板、`cli/client.ts` —— 新类型、`judgeSentence`、`session.ts`、DB v2（过渡双写）、settings 字段 | executor · glm-5.3-flash |
| WS-1B | 设计系统 + 壳 + 共享组件：`styles/tokens.css`、`app.css`、`components/*`、`index.html`、`app-bar.ts`、`router.ts`、`icons.svg`（含 `.app{grid-template-columns:minmax(0,1fr)}` 根因修复） | executor · glm-5.3-flash |
| WS-1C | CLI 契约 v2：`cli/dictbee_cli/{contract,server}.py`、`cli/tests/*`、句单夹具 | executor · glm-5.3-flash |

派发模板按全局 AGENTS.md；角色契约全文嵌入（`~/.codex/roles/<角色>.md`）；每条消息带相关 L/E 教训与 D 决定；回归命令见项目 AGENTS.md。

## 6. 环境与操作提示

- dev 服务：screen `dictbee-web`（web :5180 + serve :8765）常驻；E2E 需要它们在跑。访问用 `127.0.0.1`（L1）。
- 设计稿预览：screen `dictbee-design`，`http://127.0.0.1:5199/direction-b/index.html`（`python3 -m http.server`）；不需要时 `screen -S dictbee-design -X quit`。
- 截图：`~/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless --disable-gpu --hide-scrollbars --window-size=W,H --screenshot=...`；截图前禁用入场动画（E10）。
- 子智能体被 429 打断：`resume_agent` + `send_input` 续作，先盘点磁盘残留（E9）；同时被限流的 agent 错开 1–2 分钟续。
- 本机 npm 极慢，不装任何东西（E3）；headless 每次新 profile，IDB 种子每轮重写（E8）。
- codebase-memory MCP project 名：`Users-longtengsong-Documents-project-dictbee`。
