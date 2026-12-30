"""dictbee-desktop：用 pywebview 承载同源托管的 DictBee 导入页。

退出码契约（M1 Cocoa 行为）：

- 主窗口关窗 / ⌘Q / 窗口阶段 Ctrl-C：0（SIGINT 和 ⌘Q 由 Cocoa 终止进程）。
- 错误页点「关闭」：原错误码（1 或 2）。
- 主窗口或错误页 SIGTERM：143。
- ``webview.start()`` 前的 Ctrl-C：130。
- selftest：成功 0，失败 1。

自动化请用 SIGTERM；不要依赖窗口阶段 SIGINT / ⌘Q 的 Python 返回值。

selftest 期间收到 SIGTERM 时按 128+signum（143）退出；非 darwin 的 SIGTERM
处理器在 GUI 主循环内可能不执行。
"""

from __future__ import annotations

import argparse
import http.client
import errno
import html
import json
import os
import signal
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional

from .dictbee_prep import eprint
from .server import DEFAULT_HOST, JobManager, make_server, resolve_web_dir


APP_NAME = "DictBee"
DESKTOP_DEFAULT_PORT = 8766
SELFTEST_PROBE_JS = """(() => {
  const card = document.querySelector('[data-ref="card"]');
  const foot = document.querySelector('[data-ref="drop-foot"] .drop-foot-status');
  // 空态卡片时读取页脚 data-service="on"。
  const chips = card ? Array.from(card.querySelectorAll('.chip')) : [];
  const chipText = chips.length
    ? chips[0].textContent.trim()
    : (foot ? foot.textContent.trim() : null);
  const connected = chips.some((c) => c.classList.contains('chip-good') &&
      (/^(CLI 已连接|听写服务已就绪)/.test(c.textContent.trim()))) ||
    (foot !== null && foot.dataset.service === 'on');
  return {
    title: document.title,
    state: card ? card.dataset.state : null,
    chip: chipText,
    connected,
  };
})()"""


@dataclass(frozen=True)
class Occupant:
    kind: str
    detail: str


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        return None


_PING_OPENER = urllib.request.build_opener(
    _NoRedirect(), urllib.request.ProxyHandler({}))


def window_url(port: int, route: Optional[str] = None) -> str:
    """桌面窗口固定 origin 与 cliPort；desktop=1 让 web 走桌面态文案；路由直接接在 query 后。"""
    return f"http://127.0.0.1:{port}/?cliPort={port}&desktop=1{route or ''}"


def classify_port(port: int, *, opener=_PING_OPENER.open,
                  timeout: float = 1.5) -> Occupant:
    """端口被占后探测是否 DictBee；所有非 DictBee 结果都归 other。"""
    try:
        with opener(f"http://127.0.0.1:{port}/api/ping", timeout=timeout) as response:
            raw = response.read(4096)
        payload = json.loads(raw)
    except urllib.error.HTTPError as e:
        return Occupant("other", f"HTTP {e.code}")
    except (urllib.error.URLError, TimeoutError, socket.timeout) as e:
        reason = getattr(e, "reason", e)
        return Occupant("other", f"无响应：{reason}")
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        return Occupant("other", "响应不可解析")
    if not isinstance(payload, dict) or payload.get("tool") != "dictbee-cli":
        return Occupant("other", "响应不是 DictBee ping")
    model = payload.get("model", "?")
    return Occupant("dictbee", f"model={model}")


def _port(value: str) -> int:
    port = int(value)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("端口必须是 1–65535")
    return port


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="dictbee-desktop", description="DictBee 桌面窗口。")
    parser.add_argument("--model", choices=["tiny", "base", "small", "medium"], default="small")
    parser.add_argument("--model-dir")
    parser.add_argument("--web-dir")
    parser.add_argument("--port", type=_port, default=DESKTOP_DEFAULT_PORT)
    parser.add_argument("--selftest", choices=["set", "get"])
    parser.add_argument("--log-dir")
    parser.add_argument(
        "--debug", action="store_true",
        help="仅开发：启用 WebKit 检查器（可读取本地课程数据）")
    return parser.parse_args(argv)


