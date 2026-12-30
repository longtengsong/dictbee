"""one-shot argparse 参数下界校验单测：--max-words ≥ 1、--max-sec > 0。

非法值在参数入口即被拒（argparse 退出码 2），不会进入模型加载/转写后死循环。
运行：cd cli && .venv/bin/python -m unittest tests.test_prep -v
"""

import contextlib
import io
import json
import sys
import tempfile
import unittest.mock as mock
import unittest
import numpy as np
from argparse import Namespace
from pathlib import Path

from dictbee_cli.contract import validate_payload
from dictbee_cli.dictbee_prep import (
    DEFAULT_INITIAL_PROMPT,
    VAD_FALLBACK_MIN_GAP_S,
    VAD_FALLBACK_VOICED_RATIO,
    VAD_PARAMETERS,
    VadVerdict,
    assess_vad,
    build_payload_with_pause,
    eprint,
    main,
    parse_args,
    transcribe_words,
)
from dictbee_cli.server import joblog
from dictbee_cli.split import Word
from tests.fingerprint_vectors import V1_FINGERPRINT, WAV_FINGERPRINT, v1, wav_bytes


def run_fake_transcribe(fake, args, verdict=None, log=None):
    """零解码跑 transcribe_words：假音频 + 假 VAD 块；verdict 可替换选路结果。"""
    audio = np.zeros(16000, dtype=np.float64)
    chunks = [{"start": 0, "end": 16000}]
    patches = [
        mock.patch("faster_whisper.audio.decode_audio", return_value=audio),
        mock.patch("faster_whisper.vad.get_speech_timestamps", return_value=chunks),
    ]
    if verdict is not None:
        patches.append(mock.patch("dictbee_cli.dictbee_prep.assess_vad", return_value=verdict))
    with contextlib.ExitStack() as stack:
        for patch in patches:
            stack.enter_context(patch)
        return transcribe_words(fake, args, Path("a.mp4"), log=log)


class EprintTest(unittest.TestCase):
    """stderr 缺失时进度输出必须静默退化，不写 stdout、不抛异常。"""

    def test_eprint_is_noop_when_stderr_is_none(self):
        stdout = io.StringIO()
        with mock.patch.object(sys, "stderr", None), \
             contextlib.redirect_stdout(stdout):
            eprint("x")
        self.assertEqual(stdout.getvalue(), "")

    def test_eprint_writes_normal_stderr_line(self):
        stderr = io.StringIO()
        with mock.patch.object(sys, "stderr", stderr):
            eprint("x")
        self.assertEqual(stderr.getvalue(), "x\n")

    def test_joblog_is_noop_when_stderr_is_none(self):
        job = mock.Mock(id="j1", phase="queued", pct=0.0)
        stdout = io.StringIO()
        with mock.patch.object(sys, "stderr", None), \
             contextlib.redirect_stdout(stdout):
            joblog(job)
        self.assertEqual(stdout.getvalue(), "")


