"""golden 基准夹具完整性：用户校对句单原样入库，防手滑改动（回归基准会失真）。

夹具来源一行说明见 tests/fixtures/README.md；内容必须与 eval/1.sentences.json
逐字节一致（复制时不改内容），这里只校验可加载与基本形状。
"""

import json
import unittest
from pathlib import Path

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "golden-1mp4.sentences.json"


class GoldenFixtureTest(unittest.TestCase):
    def test_loads_as_dictbee_sentences_v2(self):
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(data["format"], "dictbee.sentences")
        self.assertEqual(data["version"], 2)
        self.assertEqual(data["media"]["fileName"], "1.mp4")

    def test_v2_options_and_no_dead_fields(self):
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(set(data["options"]), {
            "pauseSplitMs", "padStartMs", "maxWords", "maxSec", "minWords", "dropLowConf"
        })
        self.assertNotIn("modelDir", data["generator"])

    def test_30_sentences_18_user_proofread(self):
        """基线口径：30 句，其中用户校对（source=user）18 句、未改（asr）12 句。"""
        sentences = json.loads(FIXTURE.read_text(encoding="utf-8"))["sentences"]
        self.assertEqual(len(sentences), 30)
        self.assertEqual(sum(1 for s in sentences if s.get("source") == "user"), 18)
        self.assertEqual(sum(1 for s in sentences if s.get("source") == "asr"), 12)


if __name__ == "__main__":
    unittest.main()
