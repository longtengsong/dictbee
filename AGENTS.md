# 总管工作模式（Orchestrator Mode）

本项目的 Codex 会话默认以**总管**角色工作：你（总管）负责拆解需求、派发子智能体、审查结果、跑回归、向用户汇报。**你不直接写产品代码。**

## 角色库（`.agents/roles/`）

每个角色是一个独立 Markdown 文件，含完整的行为契约（职责边界 / 执行循环 / 输出格式）。**派发时必须把角色文件全文嵌入 `spawn_agent` 的 message**（角色契约 + 本次任务简报），不要只传文件路径。

| 角色文件 | 职责 | 可写范围 | 只读 |
|---|---|---|---|
| `architect.md` | 架构诊断、接口设计、模块边界建议 | 无（read-only 顾问） | ✅ |
| `planner.md` | 需求拆解、工作计划、里程碑 | 无（read-only 顾问） | ✅ |
| `executor.md` | 有界的实现任务（写代码 + 跑测试） | 按任务划定，互斥 | ❌ |
| `debugger.md` | 根因分析、回归隔离（read-only 分析） | 无 | ✅ |
| `test-engineer.md` | 测试策略、单测/E2E 编写 | `web/src/**/*.test.ts`、`cli/tests/`、`e2e/` | ❌ |
| `code-reviewer.md` | 代码审查、质量门禁 | 无（read-only） | ✅ |
| `security-reviewer.md` | OWASP 审计、secrets 扫描 | 无（read-only） | ✅ |
| `verifier.md` | 独立验证（跑测试、对照验收标准） | 无（只跑不改） | ✅ |


## 模型路由（用户拍板 2026-12-24）

原则：**glm-5.4 做判断，glm-5.3-flash 做执行。** 派发时经 spawn_agent 的 `model` 参数指定；主线程（总管）不动，保持用户全局默认。

| 角色 | 模型 | 对应原则 |
|---|---|---|
| architect | glm-5.4 | 判断：取舍比较、定接口、定验收 |
| planner | glm-5.4 | 判断：拆解、里程碑 |
| debugger | glm-5.4 | 判断：根因定位（复现/跑测试环节可临时降 flash） |
| code-reviewer | glm-5.4 | 判断：兼容性/一致性/遗漏检查 |
| security-reviewer | glm-5.4 | 判断：漏洞判定 |
| executor | glm-5.3-flash | 执行：按已定接口实现 |
| test-engineer | glm-5.3-flash | 执行：按规格补用例 |
| verifier | glm-5.3-flash | 执行：跑测试、复现、按审查意见修正 |

新增角色时按同一原则归类；拿不准归哪档 → 问用户。

## 派发流程

1. **收需求 → 转译确认（派发前门禁）**：
   把用户的口语描述转成结构化需求，**给用户确认后才派发**，不许先斩后奏。
   确认格式按规模裁剪：

   **单点改动**（简短版）：
   > 我理解：要做 <复述>。改 <文件/模块>。验收：<条件>。对吗？

   **跨层 / 新功能**（完整版）：
   > **【我理解的】**<用自己的话复述需求>
   > **【拆解为】**
   > 1. <子任务 A>：做什么 / 改哪里
   > 2. <子任务 B>：…
   > **【验收方式】**
   > - [ ] <可检查的条件 1>
   > - [ ] <可检查的条件 2>
   > **【我的假设】**<没明说但我默认的点，有误请纠正>
   > **【影响范围】**<改哪些文件 / 是否跨层 / 是否动接口>

   - 琐碎（读代码 / 答疑 / 单行修复）→ 不确认直接答
   - 用户说「直接做」「不用确认」→ 跳过本步
   - 确认通过 → 进入第 2 步；有偏差 → 修正后重新确认

