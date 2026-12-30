#!/usr/bin/env bash
# DictBee macOS arm64 产物验收（M2）：真跑 selftest、端口/日志契约、SIGTERM、
# 内置 small 模型离线转写冒烟（HF_HUB_OFFLINE=1，不传 --model/--model-dir）、
# WebKit 目录与 DMG。未签名本机构建预期 spctl rejected。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."; REPO="$PWD"
DIST="$REPO/dist/macos-arm64"; APP="$DIST/DictBee.app"; EXE="$APP/Contents/MacOS/DictBee"
LOCK="$REPO/packaging/models-small.sha256"; BUNDLED="$APP/Contents/Resources/models/faster-whisper-small"
VERIFY_PORT="${VERIFY_PORT:-8799}"; DEFAULT_PORT=8766; OVERRIDE_PORT=8801
SIGTERM_PORT=8802; SMOKE_PORT=8803; LS_PORT=8804; COPY_PORT=8805
RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"; WORK="$REPO/.build/verify/run-$RUN_ID"; PY=/usr/bin/python3
PASS=0; FAIL=0; APP_PID=; SMOKE_PID=; MOUNT=; MOUNTED=0

log() { echo "[verify] $*" >&2; }
pass() { PASS=$((PASS + 1)); log "PASS: $*"; }
fail() { FAIL=$((FAIL + 1)); log "FAIL: $*"; }
chk() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }
port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
json_get() { "$PY" -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1], ""))' "$1"; }
json_file() { "$PY" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8")).get(sys.argv[2], ""))' "$1" "$2"; }
run_bounded() {
  local __rb_var=$1 __rb_limit=$2 __rb_pid __rb_rc=0 __rb_elapsed=0
  shift 2
  "$@" >/dev/null 2>&1 & __rb_pid=$!
  while kill -0 "$__rb_pid" 2>/dev/null; do
    if [ "$__rb_elapsed" -ge "$__rb_limit" ]; then
      kill -TERM "$__rb_pid" 2>/dev/null || true
      break
    fi
    sleep 1; __rb_elapsed=$((__rb_elapsed + 1))
  done
  set +e; wait "$__rb_pid"; __rb_rc=$?; set -e
  printf -v "$__rb_var" '%s' "$__rb_rc"
}
cleanup() {
  local pid
  for pid in "$SMOKE_PID" "$APP_PID"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      set +e; wait "$pid" 2>/dev/null; set -e
    fi
  done
  if [ "$MOUNTED" = 1 ] && [ -n "$MOUNT" ]; then hdiutil detach "$MOUNT" >/dev/null 2>&1 || true; fi
  return 0
}
trap cleanup EXIT
wait_log() {
  local file=$1 pattern=$2 pid=$3 limit=${4:-30} elapsed=0
  while [ "$elapsed" -lt "$limit" ]; do
    if [ -f "$file" ] && grep -q "$pattern" "$file"; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then return 1; fi
    sleep 1; elapsed=$((elapsed + 1))
  done
  return 1
}
wait_http() {
  local url=$1 pid=$2 limit=${3:-30} elapsed=0
  while [ "$elapsed" -lt "$limit" ]; do
    if curl -fsS "$url" >/dev/null 2>&1; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then return 1; fi
    sleep 1; elapsed=$((elapsed + 1))
  done
  return 1
}
selftest() {
  local phase=$1 port=$2 logdir=$3 exe="${4:-$EXE}" rc=0 name
  name="selftest $phase @$port"
  [ "$exe" = "$EXE" ] || name="$name (copy)"
  if port_busy "$port"; then fail "$name skipped: port busy (not killed)"; return 0; fi
  run_bounded rc 60 "$exe" --selftest "$phase" --port "$port" --log-dir "$logdir"
  if [ "$rc" -eq 0 ]; then pass "$name exit=0"; else fail "$name exit=$rc"; fi
  local report="$logdir/selftest.json"
  if [ -f "$report" ] && [ "$(json_file "$report" ok)" = True ] && [ "$(json_file "$report" persisted)" = True ]; then
    pass "$name report ok/persisted"
  else
    fail "$name report ok/persisted ($report)"
  fi
  if [ -f "$logdir/desktop.log" ] && grep -q '\[desktop\] listening' "$logdir/desktop.log" && grep -q 'desktop=1' "$logdir/desktop.log"; then
    pass "$name fd log"
  else
    fail "$name fd log"
  fi
  return 0
}

run_bounded __t 5 sh -c 'exit 7'
if [ "$__t" = 7 ]; then pass "run_bounded self-check"; else echo "[verify] run_bounded self-check failed" >&2; exit 2; fi

mkdir -p "$WORK"
log "0/10 artifacts"
if [ -x "$EXE" ]; then pass "executable exists"; else fail "executable exists"; fi
VERSION="$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist" 2>/dev/null || echo unknown)"
SOURCE_VERSION="$("$PY" - "$REPO/cli/dictbee_cli/__init__.py" <<'PY' 2>/dev/null || echo unknown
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
DMG_COUNT="$(find "$DIST" -maxdepth 1 -name 'DictBee-*-macOS-arm64.dmg' -print 2>/dev/null | wc -l | tr -d ' ' || true)"
DMG="$DIST/DictBee-$VERSION-macOS-arm64.dmg"
if [ "$DMG_COUNT" -eq 1 ] && [ -f "$DMG" ]; then pass "exactly one DMG"; else fail "exactly one DMG (count=$DMG_COUNT expected=$DMG)"; fi
if [ -f "$DMG" ]; then pass "dmg exists"; else fail "dmg exists"; fi

