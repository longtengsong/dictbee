"""句单 JSON v2 契约校验单测（CLI 侧仲裁实现）。"""

import json
import unittest
from pathlib import Path

from dictbee_cli.contract import CONTRACT_VERSION, FORMAT_ID, build_payload, validate_payload
from dictbee_cli.split import Word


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


if __name__ == "__main__":
    unittest.main()
