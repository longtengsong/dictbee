"""DictBee CLI 句单生成器（mvp.md §4）。

faster-whisper（PyAV 解码音轨，不依赖系统 ffmpeg）词级转写 → 两段式断句
（标点定句、句内停顿分段，见 split.py）→ 句单 JSON v2。
转写参数：默认 auto 先做 VAD 可信度自检；可信走 vad_filter=True + vad_parameters
（保起音尾音调参，见 VAD_PARAMETERS），不可信走全音频回退；
word_timestamps=True、beam_size=5、temperature=0；initial_prompt/hotwords 可选
（缺省 None 不传，行为与未加参数前一致）。
退出码：0 成功；2 参数/文件错误；3 解码失败；4 模型加载或下载失败。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from .contract import COMPUTE_TYPE, build_payload, validate_payload
from .split import Word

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

# VAD 可信度自检：VAD 把音乐/歌声当成非语音时，它的 gap 并不是真静音。实测三个样本
# （~/Desktop：1.mp4 287s 朗读、4-上-U5-startup.mp4 214s 朗读、2.mp4 97s 歌曲+配乐教材）
# 按 50ms 帧比较 gap 帧 RMS 与语音区 RMS：
# - 1.mp4 gap 有声帧 11%、4-上 18%（真静音，VAD 可信）；
# - 2.mp4 gap 有声帧 81%（音乐+唱，VAD 丢掉 67% 内容，不可信）。
# 阈值取「语音 RMS −20dB」，在朗读/音乐样本间留出清晰分界；5s 以下 gap 不够构成
# 大范围丢失，直接判可信；占比 0.5 是实测分界的中点（0.18 vs 0.81）。
VOICED_DB_BELOW_SPEECH = 20.0
VAD_FALLBACK_MIN_GAP_S = 5.0
VAD_FALLBACK_VOICED_RATIO = 0.5
VAD_ASSESS_FRAME_S = 0.05
VAD_SAMPLE_RATE = 16000
# 中性 initial_prompt：只引导标点/大小写风格，不含教材内容名词。实测含名词 prompt 会
# 在 2.mp4 的配乐间隙把 "Here's the library" 带偏成 "Here is the map"。
DEFAULT_INITIAL_PROMPT = "English lesson. Listen and read. Look and say. Then ask and answer."


@dataclass(frozen=True)
class VadVerdict:
    """VAD 可信度自检结果（speech/gap 秒、gap 有声帧占比、是否可用 VAD）。

    no_speech=True 表示 VAD 没给出任何可用语音参照（无块或块全为数字静音），
    此时有声帧改用全音频自身的 P90 RMS 作参照计算。
    """

    speech_s: float
    gap_s: float
    voiced_ratio: float
    reliable: bool
    no_speech: bool = False


def eprint(msg: str) -> None:
    if sys.stderr is None:  # PyInstaller --windowed：显式 no-op，别让 print 回落到 stdout
        return
    print(msg, file=sys.stderr, flush=True)


def int_at_least(minimum: int, label: str) -> Callable[[str], int]:
    """argparse 入口校验：低于下限直接报参数错误（argparse 退出码 2，不进转写）。

    断句参数下界（maxWords ≥ 1 / maxSec > 0）：maxWords=0/负数会让 split 的规则 c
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
        description="DictBee MVP：对音/视频转写并断句，产出句单 JSON v2（dictbee.sentences）。",
        epilog="退出码：0 成功 / 2 参数或文件错误 / 3 解码失败 / 4 模型加载或下载失败",
    )
    p.add_argument("media", help="输入音/视频文件（mp4 等，音轨经 PyAV 解码，无需系统 ffmpeg）")
    p.add_argument("-o", "--out", help="输出 JSON 路径；默认 <媒体名>.sentences.json（同目录）")
    p.add_argument("--model", choices=["tiny", "base", "small", "medium"], default="small",
                   help="Whisper 模型档位（默认 small，int8 量化）")
    p.add_argument("--language", default="en", help="转写语言（默认 en，教材朗读场景固定英文）")
    p.add_argument("--vad", choices=["auto", "on", "off"], default="auto",
                   help="VAD 路径：auto 先自检 VAD 可信度，不可信（gap 有声帧 ≥50%）"
                        "自动改全音频；on 强制 VAD；off 强制全音频")
    p.add_argument("--device", choices=["auto", "cpu"], default="auto",
                   help="推理设备（默认 auto；M 系 Mac 用 cpu + int8 已够快）")
    p.add_argument("--pause-split-ms", type=int_at_least(1, "句内分段阈值毫秒 --pause-split-ms"),
                   default=900,
                   help="两段式：语法句内长停顿分段阈值毫秒（默认 900，最小 1；"
                        "≥该值的句内词间隙把语法句拆成多个段并打同组标记，"
                        "短段合并不跨越）")
    p.add_argument("--max-words", type=int_at_least(1, "单句词数上限 --max-words"), default=30,
                   help="单句词数上限（默认 30，最小 1）")
    p.add_argument("--max-sec", type=int_at_least(1, "单句时长上限秒 --max-sec"), default=20,
                   help="单句时长上限秒（默认 20，最小 1）")
    p.add_argument("--min-words", type=int_at_least(1, "短句并入阈值词数 --min-words"), default=3,
                   help="短句并入阈值词数（默认 3，最小 1）")
    p.add_argument("--pad-start-ms", type=int_at_least(0, "句首气口毫秒 --pad-start-ms"), default=150,
                   help="句首气口毫秒（默认 150，最小 0）：句 startMs = max(0, 首词 start − 该值)，"
                        "与句尾 300ms 气口（PAD_MS）对称，补回 VAD 截断/解码抖动吃掉的首音节起音")
    p.add_argument("--drop-low-conf", action=argparse.BooleanOptionalAction, default=True,
                   help="低置信孤立词段防线（默认开启，--no-drop-low-conf 关闭回到防线前行为）："
                        "「词数==1 且 词概率 < 0.3 且与前/后一词间隙均 ≥ pauseSplitMs（两侧强停顿）」"
                        "的段按识别层幻觉残片处理——并入前一段（词流开头无前段则丢弃）；"
                        "动机与实测记录未入库（测试素材的 \"Next\"×2 conf≈0.09 幻觉段）")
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


