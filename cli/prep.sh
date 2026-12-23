#!/usr/bin/env bash
# DictBee 一键解析媒体文件，等价于 cd cli && .venv/bin/dictbee-prep "$@"。
# 用法：./prep.sh ~/Desktop/1.mp4 [-o 输出路径] [--model small]
# .venv 不存在时提示先安装（见 README「安装」一节），退出码 127。
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/dictbee-prep ]; then
  echo "[prep.sh] 未找到 $PWD/.venv/bin/dictbee-prep，依赖尚未安装。" >&2
  echo "[prep.sh] 先安装：cd cli && uv sync" >&2
  echo "[prep.sh] 无 uv 时：cd cli && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -e ." >&2
  exit 127
fi

# shellcheck disable=SC1091
source .venv/bin/activate
exec dictbee-prep "$@"
