"""serve HTTP API（mvp.md §4.5）：stdlib ThreadingHTTPServer，零新增依赖。

浏览器来源经 Origin 白名单校验（本地 dev 回环 / 局域网 http / GitHub Pages），
响应按来源回显 Access-Control-Allow-Origin 并带 Vary: Origin；
预检另带 Access-Control-Allow-Private-Network: true（兼容旧 PNA 引擎，非安全边界），
数据 JSON（UTF-8）；错误返回 {"error": "人话信息"} + 4xx/5xx。
web_dir 存在时同源托管静态文件（规则见 resolve_static_path）。
约束：单 job 串行（1 个 worker 线程排队执行）；job 在内存（重启即失，前端以 ping 探测）；
临时文件在 result 被取走或 24h 后清理；取消为段粒度协作取消（stdlib 无线程 terminate）。
进度经 stderr 结构化行（[serve] job=<id> phase=… pct=…）供外部轮询，HTTP /api/jobs/<id> 为准。
默认只监听 IPv4 回环（本服务无鉴权，不对局域网开放）；局域网 / 双栈需显式 opt-in。
"""

from __future__ import annotations

import argparse
import atexit
import json
import os
import queue
import re
import shutil
import signal
import socket
import sys
import tempfile
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

from . import __version__
from .contract import file_fingerprint, validate_payload
from .dictbee_prep import (
    ModelNotFoundError,
    TranscribeCancelled,
    build_payload_with_pause,
    eprint,
    load_model,
    transcribe_words,
)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
UNFINISHED_PHASES = ("queued", "decode", "transcribe", "build")
JOB_TTL_S = 24 * 3600
MAX_BODY_BYTES = 2 * 1024 ** 3      # /api/parse 单文件上限（2 GiB），超过直接 413
MAX_QUEUED_JOBS = 4                # 等待队列上限，超过 429（防本机 CPU / 磁盘被盲打）
_PORT = r"(?::\d{1,5})?"
_OCT = r"\d{1,3}"
ORIGIN_LOOPBACK = re.compile(rf"^http://(?:localhost|127(?:\.{_OCT}){{3}}|\[::1\]){_PORT}$")
ORIGIN_LAN = re.compile(
    rf"^http://(?:(?:10\.{_OCT}|192\.168)\.{_OCT}\.{_OCT}"
    rf"|172\.(?:1[6-9]|2\d|3[01])\.{_OCT}\.{_OCT}"
    rf"|169\.254\.{_OCT}\.{_OCT}"
    rf"|\[(?:[fF][cCdD][0-9A-Fa-f:]*|[fF][eE][89abAB][0-9A-Fa-f:]*)\]"
    rf"|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:local|home\.arpa)"
    rf"|[A-Za-z0-9-]+)"
    rf"{_PORT}$")
ORIGIN_PAGES = re.compile(r"^https://[A-Za-z0-9-]+\.github\.io$")
WEB_DIR_MISSING_HINT = "[serve] 未找到 web/dist：仅提供 API（同源页面需先 cd web && pnpm build）"


def origin_allowed(origin: Optional[str]) -> bool:
    """CORS Origin 白名单：无 Origin（curl / 同源 GET）放行；浏览器来源只认本地 dev 回环、
    局域网 http（iPad 用法，含单标签主机名与 ULA / 链路本地 IPv6）与 GitHub Pages 项目站
    （fork 自部署）。`null` 与其他一律拒绝。"""
    if origin is None:
        return True
    return (ORIGIN_LOOPBACK.match(origin) is not None
            or ORIGIN_LAN.match(origin) is not None
            or ORIGIN_PAGES.match(origin) is not None)


class _HttpError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


STATIC_MIME = {
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".avif": "image/avif",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
    ".wasm": "application/wasm",
}