def data_dir(home: Optional[Path] = None, platform: str = sys.platform,
             env: Optional[Mapping[str, str]] = None) -> Path:
    """产品数据根：DICTBEE_DATA_DIR 优先（空串/空白忽略；建议绝对路径）；否则 Windows/macOS 使用应用名，其他平台使用小写目录。"""
    override = (os.environ if env is None else env).get("DICTBEE_DATA_DIR", "")
    if override.strip():
        return Path(override.strip()).expanduser()
    base = Path.home() if home is None else Path(home)
    if platform == "darwin":
        return base / "Library" / "Application Support" / "DictBee"
    if platform == "win32":
        return base / "AppData" / "Roaming" / "DictBee"
    return base / ".local" / "share" / "dictbee"


def default_log_dir(data: Path) -> Path:
    return data / "logs"


def attach_log_streams(log_dir: Path, *, stdout: Any = None,
                       stderr: Any = None) -> Optional[Path]:
    """冻结 GUI 常见 stdout/stderr 为 None；只有缺失的流才改写到底文件。"""
    path = log_dir / "desktop.log"
    current_out = sys.stdout if stdout is None else stdout
    current_err = sys.stderr if stderr is None else stderr
    log_obj: Any = None
    if current_out is None:
        if log_obj is None:
            log_obj = path.open("a", buffering=1, encoding="utf-8", errors="replace")
        sys.stdout = log_obj
    if current_err is None:
        if log_obj is None:
            log_obj = path.open("a", buffering=1, encoding="utf-8", errors="replace")
        sys.stderr = log_obj
    return path if log_obj is not None else None


