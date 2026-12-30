"""serve 纯逻辑 + HTTP 层单测（mvp.md §4.5）。不含 ASR：任务执行链路由真机 e2e 验证。

运行：cd cli && .venv/bin/python -m unittest tests.test_server -v
"""

import inspect
import http.client
import contextlib
import io
import json
import os
import signal
import socket
import tempfile
import threading
import time
import unittest
from unittest import mock
import urllib.error
import urllib.request
from pathlib import Path

from dictbee_cli import server
from dictbee_cli.server import JobManager, make_server, parse_multipart
from dictbee_cli.split import Word
from tests.fingerprint_vectors import WAV_FINGERPRINT, wav_bytes

FAKE_PAYLOAD = {
    "format": "dictbee.sentences", "version": 2,
    "generator": {"tool": "test", "toolVersion": "0", "engine": "faster-whisper",
                  "model": "small", "language": "en", "device": "cpu", "computeType": "int8"},
    "media": {"fileName": "a.mp4", "durationMs": 1000, "sizeBytes": 8},
    "options": {"pauseSplitMs": 900, "padStartMs": 150, "maxWords": 30, "maxSec": 20,
                "minWords": 3, "dropLowConf": True},
    "sentences": [{"index": 0, "startMs": 0, "endMs": 500, "text": "hi", "source": "asr"}],
}

MP_BODY = (
    b"--XBOUND\r\n"
    b'Content-Disposition: form-data; name="file"; filename="les1.mp4"\r\n'
    b"Content-Type: video/mp4\r\n\r\n"
    b"\x00\x01binary\xff\xfe\x0d\x0aDATA\r\n"
    b"--XBOUND\r\n"
    b'Content-Disposition: form-data; name="pauseSplitMs"\r\n\r\n'
    b"700\r\n"
    b"--XBOUND\r\n"
    b'Content-Disposition: form-data; name="maxWords"\r\n\r\n'
    b"25\r\n"
    b"--XBOUND--\r\n"
)


class MultipartTest(unittest.TestCase):
    def test_parse_file_and_params(self):
        parts = parse_multipart("multipart/form-data; boundary=XBOUND", MP_BODY)
        self.assertEqual(parts["file"], ("les1.mp4", b"\x00\x01binary\xff\xfe\x0d\x0aDATA"))
        self.assertEqual(parts["pauseSplitMs"], (None, b"700"))
        self.assertEqual(parts["maxWords"], (None, b"25"))

    def test_missing_boundary_raises(self):
        with self.assertRaises(ValueError):
            parse_multipart("application/json", MP_BODY)


class JobLifecycleTest(unittest.TestCase):
    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.job = self.mgr.create("a.mp4", b"\x00data", {})
        self.mgr.model_name = "small"

    def test_queued_then_status_shape(self):
        st = self.mgr.status(self.job.id)
        self.assertEqual(st, {"phase": "queued", "pct": 0.0, "etaSec": None, "error": None})

    def test_progress_and_complete(self):
        self.mgr.begin(self.job)
        self.assertEqual(self.mgr.status(self.job.id)["phase"], "decode")
        self.job.t_start = time.monotonic()
        self.mgr.progress(self.job, seg_end_s=10.0, total_s=100.0)
        st = self.mgr.status(self.job.id)
        self.assertEqual(st["phase"], "transcribe")
        self.assertEqual(st["pct"], 10.0)
        self.assertIsNotNone(st["etaSec"])
        self.mgr.complete(self.job, FAKE_PAYLOAD)
        st = self.mgr.status(self.job.id)
        self.assertEqual((st["phase"], st["pct"], st["etaSec"]), ("done", 100.0, None))
        self.assertEqual(self.mgr.list_unfinished(), [])  # 终态不进「解析中」列表
        self.assertTrue(self.mgr.jobs[self.job.id].finished)

    def test_result_needs_done(self):
        code, obj = self.mgr.result(self.job.id)
        self.assertEqual(code, 409)
        self.assertIn("error", obj)

    def test_result_after_done_200_and_keeps_record(self):
        self.mgr.complete(self.job, FAKE_PAYLOAD)
        code, obj = self.mgr.result(self.job.id)
        self.assertEqual(code, 200)
        self.assertEqual(obj, FAKE_PAYLOAD)

    def test_cancel_queued_and_unknown_and_finished(self):
        code, obj = self.mgr.cancel(self.job.id)
        self.assertEqual((code, self.mgr.status(self.job.id)["phase"]), (200, "cancelled"))
        code, obj = self.mgr.cancel(self.job.id)
        self.assertEqual(code, 409)
        self.assertEqual(self.mgr.cancel("j404")[0], 404)
        self.assertEqual(self.mgr.result("j404")[0], 404)

    def test_fail_sets_error(self):
        self.mgr.begin(self.job)
        self.mgr.fail(self.job, "解码失败")
        self.assertEqual(self.mgr.status(self.job.id)["phase"], "error")
        code, obj = self.mgr.result(self.job.id)
        self.assertEqual(code, 409)
        self.assertIn("解码失败", obj["error"])

    def test_prune_after_24h(self):
        self.job.created -= 25 * 3600
        self.mgr.prune()
        self.assertIsNone(self.mgr.status(self.job.id))  # 过期 job 连记录一起清理


