"""serve 纯逻辑 + HTTP 层单测（mvp.md §4.5）。不含 ASR：任务执行链路由真机 e2e 验证。

运行：cd cli && .venv/bin/python -m unittest tests.test_server -v
"""

import inspect
import http.client
import json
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
