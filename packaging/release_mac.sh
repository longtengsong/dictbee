#!/usr/bin/env bash
# DictBee GitHub Releases 发布（M3）：build → verify → 产物核对 → tag → draft release → 上传 → 核验 → 发布。
# 用法：cd packaging && ./release_mac.sh [tag] [--dry-run] [--clobber]
#   tag 默认 v$VERSION（取自 cli/dictbee_cli/__init__.py），必须等于 v$VERSION
#   --dry-run  预检+build+verify+产物核对全部真跑；不建/不推 tag、不调 gh release create；打印将执行的命令并 cat 发布说明；退出 0
#   --clobber  目标 tag 已有 draft release（上次中断留下）时：不新建 release，重建并覆盖同名资产；不覆盖已公开 release
set -euo pipefail
cd "$(dirname "$0")/.."; REPO="$PWD"
DIST="$REPO/dist/macos-arm64"; NOTES_DIR="$REPO/packaging/release-notes"; PY=/usr/bin/python3
log() { echo "[release_mac] $*" >&2; }
fail() { EXIT_CODE="$1"; shift; log "FAIL: $*"; exit "$EXIT_CODE"; }
usage_error() { log "FAIL: $*"; usage >&2; exit 9; }
WORK=; MOUNT=; MOUNTED=0
cleanup() {
  [ "$MOUNTED" = 1 ] && [ -n "$MOUNT" ] && hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  [ -n "$WORK" ] && [ -d "$WORK" ] && find "$WORK" -depth -delete 2>/dev/null || true
  return 0
}
trap cleanup EXIT
export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 GIT_TERMINAL_PROMPT=0

usage() {
  cat <<'EOF'
用法：cd packaging && ./release_mac.sh [tag] [--dry-run] [--clobber]

参数：
  tag          发布 tag；默认 vVERSION，且必须与 cli/dictbee_cli/__init__.py 的 __version__ 一致
  --dry-run    预检、build、verify 和产物核对全部真跑；不建/不推 tag，不创建 release；
               只打印将执行的命令和发布说明
  --clobber    目标 tag 已有 draft release（上次中断留下）时，不新建 release，覆盖上传同名资产；
               不覆盖已公开 release
  -h, --help   显示本帮助

流程：预检 → build → verify → 产物核对 → tag → draft release → 上传 → 按 asset id 核验 → 发布。

退出码：
  0 成功/dry-run 完成 · 1 预检失败 · 2 构建失败 · 3 verify 失败 · 4 产物核对失败 ·
  5 tag 失败 · 6 release 创建/上传失败 · 7 上传后核验失败（draft 保留） ·
  8 发布失败 · 9 用法错误
EOF
}

DRY=0; CLOBBER=0; TAG_INPUT=
for arg in "$@"; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
    --dry-run) DRY=1 ;;
    --clobber) CLOBBER=1 ;;
    *)
      if [ "${arg#-}" != "$arg" ]; then
        usage_error "未知选项：$arg"
      fi
      if [ -n "$TAG_INPUT" ]; then
        usage_error "多余参数：$arg"
      fi
      TAG_INPUT="$arg"
      ;;
  esac
done
TAG="${TAG_INPUT:-}"

# P1 版本源一致
VERSION="$("$PY" - "$REPO/cli/dictbee_cli/__init__.py" <<'PY' 2>/dev/null || echo unknown
import ast, sys
module = ast.parse(open(sys.argv[1], encoding="utf-8").read())
for node in module.body:
    if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "__version__"
            for target in node.targets):
        print(ast.literal_eval(node.value))
        break
PY
)"
PYPROJECT_V="$(sed -n 's/^version = "\(.*\)"/\1/p' cli/pyproject.toml | head -1)"
if [ "$PYPROJECT_V" != "${VERSION}" ]; then
  fail 1 "pyproject 版本 ${PYPROJECT_V} ≠ __version__ ${VERSION}"
fi

# P2 tag 合法
TAG="${TAG:-v$VERSION}"
if [ "$TAG" != "v${VERSION}" ]; then
  fail 1 "tag 必须等于 v${VERSION}（当前源码 ${VERSION}）"
fi

# P3 工具
for t in git gh hdiutil shasum cmp lsof; do
  command -v "$t" >/dev/null || fail 1 "缺少 $t"
done

# P4 gh 登录与仓库
if ! gh auth status 2>&1 | grep -qw repo; then
  fail 1 "gh 未登录或缺 repo scope"
fi
SLUG="$(gh repo view --json nameWithOwner --jq .nameWithOwner)" || fail 1 "gh repo view 失败"

# P5 工作树干净且在 master
HEAD="$(git rev-parse HEAD)"
DIRTY="$(git status --porcelain)"
if [ -n "$DIRTY" ]; then
  fail 1 "工作树不干净：$(printf '\n%s\n' "$DIRTY" | head -6)"