def _redirect_fd_streams(log_dir: Path, *, frozen: Optional[bool] = None) -> Optional[Path]:
    """冻结 GUI：把 fd 1/2 指到 desktop.log——C 级 fprintf/std::cerr（ctranslate2）与 Python 级 eprint 同落一个文件。

    只在 sys.frozen 且 fd 1、fd 2 都有效时执行；dev 态终端不动。macOS 冻结态 sys.stdout 并非 None
    （LaunchServices 给 /dev/null），attach_log_streams 不会建文件，所以这里独立打开。返回日志路径；未执行返回 None。
    """
    if frozen is None:
        frozen = getattr(sys, "frozen", False)
    if not frozen:
        return None
    try:
        os.fstat(1)
        os.fstat(2)
    except OSError as e:
        eprint(f"[desktop] fd redirect skipped: {e!r}")
        return None
    path = log_dir / "desktop.log"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.dup2(fd, 1)
        os.dup2(fd, 2)
    finally:
        os.close(fd)
    for stream in (sys.stdout, sys.stderr):          # Python 级 print 即时落盘（否则 stdout 块缓冲，退出才写）
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(line_buffering=True, encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass
    return path


def apply_hf_env(data: Path, env: dict[str, str] = os.environ) -> Path:
    """HF 缓存固定在产品数据目录；须在任何 huggingface_hub import 前调用。"""
    hf_home = data / "hf"
    hf_home.mkdir(parents=True, exist_ok=True)
    env.setdefault("HF_HOME", str(hf_home))
    return Path(env["HF_HOME"])


def log_dir_for(args: argparse.Namespace, data: Path) -> Path:
    return Path(args.log_dir) if args.log_dir else default_log_dir(data)


def error_html(title: str, body: str, log_path: Optional[Path]) -> str:
    shown_log = str(log_path) if log_path is not None else "本次启动未接管日志流"
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{html.escape(title)}</title>
  <style>
    :root {{ color-scheme: light dark; }}
    body {{ margin: 0; min-height: 100vh; display: grid; place-items: center;
           background: #fbfaf7; color: #26251f; font: 16px/1.6 system-ui, sans-serif; }}
    main {{ width: min(520px, calc(100vw - 48px)); padding: 28px; border-radius: 16px;
            background: #fff; box-shadow: 0 12px 34px rgb(0 0 0 / 10%); }}
    h1 {{ margin: 0 0 14px; font-size: 22px; }}
    p {{ margin: 0 0 12px; overflow-wrap: anywhere; }}
    code {{ font-family: ui-monospace, SF Mono, monospace; }}
    button {{ margin-top: 8px; padding: 9px 18px; border: 0; border-radius: 999px;
              background: #2b6ae0; color: white; font: inherit; cursor: pointer; }}
    @media (prefers-color-scheme: dark) {{
      body {{ background: #191816; color: #eeece7; }}
      main {{ background: #232220; box-shadow: 0 12px 34px rgb(0 0 0 / 30%); }}
    }}
  </style>
</head>
<body>
  <main>
    <h1>{html.escape(title)}</h1>
    <p>{html.escape(body)}</p>
    <p>日志：<code>{html.escape(shown_log)}</code></p>
    <button onclick="location.hash='close'">关闭</button>
  </main>
</body>
</html>"""


def port_busy_html(port: int, occupant: Occupant,
                   log_path: Optional[Path]) -> str:
    if occupant.kind == "dictbee":
        body = (f"端口 {port} 上已有一个 DictBee 服务在运行（{occupant.detail}），可能是"
                "另一个 DictBee 窗口或 dictbee-serve。如果那就是你要用的，直接切到那个窗口；"
                "否则先退出它再重开 DictBee。也可以 --port 换端口——听写数据按端口保存，"
                "换端口会看到另一份数据。")
    else:
        body = (f"端口 {port} 被其他程序占用（不是 DictBee，{occupant.detail}）。"
                f"用 lsof -nP -iTCP:{port} -sTCP:LISTEN 查看并退出该程序，或 --port 换端口"
                "（数据按端口保存，换端口会看到另一份数据）。")
    return error_html("DictBee 无法启动 · 端口已被占用", body, log_path)


def missing_web_dir_html(*, frozen: bool = False,
                         log_path: Optional[Path]) -> str:
    if frozen:
        body = "安装包缺少内置网页资源（web/dist）。请重新安装 DictBee。"
        title = "DictBee 安装不完整"
    else:
        body = ("未找到网页构建产物（web/dist）。开发态请先执行 cd web && VITE_BASE=/ pnpm build，"
                "再重新打开 DictBee；也可用 --web-dir 指定构建目录。")
        title = "DictBee 缺少网页资源"
    return error_html(title, body, log_path)


def invalid_web_dir_html(msg: str, log_path: Optional[Path]) -> str:
    return error_html("DictBee 参数错误", f"--web-dir 无效：{msg}", log_path)


def generic_error_html(error: Exception, log_path: Optional[Path]) -> str:
    return error_html("DictBee 启动失败", f"{type(error).__name__}: {error}。请把日志文件发给开发者。",
                      log_path)


class _RunState:
    def __init__(self) -> None:
        self.signum: Optional[int] = None
        self.window: Any = None

    def request_stop(self, signum: int, frame: object = None) -> None:
        if self.signum is None:
            self.signum = signum
        window = self.window
        if window is not None and not window.events.closed.is_set():
            if window.events.shown.is_set():
                window.destroy()
            else:
                # create_window 后、start 前的 destroy 会在部分后端阻塞 shown 调用；
                # 让 start/run loop 先把窗口显示出来，再延迟销毁。
                threading.Thread(
                    target=_destroy_after_shown, args=(window,), daemon=True).start()


def _webview() -> Any:
    """唯一 import webview 入口：测试替换，未装可选依赖时模块仍可导入。"""
    import webview
    return webview


def _start_webview(*, debug: bool = False) -> None:
    """所有窗口启动的唯一入口；持久化模式是桌面数据契约。"""
    _webview().start(private_mode=False, debug=debug)


def _destroy_after_shown(window: Any) -> None:
    window.events.shown.wait(20)
    if not window.events.closed.is_set():
        try:
            window.destroy()
        except Exception as e:            # 窗口已销毁 / 后端超时，不能让 daemon 线程抛裸异常
            eprint(f"[desktop] deferred destroy failed: {e!r}")


def _install_sigterm(handler: Callable[[int], None]) -> None:
    """darwin 的 Python SIGTERM 处理器唤不醒 ObjC run loop，必须走 MachSignals。"""
    if sys.platform == "darwin":
        from PyObjCTools import MachSignals
        MachSignals.signal(signal.SIGTERM, handler)
    else:
        signal.signal(signal.SIGTERM, handler)


def show_error_page(page_html: str, state: _RunState, *, code: int,
                    width: int = 600, height: int = 400) -> int:
    webview = _webview()
    window = webview.create_window(
        APP_NAME, html=page_html, width=width, height=height, resizable=False)
    state.window = window
    if state.signum:                      # create_window 期间收到 SIGTERM：不再 show，直接按信号码退出
        return 128 + state.signum
    threading.Thread(target=wait_close, args=(window,), daemon=True).start()
    _start_webview()
    return 128 + state.signum if state.signum else code


def wait_close(window: Any) -> None:
    """自管错误页关闭：哈希轮询 + closed 事件；destroy 是最后一次窗口 API。"""
    while not window.events.closed.is_set():
        try:
            if window.evaluate_js("location.hash") == "#close":
                break
        except Exception:
            break
        time.sleep(0.25)
    if not window.events.closed.is_set():
        window.destroy()


def run_selftest(window: Any, phase: str, *, result: dict[str, Any],
                 timeout: float = 10.0, clock=time.monotonic,
                 sleep=time.sleep) -> dict[str, Any]:
    """真实窗口内写/读 localStorage；完成后 destroy，之后不再碰窗口。"""
    out: dict[str, Any] = {
        "phase": phase, "ok": False, "title": None, "state": None,
        "chip": None, "connected": False, "persisted": False,
        "elapsed_ms": None, "error": None,
    }
    started: Optional[float] = None
    try:
        if not window.events.loaded.wait(15):
            out["error"] = "loaded timeout"
        else:
            started = clock()
            probe: Any = None
            while clock() - started < timeout:
                if window.events.closed.is_set():
                    out["error"] = "window closed"
                    break
                try:
                    probe = window.evaluate_js(SELFTEST_PROBE_JS)
                except Exception as e:
                    out["error"] = f"probe failed: {e}"
                    break
                if isinstance(probe, dict) and probe.get("connected"):
                    out["error"] = None
                    break
                sleep(0.25)
            else:
                out["error"] = "probe timeout"
            if isinstance(probe, dict):
                out.update({key: probe.get(key) for key in ("title", "state", "chip")})
                out["connected"] = bool(probe.get("connected"))
            if out["error"] is None and out["connected"]:
                def evaluate_storage(js: str) -> Any:
                    if window.events.closed.is_set():
                        out["error"] = "window closed"
                        return None
                    try:
                        return window.evaluate_js(js)
                    except Exception as e:
                        out["error"] = f"storage failed: {e}"
                        out["persisted"] = False
                        return None

                if phase == "set":
                    persisted = evaluate_storage(
                        "localStorage.setItem('dictbee.selftest','1'); "
                        "localStorage.getItem('dictbee.selftest')")
                    if out["error"] is None:
                        out["persisted"] = persisted == "1"
                        if not out["persisted"]:
                            # cocoa evaluate_js 吞 JS 异常时返回 None；set 读回不是 "1" 必须给出可诊断原因（get 分支 None 合法，不改）
                            out["error"] = f"storage read-back mismatch: {persisted!r}"
                else:
                    persisted = evaluate_storage(
                        "localStorage.getItem('dictbee.selftest')")
                    if out["error"] is None:
                        out["persisted"] = persisted == "1"
                        if persisted == "1":
                            evaluate_storage(
                                "localStorage.removeItem('dictbee.selftest')")
                            if out["error"] is not None:
                                out["persisted"] = False
            if out["error"] is not None:
                out["error"] = str(out["error"])
            if not out["connected"] and out["error"] is None:
                out["error"] = "timeout"
    finally:
        if started is not None:
            out["elapsed_ms"] = int(round((clock() - started) * 1000))
        out["ok"] = bool(out["connected"] and out["persisted"])
        result.update(out)
        if not window.events.closed.is_set():
            window.destroy()
    return out


def write_json(path: Path, obj: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def _run(args: argparse.Namespace, web_dir: Path, data: Path,
         log_path: Optional[Path], state: _RunState) -> int:
    manager = JobManager(model=args.model, model_dir=args.model_dir)
    threading.Thread(target=manager.worker_loop, daemon=True).start()
    try:
        try:
            server = make_server(manager, DEFAULT_HOST, args.port, web_dir=web_dir)
        except OSError as e:
            if e.errno != errno.EADDRINUSE:
                raise
            occupant = classify_port(args.port)
            eprint(f"[desktop] port {args.port} busy ({occupant.kind}: {occupant.detail})")
            if state.signum:
                return 128 + state.signum
            return show_error_page(
                port_busy_html(args.port, occupant, log_path), state, code=1)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            port = server.server_address[1]
            url = window_url(port, "#/import" if args.selftest else None)
            eprint(
                f"[desktop] listening url={url} static={web_dir} data={data} "
                f"hf_home={os.environ.get('HF_HOME')} log={log_path}")
            if state.signum:
                return 128 + state.signum
            webview = _webview()
            webview.settings["ALLOW_DOWNLOADS"] = True
            webview.settings["ALLOW_FILE_URLS"] = False
            state.window = webview.create_window(
                APP_NAME, url, width=1180, height=820,
                min_size=(1024, 680), resizable=True)
            if state.signum:
                return 128 + state.signum
            selftest_thread = None
            selftest_result: dict[str, Any] = {}
            if args.selftest:
                selftest_thread = threading.Thread(
                    target=run_selftest,
                    args=(state.window, args.selftest),
                    kwargs={"result": selftest_result}, daemon=True)
                selftest_thread.start()
            _start_webview(debug=args.debug)
            if selftest_thread is not None:
                selftest_thread.join(timeout=5)
                selftest_result.setdefault("ok", False)
                selftest_result.setdefault(
                    "error", "window closed before selftest finished")
                selftest_result["phase"] = args.selftest
                selftest_result["url"] = url
                write_json(log_dir_for(args, data) / "selftest.json", selftest_result)
                eprint(
                    f"[desktop] selftest phase={args.selftest} ok={selftest_result['ok']} "
                    f"persisted={selftest_result.get('persisted')} "
                    f"error={selftest_result.get('error')}")
                return 128 + state.signum if state.signum else (
                    0 if selftest_result["ok"] else 1)
            return 128 + state.signum if state.signum else 0
        finally:
            server.shutdown()
            server.server_close()
            eprint("[desktop] server stopped")
    finally:
        manager.cleanup_tmp()


def main(argv: Optional[list[str]] = None) -> int:
    os.umask(0o077)
    log_path: Optional[Path] = None
    args: argparse.Namespace
    try:
        args = parse_args(argv)
    except SystemExit as e:
        return e.code if isinstance(e.code, int) else (0 if e.code is None else 2)
    state = _RunState()
    _install_sigterm(state.request_stop)
    try:
        data = data_dir()
        log_dir = log_dir_for(args, data)
        if log_dir.is_symlink():
            raise ValueError("--log-dir 不能是符号链接")
        log_dir.mkdir(parents=True, exist_ok=True)
        log_path = attach_log_streams(log_dir)
        fd_log_path = _redirect_fd_streams(log_dir)
        if log_path is None:
            log_path = fd_log_path
        apply_hf_env(data)
        try:
            web_dir = resolve_web_dir(args.web_dir)
        except ValueError as e:
            eprint(f"[desktop] --web-dir invalid: {e}")
            if state.signum:
                return 128 + state.signum
            return show_error_page(
                invalid_web_dir_html(str(e), log_path), state, code=2)
        if web_dir is None:
            eprint("[desktop] web/dist not found")
            if state.signum:
                return 128 + state.signum
            return show_error_page(
                missing_web_dir_html(frozen=getattr(sys, "frozen", False), log_path=log_path),
                state, code=2)
        return _run(args, web_dir, data, log_path, state)
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        eprint(f"[desktop] startup failed: original: {e!r}")
        if state.signum:
            return 128 + state.signum
        if state.window is not None:
            return 1
        try:
            return show_error_page(generic_error_html(e, log_path), state, code=1)
        except Exception as page_error:
            eprint(f"[desktop] error page failed: {page_error!r}; original: {e!r}")
            return 1
