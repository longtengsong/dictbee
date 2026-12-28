"""断句纯逻辑单测（mvp.md §4.4 + §3.1 约束，两段式 v3）。

运行：cd cli && .venv/bin/python -m unittest tests.test_split -v
（不需要下载模型，纯函数自测。）

两段式：第一阶段按句末标点切语法句（句边界只看标点）；第二阶段语法句内长停顿
（≥ pause_split_ms）拆段并打组标记；上限兜底与短段合并只作用段级、不跨语法句
与强停顿。
"""

import unittest

from dictbee_cli.split import (PAD_MS, PAD_START_MS, LOW_CONF_MAX_PROB, Word,
                               _has_sentence_end, _merge_parts, _split_on_pauses,
                               build_sentences)


class Seq:
    """词序列构造器：add(text, gap=词前间隙 ms, dur=词长 ms, p=概率)。"""

    def __init__(self, start_ms: int = 1000):
        self.clock = start_ms

    def add(self, text: str, gap: int = 200, dur: int = 300, p: float = 0.95) -> Word:
        s = self.clock + gap
        e = s + dur
        self.clock = e
        return Word(s, e, text, p)

    def many(self, n: int, template: str = "w{}", **kw) -> list[Word]:
        return [self.add(template.format(i), **kw) for i in range(n)]


class GrammarStage(unittest.TestCase):
    """第一阶段：语法句边界完全按句末标点，停顿不产生句边界。"""

    def test_punctuation_breaks(self):
        s = Seq()
        words = [s.add("This"), s.add("is"), s.add("a"), s.add("test."),
                 s.add("Next"), s.add("one"), s.add("here.")]
        out = build_sentences(words)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["text"], "This is a test.")
        self.assertEqual(out[1]["text"], "Next one here.")

    def test_trailing_quote_breaks(self):
        s = Seq()
        words = [s.add("He"), s.add('said."'), s.add("Then"), s.add("more.")]
        # min_words=1：两段式下并段只在语法句内，两语法句天然独立；参数照旧传 1
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ['He said."', "Then more."])

    def test_comma_alone_does_not_break(self):
        s = Seq()
        words = [s.add("well,"), s.add("then"), s.add("go.")]
        self.assertEqual(len(build_sentences(words)), 1)

    def test_weak_pause_does_not_break_sentence_boundary(self):
        """两段式：弱停顿（≤ pause_split_ms）不再产生句边界，语法句按标点完整保留。"""
        s = Seq()
        words = [s.add("Keep"), s.add("going"), s.add("here", gap=700),
                 s.add("after", gap=200), s.add("pause.")]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["Keep going here after pause."])

    def test_no_punctuation_whole_stream_is_one_grammar_sentence(self):
        """无任何句末标点 → 整个词流一个语法句；无长停顿且不超上限 → 整句一段。"""
        s = Seq()
        words = s.many(6, template="word{}")  # 无标点、等间隙 200ms、总跨度 ~3s
        out = build_sentences(words, min_words=1)
        self.assertEqual(len(out), 1)
        self.assertNotIn("groupId", out[0])
        self.assertEqual(out[0]["text"], " ".join(w.text for w in words))

    def test_negative_gap_never_breaks(self):
        s = Seq()
        w1 = s.add("Hello")
        w2 = Word(w1.end_ms - 100, w1.end_ms + 200, "there", 0.9)
        self.assertEqual(len(build_sentences([w1, w2])), 1)


