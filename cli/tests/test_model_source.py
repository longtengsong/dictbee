"""模型来源解析 + 下载失败人话转译 单测（离线可跑，不下载模型）。

运行：cd cli && .venv/bin/python -m unittest tests.test_model_source -v
"""

import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from dictbee_cli.dictbee_prep import (
    MODEL_FIX_HINT,
    ModelNotFoundError,
    is_model_download_failure,
    load_model,
    resolve_model_source,
)


class ResolveModelSourceTest(unittest.TestCase):
    """三级解析口径（四个落点）：显式 --model-dir → <base>/models/faster-whisper-<model>（冻结包 _MEIPASS 或仓库 cli/）→ HF 档位名。"""

    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bundled = self.base / "models" / "faster-whisper-small"
        bundled.mkdir(parents=True)
        (bundled / "model.bin").write_bytes(b"ct2")

    def test_explicit_model_dir_wins(self):
        self.assertEqual(resolve_model_source("/models/x", "small", base=self.base), "/models/x")

    def test_local_models_dir_used_when_present(self):
        local = self.base / "models" / "faster-whisper-small"
        local.mkdir(parents=True, exist_ok=True)
        (local / "model.bin").write_bytes(b"ct2")
        self.assertEqual(resolve_model_source(None, "small", base=self.base), str(local))
        # 同一 base 下 tiny 没装 → 回落 HF 档位名（自动下载路径）
        self.assertEqual(resolve_model_source(None, "tiny", base=self.base), "tiny")

    def test_missing_local_falls_back_to_hf_name(self):
        self.assertEqual(resolve_model_source(None, "base", base=self.base), "base")

    def test_frozen_uses_meipass_models_dir_for_bundled_tier(self):
        with patch.object(sys, "frozen", True, create=True), \
             patch.object(sys, "_MEIPASS", str(self.base), create=True):
            self.assertEqual(
                resolve_model_source(None, "small"),
                str(self.base / "models" / "faster-whisper-small"),
            )

    def test_frozen_tier_not_bundled_falls_back_to_hf_name(self):
        with patch.object(sys, "frozen", True, create=True), \
             patch.object(sys, "_MEIPASS", str(self.base), create=True):
            self.assertEqual(resolve_model_source(None, "tiny"), "tiny")

    def test_frozen_explicit_model_dir_still_wins(self):
        with patch.object(sys, "frozen", True, create=True), \
             patch.object(sys, "_MEIPASS", str(self.base), create=True):
            self.assertEqual(resolve_model_source("/x", "small"), "/x")

    def test_explicit_base_overrides_frozen_detection(self):
        other = Path(self.enterContext(tempfile.TemporaryDirectory()))
        local = other / "models" / "faster-whisper-small"
        local.mkdir(parents=True)
        (local / "model.bin").write_bytes(b"ct2")
        with patch.object(sys, "frozen", True, create=True), \
             patch.object(sys, "_MEIPASS", str(self.base), create=True):
            self.assertEqual(resolve_model_source(None, "small", base=other), str(local))

    def test_unfrozen_ignores_meipass(self):
        local = self.base / "models" / "faster-whisper-base"
        local.mkdir(parents=True)
        (local / "model.bin").write_bytes(b"ct2")
        with patch.object(sys, "frozen", False, create=True), \
             patch.object(sys, "_MEIPASS", str(self.base), create=True):
            self.assertEqual(resolve_model_source(None, "base"), "base")


class ModelFailureHumanizeTest(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bundled = self.base / "models" / "faster-whisper-small"
        bundled.mkdir(parents=True)
        (bundled / "model.bin").write_bytes(b"ct2")

    def test_download_failure_family_detected(self):
        class LocalEntryNotFoundError(Exception):
            pass

        # 用户实跑的原始报错形态
        self.assertTrue(is_model_download_failure(LocalEntryNotFoundError(
            "Got: ConnectError: [Errno 61] Connection refused. "
            "An error happened while trying to locate the files on the Hub")))
        self.assertTrue(is_model_download_failure(
            ValueError("An error happened while trying to locate the files on the Hub: Connection refused")))
        self.assertFalse(is_model_download_failure(ValueError("音频解码失败")))

    def test_load_model_wraps_as_model_not_found(self):
        class LocalEntryNotFoundError(Exception):
            pass

        fake = types.ModuleType("faster_whisper")

        def boom(*_a, **_k):
            raise LocalEntryNotFoundError(
                "Got: ConnectError: [Errno 61] Connection refused. "
                "An error happened while trying to locate the files on the Hub")

        fake.WhisperModel = boom  # type: ignore[attr-defined]
        old = sys.modules.get("faster_whisper")
        sys.modules["faster_whisper"] = fake
        try:
            args = types.SimpleNamespace(model="base", model_dir=None)
            with self.assertRaises(ModelNotFoundError) as cm:
                load_model(args, "cpu")
        finally:
            if old is None:
                sys.modules.pop("faster_whisper", None)
            else:
                sys.modules["faster_whisper"] = old
        self.assertIn(MODEL_FIX_HINT, str(cm.exception))
        self.assertIn("LocalEntryNotFoundError", str(cm.exception))  # 原始错误保留在括号里

    def test_load_model_resolves_bundled_dir_when_frozen(self):
        fake = types.ModuleType("faster_whisper")
        sources = []

        def record_source(source, *_args, **_kwargs):
            sources.append(source)
            return object()

        fake.WhisperModel = record_source  # type: ignore[attr-defined]
        old = sys.modules.get("faster_whisper")
        sys.modules["faster_whisper"] = fake
        try:
            args = types.SimpleNamespace(model="small", model_dir=None)
            with patch.object(sys, "frozen", True, create=True), \
                 patch.object(sys, "_MEIPASS", str(self.base), create=True):
                load_model(args, "cpu")
        finally:
            if old is None:
                sys.modules.pop("faster_whisper", None)
            else:
                sys.modules["faster_whisper"] = old
        self.assertEqual(sources, [str(self.base / "models" / "faster-whisper-small")])


if __name__ == "__main__":
    unittest.main()