class JobArgsGuardTest(unittest.TestCase):
    """断句参数下界（maxWords ≥ 1 / maxSec > 0）：非法值入队前即拒，不留孤儿临时文件。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))

    def test_job_args_rejects_out_of_bounds(self):
        for params in ({"maxWords": "0"}, {"maxWords": "-1"}, {"maxSec": "0"}, {"maxSec": "-5"},
                       {"minWords": "0"}, {"pauseSplitMs": "0"}, {"pauseSplitMs": "-5"}, {"pauseSplitMs": "abc"},
                       {"padStartMs": "-1"}, {"padStartMs": "abc"}):
            with self.assertRaises(ValueError):
                self.mgr._job_args(params)

    def test_job_args_defaults_pass(self):
        a = self.mgr._job_args({})
        self.assertEqual((a.pause_split_ms, a.pad_start_ms, a.max_words), (900, 150, 30))
        self.assertEqual((a.max_sec, a.min_words, a.drop_low_conf), (20, 3, True))
        self.assertFalse(hasattr(a, "gap_ms"))
        self.assertEqual(a.pad_start_ms, 150)
        self.assertIsNone(a.initial_prompt)
        self.assertIsNone(a.hotwords)
        self.assertEqual(a.vad, "auto")

    def test_create_rejects_bad_params_without_tmp_file(self):
        for params in ({"maxWords": "0"}, {"maxSec": "0"}, {"maxWords": "abc"},
                       {"pauseSplitMs": "0"}, {"pauseSplitMs": "abc"}):
            with self.assertRaises(ValueError):
                self.mgr.create("a.mp4", b"\x00data", params)
        self.assertEqual(list(self.mgr.tmp_root.iterdir()), [])

    def test_pause_split_ms_form_param_passthrough(self):
        """serve parse 表单 pauseSplitMs → job args → 停顿优先断句参数（默认 900）。"""
        job = self.mgr.create("b.mp4", b"\x00data", {"pauseSplitMs": "1200"})
        self.assertEqual(job.args.pause_split_ms, 1200)

    def test_vad_form_param_mapping_and_invalid(self):
        """serve 表单 vad: 空/缺字段=auto；on/off 原样；非法值入口即拒。"""
        self.assertEqual(self.mgr._job_args({}).vad, "auto")
        self.assertEqual(self.mgr._job_args({"vad": ""}).vad, "auto")
        self.assertEqual(self.mgr._job_args({"vad": "  "}).vad, "auto")
        self.assertEqual(self.mgr._job_args({"vad": "on"}).vad, "on")
        self.assertEqual(self.mgr._job_args({"vad": " OFF "}).vad, "off")
        for bad in ("maybe", "true", "1"):
            with self.assertRaises(ValueError):
                self.mgr._job_args({"vad": bad})
        job = self.mgr.create("vad.mp4", b"\x00data", {"vad": "on"})
        self.assertEqual(job.args.vad, "on")

    def test_pad_start_prompt_hotwords_form_passthrough(self):
        """serve 表单 padStartMs/initialPrompt/hotwords 透传；空串/纯空白按缺省不传。"""
        job = self.mgr.create("c.mp4", b"\x00data", {"padStartMs": "200",
                                                     "initialPrompt": "Read like the textbook.",
                                                     "hotwords": "DictBee CTranslate2"})
        self.assertEqual(job.args.pad_start_ms, 200)
        self.assertEqual(job.args.initial_prompt, "Read like the textbook.")
        self.assertEqual(job.args.hotwords, "DictBee CTranslate2")
        blank = self.mgr.create("d.mp4", b"\x00data", {"padStartMs": "", "initialPrompt": "  ",
                                                       "hotwords": "\t"})
        self.assertEqual(blank.args.pad_start_ms, 150)  # 空串回默认
        self.assertIsNone(blank.args.initial_prompt)
        self.assertIsNone(blank.args.hotwords)

    def test_gap_ms_form_field_is_ignored(self):
        """v2 不读 gapMs；旧客户端若仍发送该字段，忽略而非入兼容分支。"""
        job = self.mgr.create("gap.mp4", b"\x00data", {"gapMs": "600"})
        self.assertFalse(hasattr(job.args, "gap_ms"))


class JobFingerprintTest(unittest.TestCase):
    def test_run_job_hashes_wav_with_sampled_fingerprint(self):
        mgr = JobManager(tmp_root=Path(self.enterContext(tempfile.TemporaryDirectory())))
        job = mgr.create("k6-big.wav", wav_bytes(), {})
        mgr.model = object()
        with mock.patch("dictbee_cli.server.transcribe_words",
                        return_value=([Word(0, 100, "hi", .9)], 1000)):
            mgr.run_job(job)
        status = mgr.status(job.id)
        self.assertEqual(status["phase"], "done")
        code, result = mgr.result(job.id)
        self.assertEqual(code, 200)
        self.assertEqual(result["media"]["fileHash"], f"sha256:{WAV_FINGERPRINT}")


class ResolveWebDirTest(unittest.TestCase):
    """静态站点目录解析：explicit --web-dir 优先，冻结包与仓库 dist 依次兜底。"""

    def test_explicit_dir_wins_over_frozen_bundle(self):
        with tempfile.TemporaryDirectory() as bundle, \
             tempfile.TemporaryDirectory() as repo:
            explicit = Path(bundle) / "a"
            explicit.mkdir()
            (explicit / "index.html").write_bytes(b"<html></html>")
            (Path(bundle) / "web" / "dist").mkdir(parents=True)
            with mock.patch.object(server.sys, "frozen", True, create=True), \
                 mock.patch.object(server.sys, "_MEIPASS", bundle, create=True), \
                 mock.patch.object(server, "__file__", str(Path(repo) / "cli" / "dictbee_cli" / "server.py")):
                self.assertEqual(server.resolve_web_dir(str(explicit)), explicit.resolve())

    def test_explicit_missing_or_file_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            file_path = Path(tmp) / "not-a-dir.html"
            file_path.write_bytes(b"")
            for explicit in (Path(tmp) / "missing", file_path):
                with self.assertRaises(ValueError) as cm:
                    server.resolve_web_dir(str(explicit))
                self.assertIn("--web-dir 不是目录：", str(cm.exception))

    def test_frozen_bundle_candidate_preferred_when_repo_missing(self):
        with tempfile.TemporaryDirectory() as bundle, \
             tempfile.TemporaryDirectory() as repo:
            bundled = Path(bundle) / "web" / "dist"
            bundled.mkdir(parents=True)
            (bundled / "index.html").write_bytes(b"<html></html>")
            with mock.patch.object(server.sys, "frozen", True, create=True), \
                 mock.patch.object(server.sys, "_MEIPASS", bundle, create=True), \
                 mock.patch.object(server, "__file__", str(Path(repo) / "cli" / "dictbee_cli" / "server.py")):
                self.assertEqual(server.resolve_web_dir(), bundled.resolve())

    def test_repo_dist_candidate_resolved(self):
        with tempfile.TemporaryDirectory() as repo:
            repo_dist = Path(repo) / "web" / "dist"
            repo_dist.mkdir(parents=True)
            (repo_dist / "index.html").write_bytes(b"<html></html>")
            with mock.patch.object(server.sys, "frozen", False, create=True), \
                 mock.patch.object(server, "__file__", str(Path(repo) / "cli" / "dictbee_cli" / "server.py")):
                self.assertEqual(server.resolve_web_dir(), repo_dist.resolve())

    def test_returns_none_when_no_candidate_exists(self):
        with tempfile.TemporaryDirectory() as bundle, \
             tempfile.TemporaryDirectory() as repo:
            with mock.patch.object(server.sys, "frozen", True, create=True), \
                 mock.patch.object(server.sys, "_MEIPASS", bundle, create=True), \
                 mock.patch.object(server, "__file__", str(Path(repo) / "cli" / "dictbee_cli" / "server.py")):
                self.assertIsNone(server.resolve_web_dir())

    def test_explicit_dir_without_index_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            noindex = Path(tmp) / "noindex"
            noindex.mkdir()
            with self.assertRaises(ValueError):
                server.resolve_web_dir(str(noindex))

    def test_auto_detection_skips_dist_without_index(self):
        with tempfile.TemporaryDirectory() as repo:
            repo_dist = Path(repo) / "web" / "dist"
            repo_dist.mkdir(parents=True)
            with mock.patch.object(server.sys, "frozen", False, create=True), \
                 mock.patch.object(server, "__file__", str(Path(repo) / "cli" / "dictbee_cli" / "server.py")):
                self.assertIsNone(server.resolve_web_dir())

    def test_unresolvable_home_is_value_error_and_main_exits_2(self):
        with self.assertRaises(ValueError):
            server.resolve_web_dir("~no-such-user-xyz/dist")
        with mock.patch.object(server, "make_server") as make_server_mock, \
             mock.patch.object(server, "JobManager") as job_manager_mock, \
             mock.patch.object(server.threading, "Thread"), \
             contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as cm:
                server.main(["--web-dir", "~no-such-user-xyz/dist"])
        self.assertEqual(cm.exception.code, 2)
        make_server_mock.assert_not_called()
        job_manager_mock.assert_not_called()


class StaticHostingTest(unittest.TestCase):
    """同源静态托管：MIME、安全拒绝、CORS 退化与 no-web-dir API 兼容。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.dist = self.root / "dist"
        self.index = b"<!doctype html><title>dictbee</title>"
        self.app_js = b"console.log('app');\n"
        self.nested = b"nested text\n"
        self.secret = b"top-secret\n"
        (self.dist / "assets").mkdir(parents=True)
        (self.dist / "sub").mkdir()
        (self.dist / "index.html").write_bytes(self.index)
        (self.dist / "assets" / "app.js").write_bytes(self.app_js)
        (self.dist / "assets" / "app.mjs").write_bytes(self.app_js)
        (self.dist / "style.css").write_bytes(b"body{color:#000}\n")
        (self.dist / "icon.svg").write_bytes(b"<svg/>")
        (self.dist / "f.woff2").write_bytes(b"woff2")
        (self.dist / "data.json").write_bytes(b'{"ok":true}')
        (self.dist / "bin.dat").write_bytes(b"\x00\x01binary\xff")
        (self.dist / "sub" / "nested.txt").write_bytes(self.nested)
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_bytes(self.secret)
        try:
            (self.dist / "assets" / "out.js").symlink_to(outside / "secret.txt")
            (self.dist / "assets" / "in.js").symlink_to(self.dist / "assets" / "app.js")
        except OSError:
            self.skipTest("本环境不支持创建符号链接")
        self.srv = make_server(self.mgr, "127.0.0.1", 0, web_dir=self.dist)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        server.Handler.timeout = 30

    def raw_get(self, path, headers=None, srv=None):
        return self.raw_request("GET", path, headers=headers, srv=srv)

    def raw_request(self, method, path, headers=None, srv=None):
        target = srv or self.srv
        conn = http.client.HTTPConnection(
            "127.0.0.1", target.server_address[1], timeout=5)
        try:
            conn.request(method, path, headers=headers or {})
            response = conn.getresponse()
            body = response.read()
            return response.status, dict(response.headers), body
        finally:
            conn.close()

    def socket_get(self, path="/", timeout=3.0):
        request = (
            f"GET {path} HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Connection: close\r\n\r\n"
        ).encode("ascii")
        sock = socket.create_connection(
            ("127.0.0.1", self.srv.server_address[1]), timeout=timeout)
        out = []
        closed = False
        try:
            sock.sendall(request)
            sock.settimeout(timeout)
            while True:
                try:
                    chunk = sock.recv(4096)
                except socket.timeout:
                    break
                except (ConnectionResetError, BrokenPipeError):
                    closed = True
                    break
                if not chunk:
                    closed = True
                    break
                out.append(chunk)
            if not closed:
                sock.settimeout(0.2)
                try:
                    closed = sock.recv(1) == b""
                except socket.timeout:
                    closed = False
        finally:
            sock.close()
        return b"".join(out), closed

    def test_root_serves_index_with_static_headers(self):
        status, headers, body = self.raw_get("/")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-cache")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["Content-Length"], str(len(self.index)))
        self.assertEqual(body, self.index)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertNotIn("Vary", headers)

    def test_index_html_serves_html(self):
        status, headers, body = self.raw_get("/index.html")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
        self.assertEqual(body, self.index)

    def test_js_mime_for_js_and_mjs(self):
        for path in ("/assets/app.js", "/assets/app.mjs"):
            with self.subTest(path=path):
                status, headers, _ = self.raw_get(path)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Type"], "text/javascript; charset=utf-8")

    def test_static_mime_types(self):
        expected = {
            "/style.css": "text/css; charset=utf-8",
            "/icon.svg": "image/svg+xml",
            "/data.json": "application/json; charset=utf-8",
            "/f.woff2": "font/woff2",
            "/bin.dat": "application/octet-stream",
        }
        for path, content_type in expected.items():
            with self.subTest(path=path):
                status, headers, _ = self.raw_get(path)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Type"], content_type)

    def test_query_string_is_ignored(self):
        status, _, body = self.raw_get("/index.html?v=1")
        self.assertEqual(status, 200)
        self.assertEqual(body, self.index)

    def test_percent_encoded_path_is_decoded(self):
        status, headers, body = self.raw_get("/%61ssets/app.js")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/javascript; charset=utf-8")
        self.assertEqual(body, self.app_js)

    def test_dot_and_empty_segments_are_filtered(self):
        for path in ("/./index.html", "//index.html"):
            with self.subTest(path=path):
                status, headers, body = self.raw_get(path)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
                self.assertEqual(body, self.index)

    def test_missing_file_is_plain_404_no_store(self):
        status, headers, body = self.raw_get("/nope.js")
        self.assertEqual(status, 404)
        self.assertTrue(headers["Content-Type"].startswith("text/plain"))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(body.decode("utf-8"), "未找到")
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_directory_paths_are_not_listed(self):
        for path in ("/assets", "/assets/", "/index.html/", "/sub/"):
            with self.subTest(path=path):
                status, _, body = self.raw_get(path)
                self.assertEqual(status, 404)
                self.assertNotIn("app.js", body.decode("utf-8"))
                self.assertNotIn("nested.txt", body.decode("utf-8"))

    def test_parent_segments_rejected(self):
        for path in ("/../outside/secret.txt", "/assets/../index.html"):
            with self.subTest(path=path):
                status, _, body = self.raw_get(path)
                self.assertEqual(status, 400)
                self.assertEqual(body.decode("utf-8"), "非法路径")
                self.assertNotIn("secret", body.decode("utf-8"))

    def test_encoded_parent_segments_rejected(self):
        for path in ("/%2e%2e/outside/secret.txt", "/..%2foutside%2fsecret.txt"):
            with self.subTest(path=path):
                status, _, body = self.raw_get(path)
                self.assertEqual(status, 400)
                self.assertEqual(body.decode("utf-8"), "非法路径")

    def test_nul_and_control_characters_rejected(self):
        for path in ("/index.html%00.js", "/%00", "/%0a"):
            with self.subTest(path=path):
                status, _, body = self.raw_get(path)
                self.assertEqual(status, 400)
                self.assertEqual(body.decode("utf-8"), "非法路径")

    def test_backslash_rejected(self):
        status, _, body = self.raw_get("/..%5coutside%5csecret.txt")
        self.assertEqual(status, 400)
        self.assertEqual(body.decode("utf-8"), "非法路径")

    def test_escaping_symlink_is_not_served(self):
        status, _, body = self.raw_get("/assets/out.js")
        self.assertEqual(status, 404)
        self.assertEqual(body.decode("utf-8"), "未找到")
        self.assertNotIn("secret", body.decode("utf-8"))

    def test_in_root_symlink_is_served(self):
        status, headers, body = self.raw_get("/assets/in.js")
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("text/javascript"))
        self.assertEqual(body, self.app_js)

    def test_api_paths_remain_json(self):
        for path in ("/api/nope", "/api"):
            with self.subTest(path=path):
                status, headers, body = self.raw_get(path)
                payload = json.loads(body)
                self.assertEqual(status, 404)
                self.assertIn("application/json", headers["Content-Type"])
                self.assertTrue(payload["error"].startswith("未知路径："))

    def test_same_loopback_origin_gets_no_cors(self):
        port = self.srv.server_address[1]
        status, headers, _ = self.raw_get(
            "/", headers={"Origin": f"http://127.0.0.1:{port}"})
        self.assertEqual(status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertNotIn("Vary", headers)

    def test_disallowed_origin_rejected_json(self):
        status, headers, body = self.raw_get(
            "/", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertTrue(json.loads(body)["error"].startswith("Origin 不被允许"))

    def test_without_web_dir_api_fallback_is_preserved(self):
        fallback = make_server(self.mgr, "127.0.0.1", 0)
        threading.Thread(target=fallback.serve_forever, daemon=True).start()
        try:
            for path in ("/", "/nope"):
                status, headers, body = self.raw_get(path, srv=fallback)
                self.assertEqual(status, 404)
                self.assertIn("application/json", headers["Content-Type"])
                self.assertEqual(json.loads(body)["error"], f"未知路径：{path}")
            status, _, body = self.raw_get("/api/ping", srv=fallback)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["tool"], "dictbee-cli")
        finally:
            fallback.shutdown()
            fallback.server_close()

    def test_post_root_remains_json_when_web_dir_present(self):
        status, headers, body = self.raw_request("POST", "/")
        self.assertEqual(status, 404)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertTrue(json.loads(body)["error"].startswith("未知路径："))

    def test_make_server_rejects_missing_web_dir(self):
        with self.assertRaises(ValueError) as cm:
            make_server(self.mgr, "127.0.0.1", 0, web_dir=Path("/nonexistent"))
        self.assertIn("web_dir 不是目录：", str(cm.exception))

    def test_make_server_rejects_dist_without_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty_dist = Path(tmp) / "dist"
            empty_dist.mkdir()
            with mock.patch.object(server, "ThreadingHTTPServer") as server_cls:
                with self.assertRaises(ValueError):
                    make_server(self.mgr, "127.0.0.1", 0, web_dir=empty_dist)
            server_cls.assert_not_called()

    def test_main_web_dir_validation_exits_before_server(self):
        with mock.patch.object(server, "make_server") as make_server_mock, \
             mock.patch.object(server, "JobManager") as job_manager_mock, \
             contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as cm:
                server.main(["--web-dir", "/nonexistent/x"])
        self.assertEqual(cm.exception.code, 2)
        make_server_mock.assert_not_called()
        job_manager_mock.assert_not_called()

    def test_missing_dist_prints_hint_without_same_origin_url(self):
        logs: list[str] = []
        fake_server = mock.MagicMock()
        fake_server.server_address = ("127.0.0.1", 0)
        with tempfile.TemporaryDirectory() as repo, \
             mock.patch.object(server.sys, "frozen", False, create=True), \
             mock.patch.object(server, "__file__",
                               str(Path(repo) / "cli" / "dictbee_cli" / "server.py")), \
             mock.patch.object(server, "JobManager") as job_manager_mock, \
             mock.patch.object(server, "make_server", return_value=fake_server) as make_server_mock, \
             mock.patch.object(server, "eprint", side_effect=logs.append):
            self.assertEqual(server.main([]), 0)
        manager = job_manager_mock.return_value
        self.assertIn(server.WEB_DIR_MISSING_HINT, logs)
        # WEB_DIR_MISSING_HINT 本身含「同源页面」说明文字；这里锁定唯一的同源短语
        # 只能来自提示，而任何监听行都不得带可打开的 cliPort URL。
        self.assertTrue(all("cliPort" not in line for line in logs))
        self.assertEqual([line for line in logs if "同源页面" in line],
                         [server.WEB_DIR_MISSING_HINT])
        self.assertIsNone(make_server_mock.call_args.kwargs["web_dir"])
        manager.cleanup_tmp.assert_called_once_with()

    def test_existing_dist_prints_same_origin_and_static_path(self):
        logs: list[str] = []
        fake_server = mock.MagicMock()
        fake_server.server_address = ("127.0.0.1", 0)
        with tempfile.TemporaryDirectory() as repo:
            repo_dist = Path(repo) / "web" / "dist"
            repo_dist.mkdir(parents=True)
            (repo_dist / "index.html").write_bytes(b"<html></html>")
            with mock.patch.object(server.sys, "frozen", False, create=True), \
                 mock.patch.object(server, "__file__",
                                   str(Path(repo) / "cli" / "dictbee_cli" / "server.py")), \
                 mock.patch.object(server, "JobManager") as job_manager_mock, \
                 mock.patch.object(server, "make_server", return_value=fake_server) as make_server_mock, \
                 mock.patch.object(server.threading, "Thread"), \
                 mock.patch.object(server, "eprint", side_effect=logs.append):
                self.assertEqual(server.main([]), 0)
        manager = job_manager_mock.return_value
        self.assertNotIn(server.WEB_DIR_MISSING_HINT, logs)
        self.assertTrue(any("http://127.0.0.1:0/?cliPort=0" in line and
                            str(repo_dist.resolve()) in line for line in logs))
        self.assertEqual(make_server_mock.call_args.kwargs["web_dir"],
                         repo_dist.resolve())
        manager.cleanup_tmp.assert_called_once_with()

    def test_listen_line_host_follows_server_address(self):
        expected = {
            "::1": "http://[::1]:0/?cliPort=0",
            "192.168.1.5": "http://192.168.1.5:0/?cliPort=0",
            "0.0.0.0": "http://127.0.0.1:0/?cliPort=0",
            "": "http://127.0.0.1:0/?cliPort=0",
        }
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist"
            dist.mkdir()
            (dist / "index.html").write_bytes(b"<html></html>")
            for host, url in expected.items():
                with self.subTest(host=host):
                    logs = []
                    fake_server = mock.MagicMock()
                    fake_server.server_address = (host, 0)
                    with mock.patch.object(server, "JobManager"), \
                         mock.patch.object(server, "make_server", return_value=fake_server), \
                         mock.patch.object(server.threading, "Thread"), \
                         mock.patch.object(server, "eprint", side_effect=logs.append):
                        self.assertEqual(server.main(["--web-dir", str(dist)]), 0)
                    self.assertTrue(any(url in line for line in logs), logs)

    def test_mid_response_oserror_closes_without_double_write(self):
        stderr = io.StringIO()
        with mock.patch.object(server.shutil, "copyfileobj",
                               side_effect=ConnectionAbortedError()), \
             contextlib.redirect_stderr(stderr):
            out, closed = self.socket_get("/")
        self.assertEqual(out.count(b"HTTP/1.1 "), 1)
        self.assertTrue(closed)
        self.assertNotIn("Traceback", stderr.getvalue())

    def test_open_oserror_returns_single_json_404_without_traceback(self):
        stderr = io.StringIO()
        with mock.patch("pathlib.Path.open", side_effect=OSError("gone")), \
             contextlib.redirect_stderr(stderr):
            out, _ = self.socket_get("/")
        self.assertEqual(out.count(b"HTTP/1.1 "), 1)
        self.assertTrue(out.startswith(b"HTTP/1.1 404"))
        head, _, body = out.partition(b"\r\n\r\n")
        headers = {}
        for line in head.split(b"\r\n")[1:]:
            name, _, value = line.partition(b":")
            headers[name.strip().lower()] = value.strip()
        self.assertIn(b"application/json", headers[b"content-type"])
        self.assertIn("未找到".encode("utf-8"), body)
        self.assertNotIn("Traceback", stderr.getvalue())
        self.assertNotIn("UnboundLocalError", stderr.getvalue())

    def test_sigterm_runs_finally_and_exits_143(self):
        old_int = signal.getsignal(signal.SIGINT)
        old_term = signal.getsignal(signal.SIGTERM)
        mgr = mock.MagicMock()
        fake_server = mock.MagicMock()
        fake_server.server_address = ("127.0.0.1", 0)

        def trigger_sigterm_safely():
            if signal.getsignal(signal.SIGTERM) is signal.SIG_DFL:
                self.fail("SIGTERM handler 未安装：默认处置会杀死测试进程")
            os.kill(os.getpid(), signal.SIGTERM)

        fake_server.serve_forever.side_effect = trigger_sigterm_safely
        try:
            with mock.patch.object(server, "JobManager", return_value=mgr), \
                 mock.patch.object(server, "make_server", return_value=fake_server), \
                 mock.patch.object(server.threading, "Thread"), \
                 mock.patch.object(server, "eprint"):
                with self.assertRaises(SystemExit) as cm:
                    server.main([])
            self.assertEqual(cm.exception.code, 143)
            mgr.cleanup_tmp.assert_called_once()
            fake_server.server_close.assert_called_once_with()
        finally:
            signal.signal(signal.SIGINT, old_int)
            signal.signal(signal.SIGTERM, old_term)

    def test_end_headers_broken_pipe_does_not_raise_or_traceback(self):
        stderr = io.StringIO()
        with mock.patch.object(server.Handler, "end_headers",
                               side_effect=BrokenPipeError()), \
             contextlib.redirect_stderr(stderr):
            out, closed = self.socket_get("/")
        self.assertLessEqual(out.count(b"HTTP/1.1 "), 1)
        self.assertNotIn("Traceback", stderr.getvalue())

    def test_4xx_write_failure_only_closes_connection(self):
        stderr = io.StringIO()
        with mock.patch.object(server.Handler, "end_headers",
                               side_effect=BrokenPipeError()), \
             contextlib.redirect_stderr(stderr):
            out, closed = self.socket_get("/nope.js")
        self.assertLessEqual(out.count(b"HTTP/1.1 "), 1)
        self.assertNotIn("Traceback", stderr.getvalue())

    def test_server_header_is_dictbee_serve(self):
        for path in ("/", "/api/ping"):
            with self.subTest(path=path):
                _, headers, _ = self.raw_get(path)
                self.assertEqual(headers["Server"], "dictbee-serve")
                self.assertNotIn("Python/", headers["Server"])

    def test_static_200_has_frame_protection_headers(self):
        _, headers, _ = self.raw_get("/")
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        self.assertEqual(headers["Content-Security-Policy"],
                         "frame-ancestors 'none'")
        self.assertEqual(headers["Referrer-Policy"], "no-referrer")

    def test_idle_connection_is_reclaimed(self):
        server.Handler.timeout = 0.5
        idle_srv = make_server(self.mgr, "127.0.0.1", 0)
        threading.Thread(target=idle_srv.serve_forever, daemon=True).start()
        sock = socket.create_connection(
            ("127.0.0.1", idle_srv.server_address[1]), timeout=3)
        try:
            sock.settimeout(3)
            self.assertEqual(sock.recv(1), b"")
        finally:
            sock.close()
            idle_srv.shutdown()
            idle_srv.server_close()

    def test_head_is_left_as_stdlib_501(self):
        status, _, _ = self.raw_request("HEAD", "/")
        self.assertEqual(status, 501)

    def test_static_4xx_has_nosniff(self):
        status, headers, _ = self.raw_get("/nope.js")
        self.assertEqual(status, 404)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")


class HttpLayerTest(unittest.TestCase):
    """起真实 ThreadingHTTPServer（端口 0 随机）自请求：ping / 400 / 404 / CORS。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.srv = make_server(self.mgr, "127.0.0.1", 0)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def get(self, path):
        with urllib.request.urlopen(self.base + path, timeout=5) as r:
            return r.status, dict(r.headers), json.loads(r.read())

    def test_ping_without_origin_has_no_cors_header(self):
        status, headers, body = self.get("/api/ping")
        self.assertEqual(status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertNotIn("Vary", headers)
        self.assertEqual(body, {"tool": "dictbee-cli", "version": "0.1.0", "model": "small"})

    def test_ping_allowed_origin_is_echoed(self):
        req = urllib.request.Request(self.base + "/api/ping",
                                     headers={"Origin": "http://127.0.0.1:5180"})
        with urllib.request.urlopen(req, timeout=5) as response:
            headers = dict(response.headers)
        self.assertEqual(response.status, 200)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "http://127.0.0.1:5180")
        self.assertIn("Origin", headers["Vary"])

    def test_options_preflight_allows_private_network(self):
        request = urllib.request.Request(self.base + "/api/parse", method="OPTIONS",
                                         headers={"Origin": "https://longtengsong.github.io"})
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 204)
            headers = dict(response.headers)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "https://longtengsong.github.io")
        self.assertIn("Origin", headers["Vary"])
        self.assertEqual(headers["Access-Control-Allow-Methods"], "GET, POST, OPTIONS")
        self.assertEqual(headers["Access-Control-Allow-Headers"], "Content-Type")
        self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        self.assertEqual(headers["Content-Length"], "0")

    def test_options_without_origin_has_no_cors_header(self):
        request = urllib.request.Request(self.base + "/api/parse", method="OPTIONS")
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 204)
            headers = dict(response.headers)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertNotIn("Vary", headers)

    def test_jobs_list_empty_and_unknown_404(self):
        self.assertEqual(self.get("/api/jobs")[2], [])
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.get("/api/jobs/j99")
        self.assertEqual(cm.exception.code, 404)

    def test_parse_without_file_400(self):
        body = (b"--B\r\nContent-Disposition: form-data; name=\"pauseSplitMs\"\r\n\r\n900\r\n--B--\r\n")
        req = urllib.request.Request(self.base + "/api/parse", data=body, method="POST",
                                     headers={"Content-Type": "multipart/form-data; boundary=B"})
        try:
            urllib.request.urlopen(req, timeout=5)
            self.fail("应当 400")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 400)
            self.assertIn("file", json.loads(e.read())["error"])

    def test_parse_bad_content_type_400(self):
        req = urllib.request.Request(self.base + "/api/parse", data=b"x", method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(req, timeout=5)
            self.fail("应当 400")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 400)

    def test_parse_out_of_bounds_split_params_400(self):
        """maxWords=0/负数、maxSec 非正 → 400 人话错误（不会入队卡死 worker）。"""
        for field, val in (("maxWords", "0"), ("maxWords", "-1"), ("maxSec", "0"), ("maxSec", "-5"),
                           ("pauseSplitMs", "0"), ("pauseSplitMs", "-1")):
            body = (
                b"--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.mp4\"\r\n\r\n"
                b"data\r\n"
                b"--B\r\nContent-Disposition: form-data; name=\"" + field.encode() + b"\"\r\n\r\n"
                + val.encode() + b"\r\n--B--\r\n"
            )
            req = urllib.request.Request(self.base + "/api/parse", data=body, method="POST",
                                         headers={"Content-Type": "multipart/form-data; boundary=B"})
            try:
                urllib.request.urlopen(req, timeout=5)
                self.fail(f"{field}={val} 应当 400")
            except urllib.error.HTTPError as e:
                self.assertEqual(e.code, 400)
                self.assertIn("参数非法", json.loads(e.read())["error"])

    def test_unknown_route_404(self):
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.get("/api/nope")
        self.assertEqual(cm.exception.code, 404)


class OriginAllowlistTest(unittest.TestCase):
    """Origin 白名单：纯函数覆盖各允许 / 拒绝形态，HTTP 层证明拒绝不落 job 且无 CORS 头。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.srv = make_server(self.mgr, "127.0.0.1", 0)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def request(self, path, method="GET", headers=None):
        req = urllib.request.Request(self.base + path, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                raw = r.read()
                return r.status, dict(r.headers), json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, dict(e.headers), json.loads(raw) if raw else None

    def test_origin_allowed_values(self):
        allowed = (
            None, "http://localhost:5180", "http://127.0.0.1:5180", "http://[::1]:5173",
            "http://192.168.1.10:5180", "http://10.0.0.3:5180", "http://172.20.1.5:5180",
            "http://mac.local:5180", "http://nas.home.arpa:5180",
            "http://nas:5180", "http://127.0.0.2:5180", "http://[fc00::1]:5180",
            "http://[fe80::1]:5180", "http://[FD12::1]:5180",
            "https://longtengsong.github.io", "https://someone-else.github.io",
        )
        for origin in allowed:
            with self.subTest(origin=origin):
                self.assertTrue(server.origin_allowed(origin))

    def test_origin_denied_values(self):
        denied = (
            "https://evil.com", "http://127.0.0.1.evil.com:5180", "http://172.32.0.1:5180",
            "http://8.8.8.8:5180", "null", "", "https://longtengsong.github.io:8443",
            "http://longtengsong.github.io", "https://evil.com/?x=http://127.0.0.1:5180",
            "http://[2001:db8::1]:5180", "http://nas.evil.com:5180",
            "http://127.0.0.1.evil.com:5180", "https://nas",
        )
        for origin in denied:
            with self.subTest(origin=origin):
                self.assertFalse(server.origin_allowed(origin))

    def test_preflight_denied_origin_403_without_cors(self):
        code, headers, body = self.request("/api/parse", "OPTIONS", {"Origin": "https://evil.com"})
        self.assertEqual(code, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertIn("Origin 不被允许", body["error"])

    def test_get_denied_origin_403_without_cors(self):
        code, headers, body = self.request("/api/ping", headers={"Origin": "https://evil.com"})
        self.assertEqual(code, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual(headers.get("Connection"), "close")
        self.assertIn("Origin 不被允许", body["error"])

    def test_get_without_origin_200_without_cors(self):
        code, headers, _ = self.request("/api/ping")
        self.assertEqual(code, 200)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_parse_denied_origin_does_not_create_job(self):
        body = (
            b"--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.mp4\"\r\n\r\n"
            b"data\r\n--B--\r\n"
        )
        code, headers, _ = self.request("/api/parse", "POST", {
            "Origin": "https://evil.com",
            "Content-Type": "multipart/form-data; boundary=B",
        })
        self.assertEqual(code, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual(self.mgr.list_unfinished(), [])


class LimitsTest(unittest.TestCase):
    """请求体 / 等待队列上限：413 / 429 都是人话错误，且不留下 job 或临时文件。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.srv = make_server(self.mgr, "127.0.0.1", 0)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def parse_http_connection_request(self, data: bytes):
        conn = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=5)
        try:
            conn.request("POST", "/api/parse", body=data, headers={
                "Content-Type": "multipart/form-data; boundary=B",
            })
            response = conn.getresponse()
            body_json = json.loads(response.read())
            return response.status, dict(response.headers), body_json, conn
        except Exception:
            conn.close()
            raise

    def test_413_closes_connection(self):
        with mock.patch.object(server, "MAX_BODY_BYTES", 16):
            status, headers, body, conn = self.parse_http_connection_request(b"x" * 32)
        try:
            self.assertEqual(status, 413)
            self.assertEqual(headers.get("Connection"), "close")
            self.assertIn("文件过大", body["error"])
            # stdlib 客户端已按响应释放旧 socket；禁止自动重开后才能证明同一对象无可用连接。
            self.assertIsNone(conn.sock)
            conn.auto_open = False
            with self.assertRaises(http.client.NotConnected):
                conn.request("GET", "/api/ping")
        finally:
            conn.close()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def parse_request(self, data: bytes) -> tuple[int, dict, dict]:
        body = (
            b"--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.mp4\"\r\n\r\n"
            + data + b"\r\n--B--\r\n"
        )
        req = urllib.request.Request(self.base + "/api/parse", data=body, method="POST",
                                     headers={"Content-Type": "multipart/form-data; boundary=B"})
        try:
            urllib.request.urlopen(req, timeout=5)
            self.fail("限额请求应当失败")
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), json.loads(e.read())

    def test_body_limit_returns_413_without_job(self):
        with mock.patch.object(server, "MAX_BODY_BYTES", 16):
            code, _, body = self.parse_request(b"x" * 32)
        self.assertEqual(code, 413)
        self.assertIn("文件过大", body["error"])
        self.assertEqual(self.mgr.list_unfinished(), [])

    def test_queue_limit_returns_429_and_cleans_tmp(self):
        with mock.patch.object(server, "MAX_QUEUED_JOBS", 0):
            code, _, body = self.parse_request(b"media bytes")
        self.assertEqual(code, 429)
        self.assertIn("队列已满", body["error"])
        self.assertEqual(self.mgr.list_unfinished(), [])
        self.assertEqual(self.mgr.q.qsize(), 0)
        self.assertEqual(list(self.mgr.tmp_root.iterdir()), [])


class LoopbackDefaultTest(unittest.TestCase):
    """默认 make_server 只绑 IPv4 回环：::1 必须拒连，证明默认不是任意接口双栈。"""

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        self.srv = make_server(self.mgr, port=0)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def test_default_is_safe_ipv4_loopback(self):
        self.assertEqual(server.DEFAULT_HOST, "127.0.0.1")
        self.assertEqual(
            inspect.signature(make_server).parameters["host"].default,
            server.DEFAULT_HOST,
        )
        self.assertEqual(self.srv.server_address[0], "127.0.0.1")
        self.assertEqual(self.srv.address_family, socket.AF_INET)
        port = self.srv.server_address[1]
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=5) as r:
            self.assertEqual(r.status, 200)
            self.assertEqual(json.loads(r.read())["tool"], "dictbee-cli")
        if socket.has_ipv6:
            with self.assertRaises((urllib.error.URLError, ConnectionRefusedError)):
                urllib.request.urlopen(f"http://[::1]:{port}/api/ping", timeout=5)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()


@unittest.skipUnless(socket.has_ipv6, "本机无 IPv6 栈")
class ExplicitDualStackTest(unittest.TestCase):
    """显式 --host ::（"::" + IPV6_V6ONLY=0）的双栈行为：::1 与 127.0.0.1 同端口 ping 都通。

    历史回归背景：旧版仅绑 127.0.0.1 时，浏览器把 localhost 解析成 ::1 会造成假阴性。
    """

    def setUp(self):
        self.mgr = JobManager(tmp_root=Path(self.enterContext(
            tempfile.TemporaryDirectory())))
        try:
            # 显式 port=0（注释本意「端口 0 随机」）：本机已有 dictbee-serve 占用默认
            # 8765 时，固定端口会让 IPv6 绑定 EADDRINUSE → 静默回退 IPv4 → 断言假失败
            self.srv = make_server(self.mgr, "::", port=0)
        except OSError:
            self.skipTest("本机不支持 IPv6 双栈监听")
        if self.srv.address_family != socket.AF_INET6:
            self.skipTest("本机 IPv6 已禁用：make_server 回落 IPv4，无法验证双栈")
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def test_dual_stack_socket_keeps_ipv4_mapped(self):
        self.assertEqual(self.srv.address_family, socket.AF_INET6)
        try:
            v6only = self.srv.socket.getsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY)
            self.assertEqual(v6only, 0, "IPV6_V6ONLY 应为 0（保留 IPv4 映射，127.0.0.1 同端口可达）")
        except OSError:  # 个别平台不提供该 sockopt：以两条回环路径实测为准
            self.skipTest("平台不提供 IPV6_V6ONLY")

    def test_ping_reaches_both_loopbacks(self):
        for literal in ("127.0.0.1", "[::1]"):
            with self.subTest(loopback=literal):
                with urllib.request.urlopen(f"http://{literal}:{self.port}/api/ping", timeout=5) as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(json.loads(r.read())["tool"], "dictbee-cli")


class IsLoopbackHostTest(unittest.TestCase):
    def test_loopback_and_non_loopback_hosts(self):
        for host in ("127.0.0.1", "::1", "localhost", "LOCALHOST"):
            with self.subTest(loopback=host):
                self.assertTrue(server.is_loopback_host(host))
        for host in ("::", "0.0.0.0", "192.168.1.5", "example.local"):
            with self.subTest(non_loopback=host):
                self.assertFalse(server.is_loopback_host(host))

    def test_host_warning(self):
        for host in ("127.0.0.1", "::1", "localhost"):
            with self.subTest(loopback=host):
                self.assertIsNone(server.host_warning(host))
        for host in ("0.0.0.0", "192.168.1.5"):
            with self.subTest(non_loopback=host):
                warning = server.host_warning(host)
                self.assertIn("局域网", warning)
                self.assertNotIn("任意接口", warning)
        warning = server.host_warning("::")
        self.assertIn("任意接口", warning)
        self.assertIn("不只是回环", warning)

    def test_listening_urls(self):
        self.assertEqual(server.listening_urls("127.0.0.1", 8765),
                         "http://127.0.0.1:8765")
        self.assertEqual(server.listening_urls("::", 8765),
                         "http://127.0.0.1:8765 与 http://[::1]:8765")
        self.assertEqual(server.listening_urls("::1", 8765),
                         "http://[::1]:8765")
        self.assertEqual(server.listening_urls("0.0.0.0", 8765),
                         "http://0.0.0.0:8765")


if __name__ == "__main__":
    unittest.main()