class PunctuationlessFallback(unittest.TestCase):
    """v3.1：整条无标点词流用强停顿/上限直接成句；有任一句末标点回到两段式组标记。"""

    def test_pause_parts_are_independent_sentences_without_group_fields(self):
        s = Seq()
        words = [s.add("one"), s.add("two"), s.add("three", gap=900),
                 s.add("four"), s.add("five", gap=900), s.add("six")]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out],
                         ["one two", "three four", "five six"])
        self.assertEqual([x["index"] for x in out], [0, 1, 2])
        for sentence in out:
            self.assertNotIn("groupId", sentence)
            self.assertNotIn("partIndex", sentence)
            self.assertNotIn("partCount", sentence)

    def test_any_sentence_end_restores_grouping(self):
        s = Seq()
        words = [s.add("one"), s.add("two"), s.add("three", gap=900),
                 s.add("four"), s.add("five", gap=900), s.add("six.")]
        self.assertTrue(_has_sentence_end(words))
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out],
                         ["one two", "three four", "five six."])
        self.assertEqual(out[0]["groupId"], out[1]["groupId"])
        self.assertEqual(out[1]["groupId"], out[2]["groupId"])
        self.assertEqual([(x["partIndex"], x["partCount"]) for x in out],
                         [(1, 3), (2, 3), (3, 3)])

    def test_word_cap_without_punctuation_keeps_parts_ungrouped(self):
        """>30 词无标点靠上限兜底切 2 段：各自成句、无组字段，切点与有标点版一致。"""
        plain = Seq()
        plain_words = plain.many(35)
        punctuated = Seq()
        punct_words = punctuated.many(34) + [punctuated.add("end.")]
        out = build_sentences(plain_words, min_words=1)
        punct_out = build_sentences(punct_words, min_words=1)
        self.assertEqual(len(out), 2)
        self.assertEqual([(x["startMs"], x["endMs"]) for x in out],
                         [(x["startMs"], x["endMs"]) for x in punct_out])
        for sentence in out:
            self.assertNotIn("groupId", sentence)
            self.assertNotIn("partIndex", sentence)
            self.assertNotIn("partCount", sentence)
        self.assertEqual(punct_out[0]["groupId"], punct_out[1]["groupId"])


class CapBackstop(unittest.TestCase):
    """上限兜底保留：超 maxWords/maxSec 的段按 逗号→最大间隙→硬断 切开。"""

    def test_split_at_most_recent_comma(self):
        s = Seq()
        words = [s.add("way," if i == 19 else f"w{i}") for i in range(35)]
        out = build_sentences(words, min_words=1)
        self.assertEqual(len(out), 2)
        self.assertEqual(len(out[0]["text"].split()), 20)  # 最近的逗号在第 20 词后
        self.assertIn("way,", out[0]["text"].split())

    def test_split_at_largest_gap_when_no_comma(self):
        s = Seq()
        words = [s.add(f"w{i}", gap=900 if i == 24 else 200) for i in range(33)]
        # 33 词一个语法句；w23|w24 间 900ms 强停顿先拆段 → 首段 24 词
        out = build_sentences(words, min_words=1)
        self.assertEqual(len(out[0]["text"].split()), 24)

    def test_hard_break_respects_word_cap(self):
        s = Seq()
        words = s.many(62, gap=200)  # 无标点、等间隙、无逗号
        out = build_sentences(words, min_words=1)
        counts = [len(x["text"].split()) for x in out]
        self.assertEqual(sum(counts), 62)  # 词一个不丢
        self.assertTrue(all(c <= 30 for c in counts))
        self.assertGreaterEqual(len(out), 2)

    def test_duration_overflow_hard_breaks(self):
        s = Seq()
        words = s.many(50, gap=0, dur=500)  # 总时长 25s > maxSec 20s，无正向间隙
        # maxWords 提到 50，保证先触发的是时长规则而非词数规则；硬断 len//2 → 25/25
        out = build_sentences(words, min_words=1, max_words=50)
        self.assertEqual([len(x["text"].split()) for x in out], [25, 25])


