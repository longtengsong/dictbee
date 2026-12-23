#!/usr/bin/env bash
# DictBee 端口预检（根 dev.sh 与 web/ 直跑共用）：5180/8765 被占时的两层处理。
#
# 属于本项目的残留进程（上次 dev 没退干净的 vite / dictbee-serve）→ 自动 kill 后放行启动；
# 非本项目进程 → 人话提示（pid + 手动 kill 命令）后以退出码 1 拦下，绝不自动 kill。
#
# 「属于本项目」必须同时满足三条，宁可漏杀、绝不误杀：
#   1) `lsof -p <pid>` 输出含本项目根路径（cwd 或打开的文件在项目内）；
#   2) 进程是 node / python；
#   3) 命令行含 vite 或 dictbee。
# 任一条无法确认（如取不到命令行）一律按非本项目处理（fail-closed）。
#
# 用法：preflight.sh <端口>...   例：./scripts/preflight.sh 5180 8765（dev.sh 与 web/ 直跑均查 5180+8765）
# 环境变量 DICTBEE_SKIP_PREFLIGHT=1 时直接放行（dev.sh 已预检过，嵌套的 web dev 不必重复查）。
# 兼容 macOS 自带 bash 3.2：只用 case/算术循环，不用关联数组、mapfile、${var,,}。
set -u

if [ "${DICTBEE_SKIP_PREFLIGHT:-}" = "1" ]; then
  exit 0
fi

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)" || {
  echo "[dev] 无法定位项目根目录，跳过端口预检。" >&2
  exit 0
}
KILL_GRACE_SEC=5   # SIGTERM 后等进程退出再补 SIGKILL 的宽限秒数

# 进程身份一行（"<pid> <argv...>"）。部分受限环境禁 ps，退回 pgrep -fl；
# pgrep -f 只按参数列表匹配、拿不到指定 pid 的 argv，所以全量列出后按 pid 字段过滤。
identity_of() {
  local line
  line=$(ps -p "$1" -o command= 2>/dev/null | sed "s/^/$1 /")
  if [ -z "$line" ]; then
    line=$(pgrep -fl . 2>/dev/null | grep -E "^[[:space:]]*$1[[:space:]]" | head -1)
  fi
  printf '%s' "$line"
}

is_project_process() {
  local pid="$1" identity lower
  lsof -p "$pid" 2>/dev/null | grep -F -q -- "$PROJECT_ROOT" || return 1
  identity=$(identity_of "$pid")
  [ -n "$identity" ] || return 1
  lower=$(printf '%s' "$identity" | tr '[:upper:]' '[:lower:]')
  case "$lower" in
    *node*|*python*) : ;;
    *) return 1 ;;
  esac
  case "$lower" in
    *vite*|*dictbee*) : ;;
    *) return 1 ;;
  esac
  return 0
}

status=0

for port in "$@"; do
  # lsof 无匹配时退出码 1：|| true 兜住，否则端口空闲会让脚本异常退出
  pids=$(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | sort -u || true)
  [ -n "$pids" ] || continue

  ours=""
  theirs=""
  for pid in $pids; do
    if is_project_process "$pid"; then
      ours="$ours $pid"
    else
      theirs="$theirs $pid"
    fi
  done

  if [ -n "$theirs" ]; then
    # 同端口混有非本项目进程：一个都不动，整体拦下（部分清理只会让状态更难排查）。
    for pid in $theirs; do
      echo "[dev] 端口 $port 被非本项目进程占用（pid ${pid}：$(identity_of "$pid" | sed -E "s/^[[:space:]]*$pid[[:space:]]+//")）。" >&2
      echo "[dev] 这不是上一次 dev 的残留，自动清理可能误杀你正在用的程序，因此停在这里。" >&2
      echo "[dev] 此时新 web 起不来（strictPort），--kill-others 会把刚起的 serve 一并杀掉 → 导入页永远显示「CLI 未运行」。" >&2
      echo "[dev] 处理：确认后 kill ${pid} 再重跑；若那就是你想保留的服务，直接用它即可，不必再起这一份。" >&2
    done
    status=1
    continue
  fi

  # 全部是本项目残留：先 SIGTERM 给体面退出的机会，宽限期内没走再 SIGKILL
  for pid in $ours; do
    kill "$pid" 2>/dev/null || true
  done
  waited=0
  while [ "$waited" -lt $((KILL_GRACE_SEC * 10)) ]; do
    alive=0
    for pid in $ours; do
      kill -0 "$pid" 2>/dev/null && alive=1
    done
    [ "$alive" -eq 0 ] && break
    sleep 0.1
    waited=$((waited + 1))
  done
  for pid in $ours; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
  # 等端口真正释放再放行（进程死后 socket 关闭有毫秒级延迟，strictPort 立即绑会撞）
  waited=0
  while [ "$waited" -lt 30 ]; do
    lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 || break
    sleep 0.1
    waited=$((waited + 1))
  done
  for pid in $ours; do
    echo "[dev] 已清理本项目残留进程 ${pid}（端口 ${port}）"
  done
done

exit "$status"
