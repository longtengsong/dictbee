"""one-shot argparse 参数下界校验单测：--max-words ≥ 1、--gap-ms > 0。

非法值在参数入口即被拒（argparse 退出码 2），不会进入模型加载/转写后死循环。
运行：cd cli && .venv/bin/python -m unittest tests.test_prep -v
"""

import contextlib
import io
import unittest
from argparse import Namespace
from pathlib import Path

from dictbee_cli.contract import validate_payload
from dictbee_cli.dictbee_prep import VAD_PARAMETERS, build_payload_with_pause, parse_args, transcribe_words
from dictbee_cli.split import Word


class ArgFloorTest(unittest.TestCase):
    def test_max_words_floor_rejected(self):
        for bad in ("0", "-1"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--max-words", bad])
            self.assertEqual(cm.exception.code, 2)

    def test_gap_ms_floor_rejected(self):
        for bad in ("0", "-5"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--gap-ms", bad])
            self.assertEqual(cm.exception.code, 2)

    def test_floor_values_accepted_and_defaults_intact(self):
        a = parse_args(["a.mp4", "--max-words", "1", "--gap-ms", "1"])
        self.assertEqual((a.max_words, a.gap_ms), (1, 1))
        d = parse_args(["a.mp4"])
        self.assertEqual((d.max_words, d.gap_ms), (30, 600))

    def test_pause_split_ms_floor_rejected(self):
        """停顿优先断句 --pause-split-ms ≥ 1：非法值入口即拒（退出码 2）。"""
        for bad in ("0", "-1"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--pause-split-ms", bad])
            self.assertEqual(cm.exception.code, 2)

    def test_pause_split_ms_default_900(self):
        d = parse_args(["a.mp4"])
        self.assertEqual(d.pause_split_ms, 900)
        a = parse_args(["a.mp4", "--pause-split-ms", "1200"])
        self.assertEqual(a.pause_split_ms, 1200)

    def test_pad_start_ms_floor_and_default(self):
        """A1 句首气口 --pad-start-ms ≥ 0：负值入口即拒（退出码 2），默认 150。"""
        for bad in ("-1", "-150"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--pad-start-ms", bad])
            self.assertEqual(cm.exception.code, 2)
        self.assertEqual(parse_args(["a.mp4"]).pad_start_ms, 150)
        self.assertEqual(parse_args(["a.mp4", "--pad-start-ms", "0"]).pad_start_ms, 0)

    def test_prompt_and_hotwords_default_none_and_settable(self):
        """B1 --initial-prompt / --hotwords：缺省 None（不传），给了原样字符串。"""
        d = parse_args(["a.mp4"])
        self.assertIsNone(d.initial_prompt)
        self.assertIsNone(d.hotwords)
        a = parse_args(["a.mp4", "--initial-prompt", "Read like the textbook.",
                        "--hotwords", "DictBee CTranslate2"])
        self.assertEqual(a.initial_prompt, "Read like the textbook.")
        self.assertEqual(a.hotwords, "DictBee CTranslate2")


class PayloadGroupFieldsTest(unittest.TestCase):
    """句单 JSON v1 契约兼容：组标记（groupId/partIndex/partCount）作为可选附加字段
    随 build_payload_with_pause 进入 payload，validate_payload（只校验既有键）放行。"""

    def test_pause_split_groups_pass_through_contract(self):
        """合成复现：语法句内强停顿拆 2 段 → payload 各段带同组标记且过契约自查。"""
        words = []
        clock = 1000
        for text, gap in [("He", 200), ("stops.", 200), ("Let's", 9900),
                          ("go", 7680), ("there.", 200)]:
            words.append(Word(clock + gap, clock + gap + 300, text, 0.95))
            clock = clock + gap + 300
        args = Namespace(model="small", language="en", model_dir=None, gap_ms=600,
                         pause_split_ms=900, max_words=30, max_sec=20, min_words=3,
                         pad_start_ms=150, initial_prompt=None, hotwords=None)
        payload = build_payload_with_pause(args, "1.mp4", 100, "sha256:x", words, 25_000, "cpu")
        validate_payload(payload)  # 附加字段不破坏 v1 契约硬约束
        sents = payload["sentences"]
        self.assertEqual([s["text"] for s in sents], ["He stops.", "Let's", "go there."])
        self.assertNotIn("groupId", sents[0])
        self.assertEqual(sents[1]["groupId"], sents[2]["groupId"])
        self.assertEqual((sents[1]["partIndex"], sents[1]["partCount"]), (1, 2))
        self.assertEqual((sents[2]["partIndex"], sents[2]["partCount"]), (2, 2))

    def test_pad_start_ms_in_options_and_sentence_start(self):
        """A1：padStartMs 随 options 后置注入快照；句 startMs 按首词 start − 150 回退（≥0）。"""
        words = [Word(1000, 1300, "Lead.", 0.9)]  # 首词 start=1000 → startMs 850
        args = Namespace(model="small", language="en", model_dir=None, gap_ms=600,
                         pause_split_ms=900, max_words=30, max_sec=20, min_words=3,
                         pad_start_ms=150, initial_prompt=None, hotwords=None)
        payload = build_payload_with_pause(args, "1.mp4", 100, "sha256:x", words, 5_000, "cpu")
        validate_payload(payload)
        self.assertEqual(payload["options"]["padStartMs"], 150)
        self.assertEqual(payload["sentences"][0]["startMs"], 850)


class TranscribeKwargsTest(unittest.TestCase):
    """B1/B2 接线：transcribe 收到 initial_prompt/hotwords/vad_parameters（假模型，不跑 ASR）。"""

    class _FakeModel:
        """记录 transcribe kwargs；返回空 segment 流（迭代即结束，零解码）。"""

        def __init__(self):
            self.kwargs = None

        def transcribe(self, media, **kwargs):
            self.kwargs = kwargs

            class _Info:
                duration = 1.0

            return [], _Info()

    def test_default_namespace_omits_prompt_and_uses_tuned_vad(self):
        """缺省行为与历史一致：prompt/hotwords 均为 None；VAD 用保起音尾音调参。"""
        fake = self._FakeModel()
        args = Namespace(language="en")  # 旧式手工 Namespace：无 prompt/hotwords 字段
        words, dur = transcribe_words(fake, args, Path("a.mp4"))
        self.assertEqual((words, dur), ([], 1000))
        self.assertIsNone(fake.kwargs["initial_prompt"])
        self.assertIsNone(fake.kwargs["hotwords"])
        self.assertEqual(fake.kwargs["vad_parameters"], VAD_PARAMETERS)
        self.assertEqual(VAD_PARAMETERS, {"speech_pad_ms": 600, "min_silence_duration_ms": 2500})
        self.assertTrue(fake.kwargs["vad_filter"])

    def test_prompt_hotwords_passthrough(self):
        fake = self._FakeModel()
        args = Namespace(language="en", initial_prompt="Read like the textbook.",
                         hotwords="DictBee CTranslate2")
        transcribe_words(fake, args, Path("a.mp4"))
        self.assertEqual(fake.kwargs["initial_prompt"], "Read like the textbook.")
        self.assertEqual(fake.kwargs["hotwords"], "DictBee CTranslate2")


if __name__ == "__main__":
    unittest.main()