class TwoStage(unittest.TestCase):
    """两段式主路径（8 例）：标点定句、句内停顿分段、组标记、并段范围、完整性。"""

    def test_1_pause_inside_sentence_splits_parts_with_group_marks(self):
        """句内强停顿拆段：句边界不动（仍 1 个语法句），段打同组标记。"""
        s = Seq()
        words = [s.add("He"), s.add("turns"), s.add("right"), s.add("and"),
                 s.add("Susu"), s.add("stops."),
                 s.add("Let's", gap=9900),   # 语法句内强停顿：拆出的第 1 段
                 s.add("go", gap=7680),      # 第二处强停顿：拆出的第 2 段
                 s.add("there.", gap=200)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out],
                         ["He turns right and Susu stops.", "Let's", "go there."])
        self.assertNotIn("groupId", out[0])  # 前一语法句整段未拆：不设组字段
        self.assertEqual(out[1]["groupId"], out[2]["groupId"])
        self.assertEqual(out[1]["groupId"], "g2")  # 语法句序号 1 起（含未拆句计数）
        self.assertEqual((out[1]["partIndex"], out[1]["partCount"]), (1, 2))
        self.assertEqual((out[2]["partIndex"], out[2]["partCount"]), (2, 2))

    def test_2_strong_pause_threshold_boundary_900(self):
        """阈值边界：默认 pause_split_ms=900，899ms 整句一段、900ms 拆 2 段。"""
        s = Seq()
        words899 = [s.add("a"), s.add("b", gap=899), s.add("c.")]
        words900 = [s.add("a"), s.add("b", gap=900), s.add("c.")]
        one = build_sentences(words899, min_words=1)
        two = build_sentences(words900, min_words=1)
        self.assertEqual(len(one), 1)
        self.assertNotIn("groupId", one[0])
        self.assertEqual(len(two), 2)
        self.assertEqual({x["groupId"] for x in two}, {"g1"})
        self.assertEqual([x["partIndex"] for x in two], [1, 2])

    def test_3_three_parts_without_punctuation_are_independent(self):
        """v3.1 无标点流兜底：句内两处强停顿拆 3 段直接成句，不设组标记。"""
        s = Seq()
        words = [s.add("keep"), s.add("calm", gap=1200), s.add("and", gap=1200),
                 s.add("read", gap=200), s.add("on")]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["keep", "calm", "and read on"])
        self.assertTrue(all("groupId" not in x for x in out))
        self.assertTrue(all("partIndex" not in x for x in out))
        self.assertTrue(all("partCount" not in x for x in out))

    def test_4_group_ids_follow_grammar_sentence_index(self):
        """groupId 随语法句序号区分（未拆句占位计数）；单段语法句不设组字段。"""
        s = Seq()
        words = [s.add("First"), s.add("part", gap=1200), s.add("ends."),
                 s.add("Whole"), s.add("one", gap=200), s.add("here."),
                 s.add("Last"), s.add("bit.", gap=1200)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out],
                         ["First", "part ends.", "Whole one here.", "Last", "bit."])
        self.assertEqual([x.get("groupId") for x in out], ["g1", "g1", None, "g3", "g3"])
        self.assertEqual([x.get("partIndex") for x in out], [1, 2, None, 1, 2])
        self.assertEqual([x.get("partCount") for x in out], [2, 2, None, 2, 2])

    def test_5_merge_only_within_grammar_sentence(self):
        """短段合并只作用于同一语法句内的段：跨语法句的短句不再并入。"""
        s = Seq()
        words = [s.add("Hi."), s.add("one", gap=200), s.add("two", gap=1200),
                 s.add("three.", gap=1200)]
        out = build_sentences(words, min_words=2)
        # v2 会把 Hi. 并进 one（「Hi. one」混合段）；两段式：并段不跨语法句
        self.assertEqual([x["text"] for x in out], ["Hi.", "one", "two", "three."])
        self.assertNotIn("groupId", out[0])  # Hi. 单段语法句：无组标记
        self.assertEqual([x.get("groupId") for x in out[1:]], ["g2", "g2", "g2"])
        self.assertEqual([x.get("partIndex") for x in out[1:]], [1, 2, 3])
        self.assertEqual([x.get("partCount") for x in out[1:]], [3, 3, 3])

    def test_6_merge_within_sentence_never_crosses_strong_pause(self):
        """同语法句内短段合并：被强停顿隔开的段不并回（句内静音不回流）。

        合成复现 1.mp4 主回归：语法句内 9.9s 强停顿拆出的段即使只有 1 词也保留。
        """
        s = Seq()
        words = [s.add("He"), s.add("turns"), s.add("right"), s.add("and"),
                 s.add("Susu"), s.add("stops."),
                 s.add("Let's", gap=9900),   # 强停顿拆出的短段
                 s.add("go", gap=7680), s.add("there.", gap=200)]
        out = build_sentences(words)
        self.assertEqual([x["text"] for x in out],
                         ["He turns right and Susu stops.", "Let's", "go there."])
        self.assertEqual(out[1]["groupId"], out[2]["groupId"])
        self.assertEqual(out[1]["text"], "Let's")  # 段文本 = 实际转写，不改写标点

    def test_7_sentence_inner_silence_below_pause_split(self):
        """不变量：任何输出句的句内最长词间隙 < pause_split_ms（强停顿必在段边界）。"""
        s = Seq()
        words = [s.add("He"), s.add("waits", gap=950), s.add("here."),
                 s.add("Then", gap=5000), s.add("again", gap=2000), s.add("goes", gap=1200),
                 s.add("on.", gap=150)]
        for ps in (900, 2000, 5000):
            out = build_sentences(words, pause_split_ms=ps, min_words=1)
            self.assertGreaterEqual(len(out), 1)
            k = 0
            for sent in out:  # 按词数切回词子序列，逐句重算句内最大间隙
                n = len(sent["text"].split())
                seq = words[k:k + n]
                k += n
                inner = [seq[i + 1].start_ms - seq[i].end_ms for i in range(len(seq) - 1)]
                self.assertLess(max(inner, default=0), ps, f"pause_split_ms={ps}")

    def test_8_grammar_integrity_no_word_loss(self):
        """语法句完整性：全部输出句按序拼回 = 词流全文（无丢词/重排/重复）。"""
        s = Seq()
        words = (s.many(5, template="a{}")
                 + [s.add("mid.", gap=950)]
                 + s.many(4, template="b{}", gap=1100)
                 + [s.add("tail,", gap=200)] + s.many(30, template="c{}"))
        out = build_sentences(words, min_words=1)
        self.assertEqual(" ".join(x["text"] for x in out),
                         " ".join(w.text for w in words))  # 词一个不丢、顺序不变
        self.assertTrue(all(x["index"] == i for i, x in enumerate(out)))