fi
BRANCH="$(git symbolic-ref --short HEAD)" || BRANCH=
if [ "$BRANCH" != "master" ]; then
  fail 1 "当前分支 ≠ master"
fi

# P6 与远端一致
if ! git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=120 fetch origin master; then
  fail 1 "fetch 失败"
fi
ORIGIN_HEAD="$(git rev-parse origin/master)"
if [ "$HEAD" != "$ORIGIN_HEAD" ]; then
  fail 1 "HEAD $HEAD ≠ origin/master $ORIGIN_HEAD：先 push"
fi

# P7 发布说明
NOTES="$NOTES_DIR/$TAG.md"
if [ ! -s "$NOTES" ]; then
  fail 1 "缺少或为空：$NOTES"
fi
if ! git ls-files --error-unmatch "$NOTES" >/dev/null; then
  fail 1 "发布说明未纳入版本库"
fi
if ! grep -qF "$TAG" "$NOTES"; then
  fail 1 "发布说明未提及 $TAG / 产物文件名"
fi
if ! grep -qF "DictBee-$VERSION-macOS-arm64.dmg" "$NOTES"; then
  fail 1 "发布说明未提及 $TAG / 产物文件名"
fi

# P8 tag 状态
LOCAL="$(git rev-parse -q --verify "refs/tags/$TAG^{commit}" || true)"
REMOTE_ANY=
if ! REMOTE="$(git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=120 ls-remote --tags origin "refs/tags/$TAG^{}" | awk '{print $1}')"; then
  fail 1 "ls-remote 失败"
fi
if [ -n "$LOCAL" ] && [ "$LOCAL" != "$HEAD" ]; then
  fail 5 "本地 tag $TAG 已指向 $LOCAL ≠ HEAD；重打需人工：git tag -d $TAG"
fi
if [ -n "$REMOTE" ] && [ "$REMOTE" != "$HEAD" ]; then
  fail 5 "远端 tag $TAG 已指向 $REMOTE ≠ HEAD；重打需人工：git push origin :refs/tags/$TAG"
fi
if [ -z "$REMOTE" ]; then
  if ! REMOTE_ANY="$(git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=120 ls-remote --tags origin "refs/tags/$TAG")"; then
    fail 1 "ls-remote 失败"
  fi
  if [ -n "$REMOTE_ANY" ]; then
    fail 5 "远端 $TAG 是轻量 tag（非 annotated）；需人工：git push origin :refs/tags/$TAG 后重跑"
  fi
fi
if [ -n "$LOCAL" ]; then
  TAG_TYPE="$(git cat-file -t "refs/tags/$TAG")" || TAG_TYPE=
  if [ "$TAG_TYPE" != "tag" ]; then
    fail 5 "tag 不是 annotated"
  fi
fi

# P9 进程
APP_PIDS="$(pgrep -x DictBee || true)"
if [ -n "$APP_PIDS" ]; then
  APP_PIDS="${APP_PIDS//$'\n'/ }"
  APP_INFO="$(ps -o pid=,command= -p "$APP_PIDS")"
  fail 1 "DictBee 正在运行（$APP_INFO）：请先 ⌘Q 退出，脚本不会代杀"
fi
BUILD_PIDS="$(pgrep -fl 'pyinstaller\|build_mac\.sh\|verify_mac\.sh' | grep -v "^$$ " || true)"
if [ -n "$BUILD_PIDS" ]; then
  fail 1 "检测到并行构建/校验进程（含命令行含该文件名的其他进程，如编辑器/tail）：$BUILD_PIDS"
fi

# P10 卷
if [ -e "/Volumes/DictBee" ]; then
  fail 1 "/Volumes/DictBee 已挂载"
fi
IMG="$(hdiutil info | awk -F': *' '/^image-path/{print $2}' | grep -i dictbee || true)"
if [ -n "$IMG" ]; then
  fail 1 "DictBee 镜像已挂载：$IMG —— 请先在 Finder 推出"
fi

# P11 端口（只检查打包/校验端口；不检查、不触碰常规开发服务端口）
for p in 8766 8799 8801 8802 8803 8804 8805; do
  OWN="$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t | tr '\n' ' ' || true)"
  OWN="${OWN% }"
  if [ -n "$OWN" ]; then
    OWN_COMMAND="$(ps -o command= -p "$OWN" | head -1)"
    fail 1 "端口 $p 被占用（PID $OWN）：$OWN_COMMAND"
  fi
done

