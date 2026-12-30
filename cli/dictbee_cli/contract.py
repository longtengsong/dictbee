"""句单 JSON v2 契约的 Python 侧镜像（redesign architecture-plan §C.5）。

与 web/src/core/sentences.ts 互为两端的仲裁实现，字段增删必须先改设计文档并升 version。
本模块只负责：载荷构建（含 options 快照）与产出前的契约硬约束自查。
"""

from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
from typing import Optional

from . import __version__
from .split import Word, build_sentences

FORMAT_ID = "dictbee.sentences"
CONTRACT_VERSION = 2
ENGINE = "faster-whisper"
COMPUTE_TYPE = "int8"
END_TOLERANCE_MS = 2000  # endMs ≤ durationMs + 2000
HASH_WHOLE_FILE_BYTES = 4 * 1024 * 1024   # size ≤ → 整文件；与 web/src/storage/fingerprint.ts 同值
HASH_SAMPLE_BYTES = 1024 * 1024           # 否则 sizeLe64 ‖ 头 ‖ 中 ‖ 尾
HASH_PREFIX = "sha256:"


def file_fingerprint(path: Path) -> str:
    """media.fileHash 的 hex（不带前缀），与 web 端 computeFileHash 同规则：

    size ≤ 4 MiB → 整文件 SHA-256（8 MiB 分块流式）；否则
    SHA-256(size.to_bytes(8, "little") ‖ 头 1 MiB ‖ 中 1 MiB ‖ 尾 1 MiB)，
    中段起点 (size − 1 MiB) // 2。
    """
    h = hashlib.sha256()
    with path.open("rb") as f:
        f.seek(0, 2)
        size = f.tell()
        if size <= HASH_WHOLE_FILE_BYTES:
            f.seek(0)
            for block in iter(lambda: f.read(8 * HASH_SAMPLE_BYTES), b""):
                h.update(block)
            return h.hexdigest()

        sample = HASH_SAMPLE_BYTES
        h.update(size.to_bytes(8, "little"))
        f.seek(0)
        h.update(f.read(sample))
        f.seek((size - sample) // 2)
        h.update(f.read(sample))
        f.seek(-sample, 2)
        h.update(f.read(sample))
    return h.hexdigest()


def build_payload(args: argparse.Namespace, media_file: str, size: int, digest: str,
                  words: list[Word], duration_ms: int, device: str) -> dict:
    """转写结果 + 参数快照 → v2 句单 JSON（dict，写出前过 validate_payload）。

    digest = file_fingerprint(media) 的 hex（不带 sha256: 前缀）。
    """
    generator = {
        "tool": "dictbee-cli",
        "toolVersion": __version__,
        "engine": ENGINE,
        "model": args.model,
        "language": args.language,
        "device": device,
        "computeType": COMPUTE_TYPE,
    }
    return {
        "format": FORMAT_ID,
        "version": CONTRACT_VERSION,
        "generator": generator,
        "media": {
            "fileName": media_file,
            "durationMs": duration_ms,
            "sizeBytes": size,
            "fileHash": f"{HASH_PREFIX}{digest}",
        },
        "options": {
            "pauseSplitMs": args.pause_split_ms,
            "padStartMs": args.pad_start_ms,
            "maxWords": args.max_words,
            "maxSec": args.max_sec,
            "minWords": args.min_words,
            "dropLowConf": args.drop_low_conf,
        },
        "sentences": build_sentences(
            words,
            pause_split_ms=args.pause_split_ms,
            max_words=args.max_words,
            max_sec=args.max_sec,
            min_words=args.min_words,
            media_duration_ms=duration_ms,
            pad_start_ms=args.pad_start_ms,
            drop_low_conf=args.drop_low_conf,
        ),
    }


GENERATOR_FIELDS = ("tool", "toolVersion", "engine", "model", "language", "device", "computeType")
OPTION_BOUNDS = {
    "pauseSplitMs": (1, "≥ 1"),
    "padStartMs": (0, "≥ 0"),
    "maxWords": (1, "≥ 1"),
    "maxSec": (1, "≥ 1"),
    "minWords": (1, "≥ 1"),
}


def _is_int(value: object) -> bool:
    """JSON 里的整数（排除 bool：Python 的 bool 是 int 子类）。"""
    return isinstance(value, int) and not isinstance(value, bool)


def _required_dict(payload: dict, key: str, label: str) -> dict:
    value = payload.get(key)
    if not isinstance(value, dict):
        raise ValueError(f"{label}缺失或不是对象")
    return value


def _required_string(obj: dict, key: str, label: str) -> None:
    if not isinstance(obj.get(key), str):
        raise ValueError(f"{label}：{key} 缺失或不是字符串")


def _required_option(options: dict, key: str, minimum: int, rule: str) -> None:
    value = options.get(key)
    if not _is_int(value):
        raise ValueError(f"options：{key} 缺失或不是整数（收到 {value!r}）")
    if value < minimum:
        raise ValueError(f"options：{key} 必须 {rule}（收到 {value}）")


def validate_payload(payload: dict) -> None:
    """v2 硬约束自查：完整契约字段、≥1 句、index 连续、时间窗合法。

    options 六字段全必填；无 v1 兼容字段。出错时抛人话 ValueError，由调用方展示。
    """
    if not isinstance(payload, dict):
        raise ValueError("这不是 DictBee 句单：根节点应为 JSON 对象")
    if payload.get("format") != FORMAT_ID:
        raise ValueError(f'这不是 DictBee 句单：format 应为 "{FORMAT_ID}"（收到 {payload.get("format")!r}）')
    if not _is_int(payload.get("version")) or payload["version"] != CONTRACT_VERSION:
        raise ValueError(
            f"不识别的句单版本：version = {payload.get('version')!r}。"
            f"当前仅支持 version {CONTRACT_VERSION}，请用配套版本的 CLI 重新生成"
        )

    generator = _required_dict(payload, "generator", "generator")
    for key in GENERATOR_FIELDS:
        _required_string(generator, key, "generator")

    media = _required_dict(payload, "media", "media")
    _required_string(media, "fileName", "media")
    for key in ("durationMs", "sizeBytes"):
        value = media.get(key)
        if not _is_int(value) or value < 0:
            raise ValueError(f"media：{key} 缺失或不是 ≥0 的整数（收到 {value!r}）")
    if media.get("fileHash") is not None and not isinstance(media["fileHash"], str):
        raise ValueError('media：fileHash 应为字符串（如 "sha256:..."）')

    options = _required_dict(payload, "options", "options")
    for key, (minimum, rule) in OPTION_BOUNDS.items():
        _required_option(options, key, minimum, rule)
    if not isinstance(options.get("dropLowConf"), bool):
        raise ValueError(f"options：dropLowConf 缺失或必须是布尔值（收到 {options.get('dropLowConf')!r}）")

    sents = payload.get("sentences")
    if not isinstance(sents, list):
        raise ValueError("sentences 缺失或不是数组")
    if not sents:
        raise ValueError("句单为空（未识别到任何语音词：可能无音轨或纯静音）")
    dur = media["durationMs"]
    upper = dur + END_TOLERANCE_MS if dur > 0 else None
    for i, s in enumerate(sents):
        if not isinstance(s, dict):
            raise ValueError(f"第 {i} 句应为对象")
        for key in ("text",):
            _required_string(s, key, f"第 {i} 句")
        if s.get("source") not in ("asr", "user"):
            raise ValueError(f'第 {i} 句：source 应为 "asr" 或 "user"（收到 {s.get("source")!r}）')
        for key in ("startMs", "endMs"):
            if not _is_int(s.get(key)):
                raise ValueError(f"第 {i} 句：{key} 缺失或不是整数（收到 {s.get(key)!r}）")
        if s["index"] != i:
            raise ValueError(f"index 不连续：第 {i} 句 index={s['index']}")
        ok = 0 <= s["startMs"] < s["endMs"] and (upper is None or s["endMs"] <= upper)
        if not ok:
            raise ValueError(f"第 {i} 句时间越界：{s['startMs']}–{s['endMs']}（媒体 {dur}ms）")