log "1/10 static"
chk "codesign strict" codesign --verify --deep --strict "$APP"
BID="$(plutil -extract CFBundleIdentifier raw "$APP/Contents/Info.plist" 2>/dev/null || echo '')"
if [ "$BID" = "io.github.longtengsong.dictbee" ]; then pass "bundle id $BID"; else fail "bundle id ($BID)"; fi
if [ "$VERSION" = "$SOURCE_VERSION" ]; then pass "bundle version $VERSION matches source"; else fail "bundle version ($VERSION) vs source ($SOURCE_VERSION)"; fi
ICON_NAME="$(plutil -extract CFBundleIconFile raw "$APP/Contents/Info.plist" 2>/dev/null || echo '')"
case "$ICON_NAME" in *.icns) ICON_PATH="$APP/Contents/Resources/$ICON_NAME";; *) ICON_PATH="$APP/Contents/Resources/$ICON_NAME.icns";; esac
if [ -n "$ICON_NAME" ] && [ -f "$ICON_PATH" ]; then pass "icon $ICON_NAME"; else fail "icon ($ICON_NAME)"; fi
chk "embedded web/dist/index.html" test -f "$APP/Contents/Frameworks/web/dist/index.html"
if xattr -p com.apple.quarantine "$APP" >/dev/null 2>&1; then fail "no quarantine"; else pass "no quarantine"; fi
if find "$APP/Contents/Resources" \( -name '*.pyc' -o -path '*__pycache__*' \) -print -quit | grep -q .; then
  fail "no .pyc/__pycache__ in Resources"
else
  pass "no .pyc/__pycache__ in Resources"
fi
if grep -rla '/Users/' "$APP/Contents/Resources" --include='*.pyc' >/dev/null 2>&1; then
  fail "no /Users/ in bundled .pyc"
else
  pass "no /Users/ in bundled .pyc"
fi
if [ "$(ls -A "$BUNDLED" 2>/dev/null | sort)" = "$(grep -v '^#' "$LOCK" | awk '$2{print $2}' | sort)" ] && \
   grep -v '^#' "$LOCK" | awk '$2{print $2}' | while IFS= read -r f; do [ -f "$BUNDLED/$f" ] || exit 1; done; then
  pass "bundled model files exactly match lock"
else
  fail "bundled model files exactly match lock"
fi
if [ -f "$BUNDLED/model.bin" ] && [ "$(wc -c < "$BUNDLED/model.bin" | tr -d ' ')" -ge $((50 * 1024 * 1024)) ]; then
  pass "bundled model.bin >= 50MiB"
else
  fail "bundled model.bin >= 50MiB"
fi
if ( cd "$BUNDLED" 2>/dev/null && grep -v '^#' "$LOCK" | shasum -a 256 -c - ) >&2; then
  pass "bundled model sha256 matches packaging/models-small.sha256"
else
  fail "bundled model sha256 matches packaging/models-small.sha256"
fi
if [ -f "$APP/Contents/Resources/THIRD_PARTY_NOTICES.md" ] && [ -s "$APP/Contents/Resources/THIRD_PARTY_NOTICES.md" ]; then
  pass "third-party notices bundled"
else
  fail "third-party notices bundled"
fi
SPCTL="$(spctl --assess --type execute "$APP" 2>&1 || true)"; log "INFO spctl: $SPCTL"

log "2/10 --help"
HELP_DIR="$WORK/help"; mkdir -p "$HELP_DIR"; HELP_RC=0
run_bounded HELP_RC 20 "$EXE" --help
if [ "$HELP_RC" -eq 0 ]; then pass "--help rc=0"; else fail "--help rc=$HELP_RC"; fi

