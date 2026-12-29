#!/usr/bin/env bash
# DictBee 一键起本机解析服务，等价于 cd cli && .venv/bin/dictbee-serve "$@"。
# 用法：./serve.sh [--model small] [--port 8765] [--model-dir 目录] [--web-dir 目录]
# .venv 不存在时提示先安装（见 README「安装」一节），退出码 127。
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/dictbee-serve ]; then
  echo "[serve.sh] 未找到 $PWD/.venv/bin/dictbee-serve，依赖尚未安装。" >&2
  echo "[serve.sh] 先安装：cd cli && uv sync" >&2
  echo "[serve.sh] 无 uv 时：cd cli && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -e ." >&2
  exit 127
fi

# shellcheck disable=SC1091
source .venv/bin/activate
exec dictbee-serve "$@"