class MergeScope(unittest.TestCase):
    """短段合并的作用域与优先级（段级，直接测 _merge_parts）。"""

    @staticmethod
    def parts(sizes, gap_ms=100):
        s = Seq()
        return [[s.add(f"w{i}") for i in range(n)] if k == 0
                else [s.add(f"w{i}", gap=gap_ms) for i in range(n)]
                for k, n in enumerate(sizes)]

    def test_merge_into_previous_part_preferred(self):
        """同语法句内短段优先并入前段（边界无强停顿、并后不超上限）。"""
        parts = self.parts([8, 3, 7])
        out = _merge_parts(parts, min_words=4, max_words=11,
                           max_sec_ms=20_000, pause_split_ms=900)
        self.assertEqual([len(g) for g in out], [11, 7])  # 3 词段并入前段

    def test_merge_into_next_part_when_previous_over_cap(self):
        """并入前段会超词数上限 → 改并入后段（上限兜底不被合并破坏）。"""
        parts = self.parts([9, 3, 7])
        out = _merge_parts(parts, min_words=4, max_words=11,
                           max_sec_ms=20_000, pause_split_ms=900)
        self.assertEqual([len(g) for g in out], [9, 10])  # 3 词段并入后段

    def test_short_part_kept_when_separated_by_strong_pause(self):
        """强停顿隔开的短段不并（并段不跨强停顿，语义不变）。"""
        parts = self.parts([8, 3, 7], gap_ms=1200)
        out = _merge_parts(parts, min_words=4, max_words=50,
                           max_sec_ms=20_000, pause_split_ms=900)
        self.assertEqual([len(g) for g in out], [8, 3, 7])

    def test_short_sentence_kept_when_neighbors_too_long(self):
        """相邻时长和 ≥ maxSec 时短段/短句保留（跨语法句场景天然独立）。"""
        s = Seq()
        left = s.many(40, gap=0, dur=500, template="L{}")  # 恰好 20s 句（不溢出）
        left[-1] = Word(left[-1].start_ms, left[-1].end_ms, "end.", 0.9)
        mid = [s.add("um.", gap=200, dur=500)]
        right = s.many(40, gap=0, dur=500, template="R{}")
        right[-1] = Word(right[-1].start_ms, right[-1].end_ms, "done.", 0.9)
        out = build_sentences(left + mid + right, min_words=3, max_words=50)
        self.assertEqual(len(out), 3)
        self.assertEqual(out[1]["text"], "um.")