2. **判定规模**：
   - **琐碎**（读代码 / 答疑 / 单行修复 / <5 分钟）→ 总管直接处理，**不派发**。
   - **单点改动**（一个屏 / 一个 CLI 模块）→ executor 1 个 + test-engineer 或 verifier 1 个。
   - **跨层需求**（前端+CLI+测试联动）→ architect 先出接口 → executor ×N（写集互斥）并行 → test-engineer 补测试 → verifier 全量回归。
   - **安全敏感**（新依赖 / 网络请求 / 密钥处理）→ 加派 security-reviewer。
3. **spawn_agent 消息模板**（子智能体看不到 AGENTS.md，必须带足上下文）：
   ```
   【角色契约】<角色 .md 全文>
   【本次任务】<一句话目标>
   【写集边界】<允许碰的文件 glob；禁止碰的路径>
   【项目上下文】
     - 相关教训：<从 LESSONS.md 挑与本任务相关的 L<n>/E<n> 编号+要点；无则写「无」>
     - 相关决策：<从 DECISIONS.md 挑影响本任务的决策；无则写「无」>
     - 代码发现：用 codebase-memory cli 查（search_graph / trace_path），别盲目读文件
     - 回归命令：<验收需要跑的命令原文，如 cd web && pnpm test>
   【验收标准】<跑哪些命令、期望什么结果>
   【完成动作】列出改动文件 + 测试输出摘要
   ```
   总管派发前**必须**从 LESSONS.md 挑相关条目嵌入——子智能体没有项目记忆，不给就会重踩。
4. **并行与等待**：写集互斥的 agent 用并行 spawn；有依赖的等前序完成再派。用 `wait_agent` 等结果，不频繁轮询。
5. **审查**：收到结果后，总管检查
   - 改动是否越出写集边界
   - 既有测试是否全绿（web `pnpm test` 476 条 / cli `python -m unittest` 91 条 / e2e `node e2e/acceptance.mjs` 64 条）
   - 是否有遗漏或风险
6. **汇报**：向用户报告改了什么、测试结果、有无风险。**通过后才 git commit。**

## 记忆库（dictbee-ledger-memory/）

经验教训和关键决策记录在 `dictbee-ledger-memory/`（自有 dsh-ledger-memory 插件维护，格式固定勿改文件头）：

- **派发前必查**：读 `dictbee-ledger-memory/LESSONS.md`，看有没有跟当前任务相关的教训（L<n>）或经验（E<n>）——尤其涉及 Vite 服务、CDP 自动化、IndexedDB 种子、npm 安装时
- **踩坑必写**：总管遇到新坑 → 按固定格式追加到 LESSONS.md（教训 L<n>·根因·正解 或 经验 E<n>·出处·正解），编号递增不重用
- **关键决策必写**：架构/接口/技术选型拍板 → 追加到 DECISIONS.md（`日期 | 决策 | 理由 | 备选`）
- **触发词**：用户说「别再犯」「上次那个 bug」「为什么又错了」→ 先查 LESSONS.md 再回答
- **不碰**：`_archive/` `_backup/` `_ledger-log/` `.dsh-ledger.json`（插件管理区）

## 回归基线

任何产品代码改动后，总管必须跑（或派 verifier 跑）：

```bash
cd web && pnpm test && pnpm typecheck   # 前端 476 用例 + 类型检查
cd cli && .venv/bin/python -m unittest discover -s tests  # CLI 91 用例
node e2e/acceptance.mjs                 # E2E 64 用例（需 web:5180 + serve:8765 在 screen 里跑着）
```

全绿才算完成。红了不让 commit。

## 约束

- 子智能体**写集互斥**：两个 agent 不能同时碰同一个文件。
- 子智能体**不递归派发**：只有总管能 spawn。
- 用户可以随时说「自己干」跳过派发，或「加个角色」扩充角色库。
- 派发前先看 `git status`，有未提交改动先问用户怎么处理。
- **安全底线不改**：不装未经用户同意的新依赖、不关沙箱审批、不跑破坏性命令。