# P12 已有 release
EXISTING_ID="$(gh api --paginate "repos/$SLUG/releases" --jq '.[] | select(.tag_name=="'$TAG'") | .id')" || fail 1 "读取 GitHub releases 失败"
EXISTING_DRAFT="$(gh api --paginate "repos/$SLUG/releases" --jq '.[] | select(.tag_name=="'$TAG'") | .draft')" || fail 1 "读取 GitHub releases 失败"
if [ -n "$EXISTING_ID" ]; then
  if [ "$CLOBBER" != 1 ]; then
    fail 1 "tag $TAG 已有 release（id $EXISTING_ID）：上传中断后重跑加 --clobber"
  fi
  if [ "$EXISTING_DRAFT" != "true" ]; then
    fail 1 "tag $TAG 已有公开 release（id $EXISTING_ID）：脚本不覆盖已公开资产。要替换请改版本号，或人工 gh release delete $TAG 后重跑"
  fi
fi

log "HEAD=$(git rev-parse HEAD) version=$VERSION tag=$TAG dry_run=$DRY clobber=$CLOBBER"

# S1 build
if ! ( cd packaging && ./build_mac.sh ); then
  fail 2 "build_mac.sh 失败"
fi

# S2 verify
if ! ( cd packaging && ./verify_mac.sh ); then
  fail 3 "verify_mac.sh 失败（工件保留在 .build/verify/run-*）"
fi

# S3 产物核对
DMG="$DIST/DictBee-$VERSION-macOS-arm64.dmg"
if [ ! -f "$DMG" ]; then
  fail 4 "缺 $DMG"
fi
DMG_COUNT="$(find "$DIST" -maxdepth 1 -name 'DictBee-*-macOS-arm64.dmg' 2>/dev/null | wc -l | tr -d ' ' || true)"
if [ "$DMG_COUNT" != 1 ]; then
  fail 4 "DMG 不唯一"
fi
if ! ( cd "$DIST" && shasum -a 256 -c SHA256SUMS ); then
  fail 4 "SHA256SUMS 校验失败"
fi
if [ ! -s "$DIST/requirements-frozen.txt" ]; then
  fail 4 "缺 requirements-frozen.txt（build_mac.sh 应产出）"
fi
if ! cmp -s packaging/THIRD_PARTY_NOTICES.md "$DIST/DictBee.app/Contents/Resources/THIRD_PARTY_NOTICES.md"; then
  fail 4 ".app 内声明与仓库不一致"
fi
WORK="$(mktemp -d "${TMPDIR:-/tmp}/dictbee-release.XXXXXX")"
MOUNT="$WORK/mnt"
mkdir -p "$MOUNT"
if ATTACH_ERR="$(hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT" 2>&1 >/dev/null)"; then
  MOUNTED=1
else
  fail 4 "DMG 挂载失败：$ATTACH_ERR"
fi
if [ -d "$MOUNT/DictBee.app" ] && [ -L "$MOUNT/Applications" ]; then
  :
else
  fail 4 "DMG 根布局错误"
fi
if ! cmp -s packaging/THIRD_PARTY_NOTICES.md "$MOUNT/THIRD_PARTY_NOTICES.md"; then
  fail 4 "DMG 根声明与仓库不一致（未带上最新声明？）"
fi
DETACH_ERR=
if DETACH_ERR="$(hdiutil detach "$MOUNT" 2>&1)"; then
  MOUNTED=0
else
  log "WARN: detach 失败，trap 重试：$DETACH_ERR"
fi
ASSETS=("$DMG" "$DIST/SHA256SUMS" "$REPO/packaging/THIRD_PARTY_NOTICES.md" "$DIST/requirements-frozen.txt")
for asset in "${ASSETS[@]}"; do
  if [ ! -s "$asset" ]; then
    fail 4 "资产为空：$asset"
  fi
done

# S4 dry-run
if [ "$DRY" = 1 ]; then
  log "DRY-RUN：以下命令不会执行"
  if [ -z "$LOCAL" ]; then
    printf '  git tag -a %q -m %q\n' "$TAG" "DictBee $TAG"
  fi
  if [ -z "$REMOTE" ]; then
    printf '  git -c http.postBuffer=157286400 -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=120 push origin %q\n' "refs/tags/$TAG"
  fi
  if [ -z "$EXISTING_ID" ]; then
    printf '  gh release create %q --verify-tag --draft --title %q --notes-file %q --' "$TAG" "DictBee $TAG" "$NOTES"
    printf ' %q' "${ASSETS[@]}"
    echo
  else
    printf '  gh release upload %q --clobber --' "$TAG"
    printf ' %q' "${ASSETS[@]}"
    echo
  fi
  printf '  gh release edit %q --draft=false --latest\n' "$TAG"
  echo "----- $NOTES -----"
  cat "$NOTES"
  exit 0
fi

# S5 tag
if [ -z "$LOCAL" ]; then
  if ! git tag -a "$TAG" -m "DictBee $TAG"; then
    fail 5 "git tag 失败"
  fi