class SplitOnPauses(unittest.TestCase):
    """第二阶段切分函数边界：重叠词、单段、阈值 =1。"""

    def test_overlap_and_short_gaps_stay_together(self):
        s = Seq()
        w1 = s.add("a")
        w2 = Word(w1.end_ms - 50, w1.end_ms + 200, "b", 0.9)  # 重叠
        w3 = s.add("c.", gap=899)  # 阈值下不上段界
        self.assertEqual(_split_on_pauses([w1, w2, w3], 900), [[w1, w2, w3]])

    def test_threshold_one_splits_every_positive_gap(self):
        s = Seq()
        words = [s.add("a"), s.add("b", gap=50), s.add("c.")]
        self.assertEqual([len(g) for g in _split_on_pauses(words, 1)], [1, 1, 1])


class Output(unittest.TestCase):
    def test_fields_and_pad(self):
        s = Seq(start_ms=1000)
        words = [s.add("Hello", gap=0, dur=400), s.add("world.", gap=100, dur=600, p=0.8)]
        out = build_sentences(words)
        o = out[0]
        self.assertEqual(set(o), {"index", "startMs", "endMs", "text", "confidence", "source"})
        self.assertEqual(o["startMs"], 1000 - PAD_START_MS)  # 句首气口 150ms 回退
        self.assertEqual(o["endMs"], 2100 + PAD_MS)
        self.assertEqual(o["text"], "Hello world.")
        self.assertAlmostEqual(o["confidence"], (0.95 + 0.8) / 2, places=4)
        self.assertEqual(o["source"], "asr")

    def test_pad_clamped_to_media_duration(self):
        s = Seq(start_ms=1000)
        words = [s.add("Hello", gap=0, dur=400), s.add("world.", gap=100, dur=600)]
        o = build_sentences(words, media_duration_ms=2200)[0]
        self.assertEqual(o["endMs"], 2200)
        self.assertLess(o["startMs"], o["endMs"])

    def test_empty_words(self):
        self.assertEqual(build_sentences([]), [])

    def test_contract_invariants(self):
        s = Seq()
        words = [s.add("A"), s.add("b."), s.add("C"), s.add("d."), s.add("E.")]
        out = build_sentences(words, media_duration_ms=10000)
        # 两段式：句 = 语法句，E. 不再跨语法句并入前句 → 3 句（v2 为 1 句）
        self.assertEqual([x["text"] for x in out], ["A b.", "C d.", "E."])
        for i, o in enumerate(out):
            self.assertEqual(o["index"], i)
            self.assertEqual(o["startMs"], 1200 - PAD_START_MS + i * 1000)  # 句首气口回退
            self.assertLessEqual(o["endMs"], 10000 + 2000)
            self.assertLess(o["startMs"], o["endMs"])
        self.assertEqual(out[-1]["endMs"], 3500 + PAD_MS)  # 未触 clamp


class PadStart(unittest.TestCase):
    """A1 句首气口：句 startMs = max(0, 首词 start − padStartMs)，默认 150，下限 0。"""

    def test_default_pad_start_150(self):
        s = Seq(start_ms=1000)
        words = [s.add("Go.", gap=0, dur=300)]
        o = build_sentences(words)[0]
        self.assertEqual(o["startMs"], 850)
        self.assertEqual(build_sentences(words, pad_start_ms=150)[0]["startMs"], 850)
        self.assertEqual(build_sentences(words, pad_start_ms=0)[0]["startMs"], 1000)

    def test_pad_start_clamped_to_zero_near_media_head(self):
        """首词 start < padStartMs → 0 下限（契约硬约束 startMs ≥ 0）。"""
        s = Seq(start_ms=0)
        words = [s.add("Hi.", gap=100, dur=300)]  # 首词 start=100
        o = build_sentences(words)[0]  # 100 − 150 → 钳到 0
        self.assertEqual(o["startMs"], 0)
        self.assertLess(o["startMs"], o["endMs"])

    def test_pad_start_applies_per_sentence_part(self):
        """句首气口作用于每个输出句（段）起点：强停顿拆段后各段各自回退，0 下限逐段生效。"""
        s = Seq(start_ms=100)
        words = [s.add("Wake", gap=0), s.add("up,", gap=200),
                 s.add("then", gap=9900), s.add("go.", gap=200)]
        out = build_sentences(words)  # 同一语法句被强停顿拆 2 段，同组
        self.assertEqual([o["text"] for o in out], ["Wake up,", "then go."])
        self.assertEqual([o["startMs"] for o in out], [0, 10650])  # 100−150→0；10800−150
        self.assertEqual(out[0]["groupId"], out[1]["groupId"])

    def test_pad_start_negative_raises(self):
        s = Seq()
        words = [s.add("Hello"), s.add("world.", gap=500)]
        with self.assertRaises(ValueError):
            build_sentences(words, pad_start_ms=-1)