def resolve_web_dir(explicit: Optional[str] = None) -> Optional[Path]:
    """静态目录优先级：显式 --web-dir（不存在直接 ValueError，不静默降级）
    → PyInstaller 冻结包 sys._MEIPASS/web/dist → 仓库 web/dist（server.py 上两级）→ None（纯 API）。"""
    if explicit is not None:
        try:
            candidate = Path(explicit).expanduser()
        except RuntimeError as e:
            raise ValueError(f"--web-dir 无法解析：{explicit}") from None
        if not candidate.is_dir():
            raise ValueError(f"--web-dir 不是目录：{candidate}")
        if not (candidate / "index.html").is_file():
            raise ValueError(f"--web-dir 不是静态站点目录（缺 index.html）：{candidate}")
        return candidate.resolve()
    candidates: list[Path] = []
    if getattr(sys, "frozen", False) and getattr(sys, "_MEIPASS", None):
        candidates.append(Path(sys._MEIPASS) / "web" / "dist")
    candidates.append(Path(__file__).resolve().parents[2] / "web" / "dist")
    return next((candidate.resolve() for candidate in candidates
                 if (candidate / "index.html").is_file()), None)


def resolve_static_path(web_dir: Path, path: str) -> Path:
    """去 query 的 URL path → web_dir 内的常规文件。非法 → _HttpError(400)；不存在 / 目录 / 越界 → _HttpError(404)。web_dir 须已 resolve()。"""
    decoded = unquote(path)
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in decoded):
        raise _HttpError(400, "非法路径")
    if decoded != "/" and decoded.endswith("/"):
        raise _HttpError(404, "未找到")
    parts = decoded.split("/")
    if any(p == ".." or "\\" in p for p in parts):
        raise _HttpError(400, "非法路径")
    rel = [p for p in parts if p not in ("", ".")]
    target = web_dir.joinpath(*(rel or ["index.html"]))
    try:
        resolved = target.resolve(strict=True)
    except (OSError, RuntimeError):
        raise _HttpError(404, "未找到") from None
    if not resolved.is_relative_to(web_dir) or not resolved.is_file():
        raise _HttpError(404, "未找到")
    return resolved


def joblog(job: "Job", msg: str = "") -> None:
    extra = f" {msg}" if msg else ""
    eprint(f"[serve] job={job.id} phase={job.phase} pct={job.pct:.0f}{extra}")


def is_loopback_host(host: str) -> bool:
    """只把明确的回环地址视为安全默认；:: 与 0.0.0.0 都是任意接口，必须显式 opt-in。"""
    return host.casefold() in {"127.0.0.1", "::1", "localhost"}


def host_warning(host: str) -> Optional[str]:
    """非回环监听必须显式提示局域网风险；:: 额外说明它不只是回环。"""
    if is_loopback_host(host):
        return None
    warning = f"[serve] 警告：监听 {host} 已对局域网开放且本服务无鉴权，仅在可信网络使用"
    if host == "::":
        warning += "（:: = 任意接口，不只是回环）"
    return warning


def listening_urls(host: str, port: int) -> str:
    """按实际可达路径生成人话地址；:: 的 IPv4 映射路径固定显示 127.0.0.1。"""
    if host == "::":
        return f"http://127.0.0.1:{port} 与 http://[::1]:{port}"
    if ":" in host:
        return f"http://[{host}]:{port}"
    return f"http://{host}:{port}"


@dataclass
class Job:
    id: str
    file_name: str
    path: Path
    args: argparse.Namespace
    created: float = field(default_factory=time.monotonic)
    # phase 枚举固定为 queued / decode / transcribe / build / done / error / cancelled；
    # UNFINISHED_PHASES 只收前四个未终态。
    phase: str = "queued"
    pct: float = 0.0
    eta_sec: Optional[float] = None
    error: Optional[str] = None
    result: Optional[dict] = None
    cancel_req: bool = False
    tmp_gone: bool = False
    t_start: float = 0.0

    def is_cancelled(self) -> bool:
        return self.cancel_req

    @property
    def finished(self) -> bool:
        return self.phase in ("done", "error", "cancelled")