def _default_model_base() -> Path:
    """resolve_model_source 的 base 缺省值：
    PyInstaller 冻结包 → sys._MEIPASS（onedir .app 下 = Contents/Frameworks；datas 真身在
    Contents/Resources，PyInstaller 在 Frameworks 侧建同名符号链接；M2.5 起内置 small）；
    仓库态 → cli/（本文件上两级，download-model.sh 产物目录）。
    显式读 sys._MEIPASS，不依赖 __file__ 在冻结态恰好落在 _MEIPASS 下的巧合。"""
    if getattr(sys, "frozen", False) and getattr(sys, "_MEIPASS", None):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def resolve_model_source(model_dir: Optional[str], model: str,
                         base: Optional[Path] = None) -> str:
    """模型来源三级解析（四个落点：--model-dir / 冻结包 _MEIPASS/models / 仓库 cli/models / HF 名）（serve/prep 共用）：

    1) 显式 --model-dir（离线复用/预置，原样使用，不存在时保留 faster-whisper 原报错）；
    2) <base>/models/faster-whisper-<model>（含 model.bin 才采用）。base 缺省：冻结包 =
       sys._MEIPASS（M2.5 起包内只有 small）；仓库 = cli/（download-model.sh 产物）。
       包内没有的档位（tiny/base/medium）在此落空 → 走 3），行为与 M2 一致；
    3) HF 档位名（faster-whisper 自动下载，需要能访问 HuggingFace）。
    base 参数仅供测试注入，优先级高于冻结态探测。
    """
    if model_dir:
        return model_dir
    root = Path(base) if base is not None else _default_model_base()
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
    """模型本地没有（--model-dir / 冻结包 _MEIPASS/models / 仓库 cli/models 都落空）且网络也拉不到 → 人话提示（退出码 4）。"""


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
                     cancelled: Optional[callable] = None,
                     log: Optional[callable] = None) -> tuple[list[Word], int]:
    """解码一次音轨 → VAD 自检选路 → 词级 Word 列表 + 媒体音频时长 ms。

    progress(seg_end_s, total_s)：每个 segment 上报一次（serve 进度用）；
    cancelled()：每 segment 前轮询，返回 True 则抛 TranscribeCancelled（段粒度协作取消）。
    """
    # 延迟导入保持模块可单测；decode 一次后，VAD 与两条 transcribe 路径复用同一 ndarray。
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    audio = decode_audio(str(media), sampling_rate=VAD_SAMPLE_RATE)
    speech_chunks = get_speech_timestamps(audio, VadOptions(**VAD_PARAMETERS),
                                          sampling_rate=VAD_SAMPLE_RATE)
    verdict = assess_vad(audio, speech_chunks)
    logger = log if log is not None else eprint
    vad_mode = getattr(args, "vad", "auto")
    use_fallback = vad_mode == "off" or (vad_mode == "auto" and not verdict.reliable)
    total_audio_s = audio.shape[0] / VAD_SAMPLE_RATE
    if verdict.no_speech:
        detail = (f"未检出任何语音块，按全音频能量判定：有声帧 {verdict.voiced_ratio:.0%}")
    else:
        detail = (f"语音 {verdict.speech_s:.0f}s/{total_audio_s:.0f}s，"
                  f"间隙有声帧 {verdict.voiced_ratio:.0%}")
    if vad_mode in ("on", "off"):
        logger(f"--vad {vad_mode} 强制（{detail}）")
    elif use_fallback:
        logger(f"VAD 不可信：{detail} ≥ "
               f"{VAD_FALLBACK_VOICED_RATIO:.0%}（音乐/歌声被当作非语音）→ 改为全音频转写")
    else:
        logger(f"VAD 可信：{detail}")

    if use_fallback:
        segments, info = model.transcribe(
            audio,
            language=args.language,
            beam_size=5,
            temperature=0.0,
            vad_filter=False,
            condition_on_previous_text=False,
            word_timestamps=True,
            # 用户显式给了 --initial-prompt（含空串）时原样优先；缺省用中性风格 prompt
            initial_prompt=(args.initial_prompt if getattr(args, "initial_prompt", None) is not None
                            else DEFAULT_INITIAL_PROMPT),
            hotwords=getattr(args, "hotwords", None),
        )
    else:
        segments, info = model.transcribe(
            audio,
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


def assess_vad(audio: np.ndarray, speech_chunks) -> VadVerdict:
    """用 VAD gap 的能量判断 Silero VAD 是否把音乐/歌声误判为非语音。

    speech_chunks 是 faster-whisper get_speech_timestamps 的输出
    （start/end 为 16kHz 样本下标）。按 50ms 帧算 gap 帧 RMS；数字静音 RMS=0 先按
    −inf 记 dB，避免对数警告，也不会被算作有声帧。
    """
    audio = np.asarray(audio, dtype=np.float64).reshape(-1)
    frame_len = int(round(VAD_SAMPLE_RATE * VAD_ASSESS_FRAME_S))
    frame_count = max(1, (len(audio) + frame_len - 1) // frame_len)
    padded = np.zeros(frame_count * frame_len, dtype=np.float64)
    padded[:len(audio)] = audio
    frames = padded.reshape(frame_count, frame_len)
    rms = np.sqrt(np.mean(np.square(frames), axis=1))
    rms_db = np.full(frame_count, -np.inf, dtype=np.float64)
    audible = rms > 0.0
    rms_db[audible] = 20.0 * np.log10(rms[audible])

    frame_centers = (np.arange(frame_count, dtype=np.float64) + 0.5) * frame_len
    speech_frame = np.zeros(frame_count, dtype=bool)
    speech_parts: list[np.ndarray] = []
    for chunk in speech_chunks:
        start = max(0, int(chunk["start"]))
        end = min(len(audio), int(chunk["end"]))
        if end <= start:
            continue
        speech_parts.append(audio[start:end])
        speech_frame |= (frame_centers >= start) & (frame_centers < end)
    # 按 union 掩码计数，避免重叠块把语音时长重复相加。
    speech_s = int(np.count_nonzero(speech_frame)) * frame_len / VAD_SAMPLE_RATE
    speech_rms = 0.0
    if speech_parts:
        speech_wave = np.concatenate(speech_parts)
        if speech_wave.size:
            speech_rms = float(np.sqrt(np.mean(np.square(speech_wave))))
    no_speech = not speech_parts or speech_rms <= 0.0

    gap_frame = ~speech_frame
    gap_frames = int(np.count_nonzero(gap_frame))
    voiced_ratio = 0.0
    if gap_frames:
        if no_speech:
            # 没有可用语音 RMS 时不能「无参照=可信」：改用全音频 P90 RMS。全数字静音
            # 没有 audible 帧，ratio 保持 0（真静音可信）；满幅音乐/唱则 ratio≈1。
            audible_frames = rms_db[audible]
            if audible_frames.size:
                ref_db = float(np.percentile(audible_frames, 90))
                voiced = rms_db >= ref_db - VOICED_DB_BELOW_SPEECH
                voiced_ratio = float(np.count_nonzero(voiced) / frame_count)
        else:
            threshold_db = 20.0 * np.log10(speech_rms) - VOICED_DB_BELOW_SPEECH
            voiced = gap_frame & (rms_db >= threshold_db)
            voiced_ratio = float(np.count_nonzero(voiced) / gap_frames)

    audio_s = len(audio) / VAD_SAMPLE_RATE
    gap_s = max(0.0, audio_s - speech_s)
    if no_speech:
        reliable = voiced_ratio < VAD_FALLBACK_VOICED_RATIO
    else:
        reliable = gap_s < VAD_FALLBACK_MIN_GAP_S or voiced_ratio < VAD_FALLBACK_VOICED_RATIO
    return VadVerdict(round(speech_s, 3), round(gap_s, 3), round(voiced_ratio, 4),
                      reliable, no_speech)


def build_payload_with_pause(args: argparse.Namespace, media_file: str, size: int, digest: str,
                             words: list[Word], duration_ms: int, device: str) -> dict:
    """v2 契约载荷构建入口（one-shot 与 serve 共用）。

    v2 options 六字段由 contract.build_payload 原生生成，不再后置注入。
    两段式组标记仍由 build_sentences 产出：同一语法句被句内长停顿拆成 ≥2 段时，
    各段带 groupId/partIndex/partCount（可选字段）。
    """
    return build_payload(args, media_file, size, digest, words, duration_ms, device)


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
    eprint(f"[2/3] 转写中（language={args.language}, vad={getattr(args, 'vad', 'auto')}, "
           "word_timestamps=on, temperature=0）…")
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
