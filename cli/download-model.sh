#!/usr/bin/env bash
# DictBee 模型下载器：把 faster-whisper 模型拉到 cli/models/faster-whisper-<档>。
# cli 的 serve/prep 解析模型时优先用该目录（dictbee_prep.resolve_model_source），
# 装好一次后 ./serve.sh 默认离线可用，不再碰 HuggingFace。
#
# 用法：
#   ./download-model.sh            # 默认拉 small（≈483MB）
#   ./download-model.sh tiny       # 拉 tiny（≈75MB）
#   ./download-model.sh both       # tiny + small 都拉
# 端点：默认官方 https://huggingface.co，环境变量 HF_ENDPOINT 可覆写（国内镜像 https://hf-mirror.com）。
# 断点续传：可随时重跑——远端/本地大小一致的文件直接跳过；半截文件用 curl -C - 接着拉；
# 若远端不给 content-length（罕见），完整文件重拉会因 416 报错，删掉该文件重跑即可。
set -euo pipefail
cd "$(dirname "$0")"            # 模型固定落在 <repo>/cli/models/

ENDPOINT="${HF_ENDPOINT:-https://huggingface.co}"
REPO_PREFIX="Systran/faster-whisper"
REQUIRED=(config.json model.bin tokenizer.json vocabulary.txt)   # CT2 模型目录最小可用集
OPTIONAL=(preprocessor_config.json)                              # 上游有则拉，没有不碍事
MIN_MODEL_BIN_BYTES=$((50 * 1024 * 1024))                        # tiny≈75MB / small≈483MB，50MB 完整兜底线

usage() {
  echo "用法：$(basename "$0") [small|tiny|both]（默认 small）" >&2
  echo "端点默认 https://huggingface.co，国内可用环境变量 HF_ENDPOINT=https://hf-mirror.com 覆写" >&2
}

human_bytes() {
  awk -v b="$1" 'BEGIN{
    if (b >= 1073741824) printf "%.2fGiB", b/1073741824
    else if (b >= 1048576) printf "%.1fMiB", b/1048576
    else if (b >= 1024) printf "%.0fKiB", b/1024
    else printf "%dB", b
  }'
}

filesize() { [ -f "$1" ] && wc -c < "$1" | tr -d '[:space:]' || echo 0; }

# 对 resolve URL 发 HEAD，取最后一个 content-length（307 跳转后那条才是真身大小）。
# HEAD 失败（网络抖动/文件不存在）不算数：返回 0，后续照常尝试下载/按可选文件跳过
remote_size() {
  { curl -fsIL --retry 3 --retry-delay 2 -m 60 "$1" 2>/dev/null || true; } \
    | tr -d '\r' | awk 'tolower($1)=="content-length:"{s=$2} END{print s+0}'
}

fetch_file() {  # fetch_file <tier> <file> [optional:yes|no]
  local tier="$1" file="$2" opt="${3:-no}"
  local url="$ENDPOINT/$REPO_PREFIX-$tier/resolve/main/$file"
  local dest="models/faster-whisper-$tier/$file"
  local rsize lsize
  rsize=$(remote_size "$url")
  lsize=$(filesize "$dest")
  if [ "$rsize" -gt 0 ] && [ "$lsize" -eq "$rsize" ]; then
    echo "  = $dest 已完整（$(human_bytes "$lsize")），跳过"
    return 0
  fi
  if [ "$lsize" -gt 0 ]; then
    echo "  ~ 续传 ${dest}（本地 $(human_bytes "$lsize") / 远端 $(human_bytes "$rsize")）…"
  else
    echo "  ↓ 拉取 $dest …"
  fi
  # -C - 对半截文件续传、全新文件从 0 开始；-sS 静默进度（483MB 的进度条太吵），出错仍显示
  if curl -fsSL --retry 8 --retry-delay 3 -C - -m 7200 -o "$dest" "$url"; then
    echo "  + $dest 完成（$(human_bytes "$(filesize "$dest")")）"
    return 0
  fi
  if [ "$opt" = "yes" ]; then
    echo "  - 可选文件拉不到，跳过：$file"
    rm -f "$dest"
    return 0
  fi
  echo "  ✗ 下载失败：$url" >&2
  echo "    该端点不可达时，国内可换镜像：export HF_ENDPOINT=https://hf-mirror.com 后重跑；或检查网络/代理。" >&2
  return 1
}

verify_tier() {  # 校验必需文件齐全且 model.bin 不是半截
  local tier="$1"
  local dir="models/faster-whisper-$tier"
  local f size
  for f in "${REQUIRED[@]}"; do
    if [ ! -s "$dir/$f" ]; then
      echo "✗ $dir/$f 缺失或为空，目录不可用（重跑本脚本续传）" >&2
      return 1
    fi
  done
  size=$(filesize "$dir/model.bin")
  if [ "$size" -lt "$MIN_MODEL_BIN_BYTES" ]; then
    echo "✗ $dir/model.bin 只有 $(human_bytes "$size")，像半截文件；重跑本脚本续传" >&2
    return 1
  fi
  echo "== ✓ cli/$dir 就绪：model.bin $(human_bytes "$size")，共 $(ls "$dir" | wc -l | tr -d ' ') 个文件 =="
}

fetch_tier() {
  local tier="$1"
  local f
  echo "== Systran/faster-whisper-${tier} → cli/models/faster-whisper-${tier}（端点 ${ENDPOINT}）=="
  mkdir -p "models/faster-whisper-$tier"
  for f in "${REQUIRED[@]}"; do fetch_file "$tier" "$f"; done
  for f in "${OPTIONAL[@]}"; do fetch_file "$tier" "$f" yes; done
  verify_tier "$tier"
}

TIER="${1:-small}"
case "$TIER" in
  -h|--help) usage; exit 0 ;;
  small|tiny) fetch_tier "$TIER" ;;
  both) fetch_tier tiny && fetch_tier small ;;
  *) usage; exit 2 ;;
esac
echo "完成。serve/prep 会自动优先使用 cli/models 下的模型（无需 --model-dir，默认离线可用）。"
