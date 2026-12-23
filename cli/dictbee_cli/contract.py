"""句单 JSON v1 契约的 Python 侧镜像（mvp.md §3.0/§3.1）。

与 web/src/core/sentences.ts 互为两端的仲裁实现，字段增删必须先改设计文档并升 version。
本模块只负责：载荷构建（含 options 快照）与产出前的契约硬约束自查。
"""

from __future__ import annotations

import argparse
from typing import Optional

from . import __version__
from .split import Word, build_sentences

FORMAT_ID = "dictbee.sentences"
CONTRACT_VERSION = 1
ENGINE = "faster-whisper"
COMPUTE_TYPE = "int8"
END_TOLERANCE_MS = 2000  # §3.1：endMs ≤ durationMs + 2000


def build_payload(args: argparse.Namespace, media_file: str, size: int, digest: str,
                  words: list[Word], duration_ms: int, device: str) -> dict:
    """转写结果 + 参数快照 → §3.1 句单 JSON（dict，写出前过 validate_payload）。"""
    generator = {
        "tool": "dictbee-cli",
        "toolVersion": __version__,
        "engine": ENGINE,
        "model": args.model,
        "language": args.language,
        "device": device,
        "computeType": COMPUTE_TYPE,
    }
    if args.model_dir:
        generator["modelDir"] = str(args.model_dir)  # 向上兼容的附加字段
    return {
        "format": FORMAT_ID,
        "version": CONTRACT_VERSION,
        "generator": generator,
        "media": {
            "fileName": media_file,
            "durationMs": duration_ms,
            "sizeBytes": size,
            "fileHash": f"sha256:{digest}",
        },
        "options": {
            "gapMs": args.gap_ms,
            "maxWords": args.max_words,
            "maxSec": args.max_sec,
            "minWords": args.min_words,
        },
        "sentences": build_sentences(
            words,
            gap_ms=args.gap_ms,
            max_words=args.max_words,
            max_sec=args.max_sec,
            min_words=args.min_words,
            media_duration_ms=duration_ms,
        ),
    }


def validate_payload(payload: dict) -> None:
    """§3.1 硬约束自查：≥1 句、index 连续、0 ≤ startMs < endMs ≤ durationMs + 2000。"""
    sents = payload["sentences"]
    dur = payload["media"]["durationMs"]
    if not sents:
        raise ValueError("句单为空（未识别到任何语音词：可能无音轨或纯静音）")
    upper = dur + END_TOLERANCE_MS if dur > 0 else None
    for i, s in enumerate(sents):
        if s["index"] != i:
            raise ValueError(f"index 不连续：第 {i} 句 index={s['index']}")
        ok = 0 <= s["startMs"] < s["endMs"] and (upper is None or s["endMs"] <= upper)
        if not ok:
            raise ValueError(f"第 {i} 句时间越界：{s['startMs']}–{s['endMs']}（媒体 {dur}ms）")