fi
if [ -z "$REMOTE" ]; then
  if ! git -c http.postBuffer=157286400 -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=120 push origin "refs/tags/$TAG"; then
    fail 5 "push tag 失败（可重跑；本地 tag 已在）"
  fi
fi

# S6 release
if [ -z "$EXISTING_ID" ]; then
  if ! gh release create "$TAG" --verify-tag --draft --title "DictBee $TAG" --notes-file "$NOTES" -- "${ASSETS[@]}"; then
    fail 6 "创建/上传失败：release 以 draft 保留；排查后加 --clobber 重跑（不重建 release，整体覆盖资产）"
  fi
else
  if ! gh release upload "$TAG" --clobber -- "${ASSETS[@]}"; then
    fail 6 "上传失败：draft/旧资产保留；再次 --clobber 重跑"
  fi
fi

# S7 上传后核验（针对 draft，发布前做）
REL_ID="$(gh api --paginate "repos/$SLUG/releases" --jq '.[] | select(.tag_name=="'$TAG'") | .id')" || fail 7 "读 release 失败"
REMOTE_ASSETS="$(gh api "repos/$SLUG/releases/$REL_ID" --jq '[.assets[] | "\(.name) \(.size) \(.id)"] | .[]')" || fail 7 "读 release 资产失败"
EXPECTED_NAMES=()
EXPECTED_SIZES=()
for asset in "${ASSETS[@]}"; do
  EXPECTED_NAMES+=("$(basename "$asset")")
  EXPECTED_SIZES+=("$(stat -f %z "$asset")")
done
REMOTE_NAMES=(); REMOTE_SIZES=(); REMOTE_IDS=()
while IFS=' ' read -r asset_name asset_size asset_id; do
  [ -n "$asset_name" ] || continue
  REMOTE_NAMES+=("$asset_name")
  REMOTE_SIZES+=("$asset_size")
  REMOTE_IDS+=("$asset_id")
done <<EOF
$REMOTE_ASSETS
EOF
for i in "${!EXPECTED_NAMES[@]}"; do
  expected_name="${EXPECTED_NAMES[$i]}"
  expected_size="${EXPECTED_SIZES[$i]}"
  FOUND=
  for j in "${!REMOTE_NAMES[@]}"; do
    if [ "$expected_name" = "${REMOTE_NAMES[$j]}" ]; then
      FOUND=1
      if [ "$expected_size" != "${REMOTE_SIZES[$j]}" ]; then
        fail 7 "资产名/大小与本地不一致：$expected_name"
      fi
      break
    fi
  done
  if [ -z "$FOUND" ]; then
    fail 7 "资产名/大小与本地不一致：$expected_name"
  fi
done
for j in "${!REMOTE_NAMES[@]}"; do
  remote_name="${REMOTE_NAMES[$j]}"
  FOUND=
  for expected_name in "${EXPECTED_NAMES[@]}"; do
    if [ "$remote_name" = "$expected_name" ]; then
      FOUND=1
      break
    fi
  done
  if [ -z "$FOUND" ]; then
    fail 7 "资产名/大小与本地不一致：$remote_name"
  fi
done
DMG_ASSET_ID=
for j in "${!REMOTE_NAMES[@]}"; do
  if [ "${REMOTE_NAMES[$j]}" = "$(basename "$DMG")" ]; then
    DMG_ASSET_ID="${REMOTE_IDS[$j]}"
    break
  fi
done
if [ -z "$DMG_ASSET_ID" ]; then
  fail 7 "资产名/大小与本地不一致：$(basename "$DMG")"
fi
if ! gh api -H "Accept: application/octet-stream" "repos/$SLUG/releases/assets/$DMG_ASSET_ID" > "$WORK/redownload.dmg"; then
  fail 7 "回下载失败"
fi
REDOWNLOAD_SHA="$(shasum -a 256 "$WORK/redownload.dmg" | awk '{print $1}')"
if [ "$REDOWNLOAD_SHA" != "$(awk '{print $1}' "$DIST/SHA256SUMS")" ]; then
  fail 7 "回下载 DMG 的 SHA-256 ≠ SHA256SUMS：draft 保留，--clobber 重跑"
fi

# S8 发布
if ! gh release edit "$TAG" --draft=false --latest; then
  fail 8 "发布失败：资产已核验，手动执行 gh release edit $TAG --draft=false --latest"
fi

# S9 done
if ! RELEASE_URL="$(gh release view "$TAG" --json url --jq .url)"; then
  log "WARN: 已发布，但读取 release URL 失败；手动查看：gh release view $TAG"
  exit 0
fi
log "done: $RELEASE_URL  sha=$(awk '{print $1}' "$DIST/SHA256SUMS")"
