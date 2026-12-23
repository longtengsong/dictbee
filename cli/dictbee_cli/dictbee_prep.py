"""DictBee CLI 句单生成器（mvp.md §4）。

faster-whisper（PyAV 解码音轨，不依赖系统 ffmpeg）词级转写 → 两段式断句
（标点定句、句内停顿分段，见 split.py）→ 句单 JSON v1。
转写参数：vad_filter=True + vad_parameters（保起音尾音调参，见 VAD_PARAMETERS）、
word_timestamps=True、beam_size=5、temperature=0；initial_prompt/hotwords 可选
（缺省 None 不传，行为与未加参数前一致）。
退出码：0 成功；2 参数/文件错误；3 解码失败；4 模型下载失败。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import time
from pathlib import Path
from typing import Callable, Optional

from .contract import COMPUTE_TYPE, build_payload, validate_payload
from .split import Word, build_sentences

EXIT_OK, EXIT_FILE, EXIT_DECODE, EXIT_MODEL = 0, 2, 3, 4

# B2：VAD 调参（目标「保起音尾音」）。参数名/库默认值已核对 faster-whisper 1.2.1
# faster_whisper/vad.py VadOptions（threshold=0.5, neg_threshold=None,
# min_speech_duration_ms=0, max_speech_duration_s=inf, min_silence_duration_ms=2000,
# speech_pad_ms=400）；transcribe(dict) 会把 max_speech_duration_s 强制改为 chunk_length，
# 故此处只覆写以下两键，其余保持库默认：
# - speech_pad_ms 400→600：语音块两侧各多保 200ms 原始音频进 ASR。起音（辅音前的
#   送气/弱起）与尾音（浊音衰减）概率低于 VAD 阈值时会被切块截掉，且一旦词级时间戳
#   晚了/早了，下游 padStartMs/句尾气口都补不回已被截掉的音频——所以在 VAD 层留足余量；
#   600ms 不改变切块结构（pad 只外扩、不合块），开销可忽略。
# - min_silence_duration_ms 2000→2500：块间静音判定适度放宽（要求更长静音才切开），
#   2.0–2.5s 的句中长停顿不再触发 VAD 硬切，尾音不再被块边界削掉；句粒度的停顿分段
#   由 split 的 pause_split_ms（900ms，作用于词间隙）负责，不受此键影响。
VAD_PARAMETERS = {"speech_pad_ms": 600, "min_silence_duration_ms": 2500}


def eprint(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def int_at_least(minimum: int, label: str) -> Callable[[str], int]:
    """argparse 入口校验：低于下限直接报参数错误（argparse 退出码 2，不进转写）。

    断句参数下界（maxWords ≥ 1 / gapMs > 0）：maxWords=0/负数会让 split 的规则 c
    算出 0 切点 → 死循环，必须在参数入口就拒掉。
    """
    def check(text: str) -> int:
        try:
            v = int(text)
        except ValueError:
            raise argparse.ArgumentTypeError(f"{label}需要整数（收到 {text!r}）")
        if v < minimum:
            raise argparse.ArgumentTypeError(f"{label}不能小于 {minimum}（收到 {v}）")
        return v

    return check


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        prog="dictbee-prep",
        description="DictBee MVP：对音/视频转写并断句，产出句单 JSON v1（dictbee.sentences）。",
        epilog="退出码：0 成功 / 2 参数或文件错误 / 3 解码失败 / 4 模型下载失败",
    )
    p.add_argument("media", help="输入音/视频文件（mp4 等，音轨经 PyAV 解码，无需系统 ffmpeg）")
    p.add_argument("-o", "--out", help="输出 JSON 路径；默认 <媒体名>.sentences.json（同目录）")
    p.add_argument("--model", choices=["tiny", "base", "small", "medium"], default="small",
                   help="Whisper 模型档位（默认 small，int8 量化）")
    p.add_argument("--language", default="en", help="转写语言（默认 en，教材朗读场景固定英文）")
    p.add_argument("--device", choices=["auto", "cpu"], default="auto",
                   help="推理设备（默认 auto；M 系 Mac 用 cpu + int8 已够快）")
    p.add_argument("--gap-ms", type=int_at_least(1, "词间隙阈值毫秒 --gap-ms"), default=600,
                   help="（兼容保留，默认 600，最小 1）两段式断句不再使用弱停顿断句；"
                        "参数与契约快照保留，仅做下界校验")
    p.add_argument("--pause-split-ms", type=int_at_least(1, "句内分段阈值毫秒 --pause-split-ms"),
                   default=900,
                   help="两段式：语法句内长停顿分段阈值毫秒（默认 900，最小 1；"
                        "≥该值的句内词间隙把语法句拆成多个段并打同组标记，"
                        "短段合并不跨越）")
    p.add_argument("--max-words", type=int_at_least(1, "单句词数上限 --max-words"), default=30,
                   help="单句词数上限（默认 30，最小 1）")
    p.add_argument("--max-sec", type=int, default=20, help="单句时长上限秒（默认 20）")
    p.add_argument("--min-words", type=int, default=3, help="短句并入阈值词数（默认 3）")
    p.add_argument("--pad-start-ms", type=int_at_least(0, "句首气口毫秒 --pad-start-ms"), default=150,
                   help="句首气口毫秒（默认 150，最小 0）：句 startMs = max(0, 首词 start − 该值)，"
                        "与句尾 300ms 气口（PAD_MS）对称，补回 VAD 截断/解码抖动吃掉的首音节起音")
    p.add_argument("--drop-low-conf", action=argparse.BooleanOptionalAction, default=True,
                   help="低置信孤立词段防线（默认开启，--no-drop-low-conf 关闭回到防线前行为）："
                        "「词数==1 且 词概率 < 0.3 且与前/后一词间隙均 ≥ pauseSplitMs（两侧强停顿）」"
                        "的段按识别层幻觉残片处理——并入前一段（词流开头无前段则丢弃）；"
                        "动机与实测数字见 eval/eval-report.md（1.mp4 的 \"Then\"×2 conf≈0.09 幻觉段）")
    p.add_argument("--initial-prompt", default=None,
                   help="可选：转写 initial_prompt（提示文本，引导模型输出风格/用语，如课文例句）")
    p.add_argument("--hotwords", default=None,
                   help="可选：转写 hotwords（空格分隔的偏门词/人名/术语，提升专有名词命中率）")
    p.add_argument("--model-dir", help="手动指定本地模型目录（离线复用/预置，跳过下载）")
    p.add_argument("--overwrite", action="store_true", help="覆盖已存在的输出文件")
    return p.parse_args(argv)


def default_out(media: Path) -> Path:
    return media.with_name(media.stem + ".sentences.json")


def sha256_of(path: Path, chunk: int = 8 * 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def resolve_device(arg: str) -> str:
    """auto → 探测 CUDA；无 ctranslate2 探测能力时按 cpu。"""
    if arg != "auto":
        return arg
    try:
        import ctranslate2

        return "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
    except Exception:
        return "cpu"


def resolve_model_source(model_dir: Optional[str], model: str,
                         base: Optional[Path] = None) -> str:
    """模型来源三级解析（serve/prep 共用）：

    1) 显式 --model-dir（离线复用/预置，原样使用，不存在时保留 faster-whisper 原报错）；
    2) cli/models/faster-whisper-<model>（download-model.sh 的产物，含 model.bin 才采用）；
    3) HF 档位名（faster-whisper 自动下载，需要能访问 HuggingFace）。
    """
    if model_dir:
        return model_dir
    root = Path(base) if base is not None else Path(__file__).resolve().parent.parent
    local = root / "models" / f"faster-whisper-{model}"
    if (local / "model.bin").is_file():
        return str(local)
    return model


MODEL_FIX_HINT = "模型未下载且网络无法访问 HuggingFace。运行 cli/download-model.sh 安装本地模型后重试"

# hub 下载失败异常族（按类型名识别，不 import huggingface_hub 也成立）
_MODEL_ERR_NAMES = frozenset({
    "LocalEntryNotFoundError", "OfflineModeIsEnabled", "EntryNotFoundError",
    "RepositoryNotFoundError", "GatedRepoError", "HfHubHTTPError",
    "ConnectError", "ConnectionError", "HTTPError",
})
_MODEL_ERR_TEXT = (
    "localentrynotfounderror", "connection refused", "connecterror",
    "failed to establish a new connection", "max retries exceeded",
    "temporary failure in name resolution", "nodename nor servname",
    "name or service not known", "huggingface.co", "hf-mirror",
    "couldn't reach", "offline mode is enabled",
)


class ModelNotFoundError(RuntimeError):
    """模型本地没有（--model-dir / cli/models 都落空）且网络也拉不到 → 人话提示（退出码 4）。"""


def is_model_download_failure(e: BaseException) -> bool:
    """识别「模型下载/连不上 Hub」一族错误（如 LocalEntryNotFoundError: Got: ConnectError: …）。"""
    if type(e).__name__ in _MODEL_ERR_NAMES:
        return True
    low = str(e).lower()
    return any(k in low for k in _MODEL_ERR_TEXT)


def load_model(args: argparse.Namespace, device: str):
    # 延迟导入：缺依赖/下载失败统一归到退出码 4
    from faster_whisper import WhisperModel

    source = resolve_model_source(getattr(args, "model_dir", None), getattr(args, "model", "small"))
    eprint(f"[1/3] 加载模型 {source}（device={device}, compute_type={COMPUTE_TYPE}）…")
    try:
        return WhisperModel(source, device=device, compute_type=COMPUTE_TYPE)
    except Exception as e:
        if is_model_download_failure(e):
            raise ModelNotFoundError(f"{MODEL_FIX_HINT}（原始错误：{type(e).__name__}: {e}）") from e
        raise


class TranscribeCancelled(Exception):
    """转写被外部取消（serve 的 cancel 路径；one-shot 不触发）。"""


def transcribe_words(model, args: argparse.Namespace, media: Path,
                     progress: Optional[callable] = None,
                     cancelled: Optional[callable] = None) -> tuple[list[Word], int]:
    """迭代解码音轨 → 词级 Word 列表 + 媒体音频时长 ms（迭代时才真正解码）。

    progress(seg_end_s, total_s)：每个 segment 上报一次（serve 进度用）；
    cancelled()：每 segment 前轮询，返回 True 则抛 TranscribeCancelled（段粒度协作取消）。
    """
    segments, info = model.transcribe(
        str(media),
        language=args.language,
        beam_size=5,
        temperature=0.0,
        vad_filter=True,
        vad_parameters=dict(VAD_PARAMETERS),  # 保起音尾音调参，理由见 VAD_PARAMETERS 注释
        word_timestamps=True,
        # getattr 兜底：旧调用方/测试手工构造的 Namespace 无这两个字段时缺省 None（与历史行为一致）
        initial_prompt=getattr(args, "initial_prompt", None),
        hotwords=getattr(args, "hotwords", None),
    )
    total_s = float(getattr(info, "duration", 0.0) or 0.0)
    words: list[Word] = []
    last = time.monotonic()
    for seg in segments:
        if cancelled is not None and cancelled():
            raise TranscribeCancelled("转写被取消")
        for w in seg.words or []:
            text = w.word.strip()
            if text:
                words.append(Word(int(round(w.start * 1000)), int(round(w.end * 1000)),
                                  text, float(w.probability)))
        if progress is not None:
            progress(float(seg.end), total_s)
        if progress is None:  # one-shot 的人类可读节流进度；serve 走结构化 joblog
            now = time.monotonic()
            if now - last >= 2.0:
                last = now
                eprint(f"      … 已解码至 {seg.end:7.1f}s，累计 {len(words)} 词")
    return words, int(round(total_s * 1000))


def build_payload_with_pause(args: argparse.Namespace, media_file: str, size: int, digest: str,
                             words: list[Word], duration_ms: int, device: str) -> dict:
    """build_payload + 两段式断句参数（pauseSplitMs）注入（one-shot 与 serve 共用）。

    contract.py 属冻结范围：这里后置重算 sentences 并把 pauseSplitMs/padStartMs 补进
    options 快照（可复现参数快照，照既有后置注入模式，不改 contract.py）。
    v3 两段式组标记：build_sentences 产出的 groupId/partIndex/partCount（同一语法句
    被句内长停顿拆成 ≥2 段时各段打标，可选附加字段）随这次重算原样进入 sentences；
    契约不动（web 端 validateSentenceJson 只校验既有键，附加键透传），
    字段说明见 cli/README.md 契约段。
    """
    payload = build_payload(args, media_file, size, digest, words, duration_ms, device)
    payload["options"]["pauseSplitMs"] = args.pause_split_ms
    payload["options"]["padStartMs"] = args.pad_start_ms  # 句首气口快照（可选附加字段）
    # 防线开关透传：旧式手工 Namespace（serve/测试）无该字段时按默认开启兜底
    # （与 initial_prompt/hotwords 的 getattr 兜底同一模式，server.py 无需改动）；
    # 快照进 options（可选附加字段，web 校验器透传），保证句单可复现。
    drop_low_conf = bool(getattr(args, "drop_low_conf", True))
    payload["options"]["dropLowConf"] = drop_low_conf
    payload["sentences"] = build_sentences(
        words,
        gap_ms=args.gap_ms,
        pause_split_ms=args.pause_split_ms,
        max_words=args.max_words,
        max_sec=args.max_sec,
        min_words=args.min_words,
        media_duration_ms=duration_ms,
        pad_start_ms=args.pad_start_ms,
        drop_low_conf=drop_low_conf,
    )
    return payload


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    media = Path(args.media).expanduser()
    if not media.is_file():
        eprint(f"错误：输入文件不存在：{media}")
        return EXIT_FILE
    out = Path(args.out).expanduser() if args.out else default_out(media)
    if out.exists() and not args.overwrite:
        eprint(f"错误：输出已存在（加 --overwrite 覆盖）：{out}")
        return EXIT_FILE
    try:
        size = media.stat().st_size
        digest = sha256_of(media)
    except OSError as e:
        eprint(f"错误：读取文件失败：{e}")
        return EXIT_FILE

    device = resolve_device(args.device)
    t0 = time.monotonic()
    try:
        model = load_model(args, device)
    except ModelNotFoundError as e:  # 已是人话（MODEL_FIX_HINT），原样打出
        eprint(f"错误：{e}")
        return EXIT_MODEL
    except Exception as e:
        eprint(f"错误：模型加载失败：{e}\n"
               "提示：国内可 export HF_ENDPOINT=https://hf-mirror.com 加速；"
               "或先跑 cli/download-model.sh 装本地模型，或用 --model-dir 指向已预置的模型目录。")
        return EXIT_MODEL
    eprint(f"[2/3] 转写中（language={args.language}, vad=on, word_timestamps=on, temperature=0）…")
    try:
        words, duration_ms = transcribe_words(model, args, media)
    except Exception as e:
        eprint(f"错误：音频解码/转写失败：{e}\n"
               f"兜底：ffmpeg -i {media} -vn {media.stem}.m4a 后重试（该容器 PyAV 解不了时）")
        return EXIT_DECODE

    eprint("[3/3] 断句与写出 …")
    payload = build_payload_with_pause(args, media.name, size, digest, words, duration_ms, device)
    try:
        validate_payload(payload)
    except ValueError as e:
        eprint(f"错误：句单未过契约自查（§3.1）：{e}")
        return EXIT_DECODE
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    secs = time.monotonic() - t0
    med = statistics.median(len(s["text"].split()) for s in payload["sentences"])
    eprint(f"完成：{len(payload['sentences'])} 句 · 中位句长 {med:g} 词 · "
           f"总耗时 {secs:.1f}s · 模型 {args.model}(int8/{device})")
    print(str(out))  # stdout 只输出产物路径，便于管道
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
