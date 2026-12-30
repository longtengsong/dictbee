"""dictbee-desktop 契约测试：纯逻辑、错误页、窗口层与自检流程。

pywebview 是可选运行时：模块顶层不得 import webview；所有窗口能力经
desktop._webview() 进入，测试用 MagicMock 替换，因此不打开真实窗口。

运行：cd cli && .venv/bin/python -m unittest tests.test_desktop -v
"""

import ast
import contextlib
import errno
import http.client
import http.server
import inspect
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from dictbee_cli import desktop
from dictbee_cli.desktop import APP_NAME, Occupant


WEB_DIR = Path("/tmp/dictbee-desktop-web")
_REAL_THREAD = threading.Thread
CLI_ROOT = Path(__file__).resolve().parents[1]


def urlopen_result(body: bytes):
    response = mock.MagicMock()
    response.__enter__.return_value = response
    response.read.return_value = body
    return response


def probe_js(*, connected: bool, title: str = "DictBee", state: str = "ready",
             chip: str = "CLI 已连接") -> dict[str, object]:
    return {
        "title": title,
        "state": state,
        "chip": chip,
        "connected": connected,
    }


def start_local_http(handler) -> tuple[http.server.ThreadingHTTPServer, threading.Thread]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def stop_local_http(server: http.server.ThreadingHTTPServer,
                    thread: threading.Thread) -> None:
    server.shutdown()
    server.server_close()
    thread.join(timeout=2)