log "3/10 selftest @$VERIFY_PORT"
SET_DIR="$WORK/selftest-set"; GET_DIR="$WORK/selftest-get"; mkdir -p "$SET_DIR" "$GET_DIR"
selftest set "$VERIFY_PORT" "$SET_DIR"
selftest get "$VERIFY_PORT" "$GET_DIR"

log "4/10 default port $DEFAULT_PORT"
DEFAULT_SET_DIR="$WORK/default-set"; DEFAULT_GET_DIR="$WORK/default-get"
mkdir -p "$DEFAULT_SET_DIR" "$DEFAULT_GET_DIR"
if port_busy "$DEFAULT_PORT"; then fail "default port free (occupier not killed)"; else
  selftest set "$DEFAULT_PORT" "$DEFAULT_SET_DIR"
  selftest get "$DEFAULT_PORT" "$DEFAULT_GET_DIR"
  DEFAULT_URL="$(json_file "$DEFAULT_SET_DIR/selftest.json" url 2>/dev/null || echo missing)"
  if [ "$DEFAULT_URL" = "http://127.0.0.1:$DEFAULT_PORT/?cliPort=$DEFAULT_PORT&desktop=1#/import" ]; then
    pass "default selftest url"
  else fail "default selftest url ($DEFAULT_URL)"; fi
fi

log "5/10 DICTBEE_DATA_DIR @$OVERRIDE_PORT"
OVERRIDE="$WORK/data"; mkdir -p "$OVERRIDE"
if port_busy "$OVERRIDE_PORT"; then fail "override port free (not killed)"; else
OVERRIDE_RC=0; DICTBEE_DATA_DIR="$OVERRIDE" run_bounded OVERRIDE_RC 60 "$EXE" --selftest set --port "$OVERRIDE_PORT"
  if [ "$OVERRIDE_RC" -eq 0 ]; then pass "override selftest exit=0"; else fail "override selftest exit=$OVERRIDE_RC"; fi
  if [ -f "$OVERRIDE/logs/selftest.json" ] && [ "$(json_file "$OVERRIDE/logs/selftest.json" ok)" = True ]; then
    pass "override selftest report ok"
  else fail "override selftest report ok"; fi
  if [ -f "$OVERRIDE/logs/selftest.json" ] && [ -f "$OVERRIDE/logs/desktop.log" ]; then
    pass "override logs under DICTBEE_DATA_DIR"
  else fail "override logs under DICTBEE_DATA_DIR"; fi
fi

log "6/10 SIGTERM @$SIGTERM_PORT"
SIG_DIR="$WORK/sigterm"; mkdir -p "$SIG_DIR"; SIG_RC=0
if port_busy "$SIGTERM_PORT"; then fail "sigterm port free (not killed)"; else
  "$EXE" --port "$SIGTERM_PORT" --log-dir "$SIG_DIR" >/dev/null 2>&1 & APP_PID=$!
  if wait_log "$SIG_DIR/desktop.log" '\[desktop\] listening' "$APP_PID" 30; then
    kill -TERM "$APP_PID" 2>/dev/null || true; set +e; wait "$APP_PID"; SIG_RC=$?; set -e
    if [ "$SIG_RC" -eq 143 ]; then pass "SIGTERM exit=143"; else fail "SIGTERM exit=$SIG_RC"; fi
    if ! kill -0 "$APP_PID" 2>/dev/null; then pass "gui process gone"; else fail "gui process gone"; fi
    if ! port_busy "$SIGTERM_PORT"; then pass "sigterm port released"; else fail "sigterm port released"; fi
  else
    fail "gui listening before SIGTERM"
    kill -TERM "$APP_PID" 2>/dev/null || true
    set +e; wait "$APP_PID" 2>/dev/null; set -e
  fi
  APP_PID=
fi

log "7/10 transcription smoke"
if port_busy "$SMOKE_PORT"; then fail "smoke port free (not killed)"; else
  SMOKE_DIR="$WORK/smoke"; mkdir -p "$SMOKE_DIR" "$SMOKE_DIR/data"
  "$PY" - "$SMOKE_DIR/tone.wav" <<'PYEOF'
import math, struct, sys, wave
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
    w.writeframes(b"".join(struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / 16000))) for i in range(32000)))