def parse_multipart(content_type: str, body: bytes) -> dict[str, tuple[Optional[str], bytes]]:
    """手写 multipart/form-data 解析（stdlib）：name → (filename, 原始字节)。"""
    m = re.search(r'boundary="?([^";,]+)"?', content_type or "")
    if not m:
        raise ValueError("Content-Type 不是 multipart/form-data（缺 boundary）")
    delim = b"--" + m.group(1).encode()
    out: dict[str, tuple[Optional[str], bytes]] = {}
    for seg in body.split(delim):
        if seg[:2] == b"--" or not seg.strip():  # 结尾 "--" 段 / 空段
            continue
        seg = seg[2:] if seg.startswith(b"\r\n") else seg.lstrip(b"\r\n")
        head, _, data = seg.partition(b"\r\n\r\n")
        data = data[:-2] if data.endswith(b"\r\n") else data
        cd = next((ln for ln in head.decode("utf-8", "replace").split("\r\n")
                   if ln.lower().startswith("content-disposition:")), "")
        name = _cd_param(cd, "name")
        if name:
            out[name] = (_cd_param(cd, "filename"), data)
    return out


def _cd_param(disposition: str, key: str) -> Optional[str]:
    m = re.search(rf'{key}="([^"]*)"', disposition)
    return m.group(1) if m else None


