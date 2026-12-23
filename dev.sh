#!/usr/bin/env bash
# DictBee 一键开发（由根目录 `pnpm dev` 调用）：同时起 web dev(:5180) 与 cli serve(:8765)。
# 编排交给 concurrently（根 devDependencies）：Ctrl-C 一次即同时收割两个子进程，
# cli/serve.sh 内部 exec dictbee-serve，信号直达 python，不留孤儿。dev.sh 自身 exec 掉，不占一层壳。
# web / 根依赖缺失时在这里给出人话提示后退出（serve.sh 自己处理 .venv 缺失提示）。
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x web/node_modules/.bin/vite ]; then
  echo "[dev] web 依赖未安装。先执行：cd web && pnpm install" >&2
  exit 127
fi

if [ ! -x node_modules/.bin/concurrently ]; then
  echo "[dev] 根依赖 concurrently 未安装。先在仓库根目录执行：pnpm install" >&2
  exit 127
fi

# 端口预检升级为自动清理（L1）：5180/8765 被「本项目残留」进程（上次 dev 没退干净的
# vite/serve）占住时自动 kill 后继续启动；非本项目占用仍人话拦截退出（显示 pid + 手动
# kill 命令）。判定与清理逻辑集中在 scripts/preflight.sh，web/ 直跑路径共用同一份。
./scripts/preflight.sh 5180 8765

# 预检刚做过，下面嵌套的 web dev（pnpm --dir web dev）不必再查一遍
export DICTBEE_SKIP_PREFLIGHT=1

exec node_modules/.bin/concurrently \
  --kill-others \
  --names "web,serve" \
  --prefix-colors "cyan.bold,green.bold" \
  "pnpm --dir web dev" \
  "./cli/serve.sh"