class ParamGuards(unittest.TestCase):
    """参数下界（死循环防御）：maxWords ≥ 1、maxSec > 0、pauseSplitMs ≥ 1。

    回归背景：maxWords=0/负数时规则 c 的断点被 `min(k, max_words)` 压成 0，
    兜底切点不推进 → while 死循环（one-shot 挂死 / serve 单 worker 卡死）。
    """

    def setUp(self):
        s = Seq()
        # 有正向间隙：旧实现 maxWords=0 在 _break_index 间隙路径上返回 0 切点，必然死循环
        self.words = [s.add("Hello"), s.add("world", gap=500)]

    def test_max_words_below_one_raises(self):
        for bad in (0, -1):
            with self.assertRaises(ValueError):
                build_sentences(self.words, max_words=bad)

    def test_max_sec_not_positive_raises(self):
        for bad in (0, -0.5):
            with self.assertRaises(ValueError):
                build_sentences(self.words, max_sec=bad)

    def test_pause_split_ms_below_one_raises(self):
        for bad in (0, -1):
            with self.assertRaises(ValueError):
                build_sentences(self.words, pause_split_ms=bad)

    def test_pad_start_ms_below_zero_raises(self):
        with self.assertRaises(ValueError):
            build_sentences(self.words, pad_start_ms=-150)

    def test_floor_values_still_break_normally(self):
        out = build_sentences(self.words, max_words=1, min_words=1)
        self.assertEqual([x["text"] for x in out], ["Hello", "world"])


class CapOverflowGrouping(unittest.TestCase):
    """有句末标点时，上限兜底切出的子段同属一个语法句 → 同样打组标记。"""

    def test_overflow_split_same_grammar_sentence_is_grouped(self):
        s = Seq()
        words = [s.add("way," if i == 19 else f"w{i}") for i in range(34)] + [s.add("end.")]
        out = build_sentences(words, min_words=1)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["groupId"], out[1]["groupId"])
        self.assertEqual(out[0]["groupId"], "g1")  # 无标点：整个词流是语法句 1
        self.assertEqual((out[0]["partIndex"], out[1]["partIndex"]), (1, 2))
        self.assertEqual((out[0]["partCount"], out[1]["partCount"]), (2, 2))

    def test_cap_parts_then_pause_parts_all_grouped(self):
        """强停顿段再触发兜底切分：切出的全部子段同组（不区分切分成因）。"""
        s = Seq()
        words = ([s.add("Intro")] + [s.add(f"x{i}", gap=1200) for i in range(40)]
                 + [s.add("final.", gap=1200)])
        out = build_sentences(words, min_words=1)
        texts = [x["text"] for x in out]
        self.assertEqual(texts[0], "Intro")  # 强停顿拆出的第 1 段
        self.assertEqual(texts[-1], "final.")
        marks = {x.get("groupId") for x in out[1:]}
        self.assertEqual(marks, {"g1"})  # 其余子段同组（Intro 也是组内第 1 段）
        self.assertEqual([x["partCount"] for x in out], [len(out)] * len(out))
        self.assertEqual([x["partIndex"] for x in out[1:]], list(range(2, len(out) + 1)))