class JobManager:
    """job 生命周期 + 单 worker 串行执行（模型惰性加载，全部 job 复用同一实例）。"""

    def __init__(self, model: str = "small", model_dir: Optional[str] = None,
                 tmp_root: Optional[Path] = None):
        self.model_name, self.model_dir = model, model_dir
        self.jobs: dict[str, Job] = {}
        self.lock = threading.RLock()
        self.q: queue.Queue[Job] = queue.Queue()
        self._seq = 0
        self.model = None  # 惰性加载的 WhisperModel
        if tmp_root is None:
            # 先注册路径级 atexit 再建目录：SIGINT 命中初始化窗口也不会留下 dictbee-serve-*。
            self.tmp_root = Path(tempfile.gettempdir()) / (
                f"dictbee-serve-{os.getpid()}-{time.time_ns()}")
            atexit.register(shutil.rmtree, self.tmp_root, True)
            self.tmp_root.mkdir(mode=0o700)
        else:
            self.tmp_root = Path(tmp_root)
        atexit.register(self.cleanup_tmp)

    # ---- 入队 / 状态 ----
    def create(self, file_name: str, data: bytes, params: dict[str, str]) -> Job:
        job_args = self._job_args(params)  # 参数先校验，避免留孤儿临时文件
        if len(data) > MAX_BODY_BYTES:
            raise _HttpError(413, f"文件过大：{len(data)} 字节超过上限 {MAX_BODY_BYTES}")
        safe = re.sub(r"[^\w.\- ]+", "_", Path(file_name or "media").name) or "media"
        path = self.tmp_root / f"{int(time.time() * 1000)}_{safe}"
        path.write_bytes(data)
        with self.lock:
            self.prune()
            if self.q.qsize() >= MAX_QUEUED_JOBS:
                path.unlink(missing_ok=True)
                raise _HttpError(429, f"等待队列已满（最多 {MAX_QUEUED_JOBS} 个），请稍后重试")
            self._seq += 1
            job = Job(id=f"j{self._seq}", file_name=safe, path=path, args=job_args)
            self.jobs[job.id] = job
            self.q.put(job)
        joblog(job, "queued")
        return job

    def _job_args(self, params: dict[str, str]) -> argparse.Namespace:
        def num(key: str, default: int, minimum: Optional[int] = None, label: str = "") -> int:
            v = int(params[key]) if key in params and params[key] != "" else default
            if minimum is not None and v < minimum:
                # 入口下界：maxWords=0/负数会让断句规则 c 切点为 0 → 单 worker 死循环、cancel 无效
                raise ValueError(f"{label or key}不能小于 {minimum}（收到 {v}）")
            return v

        def text(key: str) -> Optional[str]:
            """可选字符串表单字段：缺字段/空串/纯空白 → None（缺省不传，行为与历史一致）。"""
            v = params.get(key)
            v = v.strip() if isinstance(v, str) else ""
            return v or None

        vad = (params.get("vad") or "").strip().lower()
        if vad not in ("", "auto", "on", "off"):
            raise ValueError("vad 仅支持 auto/on/off（空串表示 auto）")

        return argparse.Namespace(
            model=self.model_name, model_dir=self.model_dir, language="en", device="auto",
            vad=vad or "auto",
            pause_split_ms=num("pauseSplitMs", 900, 1, "强停顿必断阈值毫秒 pauseSplitMs"),
            max_words=num("maxWords", 30, 1, "单句词数上限 maxWords"),
            max_sec=num("maxSec", 20, 1, "单句时长上限秒 maxSec"),
            min_words=num("minWords", 3, 1, "短句并入阈值词数 minWords"),
            pad_start_ms=num("padStartMs", 150, 0, "句首气口毫秒 padStartMs"),
            drop_low_conf=True,  # 服务端默认开启，不作为 /api/parse 表单字段
            initial_prompt=text("initialPrompt"),
            hotwords=text("hotwords"),
        )

    def status(self, jid: str) -> Optional[dict]:
        with self.lock:
            self.prune()
            job = self.jobs.get(jid)
            if job is None:
                return None
            return {"phase": job.phase, "pct": round(job.pct, 1),
                    "etaSec": job.eta_sec, "error": job.error}

    def result(self, jid: str) -> tuple[int, dict]:
        with self.lock:
            self.prune()
            job = self.jobs.get(jid)
            if job is None:
                return 404, {"error": f"job 不存在：{jid}（serve 重启后内存 job 会丢失，请重传）"}
            if job.phase == "done":
                if not job.tmp_gone:
                    job.path.unlink(missing_ok=True)  # 结果被取走 → 临时文件清理（§4.5）
                    job.tmp_gone = True
                return 200, job.result
            if job.phase in ("error", "cancelled"):
                return 409, {"error": f"job 未产出结果（{job.phase}：{job.error or ''}）"}
            return 409, {"error": f"job 尚未完成（phase={job.phase}, pct={job.pct:.0f}）"}

    def cancel(self, jid: str) -> tuple[int, dict]:
        with self.lock:
            job = self.jobs.get(jid)
            if job is None:
                return 404, {"error": f"job 不存在：{jid}"}
            if job.finished:
                return 409, {"error": f"job 已结束（{job.phase}），无法取消"}
            job.cancel_req = True
            if job.phase == "queued":  # 还没开跑：直接转 cancelled
                job.phase, job.eta_sec = "cancelled", None
            joblog(job, "cancel 请求")
            return 200, {"jobId": jid, "phase": job.phase, "cancelled": True}

    def list_unfinished(self) -> list[dict]:
        with self.lock:
            self.prune()
            return [{"jobId": j.id, "fileName": j.file_name, "phase": j.phase, "pct": round(j.pct, 1)}
                    for j in self.jobs.values() if not j.finished]

    def prune(self) -> None:  # 24h 兜底清理（持锁调用）
        now = time.monotonic()
        for jid in [i for i, j in self.jobs.items() if now - j.created > JOB_TTL_S]:
            job = self.jobs.pop(jid)
            job.path.unlink(missing_ok=True)
            joblog(job, "expired(24h) 清理")

    def cleanup_tmp(self) -> None:
        shutil.rmtree(self.tmp_root, ignore_errors=True)

    # ---- worker 使用的状态迁移（tests 也直接调用，免起 ASR） ----
    def begin(self, job: Job) -> None:
        with self.lock:
            job.phase, job.pct, job.eta_sec = "decode", 0.0, None
        joblog(job)

    def progress(self, job: Job, seg_end_s: float, total_s: float) -> None:
        """worker 线程独占调用：phase decode→transcribe，pct=已转写秒/总秒，eta 外推。"""
        if job.phase == "decode":
            job.phase = "transcribe"
        if total_s > 0 and seg_end_s > 0:
            elapsed = time.monotonic() - job.t_start
            job.pct = max(job.pct, min(99.0, seg_end_s / total_s * 100.0))
            job.eta_sec = round((total_s - seg_end_s) * (elapsed / seg_end_s), 1)
        joblog(job)

    def complete(self, job: Job, payload: dict) -> None:
        validate_payload(payload)  # 失败 → ValueError → fail()
        with self.lock:
            job.phase, job.pct, job.eta_sec, job.result = "done", 100.0, None, payload
        joblog(job, "完成")

    def fail(self, job: Job, msg: str) -> None:
        with self.lock:
            job.phase, job.error, job.eta_sec = "error", msg, None
        joblog(job, msg)

    def mark_cancelled(self, job: Job) -> None:
        with self.lock:
            job.phase, job.eta_sec = "cancelled", None
        joblog(job, "已取消")

    # ---- 单 worker：串行消费，模型复用 ----
    def worker_loop(self) -> None:
        while True:
            job = self.q.get()
            if job.phase == "cancelled":
                continue
            self.run_job(job)

    def run_job(self, job: Job) -> None:
        """单 job 完整执行（worker 线程调用；tests 直接调用，免起线程 / ASR）。

        task_done 仍只对非 cancelled job 调用。
        """
        job.t_start = time.monotonic()
        try:
            self.begin(job)
            if self.model is None:
                self.model = load_model(job.args, "auto")
            digest = file_fingerprint(job.path)
            def on_progress(seg_end: float, total: float) -> None:
                self.progress(job, seg_end, total)
            words, duration_ms = transcribe_words(
                self.model, job.args, job.path,
                progress=on_progress, cancelled=job.is_cancelled,
                log=lambda message: joblog(job, message))
            with self.lock:
                job.phase = "build"
            payload = build_payload_with_pause(job.args, job.file_name, job.path.stat().st_size,
                                               digest, words, duration_ms, "cpu")
            self.complete(job, payload)
        except TranscribeCancelled:
            self.mark_cancelled(job)
        except ModelNotFoundError as e:  # 已是人话（MODEL_FIX_HINT），前端 humanizeJobError 原样透传
            self.fail(job, str(e))
        except Exception as e:  # noqa: BLE001 —— 人话错误透出给前端
            self.fail(job, f"{type(e).__name__}: {e}")
        finally:
            self.q.task_done()


