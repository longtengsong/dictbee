#!/usr/bin/env bash
# DictBee macOS arm64 打包（M2）：PyInstaller onedir .app + hdiutil .dmg。未签名、不公证。
# 用法：cd packaging && ./build_mac.sh          # 复用 .build/venv（首次自动创建）
#       FRESH_VENV=1 ./build_mac.sh              # 重建构建 venv
# 产物：dist/macos-arm64/{DictBee.app, DictBee-<ver>-macOS-arm64.dmg, SHA256SUMS}
set -euo pipefail
cd "$(dirname "$0")/.."; REPO="$PWD"
log() { echo "[build_mac] $*" >&2; }; die() { log "FAIL: $*"; exit 1; }
PY="${PYTHON:-$REPO/cli/.venv/bin/python}"; [ -x "$PY" ] || PY=python3
command -v pnpm >/dev/null || die "缺少 pnpm"
for t in hdiutil iconutil qlmanage sips shasum codesign rsync; do command -v "$t" >/dev/null || die "缺少 $t"; done
OUT="$REPO/dist/macos-arm64"; mkdir -p "$OUT" "$REPO/.build/icon" "$REPO/.build/dmg"

log "1/7 web build"; ( cd web && VITE_BASE=/ pnpm build ); [ -f web/dist/index.html ] || die "web/dist 缺失"

log "2/7 build venv"
if [ "${FRESH_VENV:-0}" = "1" ]; then
  "$PY" -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13), sys.version'
  "$PY" -m venv --clear .build/venv
elif [ ! -x .build/venv/bin/python ]; then
  "$PY" -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13), sys.version'
  "$PY" -m venv .build/venv
fi
.build/venv/bin/python -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13), sys.version'
.build/venv/bin/pip install --disable-pip-version-check -q -r packaging/requirements-build.txt -e "./cli[desktop]"
.build/venv/bin/pip freeze --all > "$OUT/requirements-frozen.txt"
VERSION="$(.build/venv/bin/python -c 'from dictbee_cli import __version__; print(__version__)')"; log "version=$VERSION"

log "3/7 icon（qlmanage → sips ×10 → iconutil；仅 qlmanage 失败回退默认图标，sips/iconutil 失败中止）"
find .build/icon \( -name 'DictBee.icns' -o -name 'dictbee-icon.svg.png' \) -delete
if qlmanage -t -s 1024 -o .build/icon packaging/icon/dictbee-icon.svg >/dev/null 2>&1 && [ -f .build/icon/dictbee-icon.svg.png ]; then
  ICONSET=.build/icon/DictBee.iconset; mkdir -p "$ICONSET"
  for s in 16 32 128 256 512; do d=$((s*2))
    sips -z $s $s .build/icon/dictbee-icon.svg.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z $d $d .build/icon/dictbee-icon.svg.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o .build/icon/DictBee.icns
else log "WARN: 图标链失败，使用 PyInstaller 默认图标"; fi

log "4/7 pyinstaller"
.build/venv/bin/pyinstaller --noconfirm --clean --distpath .build/out --workpath .build/work packaging/dictbee-desktop.spec
[ -d .build/out/DictBee.app ] || die "未产出 DictBee.app"
codesign --verify --deep --strict .build/out/DictBee.app || die "ad-hoc 签名校验失败"
rsync -a --delete .build/out/DictBee.app/ "$OUT/DictBee.app/"      # 精确镜像（ditto 会合并旧文件，破坏签名封印）

log "5/7 dmg"
find .build/dmg -mindepth 1 -delete 2>/dev/null || true
mkdir -p .build/dmg
rsync -a --delete "$OUT/DictBee.app/" .build/dmg/DictBee.app/
ln -sfn /Applications .build/dmg/Applications
DMG="$OUT/DictBee-$VERSION-macOS-arm64.dmg"
hdiutil create -volname DictBee -srcfolder .build/dmg -ov -format UDZO -fs HFS+ -imagekey zlib-level=9 "$DMG"   # macOS 27 deprecated 警告到 stderr，退出码仍 0
hdiutil verify "$DMG"
find "$OUT" -name 'DictBee-*-macOS-arm64.dmg' ! -name "$(basename "$DMG")" -delete

log "6/7 SHA256SUMS"; ( cd "$OUT" && shasum -a 256 "DictBee-$VERSION-macOS-arm64.dmg" > SHA256SUMS && shasum -a 256 -c SHA256SUMS )
log "7/7 done"; du -sh "$OUT/DictBee.app" "$DMG"
.build/venv/bin/python -c 'import sys; print("python", sys.version.split()[0])'
echo "next: packaging/verify_mac.sh"
