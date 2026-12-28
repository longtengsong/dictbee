# dictbee 项目约定

> 总管工作模式、角色契约（`~/.codex/roles/`）、codebase-memory-mcp 与 ledger-memory 规则都在全局 `~/.codex/AGENTS.md`；本文件只写 dictbee 专有内容。

## 回归命令

任何产品代码改动，全绿才许 commit；红了不许：

```bash
cd web && pnpm test && pnpm typecheck                      # 前端 545 用例 + 类型检查
cd cli && .venv/bin/python -m unittest discover -s tests   # CLI 116 用例
node e2e/acceptance.mjs                                    # E2E 182 用例（需 web:5180 + serve:8765 在 screen 里跑；CDP 9223 同一时刻只跑一个）
```