def ping_payload(manager: JobManager) -> dict:
    return {"tool": "dictbee-cli", "version": __version__, "model": manager.model_name}


class Handler(BaseHTTPRequestHandler):
    manager: JobManager
    web_dir: Optional[Path] = None
    protocol_version = "HTTP/1.1"
    timeout = 30
    server_version = "dictbee-serve"

    def version_string(self) -> str:
        return self.server_version

    def _send(self, code: int, obj: dict | list) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        origin = self.headers.get("Origin")
        self.send_response(code)
        if code in (403, 413):
            # 未读请求体就应答：关闭连接，避免 keep-alive 把残余 body 当作下一个请求解析。
            self.send_header("Connection", "close")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        if origin is not None and origin_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> bytes:
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_BODY_BYTES:
            raise _HttpError(413, f"文件过大：{length} 字节超过上限 {MAX_BODY_BYTES}")
        return self.rfile.read(length)

    def _reject_origin(self) -> bool:
        if origin_allowed(self.headers.get("Origin")):
            return False
        self._send(403, {"error": "Origin 不被允许：本机 CLI 只接受本地开发页面、局域网页面与 GitHub Pages 页面的请求"})
        return True

    def do_OPTIONS(self) -> None:  # 预检（浏览器跨 origin POST multipart 需要）
        if self._reject_origin():
            return
        origin = self.headers.get("Origin")
        self.send_response(204)
        if origin is not None:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        # 兼容仍按 PNA 预检的引擎；Chrome 现行版本改用本地网络权限提示，此头不是安全边界（安全边界是 Origin 白名单 + 浏览器授权）
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if self._reject_origin():
            return
        path = self.path.split("?")[0]
        mgr = self.manager
        if path == "/api/ping":
            self._send(200, ping_payload(mgr))
        elif path == "/api/jobs":
            self._send(200, mgr.list_unfinished())
        elif m := re.fullmatch(r"/api/jobs/([^/]+)/result", path):
            code, obj = mgr.result(m.group(1))
            self._send(code, obj)
        elif m := re.fullmatch(r"/api/jobs/([^/]+)", path):
            st = mgr.status(m.group(1))
            self._send(200, st) if st is not None else self._send(404, {"error": f"job 不存在：{m.group(1)}"})
        elif path == "/api" or path.startswith("/api/"):
            self._send(404, {"error": f"未知路径：{path}"})
        else:
            self._serve_static(path)

    def _serve_static(self, path: str) -> None:
        if self.web_dir is None:
            self._send(404, {"error": f"未知路径：{path}"})
            return
        try:
            target = resolve_static_path(self.web_dir, path)
        except _HttpError as e:
            self._send_static_error(e)
            return
        try:
            f = target.open("rb")
        except OSError:
            self._send(404, {"error": "未找到"})
            return

        with f:
            try:
                size = os.fstat(f.fileno()).st_size
                self.send_response(200)
                self.send_header("Content-Type", STATIC_MIME.get(target.suffix.lower(), "application/octet-stream"))
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("X-Frame-Options", "DENY")
                self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
                self.send_header("Referrer-Policy", "no-referrer")
                self.end_headers()
                shutil.copyfileobj(f, self.wfile)
            except OSError:  # 响应可能已开始：只能断开，绝不写第二个响应
                self.close_connection = True

    def _send_static_error(self, e: _HttpError) -> None:
        body = e.message.encode("utf-8")
        try:
            self.send_response(e.code)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            self.close_connection = True

    def do_POST(self) -> None:  # noqa: N802
        if self._reject_origin():
            return
        path = self.path.split("?")[0]
        mgr = self.manager
        if m := re.fullmatch(r"/api/jobs/([^/]+)/cancel", path):
            code, obj = mgr.cancel(m.group(1))
            self._send(code, obj)
        elif path == "/api/parse":
            try:
                parts = parse_multipart(self.headers.get("Content-Type", ""), self._body())
            except _HttpError as e:
                self._send(e.code, {"error": e.message})
                return
            except ValueError as e:
                self._send(400, {"error": str(e)})
                return
            if "file" not in parts or not parts["file"][1]:
                self._send(400, {"error": "缺少文件字段 file（multipart 字段名必须是 file）"})
                return
            params = {k: (v[1].decode("utf-8", "replace")) for k, v in parts.items() if k != "file"}
            try:
                job = mgr.create(parts["file"][0] or "media", parts["file"][1], params)
            except _HttpError as e:
                self._send(e.code, {"error": e.message})
                return
            except ValueError as e:  # 断句参数非法
                self._send(400, {"error": f"参数非法：{e}"})
                return
            self._send(200, {"jobId": job.id})
        else:
            self._send(404, {"error": f"未知路径：{path}"})

    def log_message(self, fmt: str, *args) -> None:  # 静默默认访问日志，joblog 已够用
        pass