class DesktopPureLogicTest(unittest.TestCase):
    """D01–D28、D40–D44、D46、D48–D52、D73：不启动窗口，也不触碰真实服务。"""

    def test_d01_window_url_always_has_cli_port(self):
        self.assertEqual(desktop.window_url(8766),
                         "http://127.0.0.1:8766/?cliPort=8766&desktop=1")

    def test_d02_window_url_appends_route_after_query(self):
        self.assertEqual(desktop.window_url(8766, "#/import"),
                         "http://127.0.0.1:8766/?cliPort=8766&desktop=1#/import")

    def test_d03_window_url_keeps_nondefault_port(self):
        self.assertEqual(desktop.window_url(8765),
                         "http://127.0.0.1:8765/?cliPort=8765&desktop=1")

    def test_d04_data_dir_on_darwin(self):
        self.assertEqual(desktop.data_dir(home=Path("/h"), platform="darwin", env={}),
                         Path("/h/Library/Application Support/DictBee"))

    def test_d05_data_dir_on_windows(self):
        self.assertEqual(desktop.data_dir(home=Path("/h"), platform="win32", env={}),
                         Path("/h/AppData/Roaming/DictBee"))

    def test_d06_data_dir_on_other_platforms(self):
        self.assertEqual(desktop.data_dir(home=Path("/h"), platform="linux", env={}),
                         Path("/h/.local/share/dictbee"))

    def test_d60_data_dir_override_is_expanded_before_use(self):
        self.assertEqual(
            desktop.data_dir(
                home=Path("/h"), platform="darwin",
                env={"DICTBEE_DATA_DIR": "/x/y"}),
            Path("/x/y"))
        self.assertEqual(
            desktop.data_dir(
                home=Path("/h"), platform="darwin",
                env={"DICTBEE_DATA_DIR": "~/d"}),
            Path.home() / "d")

    def test_d61_blank_data_dir_override_matches_platform_default(self):
        default = desktop.data_dir(home=Path("/h"), platform="darwin", env={})
        for value in ("", "  "):
            with self.subTest(value=value):
                self.assertEqual(
                    desktop.data_dir(
                        home=Path("/h"), platform="darwin",
                        env={"DICTBEE_DATA_DIR": value}),
                    default)

    def test_d07_attach_log_streams_replaces_two_missing_streams_with_one_file(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            with mock.patch.object(desktop.sys, "stdout", None), \
                 mock.patch.object(desktop.sys, "stderr", None):
                returned = desktop.attach_log_streams(log_dir)
                stream = sys.stdout
                self.assertEqual(returned, log_dir / "desktop.log")
                self.assertTrue((log_dir / "desktop.log").is_file())
                self.assertIsNotNone(stream)
                self.assertIs(sys.stdout, sys.stderr)
                self.assertTrue(stream.line_buffering)
                self.assertEqual(stream.encoding, "utf-8")
                stream.close()

    def test_d08_attach_log_streams_changes_nothing_when_both_streams_exist(self):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with tempfile.TemporaryDirectory() as raw_dir, \
             mock.patch.object(desktop.sys, "stdout", stdout), \
             mock.patch.object(desktop.sys, "stderr", stderr):
            returned = desktop.attach_log_streams(Path(raw_dir))
            self.assertIsNone(returned)
            self.assertIs(sys.stdout, stdout)
            self.assertIs(sys.stderr, stderr)

    def test_d09_attach_log_streams_takes_over_only_missing_stderr(self):
        stdout = io.StringIO()
        with tempfile.TemporaryDirectory() as raw_dir, \
             mock.patch.object(desktop.sys, "stdout", stdout), \
             mock.patch.object(desktop.sys, "stderr", None):
            returned = desktop.attach_log_streams(Path(raw_dir))
            self.assertEqual(returned, Path(raw_dir) / "desktop.log")
            self.assertIs(sys.stdout, stdout)
            self.assertIsNotNone(sys.stderr)
            self.assertIsNot(sys.stderr, stdout)
            sys.stderr.close()

    def test_d10_line_buffered_log_is_readable_without_explicit_flush(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            with mock.patch.object(desktop.sys, "stdout", None), \
                 mock.patch.object(desktop.sys, "stderr", None):
                returned = desktop.attach_log_streams(log_dir)
                print("x")
                sys.stdout.close()
            self.assertEqual((log_dir / "desktop.log").read_text(encoding="utf-8"),
                             "x\n")
            self.assertEqual(returned, log_dir / "desktop.log")

    def test_d62_redirect_fd_streams_is_disabled_outside_frozen_mode(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            with mock.patch.object(desktop.os, "dup2") as dup2:
                returned = desktop._redirect_fd_streams(log_dir, frozen=False)

            self.assertIsNone(returned)
            dup2.assert_not_called()
            self.assertEqual(list(log_dir.iterdir()), [])

    def test_d63_redirect_fd_streams_points_both_fds_at_private_log(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            path = log_dir / "desktop.log"
            with mock.patch.object(desktop.os, "dup2") as dup2, \
                 mock.patch.object(desktop.sys, "stdout", None), \
                 mock.patch.object(desktop.sys, "stderr", None):
                returned = desktop._redirect_fd_streams(log_dir, frozen=True)

            self.assertEqual(returned, path)
            self.assertEqual(dup2.call_count, 2)
            source_fds = [call.args[0] for call in dup2.call_args_list]
            target_fds = [call.args[1] for call in dup2.call_args_list]
            self.assertEqual(target_fds, [1, 2])
            self.assertEqual(len(set(source_fds)), 1)
            self.assertTrue(path.is_file())
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)

    def test_d64_redirect_fd_streams_skips_when_either_fd_is_invalid(self):
        fstat = mock.MagicMock(side_effect=OSError(errno.EBADF, "Bad fd"))
        stderr = io.StringIO()
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            with mock.patch.object(desktop.os, "fstat", fstat), \
                 mock.patch.object(desktop.os, "dup2") as dup2, \
                 contextlib.redirect_stderr(stderr):
                returned = desktop._redirect_fd_streams(log_dir, frozen=True)

            self.assertIsNone(returned)
            dup2.assert_not_called()
            self.assertEqual(list(log_dir.iterdir()), [])
            self.assertIn("fd redirect skipped", stderr.getvalue())

    def test_d11_apply_hf_env_sets_and_creates_default_cache(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            data = Path(raw_dir)
            env = {}
            returned = desktop.apply_hf_env(data, env=env)
            self.assertEqual(env["HF_HOME"], str(data / "hf"))
            self.assertTrue((data / "hf").is_dir())
            self.assertEqual(returned, Path(env["HF_HOME"]))

    def test_d12_apply_hf_env_does_not_override_existing_hf_home(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            env = {"HF_HOME": "/x"}
            returned = desktop.apply_hf_env(Path(raw_dir), env=env)
            self.assertEqual(env["HF_HOME"], "/x")
            self.assertEqual(returned, Path("/x"))

    def test_d13_apply_hf_env_leaves_other_huggingface_variables_alone(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            env = {"HF_ENDPOINT": "https://hf-mirror.com"}
            desktop.apply_hf_env(Path(raw_dir), env=env)
            self.assertEqual(env["HF_ENDPOINT"], "https://hf-mirror.com")
            self.assertNotIn("HF_HUB_CACHE", env)
            self.assertIn("HF_HOME", env)

    def test_d14_apply_hf_env_preserves_hf_hub_cache(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            env = {"HF_HUB_CACHE": "/y"}
            returned = desktop.apply_hf_env(Path(raw_dir), env=env)
            self.assertEqual(env["HF_HUB_CACHE"], "/y")
            self.assertIn("HF_HOME", env)
            self.assertEqual(returned, Path(env["HF_HOME"]))

    def test_d15_classify_port_recognizes_dictbee_ping_model(self):
        opener = mock.MagicMock()
        opener.return_value.__enter__.return_value = opener.return_value
        opener.return_value.read.return_value = (
            b'{"tool":"dictbee-cli","model":"small"}')
        self.assertEqual(desktop.classify_port(8766, opener=opener),
                         Occupant("dictbee", "model=small"))

    def test_d16_classify_port_marks_other_json_as_other(self):
        opener = mock.MagicMock(return_value=urlopen_result(b'{"tool":"other"}'))
        occupant = desktop.classify_port(8766, opener=opener)
        self.assertEqual(occupant.kind, "other")

    def test_d17_classify_port_marks_non_json_as_other(self):
        opener = mock.MagicMock(return_value=urlopen_result(b"not json"))
        self.assertEqual(desktop.classify_port(8766, opener=opener).kind, "other")

    def test_d18_classify_port_marks_url_error_as_no_response(self):
        opener = mock.MagicMock(side_effect=urllib.error.URLError("refused"))
        occupant = desktop.classify_port(8766, opener=opener)
        self.assertEqual(occupant.kind, "other")
        self.assertIn("无响应", occupant.detail)

    def test_d19_classify_port_marks_http_error_as_other(self):
        error = urllib.error.HTTPError(
            "http://127.0.0.1:8766/api/ping", 404, "missing", None, None)
        opener = mock.MagicMock(side_effect=error)
        self.assertEqual(desktop.classify_port(8766, opener=opener).kind, "other")

    def test_d20_classify_port_requests_ping_with_bounded_timeout(self):
        opener = mock.MagicMock(return_value=urlopen_result(b'{"tool":"other"}'))
        desktop.classify_port(8766, opener=opener)
        opener.assert_called_once()
        request = opener.call_args.args[0]
        url = getattr(request, "full_url", request)
        self.assertEqual(url, "http://127.0.0.1:8766/api/ping")
        self.assertIn("timeout", opener.call_args.kwargs)
        self.assertLessEqual(opener.call_args.kwargs["timeout"], 2)

    def test_d21_busy_page_for_dictbee_escapes_occupant_detail(self):
        page = desktop.port_busy_html(
            8766, Occupant("dictbee", "model=<b>"), Path("/logs/desktop.log"))
        self.assertIn("8766", page)
        self.assertIn("--port", page)
        self.assertIn("数据", page)
        self.assertIn("另一个 DictBee", page)
        self.assertIn("model=&lt;b&gt;", page)
        self.assertNotIn("model=<b>", page)

    def test_d22_busy_page_for_other_program_gives_lsof_command(self):
        page = desktop.port_busy_html(
            8766, Occupant("other", "HTTP 404"), Path("/logs/desktop.log"))
        self.assertIn("其他程序", page)
        self.assertIn("lsof -nP -iTCP:8766 -sTCP:LISTEN", page)

    def test_d23_missing_web_dir_development_page_names_build_command(self):
        page = desktop.missing_web_dir_html(
            frozen=False, log_path=Path("/logs/desktop.log"))
        self.assertIn("VITE_BASE=/ pnpm build", page)

    def test_d24_missing_web_dir_frozen_page_has_no_pnpm_instruction(self):
        page = desktop.missing_web_dir_html(
            frozen=True, log_path=Path("/logs/desktop.log"))
        self.assertIn("重新安装", page)
        self.assertNotIn("pnpm", page)

    def test_d25_error_page_escapes_every_dynamic_string_and_has_close_button(self):
        page = desktop.error_html("<t>", "<b>", Path("/x/<y"))
        self.assertIn("&lt;t&gt;", page)
        self.assertNotIn("<t>", page)
        self.assertIn("&lt;b&gt;", page)
        self.assertNotIn("<b>", page)
        self.assertIn("/x/&lt;y", page)
        self.assertNotIn("/x/<y", page)
        self.assertIn("onclick=\"location.hash='close'\"", page)

    def test_d26_parse_args_defaults_match_desktop_contract(self):
        args = desktop.parse_args([])
        self.assertEqual(args.port, desktop.DESKTOP_DEFAULT_PORT)
        self.assertEqual(args.port, 8766)
        self.assertEqual(args.model, "small")
        self.assertIsNone(args.selftest)
        self.assertIsNone(args.log_dir)
        self.assertFalse(args.debug)
        self.assertIsNone(args.model_dir)
        self.assertIsNone(args.web_dir)

    def test_d27_parse_args_rejects_invalid_port_with_exit_code_2(self):
        for argv in (["--port", "0"], ["--port", "70000"]):
            with self.subTest(argv=argv), \
                 contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    desktop.parse_args(argv)
                self.assertEqual(cm.exception.code, 2)

    def test_d28_parse_args_rejects_unknown_selftest_choice(self):
        with contextlib.redirect_stderr(io.StringIO()), \
             self.assertRaises(SystemExit) as cm:
            desktop.parse_args(["--selftest", "bogus"])
        self.assertEqual(cm.exception.code, 2)

    def test_d73_selftest_probe_targets_empty_card_and_desktop_label(self):
        for token in ("drop-foot-status", "data-service", "chip-good", "听写服务已就绪"):
            self.assertIn(token, desktop.SELFTEST_PROBE_JS)

    def test_d40_run_selftest_reports_probe_timeout_without_hanging(self):
        window = mock.MagicMock()
        window.events.loaded.wait.return_value = True
        window.events.closed.is_set.return_value = False
        window.evaluate_js.return_value = probe_js(connected=False)
        clock_values = iter([0.0, 0.25, 0.5, 0.5])
        clock = lambda: next(clock_values)
        sleeps: list[float] = []
        result: dict[str, object] = {}
        returned = desktop.run_selftest(
            window, "set", result=result, timeout=0.5,
            clock=clock, sleep=sleeps.append)
        self.assertEqual(returned["error"], "probe timeout")
        self.assertIn("timeout", returned["error"])
        self.assertFalse(returned["connected"])
        self.assertFalse(returned["persisted"])
        self.assertFalse(returned["ok"])
        self.assertEqual(sleeps, [0.25])
        window.destroy.assert_called_once_with()

    def test_d41_run_selftest_stops_when_window_closes_before_next_probe(self):
        window = mock.MagicMock()
        window.events.loaded.wait.return_value = True
        window.events.closed.is_set.side_effect = [False, True, True]
        window.evaluate_js.return_value = probe_js(connected=False)
        result: dict[str, object] = {}
        returned = desktop.run_selftest(
            window, "get", result=result, timeout=1.0,
            clock=lambda: 0.0, sleep=lambda _seconds: None)
        self.assertEqual(returned["error"], "window closed")
        self.assertFalse(returned["ok"])
        window.evaluate_js.assert_called_once_with(desktop.SELFTEST_PROBE_JS)
        window.destroy.assert_not_called()

    def test_d43_wait_close_exits_on_close_hash_then_destroys_open_window(self):
        window = mock.MagicMock()
        window.events.closed.is_set.return_value = False
        window.evaluate_js.side_effect = ["", "#close"]
        desktop.wait_close(window)
        self.assertEqual(window.evaluate_js.call_args_list,
                         [mock.call("location.hash"), mock.call("location.hash")])
        window.destroy.assert_called_once_with()

    def test_d44_wait_close_does_not_touch_already_closed_window(self):
        window = mock.MagicMock()
        window.events.closed.is_set.return_value = True
        desktop.wait_close(window)
        window.evaluate_js.assert_not_called()
        window.destroy.assert_not_called()

    def test_d46_classify_port_marks_bad_status_line_as_other(self):
        opener = mock.MagicMock(
            side_effect=http.client.BadStatusLine("SSH-2.0"))
        occupant = desktop.classify_port(8766, opener=opener)
        self.assertEqual(occupant.kind, "other")

    def test_d48_default_opener_bypasses_proxy_environment(self):
        class PingHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps(
                    {"tool": "dictbee-cli", "model": "small"}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server, thread = start_local_http(PingHandler)
        try:
            port = server.server_address[1]
            with mock.patch.dict(os.environ, {
                "http_proxy": "http://127.0.0.1:9",
                "HTTP_PROXY": "http://127.0.0.1:9",
                "all_proxy": "http://127.0.0.1:9",
                "ALL_PROXY": "http://127.0.0.1:9",
                "no_proxy": "",
                "NO_PROXY": "",
            }), mock.patch.object(urllib.request, "proxy_bypass",
                                  return_value=False):
                occupant = desktop.classify_port(port)
            self.assertEqual(occupant.kind, "dictbee")
            self.assertEqual(occupant.detail, "model=small")
        finally:
            stop_local_http(server, thread)

    def test_d49_default_opener_does_not_follow_redirects(self):
        class TargetHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps(
                    {"tool": "dictbee-cli", "model": "small"}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        class RedirectHandler(http.server.BaseHTTPRequestHandler):
            target_port = 0

            def do_GET(self):
                self.send_response(302)
                self.send_header(
                    "Location",
                    f"http://127.0.0.1:{self.target_port}/api/ping")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, format, *args):
                pass

        target_server, target_thread = start_local_http(TargetHandler)
        redirect_server = None
        redirect_thread = None
        try:
            RedirectHandler.target_port = target_server.server_address[1]
            redirect_server, redirect_thread = start_local_http(RedirectHandler)
            with mock.patch.dict(os.environ, {
                "http_proxy": "",
                "HTTP_PROXY": "",
                "all_proxy": "",
                "ALL_PROXY": "",
                "no_proxy": "*",
                "NO_PROXY": "*",
            }):
                occupant = desktop.classify_port(
                    redirect_server.server_address[1])
            self.assertEqual(occupant.kind, "other")
        finally:
            if redirect_server is not None:
                stop_local_http(redirect_server, redirect_thread)
            stop_local_http(target_server, target_thread)

    def test_d50_classify_port_reads_at_most_4096_bytes(self):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = b'{"tool":"dictbee-cli","model":"small"}'
        opener = mock.MagicMock(return_value=response)
        occupant = desktop.classify_port(8766, opener=opener)
        self.assertEqual(occupant.kind, "dictbee")
        response.read.assert_called_once_with(4096)

    def test_d51_run_selftest_storage_exception_is_reported_not_raised(self):
        window = mock.MagicMock()
        window.events.loaded.wait.return_value = True
        window.events.closed.is_set.return_value = False
        window.evaluate_js.side_effect = [
            probe_js(connected=True),
            RuntimeError("boom"),
        ]
        result: dict[str, object] = {}
        stderr = io.StringIO()
        try:
            with contextlib.redirect_stderr(stderr):
                returned = desktop.run_selftest(
                    window, "set", result=result, timeout=1.0,
                    clock=lambda: 0.0, sleep=lambda _seconds: None)
        except Exception as exc:
            self.fail(f"storage 阶段异常逃出 run_selftest：{exc!r}")
        self.assertIn("storage failed", returned["error"])
        self.assertIs(returned["persisted"], False)
        self.assertIs(returned["ok"], False)
        self.assertNotIn("Traceback", stderr.getvalue())
        window.destroy.assert_called_once_with()

    def test_d67_selftest_set_reports_storage_read_back_mismatch(self):
        window = mock.MagicMock()
        window.events.loaded.wait.return_value = True
        window.events.closed.is_set.return_value = False
        window.evaluate_js.side_effect = [
            probe_js(connected=True),
            None,
        ]
        result: dict[str, object] = {}
        returned = desktop.run_selftest(
            window, "set", result=result, timeout=1.0,
            clock=lambda: 0.0, sleep=lambda _seconds: None)

        self.assertTrue(returned["error"].startswith("storage read-back mismatch"))
        self.assertIs(result["persisted"], False)
        self.assertIs(result["ok"], False)
        window.destroy.assert_called_once_with()

    def test_d68_selftest_get_treats_missing_value_as_expected_failure(self):
        window = mock.MagicMock()
        window.events.loaded.wait.return_value = True
        window.events.closed.is_set.return_value = False
        window.evaluate_js.side_effect = [
            probe_js(connected=True),
            None,
        ]
        result: dict[str, object] = {}
        returned = desktop.run_selftest(
            window, "get", result=result, timeout=1.0,
            clock=lambda: 0.0, sleep=lambda _seconds: None)

        self.assertIsNone(returned["error"])
        self.assertIs(result["persisted"], False)
        self.assertIs(result["ok"], False)
        window.destroy.assert_called_once_with()

    def test_d52_request_stop_waits_for_shown_before_destroy(self):
        state = desktop._RunState()
        window = mock.MagicMock()
        window.events.shown.is_set.return_value = False
        window.events.shown.wait.return_value = True
        window.events.closed.is_set.return_value = False
        state.window = window
        thread_class = mock.MagicMock()

        with mock.patch.object(desktop.threading, "Thread", thread_class):
            state.request_stop(15)

        self.assertEqual(state.signum, 15)
        window.destroy.assert_not_called()
        thread_class.assert_called_once()
        call = thread_class.call_args
        self.assertIs(call.kwargs.get("daemon"), True)
        target = call.kwargs["target"]
        target(*call.kwargs.get("args", ()))
        window.events.shown.wait.assert_called_once_with(20)
        window.destroy.assert_called_once_with()

    def test_d69_deferred_destroy_failure_is_reported_without_raising(self):
        window = mock.MagicMock()
        window.events.shown.wait.return_value = True
        window.events.closed.is_set.return_value = False
        window.destroy.side_effect = RuntimeError("boom")
        logs: list[str] = []

        with mock.patch.object(desktop, "eprint", side_effect=logs.append):
            desktop._destroy_after_shown(window)

        window.events.shown.wait.assert_called_once_with(20)
        window.destroy.assert_called_once_with()
        self.assertTrue(
            any("deferred destroy failed" in line for line in logs), logs)


class DesktopMainFlowTest(unittest.TestCase):
    """D29–D39、D42、D47、D53–D59：main 的服务、窗口、信号与自检协作契约。"""

    def install_main_mocks(self, stack, *, tmp, web_dir=WEB_DIR,
                           make_server_side_effect=None):
        tmp = Path(tmp)
        fake_window = mock.MagicMock()
        fake_window.events.loaded.wait.return_value = True
        fake_window.events.closed.is_set.return_value = False
        fake_webview = mock.MagicMock()
        fake_webview.create_window.return_value = fake_window
        job_manager = stack.enter_context(mock.patch.object(
            desktop, "JobManager"))
        manager = job_manager.return_value
        fake_server = mock.MagicMock()
        fake_server.server_address = ("127.0.0.1", 8766)
        thread_class = mock.MagicMock()
        thread_class.return_value.daemon = True
        logs: list[str] = []
        stderr = io.StringIO()

        install_sigterm = stack.enter_context(mock.patch.object(
            desktop, "_install_sigterm"))
        data_dir = stack.enter_context(mock.patch.object(
            desktop, "data_dir", return_value=tmp))
        stack.enter_context(mock.patch.object(
            desktop, "attach_log_streams", return_value=tmp / "desktop.log"))
        redirect_fds = stack.enter_context(mock.patch.object(
            desktop, "_redirect_fd_streams", return_value=None))
        stack.enter_context(mock.patch.object(
            desktop, "_webview", return_value=fake_webview))
        stack.enter_context(mock.patch.object(
            desktop, "apply_hf_env", return_value=tmp / "hf"))
        make_server = stack.enter_context(mock.patch.object(
            desktop, "make_server", return_value=fake_server,
            side_effect=make_server_side_effect))
        resolve_web_dir = stack.enter_context(mock.patch.object(
            desktop, "resolve_web_dir", return_value=web_dir))
        stack.enter_context(mock.patch.object(
            desktop.threading, "Thread", thread_class))
        eprint = stack.enter_context(mock.patch.object(
            desktop, "eprint", side_effect=logs.append))
        stack.enter_context(contextlib.redirect_stderr(stderr))
        stack.enter_context(mock.patch.object(desktop.os, "umask"))
        return SimpleNamespace(
            tmp=tmp, fake_window=fake_window, fake_webview=fake_webview,
            manager=manager, job_manager=job_manager, fake_server=fake_server,
            thread_class=thread_class, redirect_fds=redirect_fds, logs=logs,
            stderr=stderr,
            install_sigterm=install_sigterm, data_dir=data_dir,
            make_server=make_server,
            resolve_web_dir=resolve_web_dir, eprint=eprint)

    def install_selftest_thread_factory(self, stack):
        def thread_factory(*, target=None, args=(), kwargs=None,
                           daemon=False, **other):
            if target is desktop.run_selftest:
                return _REAL_THREAD(target=target, args=args,
                                    kwargs=kwargs or {}, daemon=daemon)
            fake_thread = mock.MagicMock()
            fake_thread.daemon = daemon
            return fake_thread

        return stack.enter_context(mock.patch.object(
            desktop.threading, "Thread", side_effect=thread_factory))

    def test_d29_main_normal_path_builds_server_and_window_then_cleans_up(self):
        argv = ["--web-dir", str(WEB_DIR)]
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            cleanup_order: list[str] = []
            harness.fake_server.shutdown.side_effect = (
                lambda: cleanup_order.append("shutdown"))
            harness.fake_server.server_close.side_effect = (
                lambda: cleanup_order.append("server_close"))
            harness.manager.cleanup_tmp.side_effect = (
                lambda: cleanup_order.append("cleanup_tmp"))
            return_code = desktop.main(argv)

            self.assertEqual(return_code, 0)
            harness.job_manager.assert_called_once_with(
                model="small", model_dir=None)
            harness.make_server.assert_called_once_with(
                harness.manager, "127.0.0.1", 8766, web_dir=WEB_DIR)
            thread_targets = [call.kwargs["target"]
                              for call in harness.thread_class.call_args_list
                              if "target" in call.kwargs]
            self.assertIn(harness.manager.worker_loop, thread_targets)
            self.assertIn(harness.fake_server.serve_forever, thread_targets)
            self.assertGreaterEqual(len(harness.thread_class.call_args_list), 2)
            for call in harness.thread_class.call_args_list:
                self.assertIs(call.kwargs.get("daemon"), True)
            expected_url = "http://127.0.0.1:8766/?cliPort=8766&desktop=1"
            settings_call = mock.call.settings.__setitem__("ALLOW_DOWNLOADS", True)
            file_urls_call = mock.call.settings.__setitem__("ALLOW_FILE_URLS", False)
            create_call = mock.call.create_window(
                APP_NAME, expected_url, width=1180, height=820,
                min_size=(1024, 680), resizable=True)
            self.assertIn(settings_call, harness.fake_webview.mock_calls)
            self.assertIn(file_urls_call, harness.fake_webview.mock_calls)
            self.assertIn(create_call, harness.fake_webview.mock_calls)
            self.assertLess(harness.fake_webview.mock_calls.index(settings_call),
                            harness.fake_webview.mock_calls.index(create_call))
            self.assertLess(harness.fake_webview.mock_calls.index(file_urls_call),
                            harness.fake_webview.mock_calls.index(create_call))
            harness.fake_webview.create_window.assert_called_once_with(
                APP_NAME, expected_url, width=1180, height=820,
                min_size=(1024, 680), resizable=True)
            harness.fake_webview.start.assert_called_once_with(
                private_mode=False, debug=False)
            start_kwargs = harness.fake_webview.start.call_args.kwargs
            self.assertNotIn("func", start_kwargs)
            self.assertNotIn("storage_path", start_kwargs)
            self.assertEqual(cleanup_order, ["shutdown", "server_close", "cleanup_tmp"])

    def test_d30_main_missing_web_dir_shows_build_page_without_server(self):
        argv = ["--web-dir", str(WEB_DIR)]
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp, web_dir=None)
            stack.enter_context(mock.patch.object(
                desktop.sys, "frozen", False, create=True))
            return_code = desktop.main(argv)

            self.assertEqual(return_code, 2)
            harness.make_server.assert_not_called()
            harness.job_manager.assert_not_called()
            harness.fake_webview.create_window.assert_called_once()
            call = harness.fake_webview.create_window.call_args
            self.assertEqual(call.args, (APP_NAME,))
            self.assertIn("html", call.kwargs)
            self.assertIn("VITE_BASE=/ pnpm build", call.kwargs["html"])
            self.assertEqual(call.kwargs["width"], 600)
            self.assertEqual(call.kwargs["height"], 400)
            self.assertFalse(call.kwargs["resizable"])
            harness.fake_webview.start.assert_called_once_with(
                private_mode=False, debug=False)

    def test_d31_main_invalid_web_dir_shows_message_without_server(self):
        message = "目录不存在"
        argv = ["--web-dir", "/bad/path"]
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            harness.resolve_web_dir.side_effect = ValueError(message)
            return_code = desktop.main(argv)

            self.assertEqual(return_code, 2)
            harness.make_server.assert_not_called()
            harness.fake_webview.create_window.assert_called_once()
            page = harness.fake_webview.create_window.call_args.kwargs["html"]
            self.assertIn(message, page)
            harness.fake_webview.start.assert_called_once_with(
                private_mode=False, debug=False)

    def test_d32_main_busy_dictbee_port_shows_dictbee_page_and_cleans_up(self):
        harness_context = None
        def make_server_failure(*args, **kwargs):
            raise OSError(errno.EADDRINUSE, "address already in use")

        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(
                stack, tmp=raw_tmp, make_server_side_effect=make_server_failure)
            stack.enter_context(mock.patch.object(
                desktop, "classify_port",
                return_value=Occupant("dictbee", "model=small")))
            return_code = desktop.main([])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertTrue(any(
                "port 8766 busy (dictbee" in line for line in harness.logs),
                harness.logs)
            self.assertIn("另一个 DictBee", page)
            self.assertIn("model=small", page)
            harness.fake_webview.start.assert_called_once_with(
                private_mode=False, debug=False)
            harness.manager.cleanup_tmp.assert_called_once_with()

    def test_d33_main_busy_other_port_shows_other_program_page(self):
        def make_server_failure(*args, **kwargs):
            raise OSError(errno.EADDRINUSE, "address already in use")

        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(
                stack, tmp=raw_tmp, make_server_side_effect=make_server_failure)
            stack.enter_context(mock.patch.object(
                desktop, "classify_port",
                return_value=Occupant("other", "HTTP 404")))
            return_code = desktop.main([])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertTrue(any(
                "port 8766 busy (other" in line for line in harness.logs),
                harness.logs)
            self.assertIn("其他程序", page)
            self.assertIn("lsof -nP -iTCP:8766 -sTCP:LISTEN", page)
            harness.manager.cleanup_tmp.assert_called_once_with()

    def test_d34_main_non_busy_server_oserror_uses_generic_failure_page(self):
        def make_server_failure(*args, **kwargs):
            raise OSError(errno.EACCES, "Permission denied")

        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(
                stack, tmp=raw_tmp, make_server_side_effect=make_server_failure)
            return_code = desktop.main([])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertIn("Traceback", harness.stderr.getvalue())
            self.assertIn("PermissionError", page)
            self.assertIn("Permission denied", page)
            self.assertIn("启动失败", page)
            harness.manager.cleanup_tmp.assert_called_once_with()

    def test_d35_main_sigterm_after_window_creation_returns_143_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))
            cleanup_order: list[str] = []
            harness.fake_server.shutdown.side_effect = (
                lambda: cleanup_order.append("shutdown"))
            harness.fake_server.server_close.side_effect = (
                lambda: cleanup_order.append("server_close"))
            harness.manager.cleanup_tmp.side_effect = (
                lambda: cleanup_order.append("cleanup_tmp"))

            def start_and_signal(*args, **kwargs):
                handlers[0](15)

            harness.fake_webview.start.side_effect = start_and_signal
            return_code = desktop.main([])

            self.assertEqual(return_code, 143)
            harness.fake_window.destroy.assert_called_once_with()
            harness.fake_webview.start.assert_called_once()
            self.assertEqual(cleanup_order,
                             ["shutdown", "server_close", "cleanup_tmp"])

    def test_d36_main_sigterm_before_window_creation_skips_webview(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))
            cleanup_order: list[str] = []
            harness.fake_server.shutdown.side_effect = (
                lambda: cleanup_order.append("shutdown"))
            harness.fake_server.server_close.side_effect = (
                lambda: cleanup_order.append("server_close"))
            harness.manager.cleanup_tmp.side_effect = (
                lambda: cleanup_order.append("cleanup_tmp"))

            def make_server_and_signal(*args, **kwargs):
                handlers[0](15)
                return harness.fake_server

            harness.make_server.side_effect = make_server_and_signal
            return_code = desktop.main([])

            self.assertEqual(return_code, 143)
            harness.fake_webview.create_window.assert_not_called()
            harness.fake_webview.start.assert_not_called()
            self.assertEqual(cleanup_order,
                             ["shutdown", "server_close", "cleanup_tmp"])

    def test_d37_main_webview_start_failure_logs_and_cleans_up_without_second_start(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            harness.fake_webview.start.side_effect = RuntimeError(
                "start must run on main thread")
            cleanup_order: list[str] = []
            harness.fake_server.shutdown.side_effect = (
                lambda: cleanup_order.append("shutdown"))
            harness.fake_server.server_close.side_effect = (
                lambda: cleanup_order.append("server_close"))
            harness.manager.cleanup_tmp.side_effect = (
                lambda: cleanup_order.append("cleanup_tmp"))
            return_code = desktop.main([])

            self.assertEqual(return_code, 1)
            self.assertIn("start must run on main thread",
                          harness.stderr.getvalue())
            harness.fake_webview.create_window.assert_called_once_with(
                APP_NAME, "http://127.0.0.1:8766/?cliPort=8766&desktop=1",
                width=1180, height=820, min_size=(1024, 680), resizable=True)
            harness.fake_webview.start.assert_called_once_with(
                private_mode=False, debug=False)
            self.assertEqual(cleanup_order,
                             ["shutdown", "server_close", "cleanup_tmp"])

    def test_d38_main_selftest_set_writes_successful_result_and_closes_window(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp)
            self.install_selftest_thread_factory(stack)
            harness.fake_window.evaluate_js.side_effect = [
                probe_js(connected=False),
                probe_js(connected=True),
                "1",
            ]
            return_code = desktop.main(["--selftest", "set"])
            report = json.loads(
                (tmp / "logs" / "selftest.json").read_text(encoding="utf-8"))

            self.assertEqual(return_code, 0)
            self.assertTrue(harness.fake_webview.create_window.call_args.args[1]
                            .endswith("#/import"))
            self.assertEqual(report["phase"], "set")
            self.assertIs(report["ok"], True)
            self.assertIs(report["connected"], True)
            self.assertIs(report["persisted"], True)
            self.assertEqual(report["title"], "DictBee")
            self.assertEqual(report["state"], "ready")
            self.assertEqual(report["chip"], "CLI 已连接")
            self.assertIsNotNone(report["elapsed_ms"])
            self.assertIsNone(report["error"])
            self.assertIn("url", report)
            harness.fake_window.destroy.assert_called_once_with()

    def test_d39_main_selftest_get_without_persisted_value_fails(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp)
            self.install_selftest_thread_factory(stack)
            harness.fake_window.evaluate_js.side_effect = [
                probe_js(connected=True),
                None,
            ]
            return_code = desktop.main(["--selftest", "get"])
            report = json.loads(
                (tmp / "logs" / "selftest.json").read_text(encoding="utf-8"))

            self.assertEqual(return_code, 1)
            self.assertIs(report["ok"], False)
            self.assertIs(report["connected"], True)
            self.assertIs(report["persisted"], False)
            harness.fake_window.destroy.assert_called_once_with()

    def test_d42_main_selftest_uses_actual_server_port_in_url(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp)
            harness.fake_server.server_address = ("127.0.0.1", 9123)
            self.install_selftest_thread_factory(stack)
            harness.fake_window.evaluate_js.side_effect = [
                probe_js(connected=True), "1",
            ]
            return_code = desktop.main(["--selftest", "set", "--port", "9123"])
            report = json.loads(
                (tmp / "logs" / "selftest.json").read_text(encoding="utf-8"))

            self.assertEqual(return_code, 0)
            self.assertEqual(
                report["url"],
                "http://127.0.0.1:9123/?cliPort=9123&desktop=1#/import")
            self.assertTrue(harness.fake_webview.create_window.call_args.args[1]
                            .endswith("#/import"))

    def test_d45_module_import_does_not_require_installed_webview(self):
        command = ("import sys; sys.modules['webview']=None; "
                   "import dictbee_cli.desktop")
        completed = subprocess.run(
            [Path.cwd() / ".venv" / "bin" / "python", "-c", command],
            cwd=Path.cwd(), env=os.environ.copy(), text=True,
            capture_output=True, timeout=10)
        self.assertEqual(completed.returncode, 0,
                         f"stdout={completed.stdout}\nstderr={completed.stderr}")

    def test_d47_main_help_returns_zero(self):
        stdout = io.StringIO()
        with mock.patch.object(desktop.os, "umask"), \
             contextlib.redirect_stdout(stdout):
            return_code = desktop.main(["--help"])
        self.assertEqual(return_code, 0)
        self.assertIn("dictbee-desktop", stdout.getvalue())

    def test_d53_sigterm_during_error_page_returns_143(self):
        def make_server_failure(*args, **kwargs):
            raise OSError(errno.EADDRINUSE, "address already in use")

        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(
                stack, tmp=raw_tmp,
                make_server_side_effect=make_server_failure)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))
            harness.fake_window.events.shown.is_set.return_value = True
            stack.enter_context(mock.patch.object(
                desktop, "classify_port",
                return_value=Occupant("other", "HTTP 404")))

            def start_and_signal(*args, **kwargs):
                handlers[0](15)

            harness.fake_webview.start.side_effect = start_and_signal
            return_code = desktop.main([])

            self.assertEqual(return_code, 143)
            harness.fake_window.destroy.assert_called_once_with()
            harness.fake_webview.create_window.assert_called_once()
            harness.fake_webview.start.assert_called_once()

    def test_d54_data_dir_failure_uses_generic_page_without_unbound_log_path(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(stack, tmp=raw_tmp)
            harness.data_dir.side_effect = RuntimeError("no home")
            try:
                return_code = desktop.main([])
            except Exception as exc:
                self.fail(f"data_dir 异常应被 main 兜底，实际逃出：{exc!r}")
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertIn("DictBee 启动失败", page)
            self.assertIn("RuntimeError", page)
            self.assertIn("no home", page)
            self.assertNotIn("UnboundLocalError", harness.stderr.getvalue())
            self.assertNotIn("UnboundLocalError", page)

    def test_d55_log_dir_symlink_is_rejected_with_generic_page(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            real_dir = tmp / "real"
            real_dir.mkdir()
            link = tmp / "link"
            link.symlink_to(real_dir, target_is_directory=True)
            harness = self.install_main_mocks(stack, tmp=tmp)
            return_code = desktop.main(["--log-dir", str(link)])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertIn("符号链接", page)
            harness.make_server.assert_not_called()

    def test_d56_main_sets_private_umask(self):
        umask = mock.MagicMock()
        with mock.patch.object(desktop.os, "umask", umask), \
             contextlib.redirect_stdout(io.StringIO()):
            return_code = desktop.main(["--help"])
        self.assertEqual(return_code, 0)
        umask.assert_called_once_with(0o077)

    def test_d57_start_webview_helper_is_the_only_webview_start_call(self):
        fake_webview = mock.MagicMock()
        with mock.patch.object(desktop, "_webview", return_value=fake_webview):
            desktop._start_webview(debug=True)
        fake_webview.start.assert_called_once_with(
            private_mode=False, debug=True)

        def is_webview_start(node):        # webview.start(…) 或 _webview().start(…)；Thread().start() 不算
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "start"):
                return False
            recv = node.func.value
            if isinstance(recv, ast.Name):
                return recv.id == "webview"
            return isinstance(recv, ast.Call) and isinstance(recv.func, ast.Name) and recv.func.id == "_webview"

        tree = ast.parse(inspect.getsource(desktop))   # AST 只看 Call 节点：docstring 是 Constant，天然不计入
        helper = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "_start_webview")
        inside_helper = set(ast.walk(helper))
        self.assertEqual([n.lineno for n in ast.walk(tree) if is_webview_start(n) and n not in inside_helper], [])

    def test_d58_debug_help_mentions_development_only(self):
        executable = CLI_ROOT / ".venv" / "bin" / "dictbee-desktop"
        completed = subprocess.run(
            [executable, "--help"], cwd=CLI_ROOT, env=os.environ.copy(),
            text=True, capture_output=True, timeout=10)
        self.assertEqual(completed.returncode, 0,
                         f"stdout={completed.stdout}\nstderr={completed.stderr}")
        self.assertIn("--debug", completed.stdout)
        self.assertIn("仅开发", completed.stdout)

    def test_d59_pending_sigterm_skips_error_page_and_returns_143(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp, web_dir=None)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))

            def data_dir_and_signal():
                handlers[0](15)
                return tmp

            harness.data_dir.side_effect = data_dir_and_signal
            return_code = desktop.main([])

            self.assertEqual(return_code, 143)
            harness.fake_webview.create_window.assert_not_called()
            harness.fake_webview.start.assert_not_called()

    def test_d65_main_uses_fd_log_path_when_stream_attachment_is_unavailable(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp, web_dir=None)
            stack.enter_context(mock.patch.object(
                desktop, "attach_log_streams", return_value=None))
            expected_log = tmp / "desktop.log"
            harness.redirect_fds.return_value = expected_log
            harness.resolve_web_dir.return_value = None
            return_code = desktop.main(["--log-dir", str(tmp)])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 2)
            self.assertIn(str(expected_log), page)
            harness.redirect_fds.assert_called_once_with(tmp)

    def test_d66_sigterm_during_error_page_creation_skips_wait_thread(self):
        def make_server_failure(*args, **kwargs):
            raise OSError(errno.EADDRINUSE, "address already in use")

        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            harness = self.install_main_mocks(
                stack, tmp=raw_tmp,
                make_server_side_effect=make_server_failure)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))
            harness.fake_window.events.shown.is_set.return_value = True
            stack.enter_context(mock.patch.object(
                desktop, "classify_port",
                return_value=Occupant("other", "HTTP 404")))
            harness.fake_webview.create_window.side_effect = (
                lambda *args, **kwargs:
                    (handlers[0](15), harness.fake_window)[1])
            return_code = desktop.main([])
            wait_close_threads = [
                call for call in harness.thread_class.call_args_list
                if call.kwargs.get("target") is desktop.wait_close
            ]

            self.assertEqual(return_code, 143)
            harness.fake_webview.create_window.assert_called_once()
            harness.fake_webview.start.assert_not_called()
            self.assertEqual(wait_close_threads, [])

    def test_d70_redirect_fd_streams_reconfigures_streams_and_swallows_value_error(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            path = log_dir / "desktop.log"
            for reconfigure_raises in (False, True):
                with self.subTest(reconfigure_raises=reconfigure_raises):
                    fake_stdout = mock.MagicMock()
                    fake_stderr = mock.MagicMock()
                    if reconfigure_raises:
                        fake_stdout.reconfigure.side_effect = ValueError("unsupported")
                        fake_stderr.reconfigure.side_effect = ValueError("unsupported")
                    with mock.patch.object(desktop.os, "dup2") as dup2, \
                         mock.patch.object(desktop.os, "fstat"), \
                         mock.patch.object(desktop.sys, "stdout", fake_stdout), \
                         mock.patch.object(desktop.sys, "stderr", fake_stderr):
                        returned = desktop._redirect_fd_streams(log_dir, frozen=True)

                    self.assertEqual(returned, path)
                    self.assertEqual(dup2.call_count, 2)
                    fake_stdout.reconfigure.assert_called_once_with(
                        line_buffering=True, encoding="utf-8", errors="replace")
                    fake_stderr.reconfigure.assert_called_once_with(
                        line_buffering=True, encoding="utf-8", errors="replace")

    def test_d71_redirect_fd_streams_propagates_open_failure_to_generic_page(self):
        with tempfile.TemporaryDirectory() as raw_dir:
            log_dir = Path(raw_dir)
            with mock.patch.object(desktop.os, "fstat"), \
                 mock.patch.object(desktop.os, "dup2") as dup2, \
                 mock.patch.object(
                     desktop.os, "open",
                     side_effect=PermissionError("log directory is not writable")):
                with self.assertRaises(PermissionError):
                    desktop._redirect_fd_streams(log_dir, frozen=True)
            dup2.assert_not_called()

        with tempfile.TemporaryDirectory() as raw_dir, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_dir)
            real_redirect_fds = desktop._redirect_fd_streams
            harness = self.install_main_mocks(stack, tmp=tmp, web_dir=None)
            stack.enter_context(mock.patch.object(
                desktop, "_redirect_fd_streams", real_redirect_fds))
            stack.enter_context(mock.patch.object(
                desktop, "attach_log_streams", return_value=None))
            stack.enter_context(mock.patch.object(
                desktop.sys, "frozen", True, create=True))
            stack.enter_context(mock.patch.object(
                desktop.os, "open",
                side_effect=PermissionError("log directory is not writable")))
            harness.resolve_web_dir.return_value = None

            return_code = desktop.main(["--log-dir", str(tmp)])
            page = harness.fake_webview.create_window.call_args.kwargs["html"]

            self.assertEqual(return_code, 1)
            self.assertIn("DictBee 启动失败", page)
            self.assertIn("PermissionError", page)


    def test_d72_main_selftest_sigterm_during_window_returns_143_and_writes_report(self):
        with tempfile.TemporaryDirectory() as raw_tmp, \
             contextlib.ExitStack() as stack:
            tmp = Path(raw_tmp)
            harness = self.install_main_mocks(stack, tmp=tmp)
            self.install_selftest_thread_factory(stack)
            handlers: list[object] = []
            harness.install_sigterm.side_effect = (
                lambda handler: handlers.append(handler))
            start_entered = threading.Event()
            signal_handled = threading.Event()

            def probe_after_sigterm(js):
                start_entered.set()
                signal_handled.wait(timeout=1)
                return probe_js(connected=False)

            def start_and_signal(*args, **kwargs):
                start_entered.set()
                handlers[0](15)
                harness.fake_window.events.closed.is_set.return_value = True
                signal_handled.set()

            harness.fake_window.evaluate_js.side_effect = probe_after_sigterm
            harness.fake_webview.start.side_effect = start_and_signal
            return_code = desktop.main(["--selftest", "set"])
            report = json.loads(
                (tmp / "logs" / "selftest.json").read_text(encoding="utf-8"))

            self.assertEqual(return_code, 143)
            self.assertIs(report["ok"], False)
            self.assertEqual(report["error"], "window closed")
            harness.fake_webview.start.assert_called_once()


if __name__ == "__main__":
    unittest.main()
