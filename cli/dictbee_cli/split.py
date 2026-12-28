"""词级时间戳 → 句单：断句纯逻辑（mvp.md §4.4）。

零 I/O、零第三方依赖，可独立单测（tests/test_split.py）。单位一律毫秒。
断句策略 v3（两段式，用户拍板）：语法边界完全按标点，语音停顿只在语法句内部起作用。
v2「语音停顿优先」的问题：强停顿可以把句子切在语法中间（无标点处也断），句序列失去
语法结构；两段式让「句 = 语法句」，长停顿只降级为句内分段：

  第一阶段（语法断句）：句末标点（. ? !，容忍尾引号/括号）断出语法句——句边界
          只由标点决定，弱停顿/强停顿均不产生句边界；整个词流没有任何句末标点时，
          v3.1 改为无标点流兜底：强停顿分出的各段直接成句、不打组标记——此时没有
          「同一语法句」的语法依据，组标记只会错误暗示各段同属一句。
  第二阶段（句内语音分段）：语法句内部出现长停顿（词间隙 ≥ pause_split_ms，
          默认 900ms）→ 在该处拆成多个「段」（sub-part），各段打同组标记
          groupId（语法句序号 1 起，格式 g<n>）/partIndex（1 起）/partCount；
          句内停顿都不长 → 整句一段，不设组字段（v2 契约可选字段，web 校验器
          只校验既有键、附加键透传）。
  上限兜底（保留）：段词数 > maxWords 或时长 > maxSec → 最近逗号 → 最大词间隙
          → 硬断（规则 c）。兜底切出的子段仍属同一语法句（同组）。
  短段合并（保留，收紧作用域）：词数 < minWords 的段并入相邻段（优先前段）——
          只作用于「同一语法句内的段」之间，且不得跨越强停顿（边界词间隙
          ≥ pause_split_ms 不并），并后词数 ≤ maxWords、时长和 < maxSec 也不并；
          语义不变：句内静音仍 < pause_split_ms，语法句边界不受合并影响。
  低置信孤立词段防线（默认开启，--no-drop-low-conf 可关）：「词数==1 且 词概率
          < LOW_CONF_MAX_PROB(0.3)、与前一词不相连（词间隙 ≥ pause_split_ms 的
          强停顿，或与前一词重叠/贴合——幻觉词时间戳被打乱的典型形态）、且与
          后一词的间隙 ≥ pause_split_ms（强停顿）」的段是识别层幻觉残片 → 并入
          前一段（文本追加、区间随之扩到覆盖它）；词流最开头无前段可并 → 直接
          丢弃。动机与实测数字见 eval/eval-report.md：1.mp4 里 conf≈0.09 的
          "Then"×2 被 ASR 错位到上一句尾部（与前一词贴合、间隙恰为 0，与后一真词
          隔 9.5s/5.0s 强停顿），各自成段 → 多拆 2 句 + 文本错位 + start 大偏差。
          注意：并入可跨语法句（幻觉词的前一段在词流上就是前一句结尾），这是防线
          有意对「无丢词拼回」不变量做的唯一例外，仅限本规则命中的段。
  可解释不变量：每个输出句（段）句内最长词间隙 < pause_split_ms（强停顿必在段边界）；
  同一语法句的各段文本按序拼回 = 该语法句完整词文本（无丢词、无重排）。

（历史：v1 标点优先 + 短句并入会把句中 5–10s 强停顿并回句内；v2 改为停顿优先但
句边界跟随停顿；v3 按用户拍板回到「标点定句、停顿分段」的两段式。实测 1.mp4 的
24.4s 语法句内埋 9.89s 静音：v3 拆成若干段并正确标组，句边界仍按标点。）

输出：startMs = max(0, 首词 start − 150ms 句首气口 padStartMs)；endMs = 末词 end + 300ms
气口（≤媒体总长）。句首气口与句尾 PAD_MS 对称：VAD 截断/解码抖动常吃掉首音节的起音，
回退一点气口把起音罩进句窗；0 下限保证契约硬约束 startMs ≥ 0（validate_payload）。
组标记粒度 = 语法句：凡同一语法句内的一切切分（强停顿分段、上限兜底）都算同组；
段文本保持该段实际转写文本，不改写标点。两段式只使用强停顿阈值 pauseSplitMs；
v2 契约已删除旧的弱停顿阈值死字段，两段式只使用 pauseSplitMs。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

PAD_MS = 300        # 句尾气口：末词 end 后留 300ms 余量
PAD_START_MS = 150  # 句首气口：首词 start 前回退 150ms（与句尾对称，下限 0）
# 低置信孤立词段防线阈值：词概率低于它的单词段视为幻觉残片（1.mp4 实测 conf≈0.09，
# 正常词概率普遍 ≥0.7，0.3 留 2 倍以上裕量；--no-drop-low-conf 整体关闭该防线）
LOW_CONF_MAX_PROB = 0.3
SENT_END_CHARS = (".", "?", "!")
# 句末标点前可剥掉的尾随引号/括号（ASR 常产出 said." / hello." 这类词）
TRAILING_WRAP = "\"'\u2018\u2019\u201c\u201d\u00bb\uff09)]\uff3d\u300d\u300f\u3011\u300b\u3009"


@dataclass(frozen=True)
class Word:
    """一个 ASR 词（毫秒时间戳；probability 为 faster-whisper 词概率，可空）。"""

    start_ms: int
    end_ms: int
    text: str
    probability: Optional[float] = None


def _ends_sentence(text: str) -> bool:
    return text.rstrip(TRAILING_WRAP).endswith(SENT_END_CHARS)


def _dur(group: list[Word]) -> int:
    return group[-1].end_ms - group[0].start_ms


def _over(group: list[Word], max_words: int, max_sec_ms: int) -> bool:
    return len(group) > max_words or _dur(group) > max_sec_ms


def _boundary_gap(left: list[Word], right: list[Word]) -> int:
    """相邻两组之间的词间隙（右组首词 start − 左组末词 end）。"""
    return right[0].start_ms - left[-1].end_ms


def _break_index(group: list[Word], max_words: int) -> int:
    """上限兜底的断点：最近逗号 → 最大词间隙（并列取靠句中者）→ 硬断。

    返回切点 k：前 k 个词成段（1 ≤ k ≤ len-1，保证继续推进）。
    """
    for i in range(len(group) - 2, -1, -1):  # 最近的逗号处
        if "," in group[i].text:
            return i + 1
    mid = len(group) / 2
    best_i, best_key = None, None
    for i in range(len(group) - 1):
        gap = group[i + 1].start_ms - group[i].end_ms
        if gap <= 0:  # 无正向间隙不算「词间隙」
            continue
        key = (gap, -abs(i + 1 - mid), i)  # 间隙大优先；同隙靠中点；再并列取后者
        if best_key is None or key > best_key:
            best_i, best_key = i, key
    if best_i is not None:
        k = best_i + 1
        if len(group) > max_words:
            k = min(k, max_words)  # 词数溢出时前段不得再超上限
        return k
    return max(1, len(group) // 2)  # 硬断


def _grammar_chunks(words: list[Word]) -> list[list[Word]]:
    """第一阶段：按句末标点切语法句。无任何句末标点 → 整个词流一个语法句。"""
    chunks: list[list[Word]] = []
    cur: list[Word] = []
    for w in words:
        cur.append(w)
        if _ends_sentence(w.text):
            chunks.append(cur)
            cur = []
    if cur:
        chunks.append(cur)
    return chunks


def _has_sentence_end(words: list[Word]) -> bool:
    """词流里是否至少有一个句末标点（判定逻辑与 _grammar_chunks 保持同一套）。"""
    return any(_ends_sentence(w.text) for w in words)


def _split_on_pauses(chunk: list[Word], pause_split_ms: int) -> list[list[Word]]:
    """第二阶段：语法句内部词间隙 ≥ pause_split_ms（强停顿）处拆段，保序。"""
    parts: list[list[Word]] = []
    cur: list[Word] = []
    for i, w in enumerate(chunk):
        cur.append(w)
        nxt = chunk[i + 1] if i + 1 < len(chunk) else None
        if nxt is not None and nxt.start_ms - w.end_ms >= pause_split_ms:
            parts.append(cur)
            cur = []
    if cur:
        parts.append(cur)
    return parts


def _cap_parts(parts: list[list[Word]], max_words: int, max_sec_ms: int) -> list[list[Word]]:
    """上限兜底：超 maxWords/maxSec 的段按规则 c（逗号→最大间隙→硬断）切开，重复。

    用栈迭代（切点 k ∈ [1, len-1] 必推进，不会死循环）；切出的子段仍是同语法句的段。
    """
    out: list[list[Word]] = []
    stack = parts[::-1]
    while stack:
        g = stack.pop()
        if len(g) > 1 and _over(g, max_words, max_sec_ms):
            k = _break_index(g, max_words)
            stack.append(g[k:])  # 先右后左入栈 → 左片先出栈，保持段序
            stack.append(g[:k])
        else:
            out.append(g)
    return out


def _merge_parts(parts: list[list[Word]], min_words: int, max_words: int,
                 max_sec_ms: int, pause_split_ms: int) -> list[list[Word]]:
    """短段合并：词数 < minWords 的段并入相邻段（优先前段）。

    只在同一语法句内的段之间发生（调用方按语法句分别传入）；并入边界不得跨越
    强停顿（词间隙 ≥ pause_split_ms 不并），并后词数 ≤ maxWords、时长和
    < maxSec 也不并——段内静音仍 < pause_split_ms，上限兜底不被合并破坏。
    """
    merged: list[list[Word]] = []
    i = 0
    while i < len(parts):
        g = parts[i]
        if len(g) >= min_words:
            merged.append(g)
        else:
            prev = merged[-1] if merged else None
            nxt = parts[i + 1] if i + 1 < len(parts) else None
            if (prev is not None and _boundary_gap(prev, g) < pause_split_ms
                    and len(prev) + len(g) <= max_words
                    and _dur(prev) + _dur(g) < max_sec_ms):
                merged[-1] = prev + g  # 优先并入前段
            elif (nxt is not None and _boundary_gap(g, nxt) < pause_split_ms
                    and len(g) + len(nxt) <= max_words
                    and _dur(g) + _dur(nxt) < max_sec_ms):
                parts[i + 1] = g + nxt  # 并入后段
            else:
                merged.append(g)  # 强停顿隔开 / 相邻都放不下 → 保留短段
        i += 1
    return merged


def _isolated_by_strong_pauses(w: Word, prev_tail: Optional[list[Word]],
                               nxt_head: Optional[Word], pause_split_ms: int) -> bool:
    """两侧判定（词流口径）：与前一词不相连、且与后一词强停顿。

    前侧「不相连」= 词间隙 ≥ pause_split_ms（强停顿）**或** gap ≤ 0（与前一词
    重叠/贴合）：幻觉词常被识别层连同时间戳一起打乱，与前一词毫无间隙、却又与
    后一真词隔着数秒静音是其典型形态（1.mp4 两处 "Then" 实测与前一词 gap=0、
    与后一词隔 9.5s/5.0s，见 eval-report.md「防线后复测」）；时间上不相连，
    声学上更不会相连。小正间隙（0, pause_split_ms）说明该词紧跟前面的话音，
    不算孤立，不触发。
    后侧要求强停顿（与后一词间隙 ≥ pause_split_ms）：词流末尾没有后一词 → 不满足，
    不触发（保守保留，交给短段合并与人工校对，避免误杀句尾真实弱置信词）。
    词流最开头没有前一词 → 前侧视为满足（首侧天然无相邻词，防线据此丢弃句首
    幻觉段）。
    """
    if prev_tail is not None:
        gap = w.start_ms - prev_tail[-1].end_ms
        if 0 < gap < pause_split_ms:
            return False  # 紧跟前一词的小正间隙：声学相连，不算孤立
        # gap ≥ pause_split_ms（前侧强停顿）或 gap ≤ 0（与前一词重叠）→ 前侧成立
    if nxt_head is None or nxt_head.start_ms - w.end_ms < pause_split_ms:
        return False
    return True


def _absorb_low_conf_isolated(chunk_parts: list[list[list[Word]]],
                              pause_split_ms: int) -> None:
    """低置信孤立词段防线（原地修改 chunk_parts；动机与实测见 eval/eval-report.md）。

    规则：一个「词数==1 且 词概率 < LOW_CONF_MAX_PROB、与前一词不相连（间隙
    ≥ pause_split_ms 的强停顿，或与前一词重叠/贴合）、且与后一词间隙
    ≥ pause_split_ms（强停顿）」的段 → 并入前一段：文本追加、区间随之扩到
    覆盖它（startMs/endMs 由段内首末词推出，追加即外扩）；词流最开头的孤立段
    没有前一段可并 → 直接丢弃。判定细节见 _isolated_by_strong_pauses。

    「前一段」取词流上的上一段，可以是同一语法句内的前段，也可以是上一语法句的
    末段——幻觉词常被识别层错位到上一句尾部（1.mp4 的 "Then"×2），它的前一段在
    词流上就是前一句结尾；并入跨语法句是本防线对「语法句拼回无损」不变量的唯一
    有意例外（把幻觉词留在词流原位附近，比整词丢弃更保文本相似度，且不产生
    独立幻觉句）。词概率为 None（无词概率）不触发。

    实现要点：段级流水线（拆段/兜底/并段）之后两侧强停顿的单词必然独占一段，
    但并段可能留下小间隙的段边界，故间隙条件直接按相邻词实测，不依赖段边界
    隐含关系。判定按改动前的词流固化（相邻词取原始结构），应用按词流顺序进行：
    last_live 恒等于「词流上一段的最终形态」，其末词即当前词的词流前驱
    （被丢弃/并走的前驱只会让实测间隙更大，条件判定仍保守成立）。
    """
    flat = [g for parts in chunk_parts for g in parts]  # 原始段结构：取后一词用
    kept: list[list[list[Word]]] = [[] for _ in chunk_parts]
    last_live: Optional[list[Word]] = None  # 合并目标：词流上一段的最终形态
    k = 0
    for ci, parts in enumerate(chunk_parts):
        for g in parts:
            nxt_head = flat[k + 1][0] if k + 1 < len(flat) else None
            if (len(g) == 1 and g[0].probability is not None
                    and g[0].probability < LOW_CONF_MAX_PROB
                    and _isolated_by_strong_pauses(g[0], last_live, nxt_head,
                                                   pause_split_ms)):
                if last_live is None:
                    pass  # 词流最开头：无前一段可并 → 丢弃（句首幻觉词无听写价值）
                else:
                    last_live.append(g[0])  # 并入前一段：文本追加、区间扩到覆盖
            else:
                kept[ci].append(g)
                last_live = g
            k += 1
    chunk_parts[:] = kept


def build_sentences(
    words: list[Word],
    *,
    pause_split_ms: int = 900,
    max_words: int = 30,
    max_sec: int = 20,
    min_words: int = 3,
    media_duration_ms: Optional[int] = None,
    pad_start_ms: int = PAD_START_MS,
    drop_low_conf: bool = True,
) -> list[dict]:
    """词级序列 → §3.1 句单 sentences[]（dict 列表）。空输入返回 []。

    两段式 v3：句 = 语法句（标点界定），句内长停顿拆段并标组。
    pad_start_ms 句首气口：句 startMs = max(0, 首词 start − pad_start_ms)。
    drop_low_conf 低置信孤立词段防线开关（默认开启，规则见 _absorb_low_conf_isolated）。
    """
    if not words:
        return []
    # 防御性断言（入口校验外的最后一道闸）：maxWords < 1 时规则 c 的断点会被
    # `min(k, max_words)` 压成 0 → 切点为 0 不推进 → 死循环（one-shot 挂死 / serve 单 worker 卡死）。
    if max_words < 1:
        raise ValueError(f"max_words 必须 ≥ 1（收到 {max_words}）")
    if pause_split_ms < 1:
        raise ValueError(f"pause_split_ms 必须 ≥ 1（收到 {pause_split_ms}）")
    if max_sec <= 0:
        raise ValueError(f"max_sec 必须 > 0（收到 {max_sec}）")
    if pad_start_ms < 0:
        raise ValueError(f"pad_start_ms 必须 ≥ 0（收到 {pad_start_ms}）")
    max_sec_ms = int(max_sec * 1000)
    grammarless = not _has_sentence_end(words)
    # 先逐语法句走完 拆段→兜底→并段 流水线、全部段就位，再统一出句：防线要把
    # 幻觉词并进「前一段」，而前一段可能在上一语法句（错位幻觉词），必须等全部
    # 段算完才能吸收；出句循环随后按防线后的段结构统一编号（无段可出的语法句
    # 跳过，组号不留空洞）。
    chunk_parts: list[list[list[Word]]] = [
        _merge_parts(
            _cap_parts(_split_on_pauses(chunk, pause_split_ms), max_words, max_sec_ms),
            min_words, max_words, max_sec_ms, pause_split_ms)
        for chunk in _grammar_chunks(words)
    ]
    if drop_low_conf:
        _absorb_low_conf_isolated(chunk_parts, pause_split_ms)
    sentences: list[dict] = []
    idx = 0
    gid = 0
    for parts in chunk_parts:
        if not parts:  # 整个语法句只剩被丢弃的幻觉段：不出句
            continue
        gid += 1
        group_id = f"g{gid}"  # 语法句序号 1 起；同组各段相同
        count = len(parts)
        for k, g in enumerate(parts):
            start = max(0, int(g[0].start_ms) - pad_start_ms)  # 句首气口，0 下限
            word_end = int(g[-1].end_ms)
            end = word_end + PAD_MS
            if media_duration_ms and media_duration_ms > 0:
                end = min(end, int(media_duration_ms))  # 气口 ≤ 媒体总长
            end = max(end, word_end, start + 1)  # 边界保护：保证 startMs < endMs
            probs = [w.probability for w in g if w.probability is not None]
            sentence = {
                "index": idx,
                "startMs": start,
                "endMs": end,
                "text": " ".join(w.text for w in g),
            }
            if probs:
                sentence["confidence"] = round(sum(probs) / len(probs), 4)
            sentence["source"] = "asr"
            if count > 1 and not grammarless:
                # 整段未拆的语法句（单段）不设组字段（v3 可选附加字段）；无标点流
                # 的强停顿段即使拆成多条，也没有「同属一个语法句」依据，同样不设。
                sentence["groupId"] = group_id
                sentence["partIndex"] = k + 1
                sentence["partCount"] = count
            sentences.append(sentence)
            idx += 1
    return sentences