class DualStackHTTPServer(ThreadingHTTPServer):
    """AF_INET6 + IPV6_V6ONLY=0：同一条 socket 监听任意接口（macOS/主流 Linux 默认支持）。

    "::" 不是回环地址，而是 IPv6 any；IPV6_V6ONLY=0 还会接受 IPv4 映射地址，因此同时覆盖
    ::1 与 127.0.0.1 两条回环路径，也对局域网开放。本服务无鉴权，所以默认不使用它。
    """

    address_family = socket.AF_INET6

    def server_bind(self) -> None:
        try:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        except OSError:  # 平台不支持双栈（罕见）：退化为仅监听所配 IPv6 地址（::1 仍可探）
            pass
        super().server_bind()


def make_server(manager: JobManager, host: str = DEFAULT_HOST,
                port: int = DEFAULT_PORT, *, web_dir: Optional[Path] = None) -> ThreadingHTTPServer:
    """按显式 host 建服务；默认 127.0.0.1 仅本机 IPv4 回环。

    显式 "::" 走双栈任意接口（::1 与 IPv4 映射 127.0.0.1 皆可达，也对局域网开放）；
    0.0.0.0 是 IPv4 任意接口，保留给可信局域网 / iPad 访问。历史回归里的 localhost→::1
    假阴性已由前端 client.ts 固定 127.0.0.1 字面量解决，localhost 只作备用候选。
    """
    if web_dir is not None and not Path(web_dir).is_dir():
        raise ValueError(f"web_dir 不是目录：{web_dir}")
    if web_dir is not None and not (Path(web_dir) / "index.html").is_file():
        raise ValueError(f"web_dir 不是静态站点目录（缺 index.html）：{web_dir}")
    Handler.manager = manager
    Handler.web_dir = Path(web_dir).resolve() if web_dir is not None else None
    srv: ThreadingHTTPServer
    if ":" in host:
        try:
            srv = DualStackHTTPServer((host, port), Handler)
        except OSError:  # 本机无 IPv6 栈：回落 IPv4 回环单栈
            srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    else:
        srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    return srv