PYEOF
  HF_HUB_OFFLINE=1 HF_ENDPOINT=http://127.0.0.1:9 DICTBEE_DATA_DIR="$SMOKE_DIR/data" "$EXE" --port "$SMOKE_PORT" --log-dir "$SMOKE_DIR" >/dev/null 2>&1 & SMOKE_PID=$!
  if wait_log "$SMOKE_DIR/desktop.log" '\[desktop\] listening' "$SMOKE_PID" 30; then
    JOB_JSON="$SMOKE_DIR/job.json"
    if wait_http "http://127.0.0.1:$SMOKE_PORT/api/ping" "$SMOKE_PID" && curl -fsS -F "file=@$SMOKE_DIR/tone.wav" -F "initialPrompt=Hello." "http://127.0.0.1:$SMOKE_PORT/api/parse" >"$JOB_JSON"; then
      JID="$(json_get <"$JOB_JSON" jobId)"; PHASE=""; RESULT="$SMOKE_DIR/result.json"; elapsed=0
      while [ "$elapsed" -lt 180 ]; do
        if curl -fsS "http://127.0.0.1:$SMOKE_PORT/api/jobs/$JID" >"$SMOKE_DIR/status.json"; then
          PHASE="$(json_get <"$SMOKE_DIR/status.json" phase)"
          if [ "$PHASE" = "done" ] || [ "$PHASE" = "error" ]; then break; fi
        fi
        sleep 1; elapsed=$((elapsed + 1))
      done
      if [ "$PHASE" = "done" ] && curl -fsS "http://127.0.0.1:$SMOKE_PORT/api/jobs/$JID/result" >"$RESULT" && [ "$(json_file "$RESULT" format)" = "dictbee.sentences" ]; then
        pass "transcription smoke (elapsed=${elapsed}s)"
      else fail "transcription smoke (phase=$PHASE)"; fi
    else fail "smoke parse POST"; fi
  else fail "smoke gui listening"; fi
  if grep -q '加载模型 .*/models/faster-whisper-small（' "$SMOKE_DIR/desktop.log" 2>/dev/null; then
    pass "smoke model source = bundled small"
  else
    fail "smoke model source = bundled small"
  fi
  if [ -n "$SMOKE_PID" ] && kill -0 "$SMOKE_PID" 2>/dev/null; then
    kill -TERM "$SMOKE_PID"; set +e; wait "$SMOKE_PID" 2>/dev/null; set -e
  fi
  SMOKE_PID=
fi

log "8/10 WebKit bundle data"
if [ -d "$HOME/Library/WebKit/io.github.longtengsong.dictbee" ]; then pass "WebKit directory exists"; else fail "WebKit directory exists"; fi

log "9/10 DMG"
if ( cd "$DIST" && shasum -a 256 -c SHA256SUMS ); then pass "dmg sha256"; else fail "dmg sha256"; fi
chk "dmg hdiutil verify" hdiutil verify "$DMG"
MOUNT="$WORK/mount"; mkdir -p "$MOUNT" "$WORK/copy"
if hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT" >/dev/null 2>&1; then
  MOUNTED=1; pass "dmg mount"
  if [ -L "$MOUNT/Applications" ] && [ "$(readlink "$MOUNT/Applications")" = "/Applications" ]; then pass "Applications link"; else fail "Applications link"; fi
  if [ -f "$MOUNT/THIRD_PARTY_NOTICES.md" ] && [ -s "$MOUNT/THIRD_PARTY_NOTICES.md" ]; then pass "notices at DMG root"; else fail "notices at DMG root"; fi
  chk "mounted app codesign" codesign --verify --deep --strict "$MOUNT/DictBee.app"
  if ditto "$MOUNT/DictBee.app" "$WORK/copy/DictBee.app"; then pass "dmg ditto copy"; else fail "dmg ditto copy"; fi
  if hdiutil detach "$MOUNT" >/dev/null 2>&1; then MOUNTED=0; pass "dmg unmount"; else fail "dmg unmount"; fi
  COPY_DIR="$WORK/copy/logs"; mkdir -p "$COPY_DIR"
  selftest set "$COPY_PORT" "$COPY_DIR" "$WORK/copy/DictBee.app/Contents/MacOS/DictBee"
else fail "dmg mount"; fi

log "10/10 LaunchServices"
LS_DIR="$WORK/launchservices"; mkdir -p "$LS_DIR"
if port_busy "$LS_PORT"; then fail "LaunchServices port free (not killed)"; else
  if open -n -W "$APP" --args --selftest set --port "$LS_PORT" --log-dir "$LS_DIR" >/dev/null 2>&1; then
    if [ -f "$LS_DIR/selftest.json" ]; then pass "open -n -W selftest json"; else fail "open -n -W selftest json"; fi
  else fail "open -n -W rc"; fi
fi

log "pass=$PASS fail=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  find "$WORK" -mindepth 1 -delete 2>/dev/null || true
  rmdir "$WORK" 2>/dev/null || true
else
  log "verification artifacts retained: $WORK"
  exit 1
fi
