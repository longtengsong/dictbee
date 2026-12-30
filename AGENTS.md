# dictbee 项目约定

> 总管工作模式、角色契约（`~/.codex/roles/`）、codebase-memory-mcp 与 ledger-memory 规则都在全局 `~/.codex/AGENTS.md`；本文件只写 dictbee 专有内容。

## 回归命令

任何产品代码改动，全绿才许 commit；红了不许：

```bash
cd web && pnpm test && pnpm typecheck                      # 前端 620 用例 + 类型检查
cd cli && .venv/bin/python -m unittest discover -s tests   # CLI 266 用例
node e2e/acceptance.mjs                                    # E2E 184 用例（需 web:5180 + serve:8765 在 screen 里跑；CDP 9223 同一时刻只跑一个）
node e2e/same-origin.mjs                                   # 同源托管 E2E 8 断言组（前置 cd web && VITE_BASE=/ pnpm build；自起 serve/Chrome 随机端口，不依赖 5180/8765）
```

## 发布前（打包，macOS arm64）

```bash
cd packaging && ./build_mac.sh && ./verify_mac.sh  # ≈2 min，弹窗数次，只碰 8766/8799/8801–8805（不碰 8765/5180）；不进日常回归
```