def _exit_on_term(signum: int, _frame: object) -> None:
    """SIGTERM → SystemExit(128+signum)：让 main() 的 finally / atexit 正常跑 cleanup_tmp。"""
    raise SystemExit(128 + signum)


def main(argv: Optional[list[str]] = None) -> int:
    """CLI 入口；安装 SIGINT/SIGTERM 处置，须在主线程调用。

    编程接入（M1）直接用 make_server()，不会安装这些处置，不受影响。
    """
    # 无 job-control 的编排器会 spawn 出继承 SIGINT=SIG_IGN 的 serve；CLI 需要可靠走
    # KeyboardInterrupt → finally → cleanup_tmp，所以入口恢复 Python 默认语义。
    signal.signal(signal.SIGINT, signal.default_int_handler)
    signal.signal(signal.SIGTERM, _exit_on_term)
    p = argparse.ArgumentParser(prog="dictbee-serve",
                                description="DictBee serve：本机 HTTP 解析服务（§4.5），供网页导入页调用。")
    p.add_argument("--host", default=DEFAULT_HOST,
                   help="监听地址（默认 127.0.0.1 仅本机；:: 为双栈任意接口；"
                        "0.0.0.0 供局域网/iPad——后两者均对局域网开放且无鉴权）")
    p.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"监听端口（默认 {DEFAULT_PORT}）")
    p.add_argument("--model", choices=["tiny", "base", "small", "medium"], default="small",
                   help="本服务固定使用的模型档位（默认 small；ping 会回显）")
    p.add_argument("--model-dir", help="本地模型目录（离线预置，跳过下载）")
    p.add_argument("--web-dir", help="静态站点目录；默认按冻结包 web/dist → 仓库 web/dist 查找")
    args = p.parse_args(argv)
    try:
        web_dir = resolve_web_dir(args.web_dir)
    except ValueError as e:
        p.error(str(e))
    if web_dir is None:
        eprint(WEB_DIR_MISSING_HINT)
    warning = host_warning(args.host)
    if warning:
        eprint(warning)
    manager = JobManager(model=args.model, model_dir=args.model_dir)
    threading.Thread(target=manager.worker_loop, daemon=True).start()
    srv = make_server(manager, args.host, args.port, web_dir=web_dir)
    port = srv.server_address[1]
    bind_host = srv.server_address[0]
    same_origin_host = ("127.0.0.1" if bind_host in ("", "0.0.0.0", "::")
                        else f"[{bind_host}]" if ":" in bind_host else bind_host)
    if web_dir is not None:
        eprint(f"[serve] listening {listening_urls(args.host, port)}"
               f"（model={args.model}，同源页面 http://{same_origin_host}:{port}/?cliPort={port}，"
               f"静态 {web_dir}，Ctrl-C 退出）")
    else:
        eprint(f"[serve] listening {listening_urls(args.host, port)}"
               f"（model={args.model}，Ctrl-C 退出）")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        manager.cleanup_tmp()
    return 0