class LowConfIsolatedDefense(unittest.TestCase):
    """低置信孤立词段防线：「词数==1 且 词概率 < 0.3 且两侧词间隙 ≥ pauseSplitMs」的段。

    动机（1.mp4 实测，见 eval/eval-report.md）：ASR 把 94.3s/240.6s 的句首词 "Then"
    错位到上一句尾部（conf≈0.086/0.089），两侧 9.5s/5.0s 强停顿使其各自成段
    → 多拆 2 句 + 文本错位。防线默认开启；关闭（drop_low_conf=False）= 防线前行为。
    """

    def then_scene(self, start_ms=80000):
        """合成复刻 1.mp4 "Then" 场景：conf 0.086，与前词间隙 9.5s、与后词 5.0s。"""
        s = Seq(start_ms=start_ms)
        return s, [s.add("and"), s.add("turn"), s.add("left."),
                   s.add("Then", gap=9500, dur=1870, p=0.086),  # 错位幻觉词
                   s.add("Susu", gap=5000), s.add("stops.")]

    def test_1_then_hallucination_absorbed_into_previous_sentence(self):
        """复刻 "Then" 场景：并入前一句（文本追加、区间扩到覆盖），不再单独成段。"""
        s, words = self.then_scene()  # "Then" = [91000, 92870]
        out = build_sentences(words)
        self.assertEqual([x["text"] for x in out], ["and turn left. Then", "Susu stops."])
        self.assertEqual(out[0]["endMs"], 92870 + PAD_MS)  # 区间扩到覆盖幻觉词
        self.assertNotIn("groupId", out[0])  # 前句仍是单段语法句
        self.assertNotIn("groupId", out[1])  # 幻觉段被吸收后剩单段 → 组标记消失
        # 词流完整性（防线例外内）：全部词按序保留，无丢词
        self.assertEqual(" ".join(x["text"] for x in out), " ".join(w.text for w in words))

    def test_2_disabled_reproduces_pre_defense_behavior(self):
        """--no-drop-low-conf（drop_low_conf=False）：完全回到防线前行为（幻觉段仍在）。"""
        s, words = self.then_scene()
        out = build_sentences(words, drop_low_conf=False)
        self.assertEqual([x["text"] for x in out], ["and turn left.", "Then", "Susu stops."])
        self.assertEqual(out[1]["text"], "Then")
        self.assertEqual(out[1]["groupId"], "g2")
        self.assertEqual((out[1]["partIndex"], out[1]["partCount"]), (1, 2))
        self.assertAlmostEqual(out[1]["confidence"], 0.086, places=4)

    def test_3_normal_confidence_then_not_killed(self):
        """反例：句首 "Then" 词概率 0.9（正常词），即使两侧强停顿也不触发。"""
        s = Seq()
        words = [s.add("Go."), s.add("Then", gap=1200, p=0.9),
                 s.add("turn", gap=1100), s.add("left.")]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["Go.", "Then", "turn left."])

    def test_4_low_conf_without_strong_pauses_no_trigger(self):
        """反例：词概率 < 0.3 但两侧间隙 < pauseSplitMs（非孤立）→ 不触发，走原流水线。"""
        s = Seq()
        words = [s.add("He"), s.add("mumbled", gap=200, p=0.2), s.add("ok.", p=0.9)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["He mumbled ok."])

    def test_5_stream_head_without_previous_dropped(self):
        """句首无前段：词流最开头的低置信孤立段直接丢弃，后续句不受影响。"""
        s = Seq()
        words = [s.add("Then", p=0.086), s.add("Susu", gap=5000), s.add("stops."),
                 s.add("Next", gap=200), s.add("one", gap=200), s.add("here.", gap=200)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["Susu stops.", "Next one here."])
        self.assertEqual([x["index"] for x in out], [0, 1])  # 序号连续，不留空洞

    def test_6_fully_dropped_chunk_leaves_no_group_id_hole(self):
        """整个语法句只剩被丢弃的幻觉段：跳过不出句，组号稠密（后句是 g1 不是 g2）。"""
        s = Seq()
        words = [s.add("Then.", p=0.086),
                 s.add("A", gap=5000), s.add("B", gap=1200), s.add("C.", gap=200)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["A", "B C."])  # B|C. 间隙 200 < 900 同段
        self.assertEqual({x["groupId"] for x in out}, {"g1"})
        self.assertEqual([x["partIndex"] for x in out], [1, 2])
        self.assertEqual([x["partCount"] for x in out], [2, 2])

    def test_7_stream_tail_without_next_word_no_trigger(self):
        """词流末尾没有「后一词」，两侧条件不齐 → 不触发（保守保留，不误杀句尾词）。"""
        s = Seq()
        words = [s.add("Done."), s.add("hmm", gap=5000, p=0.1)]
        out = build_sentences(words, min_words=1)
        self.assertEqual([x["text"] for x in out], ["Done.", "hmm"])

    def test_8_probability_threshold_strict_and_none_ignored(self):
        """词概率恰为 0.3 不触发（严格 <）；无词概率（None）不触发。"""
        s = Seq()
        boundary = [s.add("Um", p=LOW_CONF_MAX_PROB), s.add("hi.", gap=1200)]
        self.assertEqual([x["text"] for x in build_sentences(boundary, min_words=1)],
                         ["Um", "hi."])
        just_below = [s.add("Um", p=0.299), s.add("hi.", gap=1200)]
        self.assertEqual([x["text"] for x in build_sentences(just_below, min_words=1)],
                         ["hi."])  # 0.299 < 0.3 → 丢弃
        no_prob = [Word(1000, 1300, "Then", None), s.add("hi.", gap=1200)]
        self.assertEqual([x["text"] for x in build_sentences(no_prob, min_words=1)],
                         ["Then", "hi."])

    def test_9_isolated_word_inside_same_grammar_sentence_merged(self):
        """同一语法句内的孤立幻觉词：并入前段，组内段数随之重编号（3 段 → 2 段）。"""
        s = Seq()
        words = [s.add("one"), s.add("um", gap=5000, p=0.1),
                 s.add("two", gap=5000), s.add("three.", gap=200)]
        out = build_sentences(words)
        self.assertEqual([x["text"] for x in out], ["one um", "two three."])
        self.assertEqual(out[0]["groupId"], out[1]["groupId"])
        self.assertEqual((out[0]["partIndex"], out[0]["partCount"]), (1, 2))
        self.assertEqual((out[1]["partIndex"], out[1]["partCount"]), (2, 2))

    def test_10_pre_defense_behavior_intact_when_disabled_mid_chunk(self):
        """关闭防线时同一词流保持原 3 段（防线不改变既有行为基线）。"""
        s = Seq()
        words = [s.add("one"), s.add("um", gap=5000, p=0.1),
                 s.add("two", gap=5000), s.add("three.", gap=200)]
        out = build_sentences(words, min_words=1, drop_low_conf=False)
        self.assertEqual([x["text"] for x in out], ["one", "um", "two three."])

    def test_11_real_1mp4_shape_abutting_then_absorbed(self):
        """复刻 1.mp4 真实词流形态：幻觉词与前一词贴合（gap=0，非强停顿）、
        与后一真词隔 9.5s 强停顿 → 仍触发并入（时间戳被打乱也是「不相连」）。

        数字取自 1.mp4 复测词流：right. 末词 end=84130，Then [84130,85550]
        conf=0.0855（与前一词 gap=0），Susu start=95040（后侧间隙 9490ms）。
        """
        s = Seq(start_ms=80000)
        words = [s.add("At"), s.add("the"), s.add("hospital,"), s.add("she"),
                 s.add("turns"), s.add("right.", gap=200, dur=1430),
                 s.add("Then", gap=0, dur=1420, p=0.0855),  # 与前一词贴合（gap=0）
                 s.add("Susu", gap=9490), s.add("stops.", gap=200)]
        out = build_sentences(words)
        self.assertEqual([x["text"] for x in out],
                         ["At the hospital, she turns right. Then", "Susu stops."])
        self.assertEqual(out[0]["endMs"], 85550 + PAD_MS)  # 区间扩到覆盖幻觉词（=85850）
        self.assertNotIn("groupId", out[0])
        self.assertNotIn("groupId", out[1])
        out_off = build_sentences(words, drop_low_conf=False)
        self.assertEqual([x["text"] for x in out_off],
                         ["At the hospital, she turns right.", "Then", "Susu stops."])
        self.assertEqual(out_off[1]["groupId"], "g2")  # 关闭防线：幻觉段仍在

    def test_12_small_positive_gap_low_conf_word_kept(self):
        """前侧小正间隙（紧跟话音，< pauseSplitMs）+ 后侧强停顿：不触发，不误杀。"""
        s = Seq()
        words = [s.add("Go."), s.add("um", gap=300, p=0.2),
                 s.add("let", gap=5000), s.add("me", gap=200), s.add("see.")]
        out = build_sentences(words, min_words=1)
        self.assertIn("um", [x["text"] for x in out])  # 孤立段保留（仅防线不并）


if __name__ == "__main__":
    unittest.main()
