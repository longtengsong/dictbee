"""句单 JSON v2 契约校验单测（CLI 侧仲裁实现）。"""

import hashlib
import json
import unittest
import tempfile
from pathlib import Path

from dictbee_cli.contract import (
    CONTRACT_VERSION,
    FORMAT_ID,
    build_payload,
    file_fingerprint,
    validate_payload,
)
from dictbee_cli.split import Word
from tests.fingerprint_vectors import (
    V1_FINGERPRINT,
    V1_WHOLE_SHA256,
    V2_FINGERPRINT,
    V2_WHOLE_SHA256,
    V3_FINGERPRINT,
    V3_WHOLE_SHA256,
    V4_FINGERPRINT,
    WAV_ALT_FINGERPRINT,
    WAV_ALT_WHOLE_SHA256,
    WAV_FINGERPRINT,
    WAV_WHOLE_SHA256,
    wav_bytes,
    v1,
    v2,
    v3,
    v4,
)


FIXTURE = Path(__file__).resolve().parent / "fixtures" / "golden-1mp4.sentences.json"


def valid_payload() -> dict:
    """最小合法 v2 句单；各用例按需只改一个字段。"""
    return {
        "format": FORMAT_ID,
        "version": CONTRACT_VERSION,
        "generator": {"tool": "test", "toolVersion": "0", "engine": "faster-whisper",
                      "model": "small", "language": "en", "device": "cpu", "computeType": "int8"},
        "media": {"fileName": "a.mp4", "durationMs": 1000, "sizeBytes": 8},
        "options": {"pauseSplitMs": 900, "padStartMs": 150, "maxWords": 30, "maxSec": 20,
                    "minWords": 3, "dropLowConf": True},
        "sentences": [{"index": 0, "startMs": 0, "endMs": 500, "text": "hi", "source": "asr"}],
    }


class ContractV2Test(unittest.TestCase):
    def test_fixture_passes_full_v2_validation(self):
        validate_payload(json.loads(FIXTURE.read_text(encoding="utf-8")))

    def test_options_missing_field_rejected(self):
        for key in ("pauseSplitMs", "padStartMs", "maxWords", "maxSec", "minWords", "dropLowConf"):
            payload = valid_payload()
            del payload["options"][key]
            with self.assertRaises(ValueError) as cm:
                validate_payload(payload)
            self.assertIn(key, str(cm.exception))

    def test_option_bounds_and_types_rejected(self):
        for key, bad in (("pauseSplitMs", 0), ("padStartMs", -1), ("maxWords", 0),
                         ("maxSec", 0), ("minWords", 0), ("dropLowConf", "true"),
                         ("maxWords", True), ("maxWords", "30")):
            payload = valid_payload()
            payload["options"][key] = bad
            with self.assertRaises(ValueError):
                validate_payload(payload)

    def test_version_must_be_two(self):
        for version in (1, 3, 2.0, None, "2"):
            payload = valid_payload()
            payload["version"] = version
            with self.assertRaises(ValueError) as cm:
                validate_payload(payload)
            self.assertIn("version", str(cm.exception))

    def test_generated_payload_has_v2_options_without_dead_fields(self):
        args = type("Args", (), {
            "model": "small", "language": "en", "device": "cpu", "pause_split_ms": 900,
            "pad_start_ms": 150, "max_words": 30, "max_sec": 20, "min_words": 3,
            "drop_low_conf": True,
        })()
        payload = build_payload(args, "a.mp4", 8, "digest", [Word(0, 100, "hi", .9)], 1000, "cpu")
        validate_payload(payload)
        self.assertNotIn("gapMs", payload["options"])
        self.assertNotIn("modelDir", payload["generator"])


class FileFingerprintTest(unittest.TestCase):
    def test_file_fingerprint_cross_language_vectors(self):
        vectors = [(v1, V1_FINGERPRINT), (v2, V2_FINGERPRINT),
                   (v3, V3_FINGERPRINT), (v4, V4_FINGERPRINT)]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for i, (media_bytes, expected) in enumerate(vectors):
                with self.subTest(index=i):
                    path = root / f"v{i + 1}"
                    path.write_bytes(media_bytes())
                    self.assertEqual(file_fingerprint(path), expected)

    def test_file_fingerprint_wav_cross_language_vectors(self):
        vectors = [
            (wav_bytes, {}, WAV_FINGERPRINT, WAV_WHOLE_SHA256),
            (wav_bytes, {'flip': True}, WAV_ALT_FINGERPRINT, WAV_ALT_WHOLE_SHA256),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for i, (make_bytes, kwargs, fingerprint, whole_sha256) in enumerate(vectors):
                with self.subTest(index=i):
                    media_bytes = make_bytes(**kwargs)
                    path = root / f"wav-{i}"
                    path.write_bytes(media_bytes)
                    self.assertEqual(file_fingerprint(path), fingerprint)
                    self.assertEqual(hashlib.sha256(media_bytes).hexdigest(), whole_sha256)

    def test_fingerprint_boundary_whole_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exact = root / "v2"
            larger = root / "v3"
            exact.write_bytes(v2())
            larger.write_bytes(v3())
            self.assertEqual(file_fingerprint(exact), V2_WHOLE_SHA256)
            self.assertNotEqual(file_fingerprint(larger), V3_WHOLE_SHA256)

    def test_build_payload_hashes_file_fingerprint(self):
        args = type("Args", (), {
            "model": "small", "language": "en", "device": "cpu", "pause_split_ms": 900,
            "pad_start_ms": 150, "max_words": 30, "max_sec": 20, "min_words": 3,
            "drop_low_conf": True,
        })()
        payload = build_payload(args, "a.mp4", 4_194_305, V3_FINGERPRINT,
                                [Word(0, 100, "hi", .9)], 1000, "cpu")
        self.assertEqual(payload["media"]["fileHash"], f"sha256:{V3_FINGERPRINT}")

    def test_validate_payload_file_hash_type_is_optional_string(self):
        payload = valid_payload()
        payload["media"]["fileHash"] = 123
        with self.assertRaises(ValueError):
            validate_payload(payload)
        payload["media"]["fileHash"] = "sha256:x"
        validate_payload(payload)
        del payload["media"]["fileHash"]
        validate_payload(payload)


if __name__ == "__main__":
    unittest.main()