class ArgFloorTest(unittest.TestCase):
    def test_max_words_floor_rejected(self):
        for bad in ("0", "-1"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--max-words", bad])
            self.assertEqual(cm.exception.code, 2)

    def test_floor_values_accepted_and_defaults_intact(self):
        a = parse_args(["a.mp4", "--max-words", "1", "--max-sec", "1"])
        self.assertEqual((a.max_words, a.max_sec), (1, 1))
        d = parse_args(["a.mp4"])
        self.assertEqual((d.max_words, d.max_sec), (30, 20))

    def test_min_words_floor_rejected(self):
        for bad in ("0", "-1"):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    parse_args(["a.mp4", "--min-words", bad])
            self.assertEqual(cm.exception.code, 2)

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


class VadArgTest(unittest.TestCase):
    def test_vad_choices_and_default(self):
        self.assertEqual(parse_args(["a.mp4"]).vad, "auto")
        self.assertEqual(parse_args(["a.mp4", "--vad", "on"]).vad, "on")
        self.assertEqual(parse_args(["a.mp4", "--vad", "off"]).vad, "off")
        self.assertEqual(parse_args(["a.mp4", "--vad", "auto"]).vad, "auto")

    def test_vad_invalid_rejected_at_argparse(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as cm:
                parse_args(["a.mp4", "--vad", "maybe"])
        self.assertEqual(cm.exception.code, 2)


class AssessVadTest(unittest.TestCase):
    sample_rate = 16000

    @staticmethod
    def sine(seconds: float, amplitude: float = 0.2) -> np.ndarray:
        t = np.arange(int(seconds * 16000), dtype=np.float64) / 16000
        return amplitude * np.sin(2 * np.pi * 220 * t)

    def test_silent_gap_is_reliable_without_numpy_warning(self):
        audio = np.concatenate([self.sine(1.0), np.zeros(3 * 16000), self.sine(1.0)])
        chunks = [{"start": 0, "end": 16000}, {"start": 64000, "end": 80000}]
        with np.errstate(all="raise"):
            verdict = assess_vad(audio, chunks)
        self.assertEqual(verdict.speech_s, 2.0)
        self.assertAlmostEqual(verdict.gap_s, 3.0)
        self.assertEqual(verdict.voiced_ratio, 0.0)
        self.assertTrue(verdict.reliable)

    def test_voiced_gap_is_not_reliable(self):
        speech = self.sine(1.0, amplitude=0.2)
        voiced_gap = self.sine(VAD_FALLBACK_MIN_GAP_S, amplitude=0.2)
        audio = np.concatenate([speech, voiced_gap, speech])
        chunks = [{"start": 0, "end": 16000},
                  {"start": 96000, "end": 112000}]
        verdict = assess_vad(audio, chunks)
        self.assertAlmostEqual(verdict.gap_s, VAD_FALLBACK_MIN_GAP_S, delta=0.051)
        self.assertGreaterEqual(verdict.voiced_ratio, VAD_FALLBACK_VOICED_RATIO)
        self.assertFalse(verdict.reliable)

    def test_short_voiced_gap_stays_reliable(self):
        speech = self.sine(1.0, amplitude=0.2)
        voiced_gap = self.sine(3.0, amplitude=0.2)
        audio = np.concatenate([speech, voiced_gap, speech])
        chunks = [{"start": 0, "end": 16000}, {"start": 64000, "end": 80000}]
        verdict = assess_vad(audio, chunks)
        self.assertGreaterEqual(verdict.voiced_ratio, VAD_FALLBACK_VOICED_RATIO)
        self.assertTrue(verdict.reliable)

    def test_overlapping_speech_chunks_count_union(self):
        audio = self.sine(2.0)
        chunks = [{"start": 0, "end": 16000}, {"start": 8000, "end": 24000}]
        verdict = assess_vad(audio, chunks)
        self.assertEqual(verdict.speech_s, 1.5)
        self.assertFalse(verdict.no_speech)

    def test_no_chunks_full_music_uses_full_audio_reference(self):
        verdict = assess_vad(self.sine(10.0, amplitude=0.2), [])
        self.assertTrue(verdict.no_speech)
        self.assertGreaterEqual(verdict.voiced_ratio, VAD_FALLBACK_VOICED_RATIO)
        self.assertFalse(verdict.reliable)

    def test_no_chunks_digital_silence_is_reliable(self):
        verdict = assess_vad(np.zeros(10 * 16000, dtype=np.float64), [])
        self.assertTrue(verdict.no_speech)
        self.assertEqual(verdict.voiced_ratio, 0.0)
        self.assertTrue(verdict.reliable)


class PayloadGroupFieldsTest(unittest.TestCase):
    """句单 JSON v2 契约：组标记（groupId/partIndex/partCount）为可选字段，
    随 build_payload_with_pause 进入 payload 并通过完整契约自查。"""

    def test_pause_split_groups_pass_through_contract(self):
        """合成复现：语法句内强停顿拆 2 段 → payload 各段带同组标记且过契约自查。"""
        words = []
        clock = 1000
        for text, gap in [("He", 200), ("stops.", 200), ("Let's", 9900),
                          ("go", 7680), ("there.", 200)]:
            words.append(Word(clock + gap, clock + gap + 300, text, 0.95))
            clock = clock + gap + 300
        args = Namespace(model="small", language="en", model_dir=None, drop_low_conf=True,
                         pause_split_ms=900, max_words=30, max_sec=20, min_words=3,
                         pad_start_ms=150, initial_prompt=None, hotwords=None)
        payload = build_payload_with_pause(args, "1.mp4", 100, "sha256:x", words, 25_000, "cpu")
        validate_payload(payload)
        sents = payload["sentences"]
        self.assertEqual([s["text"] for s in sents], ["He stops.", "Let's", "go there."])
        self.assertNotIn("groupId", sents[0])
        self.assertEqual(sents[1]["groupId"], sents[2]["groupId"])
        self.assertEqual((sents[1]["partIndex"], sents[1]["partCount"]), (1, 2))
        self.assertEqual((sents[2]["partIndex"], sents[2]["partCount"]), (2, 2))

    def test_pad_start_ms_in_options_and_sentence_start(self):
        """A1：padStartMs 随 options 后置注入快照；句 startMs 按首词 start − 150 回退（≥0）。"""
        words = [Word(1000, 1300, "Lead.", 0.9)]  # 首词 start=1000 → startMs 850
        args = Namespace(model="small", language="en", model_dir=None, drop_low_conf=True,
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
            self.media = media
            self.kwargs = kwargs

            class _Info:
                duration = 1.0

            return [], _Info()

    def run_transcribe(self, fake, args, verdict=None, log=None):
        return run_fake_transcribe(fake, args, verdict, log)

    def test_default_namespace_omits_prompt_and_uses_tuned_vad(self):
        """缺省行为与历史一致：prompt/hotwords 均为 None；VAD 用保起音尾音调参。"""
        fake = self._FakeModel()
        args = Namespace(language="en")  # 旧式手工 Namespace：无 prompt/hotwords 字段
        words, dur = self.run_transcribe(fake, args)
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
        self.run_transcribe(fake, args)
        self.assertEqual(fake.kwargs["initial_prompt"], "Read like the textbook.")
        self.assertEqual(fake.kwargs["hotwords"], "DictBee CTranslate2")


class VadPathSelectionTest(unittest.TestCase):
    class _FakeModel(TranscribeKwargsTest._FakeModel):
        pass

    @staticmethod
    def verdict(reliable: bool) -> VadVerdict:
        return VadVerdict(2.0, 5.0, 0.8 if not reliable else 0.1, reliable)

    def test_auto_unreliable_uses_full_audio_fallback(self):
        fake = VadPathSelectionTest._FakeModel()
        logs = io.StringIO()
        args = Namespace(language="en", vad="auto", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(False), log=logs.write)
        kwargs = fake.kwargs
        self.assertFalse(kwargs["vad_filter"])
        self.assertFalse(kwargs["condition_on_previous_text"])
        self.assertEqual(kwargs["initial_prompt"], DEFAULT_INITIAL_PROMPT)
        self.assertNotIn("vad_parameters", kwargs)
        self.assertIn("VAD 不可信", logs.getvalue())
        self.assertIn("改为全音频转写", logs.getvalue())

    def test_auto_reliable_keeps_tuned_vad_path(self):
        fake = VadPathSelectionTest._FakeModel()
        logs = io.StringIO()
        args = Namespace(language="en", vad="auto", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(True), log=logs.write)
        kwargs = fake.kwargs
        self.assertTrue(kwargs["vad_filter"])
        self.assertEqual(kwargs["vad_parameters"], VAD_PARAMETERS)
        self.assertNotIn("condition_on_previous_text", kwargs)
        self.assertIsNone(kwargs["initial_prompt"])
        self.assertIn("VAD 可信", logs.getvalue())

    def test_off_and_on_force_paths_and_user_prompt_wins_on_fallback(self):
        fake = VadPathSelectionTest._FakeModel()
        args = Namespace(language="en", vad="off", initial_prompt="Custom style.",
                         hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(True))
        self.assertFalse(fake.kwargs["vad_filter"])
        self.assertEqual(fake.kwargs["initial_prompt"], "Custom style.")

        fake = VadPathSelectionTest._FakeModel()
        args = Namespace(language="en", vad="on", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(False))
        kwargs = fake.kwargs
        self.assertTrue(kwargs["vad_filter"])
        self.assertNotIn("condition_on_previous_text", kwargs)
        self.assertIsNone(kwargs["initial_prompt"])

    def test_missing_vad_attribute_uses_auto_for_old_callers(self):
        fake = VadPathSelectionTest._FakeModel()
        args = Namespace(language="en", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(False))
        self.assertFalse(fake.kwargs["vad_filter"])
        self.assertEqual(fake.kwargs["initial_prompt"], DEFAULT_INITIAL_PROMPT)

    def test_vad_path_passes_decoded_ndarray_not_media_path(self):
        fake = VadPathSelectionTest._FakeModel()
        args = Namespace(language="en", vad="on", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, self.verdict(True))
        self.assertIsInstance(fake.media, np.ndarray)

    def test_no_speech_log_uses_full_audio_basis(self):
        fake = VadPathSelectionTest._FakeModel()
        logs = io.StringIO()
        verdict = VadVerdict(0.0, 10.0, 1.0, False, True)
        args = Namespace(language="en", vad="auto", initial_prompt=None, hotwords=None)
        run_fake_transcribe(fake, args, verdict, log=logs.write)
        self.assertFalse(fake.kwargs["vad_filter"])
        self.assertIn("未检出任何语音块", logs.getvalue())
        self.assertIn("按全音频能量判定", logs.getvalue())


class MediaFingerprintTest(unittest.TestCase):
    def run_prep(self, media_bytes: bytes) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            media = root / "media.wav"
            out = root / "out.json"
            media.write_bytes(media_bytes)
            with mock.patch("dictbee_cli.dictbee_prep.load_model", return_value=object()), \
                 mock.patch("dictbee_cli.dictbee_prep.transcribe_words",
                            return_value=([Word(0, 100, "hi", .9)], 1000)):
                exit_code = main([str(media), "--out", str(out), "--overwrite"])
            self.assertEqual(exit_code, 0)
            return json.loads(out.read_text(encoding="utf-8"))

    def test_prep_wav_uses_sampled_fingerprint(self):
        payload = self.run_prep(wav_bytes())
        self.assertEqual(payload["media"]["fileHash"], f"sha256:{WAV_FINGERPRINT}")
        self.assertEqual(payload["media"]["sizeBytes"], 5242924)

    def test_prep_small_file_uses_whole_file_fingerprint(self):
        payload = self.run_prep(v1())
        self.assertEqual(payload["media"]["fileHash"], f"sha256:{V1_FINGERPRINT}")


if __name__ == "__main__":
    unittest.main()
